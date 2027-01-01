import {
  GRAPH_SOURCE_KIND_LABELS,
  isEdgeView,
  isEntityView,
  isRecord,
  provenanceSummary,
  textOrNull,
} from '../graph-view-shared.js';

/** Plain labels of the company kinds the host derives, and of where each came from. */
export const COMPANY_KIND_LABELS = Object.freeze({ customer: '顧客', partner: '協業先', prospect: '提案中' });
export const COMPANY_KIND_SOURCE_LABELS = Object.freeze({
  orgType: '会社の属性',
  lifecycle_stage: '会社の段階',
  related_to: 'プロジェクトとの関係の役割',
  deals: '提案中の案件の記録',
});
/** Plain labels of the recorded related_to roles; another role shows as recorded. */
const RELATED_ROLE_LABELS = Object.freeze({ customer: '顧客', partner: '協業先' });

const INVALID = Object.freeze({ state: 'invalid', reason: '応答の形式が不正です' });

/** Plain labels of how a person is tied to a project in the optional `projectRoles` answer. */
export const PROJECT_ROLE_KIND_LABELS = Object.freeze({
  raci_assignment: 'RACI',
  project_membership: 'プロジェクト所属',
  participation: '参加',
});
const PROJECT_ROLES_STATUSES = Object.freeze(['complete', 'partial', 'unknown']);
/** The five states of the optional `viewerRelation` answer; a person-to-person edge is never one of them. */
export const VIEWER_RELATION_STATES = Object.freeze(['self', 'shared_projects', 'no_shared_projects', 'viewer_unlinked', 'unavailable']);
export const PERSON_PROJECTS_TITLE = '関わるプロジェクト・役割（RACI）';
export const VIEWER_RELATION_TITLE = 'あなたとの関係';
export const PERSON_COMPANIES_TITLE = '所属（会社）';
export const VIEWER_RELATION_MESSAGES = Object.freeze({
  no_shared_projects: '閲覧できる共通のプロジェクトはありません。人と人の直接関係は対象外です。',
  viewer_unlinked: '本人の人物記録と紐付いていないため確認できません。',
  unavailable: '一部を読み取れなかったため確認できません。',
  invalid: 'あなたとの関係の応答の形式が不正なため、確認できません。',
});
export const PROJECT_ROLES_MESSAGES = Object.freeze({
  empty: 'あなたが見られる範囲に、関わるプロジェクトの記録はありません。',
  partial: '一部を読み取れませんでした。ここに出ているのは読み取れた分だけです。',
  unknown: '一部を読み取れませんでした。関わるプロジェクト・役割が無いとは言えません。',
  invalid: '関わるプロジェクト・役割の応答の形式が不正なため、表示できません。',
});

const isOptionalText = (value) => value === undefined || value === null || typeof value === 'string';
/** A kind is a string the part knows; an array or object that would coerce to a known key is not one. */
const isProjectRoleKind = (value) => typeof value === 'string' && Object.hasOwn(PROJECT_ROLE_KIND_LABELS, value);
const SOURCE_STATUSES = Object.freeze(['present', 'missing']);

/**
 * A project role's source: absent, or a record whose `sourceKind` is one of
 * the known source kinds and whose `sourceStatus`, when sent, is present or
 * missing.  Anything else makes the projects block say the answer is malformed.
 */
function isProjectSource(provenance) {
  if (provenance === undefined || provenance === null) return true;
  if (!isRecord(provenance)) return false;
  const kind = provenance.sourceKind;
  if (!(kind === undefined || kind === null || (typeof kind === 'string' && Object.hasOwn(GRAPH_SOURCE_KIND_LABELS, kind)))) return false;
  if (!(provenance.sourceStatus === undefined || SOURCE_STATUSES.includes(provenance.sourceStatus))) return false;
  return provenance.reference === undefined || isRecord(provenance.reference);
}
const isOptionalBoolean = (value) => value === undefined || typeof value === 'boolean';

function isProjectRole(item) {
  return isRecord(item) && typeof item.projectId === 'string' && item.projectId.trim() !== ''
    && isProjectRoleKind(item.kind)
    && ['projectCode', 'projectName', 'role', 'roleCode', 'authorityScope', 'validFrom', 'validTo', 'reason'].every((key) => isOptionalText(item[key]))
    && isOptionalBoolean(item.active)
    && isProjectSource(item.provenance);
}

function isRoleList(value) {
  return Array.isArray(value) && value.every((role) => typeof role === 'string'
    || (isRecord(role) && isOptionalText(role.role) && isOptionalText(role.roleCode) && (role.kind === undefined || isProjectRoleKind(role.kind))));
}

function isSharedProject(item) {
  return isRecord(item) && typeof item.projectId === 'string' && item.projectId.trim() !== ''
    && isOptionalText(item.projectCode) && isOptionalText(item.projectName)
    && isRoleList(item.viewerRoles) && isRoleList(item.targetRoles);
}

/**
 * The optional project roles of a person's page.  `absent` when an older host
 * did not send them (the page falls back to the relations), `invalid` when the
 * answer is malformed, and otherwise the items with how complete the read was.
 * A missing status is `unknown`: zero items are shown as "none" only when the
 * host says the read was complete.
 */
export function normalizeProjectRoles(payload) {
  if (!isRecord(payload) || (payload.projectRoles === undefined && payload.projectRolesStatus === undefined)) return { state: 'absent' };
  if (!Array.isArray(payload.projectRoles) || !payload.projectRoles.every(isProjectRole)) return { state: 'invalid' };
  const status = payload.projectRolesStatus === undefined ? 'unknown' : payload.projectRolesStatus;
  if (!PROJECT_ROLES_STATUSES.includes(status)) return { state: 'invalid' };
  return { state: status, items: payload.projectRoles };
}

/**
 * The optional relation between the viewer and the person on the page:
 * `absent` for an older host, `invalid` for a malformed answer, otherwise one
 * of the five states.  `shared_projects` must carry at least one project, so
 * zero shared projects never hide behind it.
 */
export function normalizeViewerRelation(payload) {
  if (!isRecord(payload) || payload.viewerRelation === undefined) return { state: 'absent' };
  const relation = payload.viewerRelation;
  if (!isRecord(relation) || !VIEWER_RELATION_STATES.includes(relation.state)) return { state: 'invalid' };
  if (relation.state === 'shared_projects') {
    if (!Array.isArray(relation.sharedProjects) || relation.sharedProjects.length === 0 || !relation.sharedProjects.every(isSharedProject)) return { state: 'invalid' };
    return { state: 'shared_projects', sharedProjects: relation.sharedProjects };
  }
  return { state: relation.state };
}

/** A role in plain text (`role`, else `roleCode`), or null when neither is recorded. */
export function projectRoleText(item) {
  if (typeof item === 'string') return textOrNull(item);
  return textOrNull(item?.role) ?? textOrNull(item?.roleCode);
}

/** A list of roles as one line; no recorded role reads 役割未登録 instead of nothing. */
export function roleListText(roles) {
  const all = (roles ?? []).map(projectRoleText);
  const texts = [...new Set(all.filter(Boolean))];
  // A role without a recorded name is said as such even next to recorded ones, so a mix never reads as complete.
  if (all.some((text) => !text)) texts.push('役割未登録');
  return texts.length > 0 ? texts.join('・') : '役割未登録';
}

/** A project's shown name: its name, else its code, else its id. */
export function projectTitle(item) {
  const name = textOrNull(item.projectName);
  const code = textOrNull(item.projectCode);
  if (name && code && name !== code) return `${name}（${code}）`;
  return name ?? code ?? item.projectId;
}

/**
 * A person's outgoing `member_of` relations split by what they point at: a
 * company (`org`), a project, or a counterpart whose type the host did not
 * resolve.  Only company memberships can be ended from a person's page.
 */
export function splitPersonMemberships(outgoing) {
  const memberships = (outgoing ?? []).filter((edge) => edge.relation === 'member_of');
  const type = (edge) => edge.counterpart?.type;
  return {
    companies: memberships.filter((edge) => type(edge) === 'org'),
    // Not confirmed as a company: an unresolved type, or any type other than a company or a project.
    unresolved: memberships.filter((edge) => type(edge) !== 'org' && type(edge) !== 'project'),
    projects: memberships.filter((edge) => type(edge) === 'project'),
  };
}

function isIdList(value) {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

const isTextOrNull = (value) => value === null || typeof value === 'string';

function isCompanySummary(company) {
  return isEntityView(company) && isIdList(company.memberIds) && isIdList(company.projectIds)
    && Array.isArray(company.relatedProjects) && company.relatedProjects.every((item) => isRecord(item) && typeof item.projectId === 'string' && isTextOrNull(item.role))
    && isTextOrNull(company.orgType) && isTextOrNull(company.lifecycleStage)
    && Array.isArray(company.deals) && company.deals.every((deal) => isRecord(deal) && isTextOrNull(deal.name) && isTextOrNull(deal.stage))
    && Array.isArray(company.kinds) && company.kinds.every((item) => isRecord(item) && typeof item.kind === 'string' && isIdList(item.sources));
}

/** The company's kinds in plain Japanese (e.g. 顧客・協業先), or '' when none is recorded. */
export function companyKindLabel(company) {
  return (company?.kinds ?? []).map((item) => ownKey(COMPANY_KIND_LABELS, item.kind) ?? item.kind).join('・');
}

/** A related_to role in plain Japanese; an unknown role shows as recorded. */
export function relatedRoleLabel(role) {
  const text = textOrNull(role);
  return text ? ownKey(RELATED_ROLE_LABELS, text.toLowerCase()) ?? text : null;
}

export function ownKey(table, key) {
  return typeof key === 'string' && Object.hasOwn(table, key) ? table[key] : undefined;
}

/** First visible character of a name for its mark, or a placeholder. */
export function nameInitial(name) {
  const text = String(name ?? '').trim();
  const latin = text.split(/\s+/u).filter(Boolean);
  if (/^[A-Za-z]/u.test(text) && latin.length > 1) return `${latin[0][0]}${latin[1][0]}`.toUpperCase();
  return ([...text][0] ?? '?').toUpperCase();
}

/** A stable tone (0-5) per id so a person or company keeps its color. */
export function markTone(id) {
  let hash = 0;
  for (const character of String(id ?? '')) hash = (hash * 31 + character.codePointAt(0)) >>> 0;
  return hash % 6;
}

/** Normalizes optional writable home-organization choices without failing older or non-array payloads. */
function normalizeCompanyHomeOptions(options) {
  if (!Array.isArray(options)) return [];
  const seen = new Set();
  return options.flatMap((option) => {
    if (!isRecord(option)) return [];
    const id = typeof option.id === 'string' ? option.id.trim() : '';
    if (!id || seen.has(id)) return [];
    seen.add(id);
    const name = typeof option.name === 'string' && option.name.trim() ? option.name.trim() : id;
    const projectCode = typeof option.projectCode === 'string' && option.projectCode.trim() ? option.projectCode.trim() : undefined;
    const normalized = { id, name };
    if (projectCode) normalized.projectCode = projectCode;
    if (typeof option.isTenantGraphOrg === 'boolean') normalized.isTenantGraphOrg = option.isTenantGraphOrg;
    return [normalized];
  });
}

/** The read is `ok` only when every person and company is well formed. */
export function normalizePeopleAndCompanies(result) {
  if (result?.state !== 'ok') return result ?? INVALID;
  const payload = result.payload;
  const own = payload.ownCompany;
  if (!isRecord(own) || !(own.id === null || typeof own.id === 'string') || typeof own.reason !== 'string' || !isIdList(own.candidateIds)) return INVALID;
  if (!Array.isArray(payload.people) || !payload.people.every((person) => isEntityView(person)
    && isIdList(person.companyIds) && Number.isInteger(person.projectCount) && Number.isInteger(person.accountableProjectCount)
    && (person.orgNote === undefined || isTextOrNull(person.orgNote))
    && (person.title === undefined || isTextOrNull(person.title)))) return INVALID;
  if (!Array.isArray(payload.companies) || !payload.companies.every(isCompanySummary)) return INVALID;
  if (payload.personProjects !== undefined && !(Array.isArray(payload.personProjects) && payload.personProjects.every((project) => isRecord(project)
    && typeof project.code === 'string' && project.code.trim() && isTextOrNull(project.name)))) return INVALID;
  if (payload.people.length === 0 && payload.companies.length === 0 && payload.absenceConfirmed !== true) return { state: 'unknown' };
  const companyHomeOptions = normalizeCompanyHomeOptions(payload.companyHomeOptions);
  return { state: 'ok', payload: { ...payload, companyHomeOptions } };
}

/**
 * Splits the active people into internal, external by company and not yet
 * known.  Without an own company every active person is not yet known.
 */
export function groupPeople(payload) {
  const ownId = payload.ownCompany?.id ?? null;
  const companies = new Map(payload.companies.map((company) => [company.id, company]));
  const active = payload.people.filter((person) => person.active);
  const groups = { ownCompanyId: ownId, internal: [], external: [], unknown: [] };
  if (!ownId) {
    groups.unknown = active;
    return groups;
  }
  const byCompany = new Map();
  for (const person of active) {
    if (person.companyIds.includes(ownId)) {
      groups.internal.push(person);
      continue;
    }
    const companyId = person.companyIds.find((id) => companies.has(id));
    if (!companyId) {
      groups.unknown.push(person);
      continue;
    }
    if (!byCompany.has(companyId)) byCompany.set(companyId, []);
    byCompany.get(companyId).push(person);
  }
  groups.external = [...byCompany.entries()]
    .map(([companyId, people]) => ({ company: companies.get(companyId), people }))
    .sort((left, right) => left.company.name.localeCompare(right.company.name, 'ja') || left.company.id.localeCompare(right.company.id, 'en'));
  return groups;
}

/** Whether a person is internal, external or not yet known, in plain Japanese. */
export function personStanding(person, ownCompanyId) {
  if (!ownCompanyId) return '所属未確認（自社が未設定）';
  if (person.companyIds.includes(ownCompanyId)) return '社内';
  return person.companyIds.length > 0 ? '社外' : '所属未確認';
}

/** The company text recorded on a person whose company is not yet known, or null. */
export function personOrgNote(person, ownCompanyId) {
  const note = textOrNull(person?.orgNote);
  if (!note) return null;
  const standing = personStanding(person, ownCompanyId);
  return standing === '社内' || standing === '社外' ? null : note;
}

function isEntityProvenance(provenance) {
  if (provenance === undefined || provenance === null) return true;
  if (!isRecord(provenance)) return false;
  if (!isOptionalText(provenance.sourceKind) || !isOptionalText(provenance.sourceId)) return false;
  if (!(provenance.sourceStatus === undefined || SOURCE_STATUSES.includes(provenance.sourceStatus))) return false;
  if (!(provenance.reference === undefined || provenance.reference === null || isRecord(provenance.reference))) return false;
  if (isRecord(provenance.reference)) {
    if (!isOptionalText(provenance.reference.status) || !isOptionalText(provenance.reference.kind)) return false;
    if (provenance.reference.sources !== undefined && !Array.isArray(provenance.reference.sources)) return false;
  }
  return true;
}

export function normalizeEntityDetail(result) {
  if (result?.state !== 'ok') return result ?? INVALID;
  const payload = result.payload;
  if (!isRecord(payload) || !isEntityView(payload.entity)) return INVALID;
  if (!isOptionalText(payload.entity.title) || !isOptionalText(payload.entity.reason) || !isEntityProvenance(payload.entity.provenance)) return INVALID;
  for (const key of ['outgoing', 'incoming']) {
    if (!Array.isArray(payload[key]) || !payload[key].every(isEdgeView)) return INVALID;
  }
  return { state: 'ok', payload };
}

export function orgNoteText(note) {
  return `記録上のメモ: ${note}（所属ではありません）`;
}

export const projectText = (count, responsible = 0) => count > 0 ? `プロジェクト${count}件${responsible ? `（うち責任者として${responsible}件）` : ''}` : '関わるプロジェクトはありません';

/**
 * 役割: the recorded role, else the role code.  A membership without either
 * shows no role line, whether or not the host sends `roleCode`.
 */
export function roleLine(edge, roleLabel) {
  const role = roleLabel(edge.role) ?? textOrNull(edge.roleCode);
  return role ? `役割: ${role}` : null;
}

/** 理由 only when the host answers it: a recorded reason, or 未登録 when it says there is none. */
export function reasonText(item) {
  if (!Object.hasOwn(item, 'reason')) return null;
  const reason = textOrNull(item.reason);
  return `理由: ${reason ?? '未登録'}`;
}

function sourceValue(source) {
  return `${source.kind}${source.reference ? `（${source.reference}）` : ''}`;
}

export function sourceLine(source) {
  return `出典: ${sourceValue(source)}`;
}

export function hasEntityProvenance(entity) {
  const provenance = entity?.provenance;
  return isRecord(provenance) && (provenance.sourceStatus !== undefined || Array.isArray(provenance.reference?.sources));
}

export function entityProvenanceText(provenance) {
  const normalized = provenance?.sourceStatus !== 'missing' && Array.isArray(provenance?.reference?.sources)
    && (provenance.reference.status === undefined || provenance.reference.kind === undefined)
    ? { ...provenance, reference: { status: 'resolved', kind: 'organization_graph_record', ...provenance.reference } }
    : provenance;
  return sourceValue(provenanceSummary(normalized));
}

/**
 * A project role's source as the organization Graph record it comes from: a
 * role without a source reads 出典: 未登録（組織のGraph記録）, and a source
 * without a kind is taken as that record's.
 */
export function projectRoleSource(provenance) {
  if (!isRecord(provenance)) return { sourceKind: 'organization_graph', sourceStatus: 'missing' };
  return { ...provenance, sourceKind: provenance.sourceKind ?? 'organization_graph' };
}

export function sameProjectRoleTarget(left, right) {
  const leftId = textOrNull(left?.projectId);
  const rightId = textOrNull(right?.projectId);
  if (leftId && rightId) return leftId === rightId;
  const leftCode = textOrNull(left?.projectCode);
  const rightCode = textOrNull(right?.projectCode);
  if (leftCode && rightCode) return leftCode === rightCode;
  const leftName = textOrNull(left?.projectName);
  const rightName = textOrNull(right?.projectName);
  return Boolean(leftName && rightName && leftName === rightName);
}
