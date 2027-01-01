import { describe, expect, it } from 'vitest';
import { buildMeetingWorkflowPackRecords, meetingPackIds } from '../src/meeting-workflow-pack.js';

const scope = { orgId: 'Demo', projectId: 'Alpha' };

describe('meetingPackIds', () => {
    it('normalizes case and punctuation in every ID component', () => {
        expect(meetingPackIds({
            orgId: '  /Demo..ORG! ',
            projectId: ' #Alpha--42_ ',
            definitionId: '...Note / To_TASKS!',
            triggerType: ' On::EVENT '
        })).toEqual({
            roleAgentId: 'rai_demo_org_alpha_42_meeting_ops',
            templateId: 'wft_demo_org_alpha_42_note_to_tasks',
            bindingId: 'wfb_demo_org_alpha_42_meeting_ops_note_to_tasks',
            triggerId: 'wftg_demo_org_alpha_42_note_to_tasks_on_event',
            loopIntentId: 'loop_demo_org_alpha_42_note_to_tasks_bootstrap'
        });
    });

    it('omits dependent IDs without a usable definition, even with a trigger', () => {
        const absent = { templateId: null, bindingId: null, triggerId: null, loopIntentId: null };
        expect(meetingPackIds()).toEqual({ roleAgentId: 'rai__meeting_ops', ...absent });
        expect(meetingPackIds({ projectId: 'Alpha', triggerType: 'event' }))
            .toEqual({ roleAgentId: 'rai_alpha_meeting_ops', ...absent });
        expect(meetingPackIds({ ...scope, definitionId: '---', triggerType: 'human' }))
            .toEqual({ roleAgentId: 'rai_demo_alpha_meeting_ops', ...absent });
    });

    it('keeps definition IDs when the trigger is omitted or punctuation only', () => {
        const input = { orgId: 'Demo', definitionId: 'Notes' };
        const expected = {
            roleAgentId: 'rai_demo_meeting_ops',
            templateId: 'wft_demo_notes',
            bindingId: 'wfb_demo_meeting_ops_notes',
            triggerId: null,
            loopIntentId: 'loop_demo_notes_bootstrap'
        };
        expect(meetingPackIds(input)).toEqual(expected);
        expect(meetingPackIds({ ...input, triggerType: '!?' })).toEqual(expected);
    });
});

describe('meeting workflow pack records', () => {
    it.each(['', '   ', '!@#_-'])('rejects %j in either scope component', (invalid) => {
        const error = new TypeError('meeting workflow pack requires organization and project identifiers');
        expect(() => buildMeetingWorkflowPackRecords({ ...scope, orgId: invalid })).toThrow(error);
        expect(() => buildMeetingWorkflowPackRecords({ ...scope, projectId: invalid })).toThrow(error);
    });

    it('expands each binding into its automatic and human triggers in records and manifest', () => {
        const pack = buildMeetingWorkflowPackRecords(scope);
        const definitions = [
            ['pre-meeting-briefing', 'schedule'],
            ['transcript-to-meeting-note', 'event'],
            ['meeting-note-to-tasks', 'event'],
            ['meeting-note-to-decisions', 'event'],
            ['post-meeting-follow-up-message', 'event']
        ] as const;
        for (const triggers of [pack.workflow_triggers, pack.loop_pack_manifest.triggers]) {
            expect(triggers).toHaveLength(10);
            for (const [definition, automatic] of definitions) {
                const slug = definition.replaceAll('-', '_');
                const workflow_binding_id = `wfb_demo_alpha_meeting_ops_${slug}`;
                expect(triggers).toContainEqual(expect.objectContaining({
                    id: `wftg_demo_alpha_${slug}_${automatic}`,
                    workflow_binding_id,
                    trigger_type: automatic,
                    event_source: automatic === 'event' ? 'mana.meeting' : null,
                    schedule: automatic === 'schedule' ? { offset: 'before_meeting', minutes: 30 } : null,
                    human_prompt_ref: null
                }));
                expect(triggers).toContainEqual(expect.objectContaining({
                    id: `wftg_demo_alpha_${slug}_human`,
                    workflow_binding_id,
                    trigger_type: 'human',
                    event_source: null,
                    schedule: null,
                    human_prompt_ref: `mana:${definition}`
                }));
            }
        }
    });

    it('requires human review for all output effects except the briefing', () => {
        const { outputs } = buildMeetingWorkflowPackRecords(scope).loop_pack_manifest;
        const expected = [
            ['pre-meeting-briefing', 'agenda / context brief', 'workflow_output', false, 'optional_before_share'],
            ['transcript-to-meeting-note', 'meeting_note_draft', 'meeting_note_publish', true, 'required_before_publish'],
            ['meeting-note-to-tasks', 'task_candidates', 'task_create', true, 'required_before_task_create'],
            ['meeting-note-to-decisions', 'decision_candidates', 'graph_promotion', true, 'required_before_graph_promotion'],
            ['post-meeting-follow-up-message', 'message_draft', 'external_send', true, 'required_before_external_send']
        ] as const;
        expect(outputs).toHaveLength(expected.length);
        for (const [workflow_definition_id, output_contract, side_effect_type, requires_human_gate, human_gate_ref] of expected) {
            expect(outputs).toContainEqual(expect.objectContaining({
                workflow_definition_id, output_contract, side_effect_type, requires_human_gate, human_gate_ref
            }));
        }
    });
});
