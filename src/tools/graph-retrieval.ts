import { getPublicType, getStorageType, isActiveLifecycle } from '../entity-indexer.js';
import { authenticateProject, toolError, type AuthenticatedApiDependencies, type AuthenticatedProjectContext, type ToolResult } from '../host-tools/authenticated-api-tool.js';
import { retrieveGraph, type Embedder, type GraphNode, type GraphEdge, type RetrievalPlan } from '../retrieval/engine.js';
import {
  applyPersonMembership, mergeGraphAliasPointers, GRAPH_EDGE_PAGE_LIMIT, GRAPH_ENTITY_PAGE_LIMIT, GraphAPISource, GraphSourceUnavailableError,
  isActiveGraphEdge, isWithinRecordedValidity, type GraphEntity,
} from '../sources/graphapi-source.js';
import { applyPersonProjectRoles, type GraphPersonProjectRoles } from '../sources/graph-project-roles.js';

export const DEFAULT_GRAPH_RETRIEVAL_TYPES = ['decision', 'project', 'org', 'app', 'philosophy', 'glossary_term', 'document', 'person', 'brand'];
export type GraphRetrievalDependencies = AuthenticatedApiDependencies & { embed?: Embedder };
const isRecord = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
const text = (x: unknown): x is string => typeof x === 'string' && x.trim().length > 0 && x.length <= 1000;
class RetrievalError extends Error {
  constructor(readonly code: string, message: string, readonly httpStatus?: number) { super(message); }
}
function validate(args: Record<string, unknown>) {
  if (typeof args.query !== 'string' || !args.query.trim() || args.query.length > 6000) throw new RetrievalError('graph_retrieval_input_invalid', 'query must contain 1..6000 characters');
  if (args.mode !== undefined && args.mode !== 'semantic') {
    if (args.mode === 'lexical') {
      throw new RetrievalError(
        'graph_retrieval_lexical_disabled',
        'Lexical search mode is disabled; call search without mode for semantic Graph retrieval, or use resolve_entity/get_entity for a known identifier',
      );
    }
    throw new RetrievalError('graph_retrieval_input_invalid', 'mode must be semantic');
  }
  if (args.project !== undefined && !text(args.project)) throw new RetrievalError('graph_retrieval_input_invalid', 'invalid project');
  if (args.top_k !== undefined && (!Number.isInteger(args.top_k) || Number(args.top_k) < 1 || Number(args.top_k) > 100)) throw new RetrievalError('graph_retrieval_input_invalid', 'top_k must be 1..100');
  const types = args.types ?? DEFAULT_GRAPH_RETRIEVAL_TYPES;
  if (!Array.isArray(types) || types.length < 1 || types.length > 10 || !types.every(text) || new Set(types).size !== types.length) throw new RetrievalError('graph_retrieval_input_invalid', 'types must contain 1..10 distinct type names');
  if (args.inspect_relations !== undefined && typeof args.inspect_relations !== 'boolean') throw new RetrievalError('graph_retrieval_input_invalid', 'inspect_relations must be boolean');
  const plan = args.plan;
  if (plan !== undefined) {
    if (!isRecord(plan) || !Array.isArray(plan.seed_ids) || plan.seed_ids.length < 1 || plan.seed_ids.length > 10 || !plan.seed_ids.every(text)
      || !Array.isArray(plan.steps) || plan.steps.length < 1 || plan.steps.length > 3
      || !plan.steps.every(s => isRecord(s) && text(s.relation) && ['incoming', 'outgoing'].includes(String(s.direction)) && (s.target_type === undefined || text(s.target_type)))) {
      throw new RetrievalError('graph_retrieval_input_invalid', 'invalid bounded relation plan');
    }
  }
  // The Graph store filters on storage type names (`raci` is stored as
  // `raci_assignment`), so translate public names before forwarding. The
  // relation plan's target_type is compared with stored node types the same way.
  const storageTypes = [...new Set((types as string[]).map(getStorageType))];
  const storagePlan = plan === undefined ? undefined : {
    ...(plan as unknown as RetrievalPlan),
    steps: (plan as unknown as RetrievalPlan).steps.map(step => (
      step.target_type === undefined ? step : { ...step, target_type: getStorageType(step.target_type) })),
  };
  return { query: args.query, types: types as string[], storageTypes, plan: storagePlan };
}
function node(row: unknown): GraphNode {
  if (!isRecord(row) || !text(row.id ?? row.entity_id) || !text(row.entity_type) || !isRecord(row.payload)) throw new RetrievalError('graph_retrieval_response_invalid', 'Malformed Graph entity');
  return { ...row, id: String(row.id ?? row.entity_id), entity_type: row.entity_type, payload: row.payload,
    ...(row.project_code === null ? {project_code: undefined} : {}) } as GraphNode;
}
function edge(row: unknown): GraphEdge {
  if (!isRecord(row) || !text(row.from_id) || !text(row.to_id) || !text(row.rel_type)) throw new RetrievalError('graph_retrieval_response_invalid', 'Malformed Graph edge');
  return row as unknown as GraphEdge;
}
async function requestGraphRows(deps: GraphRetrievalDependencies, ctx: AuthenticatedProjectContext, kind: string, params: URLSearchParams, deadline?: AbortSignal): Promise<Response> {
  const requestTimeout = AbortSignal.timeout(20000);
  try {
    return await (deps.fetch ?? fetch)(`${deps.apiUrl.replace(/\/+$/, '')}/api/info/graph/${kind}?${params}`, {
      headers: { Authorization: `Bearer ${ctx.token}`, 'x-brainbase-projects': ctx.scope.join(','), accept: 'application/json' },
      signal: deadline ? AbortSignal.any([requestTimeout, deadline]) : requestTimeout,
    });
  } catch { throw new RetrievalError('brainbase_api_unavailable', 'Graph request failed or timed out'); }
}
async function rows(deps: GraphRetrievalDependencies, ctx: AuthenticatedProjectContext, kind: string, params: Record<string, string>, deadline?: AbortSignal): Promise<unknown[]> {
  const response = await requestGraphRows(deps, ctx, kind, new URLSearchParams(params), deadline);
  if (!response.ok) throw new RetrievalError('graph_retrieval_api_error', `Graph ${kind} returned HTTP ${response.status}`, response.status);
  let data: unknown;
  try { data = await response.json(); } catch { throw new RetrievalError('graph_retrieval_response_invalid', 'Graph returned invalid JSON'); }
  if (!isRecord(data) || !Array.isArray(data.records)) throw new RetrievalError('graph_retrieval_response_invalid', 'Graph records are missing');
  return data.records;
}

type GraphSearchResponse = {
  records: Array<{ node: GraphNode; score: number }>;
  coverage: 'complete' | 'partial';
  partial_reasons: string[];
  index: { model: string; ready: number; pending: number };
};

function finiteScore(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < -1 || value > 1) {
    throw new RetrievalError('graph_retrieval_response_invalid', `${label} must be a finite number between -1 and 1`);
  }
  return value;
}

async function searchGraph(
  deps: GraphRetrievalDependencies,
  ctx: AuthenticatedProjectContext,
  body: Record<string, unknown>,
): Promise<GraphSearchResponse> {
  let response: Response;
  try {
    response = await (deps.fetch ?? fetch)(`${deps.apiUrl.replace(/\/+$/, '')}/api/info/graph/search`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${ctx.token}`,
        'x-brainbase-projects': ctx.scope.join(','),
        accept: 'application/json',
        'content-type': 'application/json',
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(20000),
    });
  } catch {
    throw new RetrievalError('brainbase_api_unavailable', 'Graph vector search failed or timed out');
  }
  if (!response.ok) throw new RetrievalError('graph_retrieval_api_error', `Graph search returned HTTP ${response.status}`, response.status);

  let data: unknown;
  try { data = await response.json(); } catch { throw new RetrievalError('graph_retrieval_response_invalid', 'Graph search returned invalid JSON'); }
  if (!isRecord(data) || !Array.isArray(data.records)
    || (data.coverage !== 'complete' && data.coverage !== 'partial')
    || !Array.isArray(data.partial_reasons) || !data.partial_reasons.every(reason => typeof reason === 'string')
    || !isRecord(data.index)
    || typeof data.index.model !== 'string'
    || !Number.isInteger(data.index.ready) || Number(data.index.ready) < 0
    || !Number.isInteger(data.index.pending) || Number(data.index.pending) < 0) {
    throw new RetrievalError('graph_retrieval_response_invalid', 'Graph search response is malformed');
  }
  const records = data.records.map((raw, index) => {
    if (!isRecord(raw)) throw new RetrievalError('graph_retrieval_response_invalid', `Graph search record ${index} is malformed`);
    const graphNode = node(raw);
    return { node: graphNode, score: finiteScore(raw.score, `Graph search score ${index}`) };
  });
  return {
    records,
    coverage: data.coverage,
    partial_reasons: data.partial_reasons,
    index: {
      model: data.index.model,
      ready: Number(data.index.ready),
      pending: Number(data.index.pending),
    },
  };
}
const active = (record: GraphNode | GraphEdge) => ![record.lifecycle_status, record.lifecycle_state, record.semantic_state,
  record.payload?.lifecycle_status, record.payload?.lifecycle_state, record.payload?.semantic_state, record.payload?.status]
  .some(v => typeof v === 'string' && ['retired', 'merged', 'inactive', 'superseded'].includes(v.trim().toLowerCase()));

export async function handleGraphRetrievalToolCall(name: string, args: Record<string, unknown>, deps: GraphRetrievalDependencies): Promise<ToolResult | null> {
  if (name !== 'search') return null;
  let scope: string[] = [];
  try {
    const input = validate(args);
    const auth = await authenticateProject({project_code: args.project}, deps, { principalOverridesHost: true });
    if ('status' in auth) return auth;
    scope = auth.scope;
    if (!scope.length) return toolError('error', 'brainbase_project_not_accessible', 'No authorized project scope', scope);
    const project: Record<string, string> = typeof args.project === 'string' ? {project: args.project} : {};
    let requestCount = 0;
    const deadline = Date.now() + 45000;
    const readRows = (kind: string, params: Record<string, string>) => {
      if (++requestCount > 40 || Date.now() > deadline) throw new RetrievalError('graph_retrieval_budget_exceeded', 'Graph request budget exceeded; narrow the plan');
      return rows(deps, auth, kind, params);
    };
    const nodes = new Map<string, GraphNode>();
    const edges = new Map<string, GraphEdge>();
    const reasons = new Set<string>();
    const precomputedScores = new Map<string, number | null>();
    let remoteSearch: GraphSearchResponse | null = null;
    const addNodes = (records: unknown[]) => {
      for (const raw of records.slice(0, 500)) {
        const n = node(raw);
        if (n.project_code && !scope.includes(n.project_code)) { reasons.add('inaccessible_node'); continue; }
        nodes.set(n.id, n);
      }
      if (records.length >= 500) reasons.add('entity_limit');
    };
    const hydrate = async (ids: string[]) => {
      if (!ids.length) return;
      addNodes(await readRows('entities', {...project, ids: ids.join(','), limit: '500'}));
      if (ids.some(id => !nodes.has(id))) reasons.add('missing_or_inaccessible_endpoint');
    };
    const requestedTypes = new Set(input.storageTypes);
    const addSearchRecords = (response: GraphSearchResponse) => {
      for (const record of response.records) {
        const n = record.node;
        // The request asked for these types only. A row of another type means
        // the upstream did not apply the filter, so its result is not trusted.
        if (!requestedTypes.has(n.entity_type)) {
          throw new RetrievalError('graph_retrieval_response_invalid', 'Graph search returned a record outside the requested types');
        }
        if (n.project_code && !scope.includes(n.project_code)) {
          reasons.add('inaccessible_node');
          continue;
        }
        nodes.set(n.id, n);
        precomputedScores.set(n.id, record.score);
      }
      for (const reason of response.partial_reasons) reasons.add(reason);
      if (response.index.pending) reasons.add('index_pending');
      if (response.index.ready > response.records.length) reasons.add('result_limit');
      if (response.coverage === 'partial' && response.partial_reasons.length === 0) reasons.add('vector_search_partial');
    };
    if (!input.plan) {
      remoteSearch = await searchGraph(deps, auth, {
        query: input.query,
        types: input.storageTypes,
        ...(typeof args.project === 'string' ? {project: args.project} : {}),
        ...(args.top_k !== undefined ? {top_k: args.top_k} : {}),
      });
      addSearchRecords(remoteSearch);
    } else {
      await hydrate(input.plan.seed_ids);
      let frontier = input.plan.seed_ids.filter(id => nodes.has(id) && active(nodes.get(id)!));
      for (const step of input.plan.steps) {
        const next = new Set<string>();
        for (const id of frontier) {
          const records = await readRows('edges', {...project, type: step.relation, [step.direction === 'incoming' ? 'to' : 'from']: id});
          if (records.length >= 200) reasons.add('edge_limit');
          for (const raw of records.slice(0, 200)) {
            const e = edge(raw);
            if (!active(e) || e.rel_type !== step.relation || (step.direction === 'incoming' ? e.to_id : e.from_id) !== id) continue;
            if (edges.size >= 600) { reasons.add('traversal_limit'); break; }
            edges.set(e.id ?? `${e.from_id}:${e.rel_type}:${e.to_id}`, e);
            next.add(step.direction === 'incoming' ? e.from_id : e.to_id);
          }
          if (next.size >= 100) { reasons.add('frontier_limit'); break; }
        }
        const ids = [...next].slice(0, 100);
        await hydrate(ids.filter(id => !nodes.has(id)));
        frontier = ids.filter(id => nodes.has(id) && active(nodes.get(id)!) && (!step.target_type || nodes.get(id)!.entity_type === step.target_type));
      }

      // The relation plan determines the eligible final frontier. Ask the
      // Graph API to rank only those IDs so no local corpus embedding or
      // ranking fallback can reintroduce unrelated nodes.
      const preview = await retrieveGraph({
        query: input.query,
        nodes: [...nodes.values()],
        edges: [...edges.values()],
        plan: input.plan,
        top_k: 100,
        coverage: reasons.size ? 'partial' : 'complete',
      });
      const eligibleIds = preview.candidates.map(candidate => candidate.id);
      if (eligibleIds.length > 0) {
        remoteSearch = await searchGraph(deps, auth, {
          query: input.query,
          ids: eligibleIds,
          types: input.storageTypes,
          top_k: eligibleIds.length,
          ...(typeof args.project === 'string' ? {project: args.project} : {}),
        });
        addSearchRecords(remoteSearch);
      }
    }
    const data = await retrieveGraph({query: input.query, nodes: [...nodes.values()], edges: [...edges.values()], plan: input.plan,
      ...(remoteSearch ? {precomputedScores} : {}), embed: deps.embed, top_k: args.top_k as number | undefined,
      coverage: reasons.size ? 'partial' : 'complete'});
    if (remoteSearch && data.candidates.some(candidate => candidate.score === null)) reasons.add('score_missing');
    if (data.coverage === 'partial' && reasons.size === 0) reasons.add('result_limit');
    const relationCatalog: {seed_id: string; direction: string; relation: string; observed_count: number}[] = [];
    let catalogPartial = false;
    // A small observed catalog lets the model select real relation names for its next call.
    // Discovery is optional and does not claim that these first three seeds cover the Graph.
    if (!input.plan && args.inspect_relations !== false) {
      for (const candidate of data.candidates.slice(0, 3)) {
        for (const direction of ['incoming', 'outgoing'] as const) {
          const records = await readRows('edges', {...project, [direction === 'incoming' ? 'to' : 'from']: candidate.id});
          if (records.length >= 200) catalogPartial = true;
          const counts = new Map<string, number>();
          for (const raw of records.slice(0, 200)) { const e = edge(raw); if (active(e)) counts.set(e.rel_type, (counts.get(e.rel_type) ?? 0) + 1); }
          for (const [relation, observed_count] of counts) relationCatalog.push({seed_id: candidate.id, direction, relation, observed_count});
        }
      }
    }
    return {status: 'ok', scope: {project_codes: scope}, data: {...data,
      searched_scope: {project_codes: args.project ? [args.project] : scope, types: input.plan ? 'plan_endpoints' : input.types},
      absence_confirmed: false, partial_reasons: [...reasons], relation_catalog: relationCatalog,
      ...(remoteSearch ? {index: remoteSearch.index} : {}),
      relation_catalog_scope: {seed_ids: input.plan ? [] : data.candidates.slice(0, 3).map(c => c.id), truncated: catalogPartial, inspected: !input.plan && args.inspect_relations !== false},
    }};
  } catch (error) {
    if (error instanceof RetrievalError) return toolError(error.httpStatus && error.httpStatus >= 500 || error.code === 'brainbase_api_unavailable' ? 'unavailable' : 'error', error.code, error.message, scope, error.httpStatus);
    return toolError('unavailable', 'graph_retrieval_engine_unavailable', error instanceof Error ? error.message : 'Graph retrieval failed', scope);
  }
}

/** Read a known identity without depending on the lazily populated entity index. */
export async function retrieveGraphEntity(args: Record<string, unknown>, deps: GraphRetrievalDependencies): Promise<ToolResult> {
  return retrieveExactGraphEntity(args, deps, false);
}

/** Read a known identity and resolve a person's affiliation within the exact read's scope. */
export async function retrieveGraphEntityWithMembership(args: Record<string, unknown>, deps: GraphRetrievalDependencies): Promise<ToolResult> {
  return retrieveExactGraphEntity(args, deps, true);
}

/** Format the fields shared by Graph MCP profile formatters. */
export function formatGraphProfileLines(entity: Record<string, unknown>): string[] {
  const lines: string[] = [];
  if (entity.role) lines.push(`- **Role**: ${entity.role}`);
  if (entity.org) lines.push(`- **Organization**: ${entity.org}`);
  if (entity.type === 'person' && text(entity.title)) lines.push(`- **Title**: ${entity.title.trim()}`);
  if (entity.type === 'person' && Array.isArray(entity.membership_roles)) {
    for (const membership of entity.membership_roles) {
      if (isRecord(membership) && typeof membership.org_name === 'string' && text(membership.role)) {
        lines.push(`- **Membership Role (${membership.org_name})**: ${membership.role}`);
      }
    }
  }
  return lines;
}

async function retrieveExactGraphEntity(args: Record<string, unknown>, deps: GraphRetrievalDependencies, includeMembership: boolean): Promise<ToolResult> {
  let scope: string[] = [];
  try {
    if (!text(args.id) || args.id.includes(',') || !text(args.type) || args.type.includes(',')
      || (args.project !== undefined && !text(args.project))) {
      throw new RetrievalError('graph_retrieval_input_invalid', 'A single entity id and type are required');
    }
    const auth = await authenticateProject({ project_code: args.project }, deps, { principalOverridesHost: true });
    if ('status' in auth) return auth;
    scope = auth.scope;
    if (!scope.length) return toolError('error', 'brainbase_project_not_accessible', 'No authorized project scope', scope);
    const storageType = getStorageType(args.type);
    const records = await rows(deps, auth, 'entities', {
      ids: args.id, type: storageType, limit: '2',
      ...(typeof args.project === 'string' ? { project: args.project } : {}),
    });
    const entities = records.map(node);
    if (entities.some(entity => entity.id !== args.id || entity.entity_type !== storageType) || entities.length > 1) {
      throw new RetrievalError('graph_retrieval_response_invalid', 'Graph exact identity response did not match the requested id and type');
    }
    if (entities.some(entity => entity.project_code && (!scope.includes(entity.project_code)
      || (args.project && entity.project_code !== args.project)))) {
      throw new RetrievalError('brainbase_project_not_accessible', 'Graph entity is outside the authorized project scope');
    }
    const entity = entities[0];
    if (includeMembership && entity?.entity_type === 'person') {
      const person = { ...entity, entity_id: entity.id };
      const project: Record<string, string> = typeof args.project === 'string' ? { project: args.project } : {};
      const deadline = AbortSignal.timeout(45000);
      const orgs = isActiveLifecycle(person)
        ? (await rows(deps, auth, 'entities', { ...project, type: 'org', limit: '500' }, deadline)).map(node)
        : [];
      const visibleOrgs = orgs.filter(org => org.entity_type === 'org' && isActiveLifecycle(org)
        && (!org.project_code || scope.includes(org.project_code))
        && (!args.project || org.project_code === args.project))
        .map(org => ({ ...org, entity_id: org.id }));
      // A full org page cannot prove complete affiliation. Keep the exact person
      // read and let the existing projection fall back to the recorded org.
      const edges = orgs.length >= 500 ? null : visibleOrgs.length === 0 ? [] : await GraphAPISource.fetchMembershipEdges(
        [person.entity_id],
        visibleOrgs.map(org => org.entity_id),
        params => {
          if (project.project) params.set('project', project.project);
          return requestGraphRows(deps, auth, 'edges', params, deadline);
        },
      );
      const [projected] = applyPersonMembership([person, ...visibleOrgs], edges);
      return { status: 'ok', scope: { project_codes: scope }, data: {
        entity: { ...entity, membership: projected.membership }, absence_confirmed: false,
      } };
    }
    return { status: 'ok', scope: { project_codes: scope }, data: { entity: entity ?? null, absence_confirmed: false } };
  } catch (error) {
    if (error instanceof RetrievalError) return toolError(error.httpStatus && error.httpStatus >= 500 || error.code === 'brainbase_api_unavailable' ? 'unavailable' : 'error', error.code, error.message, scope, error.httpStatus);
    if (error instanceof GraphSourceUnavailableError) {
      return toolError(error.status && error.status < 500 ? 'error' : 'unavailable', error.code, error.message, scope, error.status);
    }
    return toolError('unavailable', 'graph_retrieval_engine_unavailable', error instanceof Error ? error.message : 'Graph entity retrieval failed', scope);
  }
}

/** One current `related_to` edge between this organization and another readable one. */
export interface GraphRelatedOrg {
  org_id: string;
  org_name: string;
  relation: 'related_to';
  /** `incoming` when the other organization records the edge to this one. */
  direction: 'incoming' | 'outgoing';
  /** The role as recorded on the edge; it describes the edge's `from` side. */
  role?: string;
  edge_id?: string;
  source?: string;
}

/** `none` only after a complete read found nothing; a refused or cut-off read is `unavailable`. */
export interface GraphRelatedOrgs {
  status: 'resolved' | 'none' | 'unavailable';
  orgs: GraphRelatedOrg[];
}

const LOOKUP_RELATION_FIELDS: Record<string, readonly string[]> = {
  person: ['project_memberships', 'project_membership_status', 'raci_roles'],
  org: ['related_orgs'],
};
const LOOKUP_ID_BATCH_SIZE = 50;

/** Rows of an optional read, or null when the caller may not read them (403/404). */
async function readableRows(read: Promise<unknown[]>): Promise<unknown[] | null> {
  try { return await read; } catch (error) {
    if (error instanceof RetrievalError && (error.httpStatus === 403 || error.httpStatus === 404)) return null;
    throw error;
  }
}

/**
 * The project memberships and RACI roles `get_entity` reports for a person,
 * read in the exact read's scope. Memberships and the current-role rule are
 * the snapshot index's own (`applyPersonProjectRoles`).
 */
async function readPersonProjectRoles(person: GraphNode, deps: GraphRetrievalDependencies, auth: AuthenticatedProjectContext,
  project: Record<string, string>, deadline: AbortSignal): Promise<{ roles: GraphPersonProjectRoles; partial: boolean }> {
  const now = Date.now();
  const visible = (row: GraphNode) => (!row.project_code || auth.scope.includes(row.project_code))
    && (!project.project || row.project_code === project.project);
  const [projectRows, raciRows, assignedRows] = await Promise.all([
    readableRows(rows(deps, auth, 'entities', { ...project, type: 'project', limit: String(GRAPH_ENTITY_PAGE_LIMIT) }, deadline)),
    readableRows(rows(deps, auth, 'entities', { ...project, type: getStorageType('raci'), limit: String(GRAPH_ENTITY_PAGE_LIMIT) }, deadline)),
    readableRows(rows(deps, auth, 'edges', { ...project, type: 'assigned_to', to: person.id }, deadline)),
  ]);
  const projectsComplete = projectRows !== null && projectRows.length < GRAPH_ENTITY_PAGE_LIMIT;
  const projects = (projectRows ?? []).map(node)
    .filter(row => row.entity_type === 'project' && visible(row) && isActiveLifecycle(row) && isWithinRecordedValidity(row.payload, now))
    .map(row => ({ ...row, entity_id: row.id }) as unknown as GraphEntity & { project_id?: string });

  // A RACI row names its person in the payload, by an `assigned_to` edge, or both.
  const assignedIds = new Set((assignedRows ?? []).map(edge)
    .filter(row => row.rel_type === 'assigned_to' && row.to_id === person.id && isActiveGraphEdge(row, now))
    .map(row => row.from_id));
  const raciById = new Map((raciRows ?? []).map(node).map(row => [row.id, row]));
  const unread = [...assignedIds].filter(id => !raciById.has(id));
  for (let index = 0; index < unread.length; index += LOOKUP_ID_BATCH_SIZE) {
    const ids = unread.slice(index, index + LOOKUP_ID_BATCH_SIZE);
    const found = await readableRows(rows(deps, auth, 'entities', { ...project, ids: ids.join(','), type: getStorageType('raci'), limit: String(ids.length) }, deadline));
    for (const row of (found ?? []).map(node)) if (ids.includes(row.id)) raciById.set(row.id, row);
  }
  const raci = [...raciById.values()].flatMap(row => {
    if (getPublicType(row.entity_type) !== 'raci' || !visible(row)) return [];
    const personId = text(row.payload.person_id) ? row.payload.person_id : assignedIds.has(row.id) ? person.id : undefined;
    if (personId !== person.id) return [];
    // A host may store the project's scope id on the row rather than its Graph entity id.
    const recorded = (row as unknown as Record<string, unknown>).project_id;
    const matches = projects.filter(item => item.entity_id === recorded);
    const owners = matches.length > 0 ? matches
      : projects.filter(item => text(recorded) && item.project_id === recorded);
    const byCode = owners.length > 0 ? owners
      : projects.filter(item => text(row.project_code) && item.project_code === row.project_code);
    return [{
      ...row, entity_id: row.id, entity_type: 'raci', payload: { ...row.payload, person_id: person.id },
      ...(byCode.length === 1 ? { project_id: byCode[0].entity_id } : {}),
    } as unknown as GraphEntity];
  });

  const edges = !projectsComplete ? null : projects.length === 0 ? [] : await GraphAPISource.fetchMembershipEdges(
    [person.id], projects.map(row => row.entity_id), params => {
      if (project.project) params.set('project', project.project);
      return requestGraphRows(deps, auth, 'edges', params, deadline);
    });
  const [projected] = applyPersonProjectRoles([{ ...person, entity_id: person.id } as unknown as GraphEntity, ...projects, ...raci], edges, now);
  const roles = projected.projectRoles!;
  const raciComplete = projectsComplete && raciRows !== null && raciRows.length < GRAPH_ENTITY_PAGE_LIMIT
    && assignedRows !== null && assignedRows.length < GRAPH_EDGE_PAGE_LIMIT;
  return {
    roles: { ...roles, raci_status: roles.raci_roles.length > 0 ? 'resolved' : raciComplete ? 'none' : 'unavailable' },
    partial: roles.status === 'unavailable' || !raciComplete,
  };
}

/** Organizations linked to this one by a current `related_to` edge, whichever side records it. */
async function readRelatedOrgs(org: GraphNode, deps: GraphRetrievalDependencies, auth: AuthenticatedProjectContext,
  project: Record<string, string>, deadline: AbortSignal): Promise<{ related: GraphRelatedOrgs; partial: boolean }> {
  const now = Date.now();
  if (!isActiveLifecycle(org) || !isWithinRecordedValidity(org.payload, now)) {
    return { related: { status: 'none', orgs: [] }, partial: false };
  }
  const reads = await Promise.all((['from', 'to'] as const).map(side => readableRows(
    rows(deps, auth, 'edges', { ...project, type: 'related_to', [side]: org.id }, deadline))));
  let complete = reads.every(read => read !== null && read.length < GRAPH_EDGE_PAGE_LIMIT);
  const links = reads.flatMap((read, index) => (read ?? []).map(edge).flatMap(row => {
    const [self, other] = index === 0 ? [row.from_id, row.to_id] : [row.to_id, row.from_id];
    return row.rel_type === 'related_to' && self === org.id && other !== org.id && isActiveGraphEdge(row, now)
      ? [{ row, other, direction: index === 0 ? 'outgoing' as const : 'incoming' as const }] : [];
  }));
  const others = [...new Set(links.map(link => link.other))];
  const names = new Map<string, string>();
  for (let index = 0; index < others.length; index += LOOKUP_ID_BATCH_SIZE) {
    const ids = others.slice(index, index + LOOKUP_ID_BATCH_SIZE);
    const found = await readableRows(rows(deps, auth, 'entities', { ...project, ids: ids.join(','), type: 'org', limit: String(ids.length) }, deadline));
    if (found === null) { complete = false; continue; }
    for (const row of found.map(node)) {
      if (!ids.includes(row.id) || row.entity_type !== 'org' || (row.project_code && !auth.scope.includes(row.project_code))
        || (project.project && row.project_code !== project.project)
        || !isActiveLifecycle(row) || !isWithinRecordedValidity(row.payload, now)) continue;
      names.set(row.id, text(row.payload.name) ? row.payload.name.trim() : row.id);
    }
  }
  const orgs = links.filter(link => names.has(link.other)).map(({ row, other, direction }): GraphRelatedOrg => {
    const role = [row.payload?.role, row.payload?.relation_role].find(text);
    return {
      org_id: other, org_name: names.get(other)!, relation: 'related_to', direction,
      ...(role ? { role: role.trim() } : {}),
      ...(row.id ? { edge_id: row.id } : {}),
      ...(text(row.payload?.source) ? { source: row.payload.source.trim() } : {}),
    };
  }).sort((left, right) => left.org_name.localeCompare(right.org_name, 'ja') || left.org_id.localeCompare(right.org_id, 'en')
    || left.direction.localeCompare(right.direction, 'en') || (left.edge_id ?? '').localeCompare(right.edge_id ?? '', 'en'));
  return { related: { status: orgs.length > 0 ? 'resolved' : complete ? 'none' : 'unavailable', orgs }, partial: !complete };
}

/**
 * Aliases recorded as separate `org_alias` / `person_alias` entities, merged
 * as the snapshot index merges them. An incomplete read cannot prove "none".
 */
async function readAliases(entity: GraphNode, publicType: string, deps: GraphRetrievalDependencies, auth: AuthenticatedProjectContext,
  project: Record<string, string>, deadline: AbortSignal): Promise<{ entity: GraphNode; complete: boolean }> {
  const aliasType = `${publicType}_alias`;
  const found = await readableRows(rows(deps, auth, 'entities', { ...project, type: aliasType, limit: String(GRAPH_ENTITY_PAGE_LIMIT) }, deadline));
  const aliases = (found ?? []).map(node)
    .filter(row => row.entity_type === aliasType && (!row.project_code || auth.scope.includes(row.project_code))
      && (!project.project || row.project_code === project.project))
    .map(row => ({ ...row, entity_id: row.id }) as unknown as GraphEntity);
  const [merged] = mergeGraphAliasPointers([{ ...entity, entity_id: entity.id } as unknown as GraphEntity], aliases);
  return { entity: { ...entity, payload: merged.payload }, complete: found !== null && found.length < GRAPH_ENTITY_PAGE_LIMIT };
}

function lookupReadFailure(error: unknown, scope: string[]): ToolResult {
  const message = error instanceof Error ? error.message : 'Graph relation retrieval failed';
  const code = error instanceof RetrievalError || error instanceof GraphSourceUnavailableError ? error.code : 'graph_retrieval_engine_unavailable';
  const httpStatus = error instanceof RetrievalError ? error.httpStatus : error instanceof GraphSourceUnavailableError ? error.status : undefined;
  return toolError(httpStatus !== undefined && httpStatus < 500 ? 'error' : 'unavailable', code, message, scope, httpStatus);
}

/**
 * Exact read for `brainbase_knowledge_lookup`: the same identity read, plus the
 * relation-derived fields its contract accepts for the type (a person's project
 * memberships and RACI roles, an organization's related organizations).
 *
 * A failed relation read fails the lookup only when `required_fields` asks for
 * one of those fields, so the host can retry it. Otherwise the identity is
 * returned and those fields stay missing.
 */
export async function retrieveGraphEntityForLookup(args: Record<string, unknown>, deps: GraphRetrievalDependencies): Promise<ToolResult> {
  const publicType = text(args.type) ? getPublicType(args.type) : '';
  const base = publicType === 'person'
    ? await retrieveGraphEntityWithMembership(args, deps)
    : await retrieveGraphEntity(args, deps);
  const fields = LOOKUP_RELATION_FIELDS[publicType];
  const found = base.status === 'ok' && isRecord(base.data) ? base.data.entity as GraphNode | null : null;
  if (!fields || !found) return base;
  const auth = await authenticateProject({ project_code: args.project }, deps, { principalOverridesHost: true });
  if ('status' in auth) return auth;
  const project: Record<string, string> = typeof args.project === 'string' ? { project: args.project } : {};
  const deadline = AbortSignal.timeout(45000);
  const requires = (names: readonly string[]) => Array.isArray(args.required_fields)
    && args.required_fields.some(field => typeof field === 'string' && names.includes(field.split('.')[0]));
  let entity: GraphNode & { aliasesComplete?: boolean } = found;
  if (requires(['aliases'])) {
    try {
      const aliases = await readAliases(found, publicType, deps, auth, project, deadline);
      entity = { ...aliases.entity, aliasesComplete: aliases.complete };
    } catch (error) { return lookupReadFailure(error, auth.scope); }
  }
  const aliasesPartial = entity.aliasesComplete === false;
  try {
    const { partial, ...extra } = publicType === 'person'
      ? await readPersonProjectRoles(entity, deps, auth, project, deadline)
        .then(({ roles, partial }) => ({ projectRoles: roles, partial }))
      : await readRelatedOrgs(entity, deps, auth, project, deadline)
        .then(({ related, partial }) => ({ relatedOrgs: related, partial }));
    return { ...base, data: { ...base.data as Record<string, unknown>, entity: { ...entity, ...extra }, ...(partial || aliasesPartial ? { coverage: 'partial' } : {}) } };
  } catch (error) {
    if (requires(fields)) return lookupReadFailure(error, auth.scope);
    return { ...base, data: { ...base.data as Record<string, unknown>, entity, coverage: 'partial' } };
  }
}
