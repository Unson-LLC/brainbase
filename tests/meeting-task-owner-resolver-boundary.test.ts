import { describe, expect, it, vi } from 'vitest';
import { createMeetingTaskOwnerResolver } from '../src/meeting-task-owner-resolver.js';

const scope = { org_id: 'test-org', project_id: 'test-project' };
const aki = { person_id: 'one', display_name: 'Aki Sato' };
const ren = { person_id: 'two', display_name: 'Ren Ito' };

describe('meeting task owner resolution boundaries', () => {
    it('keeps the selected ID even when the hint names another directory entry', async () => {
        const lookup = vi.fn(async () => [aki, ren]);
        const resolve = createMeetingTaskOwnerResolver({ lookup });
        const candidate = { selected_owner_id: ren.person_id, owner_hint: aki.display_name };

        const result = await resolve({ task_candidates: [candidate] }, scope);

        expect(lookup.mock.calls).toEqual([[scope, { personId: ren.person_id }]]);
        expect(result.task_candidates).toStrictEqual([{
            ...candidate,
            selected_owner: ren.display_name,
            owner_candidates: [ren],
            owner_resolution: { status: 'already_selected' },
        }]);
    });

    it('does not fall back to a matching name when the selected ID is missing', async () => {
        const lookup = vi.fn(async () => [aki]);
        const resolve = createMeetingTaskOwnerResolver({ lookup });
        const candidate = { selected_owner_id: 'missing', selected_owner: 'Old Name', owner_hint: aki.display_name };

        const result = await resolve({ task_candidates: [candidate] }, scope);

        expect(lookup.mock.calls).toEqual([[scope, { personId: 'missing' }]]);
        expect(result.task_candidates).toStrictEqual([{
            owner_hint: aki.display_name,
            owner_candidates: [],
            owner_resolution: { status: 'unresolved' },
        }]);
    });

    it('resolves a unique NFKC name match after folding case and whitespace', async () => {
        const resolve = createMeetingTaskOwnerResolver({ lookup: async () => [ren, aki] });
        const owner_hint = 'ＡＫＩ　　Ｓａｔｏ';

        const result = await resolve({ task_candidates: [{ owner_hint }] }, scope);

        expect(result.task_candidates).toStrictEqual([{
            owner_hint,
            selected_owner_id: aki.person_id,
            selected_owner: aki.display_name,
            owner_candidates: [aki],
            owner_resolution: { status: 'resolved' },
        }]);
    });

    it('lists each matching ID once when a normalized alias collides with a display name', async () => {
        const resolve = createMeetingTaskOwnerResolver({
            lookup: async () => [aki, aki, { ...ren, aliases: ['Ａｋｉ Ｓａｔｏ'] }],
        });
        const owner_hint = aki.display_name;

        const result = await resolve({ task_candidates: [{ owner_hint }] }, scope);

        expect(result.task_candidates).toStrictEqual([{
            owner_hint,
            owner_candidates: [aki, ren],
            owner_resolution: { status: 'ambiguous' },
        }]);
    });

    it.each([
        { reason: 'only a partial name matches', people: [aki] },
        { reason: 'the directory returns no people', people: [] },
    ])('clears stale owner data when $reason', async ({ people }) => {
        const lookup = vi.fn(async () => people);
        const resolve = createMeetingTaskOwnerResolver({ lookup });
        const candidate = {
            owner_hint: 'Aki',
            selected_owner: ren.display_name,
            owner_candidates: [ren],
            owner_resolution: { status: 'resolved' },
        };

        const result = await resolve({ task_candidates: [candidate] }, scope);

        expect(lookup).toHaveBeenCalledWith(scope, { hint: 'Aki' });
        expect(result.task_candidates).toStrictEqual([{
            owner_hint: 'Aki',
            owner_candidates: [],
            owner_resolution: { status: 'unresolved' },
        }]);
    });
});
