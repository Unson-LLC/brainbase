import type { MeetingAutomationRuntimePorts } from './meeting-automation-runtime.js';

export interface MeetingTaskOwnerPerson {
    person_id: string;
    display_name: string;
    aliases?: readonly string[];
}

export interface MeetingTaskOwnerDirectory {
    /** Return people visible and eligible in the authenticated project scope. */
    lookup(
        scope: { org_id: string; project_id: string },
        request: { personId: string } | { hint: string },
    ): Promise<readonly MeetingTaskOwnerPerson[]>;
}

export interface MeetingTaskOwnerResolverOptions {
    /** Supply host-specific hint aliases and ranking within the authorized directory results. */
    readHint?: (candidate: Readonly<Record<string, unknown>>) => string;
    matchHint?: (person: MeetingTaskOwnerPerson, hint: string) => boolean;
    selectOwner?: (people: readonly MeetingTaskOwnerPerson[], context: Readonly<Record<string, unknown>>) =>
        string | undefined;
}

function string(value: unknown): string {
    return typeof value === 'string' ? value.trim() : '';
}

function normalizedName(value: string): string {
    return value.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
}

async function resolveCandidate(
    value: unknown,
    lookup: (request: { personId: string } | { hint: string }) => Promise<readonly MeetingTaskOwnerPerson[]>,
    options: MeetingTaskOwnerResolverOptions,
    context: Record<string, unknown>,
) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
    const {
        selected_owner_id, selectedOwnerId, selected_owner: _selectedOwner, selectedOwner: _selectedOwnerCamel,
        owner_candidates: _ownerCandidates, owner_resolution: _ownerResolution,
        ...candidate
    } = value as Record<string, unknown>;
    const selected = string(selected_owner_id ?? selectedOwnerId);
    const hint = string(options.readHint ? options.readHint(candidate) : candidate.owner_hint ?? candidate.ownerHint);
    if (!selected && !hint) return candidate;
    if (!selected && /^(?:speaker[\s_:-]*\d+|unknown|unassigned|未定|担当者|誰か)$/iu.test(hint)) {
        return {
            ...candidate,
            owner_candidates: [],
            owner_resolution: { status: 'unresolved', reason: 'owner_hint_requires_human_selection' },
        };
    }

    const people = await lookup(selected ? { personId: selected } : { hint });
    const matchHint = options.matchHint ?? ((person: MeetingTaskOwnerPerson, value: string) =>
        [person.display_name, ...(person.aliases ?? [])].some(name => normalizedName(name) === normalizedName(value)));
    const eligible = people.filter(person => selected
        ? person.person_id === selected
        : matchHint(person, hint));
    const matches = [...new Map(eligible.map(person => [person.person_id, person])).values()];
    const owner_candidates = matches.map(({ person_id, display_name }) => ({ person_id, display_name }));
    const preferredId = !selected && matches.length > 1 ? options.selectOwner?.(matches, context) : undefined;
    const owner = matches.length === 1 ? matches[0] : matches.find(person => person.person_id === preferredId);
    if (owner) {
        return {
            ...candidate,
            selected_owner_id: owner.person_id,
            selected_owner: owner.display_name,
            owner_candidates,
            owner_resolution: { status: selected ? 'already_selected' : 'resolved' },
        };
    }
    return { ...candidate, owner_candidates, owner_resolution: { status: matches.length ? 'ambiguous' : 'unresolved' } };
}

export function createMeetingTaskOwnerResolver(
    directory: MeetingTaskOwnerDirectory,
    options: MeetingTaskOwnerResolverOptions = {},
): NonNullable<MeetingAutomationRuntimePorts['resolveTaskOwners']> {
    return async (input, context) => {
        const org_id = string(context.org_id);
        const project_id = string(context.project_id);
        if (!org_id || !project_id) throw new TypeError('task owner resolution requires an authenticated meeting scope');
        if (!Array.isArray(input.task_candidates)) return input;
        const matches = new Map<string, Promise<readonly MeetingTaskOwnerPerson[]>>();
        const lookup = (request: { personId: string } | { hint: string }) => {
            const key = JSON.stringify(request);
            const previous = matches.get(key);
            if (previous) return previous;
            const result = directory.lookup({ org_id, project_id }, request);
            matches.set(key, result);
            return result;
        };
        const task_candidates = await Promise.all(input.task_candidates.map(candidate => resolveCandidate(candidate, lookup, options, context)));
        return { ...input, task_candidates };
    };
}
