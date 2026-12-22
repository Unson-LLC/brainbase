import { normalizeMeetingMinutesRetrievalContext, type MeetingMinutesContextReceiptPorts } from './meeting-minutes-context-receipt.js';

type RecordValue = Record<string, unknown>;
type Mention = { surface_form: string; entity_types: string[] };
type GraphQuery = { projectCode?: string; entityType: string; query?: string; limit: number };

type GraphRecords = readonly RecordValue[];
type GraphResult = GraphRecords | { items?: GraphRecords; records?: GraphRecords };

export interface MeetingMinutesContextGraphDirectory<Access> {
    /** Return only records readable under the supplied access. */
    listGraphEntities(access: Access, options: GraphQuery): Promise<GraphResult>;
}

const quotas = new Map([
    ['project', 1], ['decision', 16], ['document', 5], ['org', 8],
    ['glossary_term', 24], ['person', 16], ['brand', 6],
]);
const baseQueries = ['project', 'decision', 'document'].map(entityType => ({
    entityType, limit: quotas.get(entityType)!,
}));
const maxMentionResults = 8;
const matchFields = [
    'id', 'display_name', 'canonical_name', 'name', 'title', 'term', 'label',
    'correct_form', 'incorrect_forms', 'reading', 'code', 'aliases',
];

function name(value: string) {
    return value.normalize('NFKC').toLocaleLowerCase('ja-JP').replace(/[\s\p{P}\p{S}]+/gu, '');
}

function mentionScore(record: RecordValue, mention: string) {
    const needle = name(mention);
    if (!needle) return 0;
    const payload = record.payload as RecordValue | undefined;
    const values = matchFields.flatMap(key => [record[key], payload?.[key]]).flat()
        .filter((value): value is string => typeof value === 'string').map(name);
    if (values.includes(needle)) return 100;
    return values.some(value => value.includes(needle)) ? 70 : 0;
}

function includesProject(record: RecordValue, entityType: string, projectCode: string) {
    const declaredProject = record.project_code ?? record.projectCode;
    const memberships = record.member_of_project_codes ?? record.memberOfProjectCodes;
    const codes = Array.isArray(memberships) ? memberships : [];
    if (declaredProject && declaredProject !== projectCode) {
        return entityType === 'person' && codes.includes(projectCode);
    }
    return !codes.length || codes.includes(projectCode);
}

function mentionsFrom(input: RecordValue): Mention[] {
    return normalizeMeetingMinutesRetrievalContext(input).mention_candidates as Mention[];
}

function mentionQueries(mentions: Mention[]) {
    return mentions.flatMap(mention => mention.entity_types.filter(type => quotas.has(type))
        .map(entityType => ({ entityType, query: mention.surface_form, limit: maxMentionResults })));
}

async function queryGraph<Access>(
    directory: MeetingMinutesContextGraphDirectory<Access>,
    access: Access,
    queries: GraphQuery[],
) {
    return Promise.all(queries.map(async query => {
        try {
            const result = await directory.listGraphEntities(access, query);
            const records = Array.isArray(result) ? result as GraphRecords
                : ('items' in result ? result.items : 'records' in result ? result.records : undefined) ?? [];
            const matches = records.filter(record => (!record.entity_type || record.entity_type === query.entityType)
                && (!query.projectCode || includesProject(record, query.entityType, query.projectCode)))
                .map(record => ({
                    record,
                    entityType: query.entityType,
                    score: query.query ? mentionScore(record, query.query) : 0,
                }))
                .filter(item => !query.query || item.score > 0)
                .sort((left, right) => right.score - left.score)
                .slice(0, query.limit);
            return { query, matches };
        } catch (error) {
            return { query, matches: [], error: error instanceof Error ? error : new Error(String(error)) };
        }
    }));
}

function uniqueMatches<T extends { record: RecordValue; entityType: string; score: number }>(matches: T[]): T[] {
    const byId = new Map<string, T>();
    for (const match of matches) {
        const record = match.record;
        const key = `${match.entityType}:${record.id ?? record.entity_id ?? record.uuid ?? JSON.stringify(record)}`;
        const previous = byId.get(key);
        if (!previous || previous.score < match.score) byId.set(key, match);
    }
    return [...byId.values()].sort((left, right) => right.score - left.score);
}

export async function findMentionedGraphRecords<Access>(
    directory: MeetingMinutesContextGraphDirectory<Access>,
    access: Access,
    rawMentions: unknown,
) {
    const results = await queryGraph(directory, access, mentionQueries(mentionsFrom({
        retrieval_context: { mention_candidates: rawMentions },
    })));
    return {
        matches: uniqueMatches(results.flatMap(result => result.matches)),
        attempts: results.length,
        failed: results.filter(result => result.error).length,
    };
}

/** Binds an authorized graph directory to the receipt's project-scoped graph port. */
export function createMeetingMinutesContextGraphPort<Access>(
    directory: MeetingMinutesContextGraphDirectory<Access>,
    access: Access,
): NonNullable<MeetingMinutesContextReceiptPorts['graph']> {
    return async ({ identity, retrieval_context }) => {
        const mentions = mentionsFrom({ retrieval_context });
        const queries = [...baseQueries, ...mentionQueries(mentions)];
        const results = await queryGraph(directory, access, queries.map(query => ({
            ...query, projectCode: identity.project_code,
        })));
        const base = results.slice(0, baseQueries.length);
        if (base.every(result => result.error)) throw base[0].error;
        const contextual = results.slice(baseQueries.length);
        const errors = results.filter(result => result.error).map(result => ({
            source: 'graph', code: 'graph_entity_query_failed', entity_type: result.query.entityType,
        }));
        const gaps: RecordValue[] = [];
        if (!mentions.length) gaps.push({ code: 'mention_context_unavailable' });
        for (const mention of mentions) {
            const attempted = contextual.filter(result => result.query.query === mention.surface_form
                && mention.entity_types.includes(result.query.entityType));
            const matches = uniqueMatches(attempted.flatMap(result => result.matches));
            const best = matches.filter(match => match.score === matches[0]?.score);
            const code = attempted.length && attempted.every(result => result.error)
                ? 'mention_search_failed'
                : best.length > 1 ? 'mention_ambiguous' : !best.length ? 'mention_unresolved' : null;
            if (code) gaps.push({ code, surface_form: mention.surface_form, entity_types: mention.entity_types });
        }
        const entities: Record<string, RecordValue[]> = {};
        for (const { record, entityType } of uniqueMatches(results.flatMap(result => result.matches))) {
            const group = entities[entityType] ??= [];
            if (group.length < (quotas.get(entityType) ?? 0)) group.push(record);
        }
        const mode = mentions.length ? 'mention_scoped' : 'project_scoped';
        return {
            graph: { entities, edges: [], meta: { retrieval_mode: mode, base_entity_types: baseQueries.map(query => query.entityType) } },
            status: errors.length ? 'partial' : 'resolved',
            errors,
            retrieval: {
                mode,
                mention_count: mentions.length,
                query_count: contextual.length,
                queries: contextual.map(result => ({
                    surface_form: result.query.query,
                    entity_type: result.query.entityType,
                    matched_count: result.matches.length,
                })),
                gaps,
            },
        };
    };
}
