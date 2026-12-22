import type { GoogleCalendarEvent, GoogleCalendarService } from './google-calendar-service.js';
import {
    assertMeetingCandidatesInput, MeetingAutomationContractError, normalizeTaskCandidates,
    verifyMeetingReviewPackage, type VerifyMeetingReviewPackageInput,
} from './meeting-automation.js';
import { buildMeetingWorkflowPackRecords, MEETING_WORKFLOW_DEFINITIONS, meetingPackIds } from './meeting-workflow-pack.js';
import {
    createMeetingAutomationCommonAdapter,
    type MeetingAutomationCommonCore,
} from './meeting-automation-common-adapter.js';
import type { MeetingAutomationRuntimeInput, MeetingAutomationRuntimePorts } from './meeting-automation-runtime.js';
import { resolveMeetingReviewScope, type MeetingReviewInput } from './meeting-review-context.js';

type RecordValue = Record<string, unknown>;
type WritebackIdentity = {
    orgId: string;
    projectId: string;
    packageId: string | null;
    runId: string | null;
    sourceTextHash: string;
    actorId: string;
};
type CandidateContext = { caseScope?: string | null; evidenceRefs?: unknown[] };

export interface MeetingAutomationWritebackPorts<Actor, Context extends CandidateContext> {
    /** Resolve the existing run in this scope and validate its source digest. */
    resolveCandidates(identity: WritebackIdentity): Promise<Context>;
    recordNoteGeneration(input: WritebackIdentity & { note: RecordValue; runner: RecordValue }): Promise<unknown>;
    recordCandidates(input: WritebackIdentity & {
        context: Context;
        runner: RecordValue;
        taskCandidates: unknown;
        decisionCandidates: unknown;
        followUpDraft: unknown;
    }): Promise<unknown>;
    resolveTaskOwners?: MeetingAutomationRuntimePorts['resolveTaskOwners'];
    preflightCandidates?(input: { identity: WritebackIdentity; context: Context; candidates: RecordValue; runner: RecordValue }):
        { status: 'partial'; failure_reason: string } | null;
    /** Optional host bridge. Commit through an idempotent, durable outbox. */
    bridgeCandidates?(input: {
        identity: WritebackIdentity;
        context: Context;
        actor: Actor;
        candidates: RecordValue;
        runner: RecordValue;
    }): Promise<unknown>;
}

function readString(input: RecordValue, snake: string, camel = snake) {
    const value = input[snake] ?? input[camel];
    return typeof value === 'string' ? value.trim() : '';
}

function object(value: unknown): RecordValue {
    return value && typeof value === 'object' && !Array.isArray(value) ? value as RecordValue : {};
}

type PackRecords = ReturnType<typeof buildMeetingWorkflowPackRecords>;
type CalendarOptions = Parameters<GoogleCalendarService['listEvents']>[0];

export interface MeetingAutomationWorkflowPorts<Actor = unknown> {
    /** Persist the pack and its audit metadata in the current transaction. */
    savePack(records: PackRecords): Promise<unknown>;
    transaction<T>(operation: () => Promise<T>): Promise<T>;
    calendar?: Pick<GoogleCalendarService, 'listEvents'> &
        Partial<Pick<GoogleCalendarService, 'getAuthStatus' | 'listEventsWithDiagnostics'>>;
    createLoopIntent?(input: Record<string, unknown>, actor: Actor): Promise<{ loop_intent: { id: string } }>;
    auditCalendar?(input: Record<string, unknown>): Promise<void>;
}

type PackInput = {
    org_id?: string;
    project_id?: string;
    orgId?: string;
    projectId?: string;
    seed_loop_intents?: boolean;
    seedLoopIntents?: boolean;
};

type CalendarInput = PackInput & Pick<CalendarOptions, 'from' | 'to' | 'account'> & {
    calendar_ids?: readonly string[] | string;
    calendarIds?: readonly string[] | string;
};

const CALENDAR_FAILED = ['requested', 'calendar_fetching', 'calendar_fetch_failed_all', 'failed_without_partial_write'];
const CALENDAR_READY = [
    'requested', 'calendar_fetching', 'meeting_pack_ensured', 'loop_intents_ready', 'skipped_inputs_reported',
];

function calendarIdentity(event: GoogleCalendarEvent, account: string | null) {
    return {
        source: 'google_calendar',
        account: event.account || account,
        calendar_id: event.calendarId || null,
        event_id: event.calendarEventId || event.id || null,
        event_uid: event.iCalUID || null,
        title: event.title || '(無題)',
        start: event.startDateTime || null,
        end: event.endDateTime || null,
        all_day: Boolean(event.allDay),
        attendees: event.attendees ?? [],
        organizer: event.organizer || null,
        conference_url: event.conferenceUrl || null,
        location: event.location || null,
        html_link: event.htmlLink || null,
        description: event.description || null,
    };
}

type Scope = ReturnType<typeof resolveMeetingReviewScope>;
type IngestInput = Omit<MeetingReviewInput, 'loop_intent_repository' | 'review_package'> & {
    orgId?: string;
    projectId?: string;
    loop_intent_repository?: MeetingReviewInput['loop_intent_repository'];
} & (
    { review_package: MeetingReviewInput['review_package']; reviewPackage?: never } |
    { reviewPackage: MeetingReviewInput['review_package']; review_package?: never }
);

export interface MeetingAutomationServiceOptions<Actor, Context extends CandidateContext = CandidateContext> {
    repository: MeetingReviewInput['loop_intent_repository'];
    authorize(scope: Readonly<Pick<Scope, 'org_id' | 'project_id'>>, actor: Actor): void | Promise<void>;
    meetingAutomationRuntimePorts: MeetingAutomationRuntimePorts | ((context: {
        input: Readonly<MeetingReviewInput>;
        actor: Actor;
        reviewScope: Readonly<Scope>;
    }) => MeetingAutomationRuntimePorts | Promise<MeetingAutomationRuntimePorts>);
    meetingAutomationCommonCore?: MeetingAutomationCommonCore;
    workflow?: MeetingAutomationWorkflowPorts<Actor>;
    writeback?: MeetingAutomationWritebackPorts<Actor, Context>;
    resolveActorId?: (actor: Actor) => string | null;
}

/** Binds authenticated host scope and runtime ports to review package ingestion. */
export class MeetingAutomationService<Actor, Context extends CandidateContext = CandidateContext> {
    private readonly adapter;

    constructor(private readonly options: MeetingAutomationServiceOptions<Actor, Context>) {
        this.adapter = createMeetingAutomationCommonAdapter(options.meetingAutomationCommonCore);
    }

    runCommonRuntime(input: MeetingAutomationRuntimeInput, ports: MeetingAutomationRuntimePorts) {
        return this.adapter.run(input, ports);
    }

    private async preparePack(input: PackInput, actor: Actor) {
        const orgId = readString(input, 'org_id', 'orgId');
        const projectId = readString(input, 'project_id', 'projectId');
        if (!orgId || !projectId) throw new MeetingAutomationContractError('org_id and project_id are required');
        await this.options.authorize({ org_id: orgId, project_id: projectId }, actor);
        const records = buildMeetingWorkflowPackRecords({
            orgId,
            projectId,
            actorId: this.options.resolveActorId?.(actor) ?? 'local-user',
            seedLoopIntents: input.seed_loop_intents !== false && input.seedLoopIntents !== false,
        });
        return { orgId, projectId, records };
    }

    async reviewPackDesign(input: PackInput, actor: Actor) {
        const { orgId, projectId, records } = await this.preparePack(input, actor);
        return {
            meeting_workflow_pack_design: {
                pack_id: records.pack_id,
                org_id: orgId,
                project_id: projectId,
                loop_pack_manifest: records.loop_pack_manifest,
                loop_pack_design_review: records.loop_pack_design_review,
            },
        };
    }

    private requireWorkflow() {
        if (!this.options.workflow) throw new TypeError('meeting automation workflow ports are required');
        return this.options.workflow;
    }

    private assertPackDesign(records: PackRecords) {
        if (records.loop_pack_design_review.status !== 'pass') {
            throw new MeetingAutomationContractError('loop pack design gate did not pass', {
                loop_pack_design_review: records.loop_pack_design_review,
            });
        }
    }

    async bootstrapPack(input: PackInput, actor: Actor) {
        const { orgId, projectId, records } = await this.preparePack(input, actor);
        this.assertPackDesign(records);
        const workflow = this.requireWorkflow();
        const saved = await workflow.transaction(() => workflow.savePack(records));
        return {
            loop_pack_design_review: records.loop_pack_design_review,
            meeting_workflow_pack: saved ?? {
                ...records,
                org_id: orgId,
                project_id: projectId,
            },
        };
    }

    async createCalendarLoopIntents(input: CalendarInput, actor: Actor) {
        const { orgId, projectId, records } = await this.preparePack({ ...input, seed_loop_intents: false }, actor);
        this.assertPackDesign(records);
        const workflow = this.requireWorkflow();
        const { calendar, createLoopIntent } = workflow;
        if (!calendar || !createLoopIntent) throw new TypeError('meeting automation calendar ports are required');
        const from = input.from?.trim();
        const to = input.to?.trim();
        if (!from || !to) throw new MeetingAutomationContractError('from and to are required');
        const account = input.account?.trim() || null;
        const rawCalendarIds = input.calendar_ids ?? input.calendarIds ?? [];
        const calendarIds = (typeof rawCalendarIds === 'string' ? rawCalendarIds.split(',') : rawCalendarIds)
            .map(id => id.trim()).filter(Boolean);
        const authStatus = account ? null : await calendar.getAuthStatus?.();
        const range = { from, to, account, calendarIds: calendarIds.length ? calendarIds : null };
        const diagnostics = authStatus && !authStatus.connected
            ? { events: [], skippedCalendars: [{
                calendar_id: null,
                reason: authStatus.reason || 'google_calendar_not_connected',
                message: authStatus.reason || null,
            }] }
            : calendar.listEventsWithDiagnostics
                ? await calendar.listEventsWithDiagnostics(range)
                : { events: await calendar.listEvents(range), skippedCalendars: [] };
        const { events, skippedCalendars } = diagnostics;
        const skippedEvents: Record<string, unknown>[] = skippedCalendars.map(calendar => ({ ...calendar }));
        if (!events.length && skippedEvents.length) {
            throw new MeetingAutomationContractError(`google calendar is not connected: ${skippedEvents[0].reason}`, {
                skipped_events: skippedEvents,
                state_transitions: CALENDAR_FAILED,
            });
        }

        const definition = MEETING_WORKFLOW_DEFINITIONS.find(item => item.id === 'pre-meeting-briefing');
        if (!definition) throw new MeetingAutomationContractError('pre-meeting-briefing workflow is required');
        const ids = meetingPackIds({ orgId, projectId, definitionId: definition.id, triggerType: 'schedule' });
        const effectiveAccount = account || authStatus?.defaultAccount || null;
        return workflow.transaction(async () => {
            await workflow.savePack(records);
            const loopIntents = [];
            for (const event of events) {
                const identity = calendarIdentity(event, effectiveAccount);
                if (identity.all_day) {
                    skippedEvents.push({ event_id: identity.event_id, title: event.title || null, reason: 'all_day_event' });
                    continue;
                }
                const eventRef = identity.event_id || `${identity.title}:${identity.start}`;
                const id = [orgId, projectId, definition.id, 'gcal', identity.calendar_id, eventRef, identity.start]
                    .filter(Boolean).join('_').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 96);
                const result = await createLoopIntent.call(workflow, {
                    id: `loop_${id}`,
                    org_id: orgId,
                    project_id: projectId,
                    workflow_binding_id: ids.bindingId,
                    trigger_id: ids.triggerId,
                    input_ref: `google-calendar:${effectiveAccount || 'default'}:${identity.calendar_id || 'default'}:${eventRef}`,
                    input_summary: `${identity.title} ${identity.start || ''}`.trim(),
                    input_payload: {
                        meeting_identity: identity,
                        workflow_definition_id: definition.id,
                        requested_output: definition.output_contract,
                        write_back_target: definition.write_back_target,
                        source: 'google_calendar',
                    },
                }, actor);
                loopIntents.push(result.loop_intent);
            }
            const result = {
                org_id: orgId,
                project_id: projectId,
                workflow_definition_id: definition.id,
                from,
                to,
                account: effectiveAccount,
                calendar_ids: calendarIds,
                events_considered: events.length,
                loop_intents: loopIntents,
                skipped_events: skippedEvents,
                state_transitions: CALENDAR_READY,
            };
            await workflow.auditCalendar?.({
                ...result,
                ingestion_input: range,
                loop_intent_ids: loopIntents.map(intent => intent.id),
            });
            return { meeting_calendar_inputs: result };
        });
    }

    verifyReviewPackage(input: Omit<VerifyMeetingReviewPackageInput, 'repository'>) {
        return verifyMeetingReviewPackage({ ...input, repository: this.options.repository });
    }

    private async authorizeWriteback(input: RecordValue, actor: Actor, state_transition: string) {
        const orgId = readString(input, 'org_id', 'orgId');
        const projectId = readString(input, 'project_id', 'projectId');
        const packageId = readString(input, 'package_id', 'packageId') || null;
        const runId = readString(input, 'run_id', 'runId') || null;
        const sourceTextHash = readString(input, 'source_text_hash', 'sourceTextHash');
        const missing = !orgId ? 'org_id' : !projectId ? 'project_id' : !packageId && !runId
            ? 'package_id or run_id' : !sourceTextHash ? 'source_text_hash' : null;
        if (missing) throw new MeetingAutomationContractError(`${missing} is required`, { state_transition });
        await this.options.authorize({ org_id: orgId, project_id: projectId }, actor);
        return { orgId, projectId, packageId, runId, sourceTextHash, actorId: this.options.resolveActorId?.(actor) ?? 'local-user' };
    }

    async recordNoteGeneration(input: RecordValue, actor: Actor) {
        const state = 'blocked_invalid_note_generation';
        const identity = await this.authorizeWriteback(input, actor, state);
        const note = object(input.note);
        if (!readString(note, 'body')) {
            throw new MeetingAutomationContractError('note.body is required', { state_transition: state });
        }
        const writeback = this.options.writeback;
        if (!writeback) throw new TypeError('meeting automation writeback ports are required');
        return writeback.recordNoteGeneration({ ...identity, note, runner: object(input.runner) });
    }

    async recordCandidates(input: RecordValue, actor: Actor) {
        const identity = await this.authorizeWriteback(input, actor, 'blocked_invalid_candidates');
        const writeback = this.options.writeback;
        if (!writeback) throw new TypeError('meeting automation writeback ports are required');
        assertMeetingCandidatesInput(input);
        const context = await writeback.resolveCandidates(identity);
        const runner = object(input.runner);
        const rejected = writeback.preflightCandidates?.({ identity, context, candidates: input, runner });
        if (rejected) return rejected;
        const taskCandidates = normalizeTaskCandidates(input.task_candidates, context);
        const resolved = await writeback.resolveTaskOwners?.({ task_candidates: taskCandidates }, {
            org_id: identity.orgId, project_id: identity.projectId,
        });
        const ledger = await writeback.recordCandidates({
            ...identity, context, runner,
            taskCandidates: resolved?.task_candidates ?? taskCandidates,
            decisionCandidates: input.decision_candidates,
            followUpDraft: input.follow_up_draft,
        });
        if (!writeback.bridgeCandidates) return ledger;
        return {
            ...object(ledger),
            knowledge_event_ingest: await writeback.bridgeCandidates({ identity, context, actor, candidates: input, runner }),
        };
    }

    async ingestReviewPackage(input: IngestInput, actor: Actor) {
        const reviewInput: MeetingReviewInput = {
            ...input,
            org_id: input.org_id ?? input.orgId,
            project_id: input.project_id ?? input.projectId,
            review_package: input.review_package ?? input.reviewPackage,
            loop_intent_repository: input.loop_intent_repository ?? this.options.repository,
        };
        const reviewScope = Object.freeze(resolveMeetingReviewScope(reviewInput));
        await this.options.authorize({ org_id: reviewScope.org_id, project_id: reviewScope.project_id }, actor);
        const runtimeInput = Object.freeze({
            ...reviewInput,
            ...reviewScope,
            actor_id: input.actor_id ?? this.options.resolveActorId?.(actor) ?? null,
        });
        const configuredPorts = this.options.meetingAutomationRuntimePorts;
        const ports = typeof configuredPorts === 'function'
            ? await configuredPorts({ input: runtimeInput, actor, reviewScope })
            : configuredPorts;
        return this.runCommonRuntime(runtimeInput, ports);
    }
}
