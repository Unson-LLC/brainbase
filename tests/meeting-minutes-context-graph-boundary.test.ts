import { describe, expect, it, vi } from 'vitest';
import {
    createMeetingMinutesContextGraphPort,
    findMentionedGraphRecords,
    type MeetingMinutesContextGraphDirectory,
} from '../src/meeting-minutes-context-graph.js';

type ListEntities = MeetingMinutesContextGraphDirectory<string>['listGraphEntities'];
const identity = { run_id: 'run', project_code: 'orchid', transcript_sha256: 'a'.repeat(64) };
const mention = (surface_form: string, ...entity_types: string[]) => ({ surface_form, entity_types });

async function retrieve(listGraphEntities: ListEntities, ...mention_candidates: ReturnType<typeof mention>[]) {
    const graph = createMeetingMinutesContextGraphPort({ listGraphEntities }, 'reader');
    return graph({ identity, retrieval_context: { mention_candidates } });
}

describe('findMentionedGraphRecords', () => {
    it('normalizes aliases and keeps the strongest match per type and ID across searches', async () => {
        const partial = { id: 'shared', name: 'Nova Lab' };
        const other = { id: 'other', title: 'Nova Works' };
        const exact = { id: 'shared', payload: { aliases: ['bluebird'] } };
        const org = { id: 'shared', name: 'Nova' };
        const listGraphEntities = vi.fn<ListEntities>(async (_, { entityType, query }) => {
            if (entityType === 'org') return [org];
            if (entityType === 'brand') throw new Error('unavailable');
            return query === 'Nova' ? [partial, other] : { records: [exact] };
        });
        const result = await findMentionedGraphRecords({ listGraphEntities }, 'reader', [
            { surfaceForm: ' Nova ', entityTypes: [' Person ', 'person', 'org', 'brand', 'unknown'] },
            mention('ＢＬＵＥ・ Bird★', 'person'),
        ]);
        expect(result).toEqual({
            attempts: 4, failed: 1,
            matches: [
                { record: exact, entityType: 'person', score: 100 },
                { record: org, entityType: 'org', score: 100 },
                { record: other, entityType: 'person', score: 70 },
            ],
        });
    });

    it('does not treat punctuation alone as a substring match', async () => {
        const directory = { listGraphEntities: async () => [{ name: 'Nova' }] };
        await expect(findMentionedGraphRecords(directory, 'reader', [mention('！？', 'person')]))
            .resolves.toEqual({ attempts: 1, failed: 0, matches: [] });
    });
});

describe('createMeetingMinutesContextGraphPort', () => {
    it('runs only the three project queries when there are no mentions', async () => {
        const list = vi.fn<ListEntities>(async () => []);
        expect(await retrieve(list)).toMatchObject({
            status: 'resolved', errors: [],
            retrieval: {
                mode: 'project_scoped', mention_count: 0, query_count: 0, queries: [],
                gaps: [{ code: 'mention_context_unavailable' }],
            },
        });
        expect(list.mock.calls).toEqual([
            ['reader', { projectCode: 'orchid', entityType: 'project', limit: 1 }],
            ['reader', { projectCode: 'orchid', entityType: 'decision', limit: 16 }],
            ['reader', { projectCode: 'orchid', entityType: 'document', limit: 5 }],
        ]);
    });

    it('distinguishes an unmatched mention from tied best matches and a unique winner', async () => {
        const missing = mention('Mist', 'person');
        const tied = mention('Moon', 'person');
        const winner = mention('Star', 'person');
        const people = [
            { id: 'a', name: 'Moon' }, { id: 'b', name: 'Moon' },
            { id: 'c', name: 'Star Team' }, { id: 'd', name: 'Star' },
        ];
        expect(await retrieve(async (_, { query }) => query ? people : [], missing, tied, winner))
            .toMatchObject({
                status: 'resolved', errors: [],
                retrieval: {
                    mode: 'mention_scoped', mention_count: 3, query_count: 3,
                    queries: [{ matched_count: 0 }, { matched_count: 2 }, { matched_count: 2 }],
                    gaps: [{ ...missing, code: 'mention_unresolved' }, { ...tied, code: 'mention_ambiguous' }],
                },
            });
    });

    it('allows cross-project membership only for people belonging to the requested project', async () => {
        const shared = { id: 'p', name: 'Iris', project_code: 'fern', member_of_project_codes: ['fern', 'orchid'] };
        const excluded = { ...shared, id: 'q', member_of_project_codes: ['fern'] };
        const result = await retrieve(async (_, { query }) => query ? [shared, excluded] : [],
            mention('Iris', 'person', 'org'));
        expect(result?.graph).toMatchObject({ entities: { person: [shared] } });
        expect(result?.retrieval).toMatchObject({ queries: [{ matched_count: 1 }, { matched_count: 0 }], gaps: [] });
    });

    it.each([
        ['project', 1], ['decision', 16], ['document', 5], ['org', 8],
        ['glossary_term', 24], ['person', 16], ['brand', 6],
    ] as const)('caps %s after combining searches limited to eight matches each', async (type, quota) => {
        const mentions = ['Red', 'Blue', 'Gold', 'Green'].map(color => mention(color, type));
        const records = (name: string) => Array.from({ length: 9 }, (_, i) => ({ id: name + i, name }));
        const result = await retrieve(async (_, { query }) => query ? records(query) : [], ...mentions);
        expect(result?.retrieval).toMatchObject({ queries: mentions.map(() => ({ matched_count: 8 })) });
        const expected = mentions.flatMap(m => records(m.surface_form).slice(0, 8)).slice(0, quota);
        expect(result?.graph).toMatchObject({ entities: { [type]: expected } });
    });

    it('reports search failure only when every lookup for that mention fails', async () => {
        const failed = mention('Rain', 'person');
        const missing = mention('Snow', 'person', 'org');
        const found = mention('Sun', 'org');
        const sun = { id: 'sun', name: 'Sun' };
        const result = await retrieve(async (_, { entityType }) => {
            if (entityType === 'person') throw new Error('offline');
            return entityType === 'org' ? [sun] : [];
        }, failed, missing, found);
        const error = { source: 'graph', code: 'graph_entity_query_failed', entity_type: 'person' };
        expect(result).toMatchObject({
            status: 'partial', errors: [error, error], graph: { entities: { org: [sun] } },
            retrieval: { gaps: [
                { ...failed, code: 'mention_search_failed' },
                { ...missing, code: 'mention_unresolved' },
            ] },
        });
    });

    it('retains the sole successful base query when the others fail', async () => {
        const project = { id: 'orchid' };
        const result = await retrieve(async (_, { entityType }) => {
            if (entityType === 'project') return [project];
            throw new Error(entityType);
        });
        expect(result).toMatchObject({
            status: 'partial', graph: { entities: { project: [project] } },
            errors: [{ entity_type: 'decision' }, { entity_type: 'document' }],
        });
    });

    it('throws the first base error even if a mention succeeds when all base queries fail', async () => {
        const first = new Error('project unavailable');
        await expect(retrieve(async (_, { entityType, query }) => {
            if (query) return [{ id: 'p', name: 'Iris' }];
            throw entityType === 'project' ? first : new Error(entityType);
        }, mention('Iris', 'person'))).rejects.toBe(first);
    });
});
