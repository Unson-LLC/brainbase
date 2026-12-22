/*
 * Shared parts of the local Graph screens (「プロジェクトと関係者」「情報と関係」).
 *
 * - A client for the Graph routes (`GET {base}/...`, `POST {base}/corrections`).
 * - Read-state rendering that never turns Graph v1, a data directory without
 *   Brainbase data, or a failed read into zero items.
 * - Plain-Japanese labels for types, relations, provenance and validity.
 * - The correction form used by both screens.  Every correction needs a
 *   one-sentence reason, sends the digest of the record it was based on, keeps
 *   the draft and shows the current record on a conflict, and shows the values
 *   read back after a save.  Records are never deleted; an entity or relation
 *   ends with an end date.
 *
 * - The layout both screens share: a workspace (page head, notices, ledgers)
 *   and the right rail with the selected item.  The look is the workspace kit
 *   (`workspace-kit.js`/`.css`), the organization edition's screen pattern.
 *
 * The host injects the fetcher, base path and launch token.  Nothing here
 * keeps global state.  Pages load `workspace-kit.css` and
 * `graph-view-shared.css` with the screen CSS.
 */

import { workspaceButton, workspaceNotice, workspaceFormRow } from './workspace-kit.js';
import {
  PROJECT_ICON_MAX_BYTES,
  PROJECT_ICON_MIME_TYPES,
  projectIconMimeLabel,
  projectIconSummary,
  readProjectIconFile,
  renderProjectIcon,
  validateProjectIconDataUrl,
} from './project-icon.js';

export const GRAPH_VIEW_SHARED_CONTRACT_VERSION = 'brainbase.graph-view-shared.v2';

export const GRAPH_ENTITY_TYPE_LABELS = Object.freeze({
  person: '人物',
  org: '組織',
  project: 'プロジェクト',
  decision: '判断',
  // The kinds an organization's Graph defines on top of the local four, so the
  // screens never show an internal type id (ledger D14).
  app: 'アプリ',
  product: 'プロダクト',
  brand: 'ブランド',
  customer: '顧客',
  partner: '協業先',
  contact: '名刺の連絡先',
  raci: '責任分担表',
  raci_assignment: '責任の割り当て',
  role_assignment: '役割',
  glossary_term: '用語',
  document: '文書',
  frame: '考え方の枠組み',
  story: 'ストーリー',
  infrastructure_environment: '稼働環境',
  speaking: '登壇',
  media_appearance: 'メディア出演',
  publication: '出版物',
  press_mention: '報道',
  initiative: '施策',
  ai_query: 'AIへの問い合わせ',
  ai_decision: 'AIを使った判断',
  philosophy: '哲学',
  capital: '資本',
  contract: '契約',
  database: 'データベース',
  database_cluster: 'データベースのクラスタ',
  diagnosis: '診断',
  finance: '財務',
  finance_account: '財務の口座',
  org_alias: '組織の別名',
  organization: '組織（旧い形式）',
  person_alias: '人物の別名',
  push_case: '推進案件',
  objective: '目的',
  variable: '変数',
  model: '世界モデル',
  constraint: '制約',
});

export const GRAPH_ENTITY_TYPE_MEANINGS = Object.freeze({
  person: 'Graphに登録された人',
  org: 'Graphに登録された組織',
  project: '目的を持つ、区切りのある仕事',
  decision: '続けて使う判断や原則。以前の判断を置き換えることがあります',
});

/**
 * `outgoing` follows the counterpart name when this record is the start of the
 * relation; `incoming` follows it when this record is the end.
 */
const relation = (label, meaning, outgoing, incoming) => Object.freeze({ label, meaning, outgoing, incoming });

/*
 * Every relation of the local Graph and of an organization's Graph has a plain
 * Japanese name (ledger D14); a relation id is shown only in the details.
 * Relations that mean the same to a reader share one name (所有 for owns and
 * owned_by, 所属 for member_of and belongs_to), and a list of relation kinds
 * shows them as one row (`groupRelationKinds`).
 */
export const GRAPH_RELATION_LABELS = Object.freeze({
  member_of: relation('所属', '人物が組織やプロジェクトに所属している', 'に所属', 'が所属'),
  belongs_to: relation('所属', '記録が組織・プロダクト・ブランド・プロジェクトに含まれる', 'に所属', 'が所属'),
  belongs_to_project: relation('所属', '記録がプロジェクトに含まれる', 'に所属', 'が所属'),
  participates_in: relation('参加', '人物がプロジェクトに参加している', 'に参加', 'が参加'),
  accountable_for: relation('責任', '人物や組織が成果や判断に最終的な責任を持つ', 'に責任を持つ', 'が責任を持つ'),
  owned_by: relation('所有', 'プロジェクトなどを組織や人が所有している', 'が所有', 'を所有'),
  owns: relation('所有', '組織がアプリ・プロダクト・ブランド・プロジェクトを所有している', 'を所有', 'が所有'),
  owns_app: relation('所有', 'プロジェクトがアプリを持っている（旧い形式）', 'を所有', 'が所有'),
  related_to: relation('関わる', '会社が顧客・協業先などとしてプロジェクトに関わっている', 'に関わる', 'が関わる'),
  governs: relation('進め方を決める', '判断や原則が、対象の進め方を決める', 'の進め方を決める', 'が進め方を決める'),
  governed_by: relation('従う原則', '推進案件が従う原則', 'に従う', 'が従う'),
  supersedes: relation('置き換え', '判断が以前の判断を置き換える', 'を置き換える', 'に置き換えられた'),
  superseded_by: relation('同一人物に統合', '古い人物の記録を、正しい人物の記録へまとめた', 'へ統合', 'を統合'),
  derived_from: relation('由来', '記録が別の記録をもとにしている', 'に由来', 'が由来とする'),
  depends_on: relation('依存', '稼働や成果が別の記録に依存している', 'に依存', 'が依存'),
  assigned_to: relation('責任の割り当て', '責任分担で、人や組織に責任を割り当てている', 'に割り当て', 'で割り当て'),
  requested_by: relation('問い合わせた人', 'AIへの問い合わせをした人', 'が問い合わせた', 'を問い合わせた'),
  made_by: relation('判断した人', '判断をした人', 'が判断した', 'を判断した'),
  references: relation('根拠として参照', '判断や問い合わせが、根拠として別の記録を参照している', 'を参照', 'が参照'),
  evidenced_by: relation('根拠の文書', '判断の根拠になった文書', 'を根拠にする', 'が根拠にする'),
  informs: relation('判断材料', '文書がプロジェクトの判断材料になる', 'の判断材料', 'が判断材料'),
  mentions: relation('言及', '判断が協業先やプロダクトに言及している', 'に言及', 'が言及'),
  alias_of: relation('別名', '人や組織の別の呼び名', 'の別名', 'が別名'),
  applies_to: relation('適用先', '文書が適用される組織', 'に適用', 'が適用'),
  describes: relation('説明', '文書が組織を説明している', 'を説明', 'が説明'),
  brand_of: relation('ブランドの対象', 'ブランドが表す組織やプロジェクト', 'のブランド', 'がブランド'),
  sub_brand_of: relation('上位ブランド', 'ブランドの上位にあるブランド', 'の下位ブランド', 'が下位ブランド'),
  operates: relation('運営', '組織が運営している', 'を運営', 'が運営'),
  operated_by: relation('運営', '組織が運営している', 'が運営', 'を運営'),
  covers_engagement: relation('責任分担の対象', '責任分担表が対象とする組織や案件', 'の責任分担', 'が責任分担を示す'),
  describes_org: relation('責任分担の対象', '責任分担表が対象とする組織や案件', 'の責任分担', 'が責任分担を示す'),
  has_raci: relation('責任分担表', '組織やプロジェクトが持つ責任分担表', 'を持つ', 'が持つ'),
  has_project: relation('含む', 'プロジェクトが子プロジェクト・案件・施策を含む', 'を含む', 'に含まれる'),
  has_engagement: relation('含む', 'プロジェクトが子プロジェクト・案件・施策を含む', 'を含む', 'に含まれる'),
  has_initiative: relation('含む', 'プロジェクトが子プロジェクト・案件・施策を含む', 'を含む', 'に含まれる'),
  relates_to_project: relation('関連', 'プロジェクトどうしが関連している', 'と関連', 'と関連'),
  serves_customer: relation('価値を届ける顧客', 'プロジェクトが価値を届ける顧客', 'に価値を届ける', 'が価値を届ける'),
  org_unit_of: relation('上位の顧客', '部署が属する顧客の会社', 'の部署', 'が部署'),
  supports_project: relation('支援', '協業先がプロジェクトを運営する組織を支援している', 'を支援', 'が支援'),
  key_contact_for: relation('主な窓口', 'ブランドや推進案件の主な窓口', 'の主な窓口', 'が主な窓口'),
  primary_contact_for: relation('主な窓口', 'ブランドや推進案件の主な窓口', 'の主な窓口', 'が主な窓口'),
  has_push_case: relation('推進案件', '顧客について進めている推進案件', 'を推進案件に持つ', 'の推進案件'),
  has_diagnosis: relation('診断', '推進案件についての診断', 'を持つ', 'が持つ'),
  role_at: relation('役割', '人物の役割と、その役割の所属先', 'での役割', 'がある'),
  holds_role: relation('役割', '人物の役割と、その役割の所属先', 'を持つ', 'が持つ'),
  uses_app: relation('利用', 'プロジェクトやアプリが、アプリやデータベースを使う', 'を使う', 'が使う'),
  uses_database: relation('利用', 'プロジェクトやアプリが、アプリやデータベースを使う', 'を使う', 'が使う'),
  has_environment: relation('稼働環境', 'プロジェクトが稼働環境として持つアプリ', 'を稼働環境に持つ', 'の稼働環境'),
  hosted_on: relation('置き場所', 'データベースが置かれているクラスタ', 'に置かれている', 'が置かれている'),
  uses_secret_store: relation('秘密情報の保管先', 'アプリが使う（または使うべき）秘密情報の保管先', 'を保管先に使う', 'が保管先に使う'),
  should_use_secret_store: relation('秘密情報の保管先', 'アプリが使う（または使うべき）秘密情報の保管先', 'を保管先に使うべき', 'が保管先に使うべき'),
  created: relation('生み出した', '人物がプロダクトを生み出した', 'を生み出した', 'が生み出した'),
  authored: relation('著作', '人物が出版物を著した', 'を著した', 'が著した'),
  spoke_at: relation('登壇', '人物が登壇した', 'で登壇', 'が登壇'),
  appeared_in: relation('出演', '人物がメディアに出演した', 'に出演', 'が出演'),
  mentioned_in: relation('掲載', '人物が報道に掲載された', 'に掲載', 'が掲載'),
});

/** Relations a correction may add (the host refuses any other). */
export const GRAPH_NEW_RELATIONS = Object.freeze({
  participates_in: Object.freeze({ from: 'person', to: 'project' }),
  accountable_for: Object.freeze({ from: 'person', to: 'project' }),
  member_of: Object.freeze({ from: 'person', to: 'org' }),
});

export const GRAPH_SOURCE_KIND_LABELS = Object.freeze({
  user_approved: '利用者が承認',
  migration: '移行',
  import: '取り込み',
  onboarding: 'オンボーディング',
  organization_graph: '組織のGraph',
});

const REVIEW_STATUS_LABELS = Object.freeze({ approved: '承認済み', pending: '確認待ち', rejected: '却下', edited: '修正して承認', merged: '統合' });

const FIELD_LABELS = Object.freeze({
  name: '名前',
  aliases: '別名',
  summary: '要約',
  validFrom: '開始日',
  validTo: '終了日',
  goal: '目的',
  status: '状態',
  icon: 'アイコン',
  'metadata.goal': '目的',
  'metadata.status': '状態',
  'metadata.icon': 'アイコン',
  role: '役割',
  context: '文脈',
  fromId: '起点',
  toId: '終点',
  relation: '関係の種類',
  provenance: '出典',
});

const CORRECTION_KIND_LABELS = Object.freeze({
  update_entity: '記録を変更',
  update_edge: '関係を変更',
  create_edge: '関係を加えた',
  create_entity: '記録を加えた',
});

/** Inputs of the correction form. `date` inputs hold a local day (YYYY-MM-DD). */
export const GRAPH_CORRECTION_FIELDS = Object.freeze({
  name: Object.freeze({ label: '名前', control: 'text', max: 200 }),
  aliases: Object.freeze({ label: '別名', control: 'text', max: 2000, help: '複数あるときは「、」で区切ります。' }),
  summary: Object.freeze({ label: '要約', control: 'textarea', max: 2000 }),
  goal: Object.freeze({ label: '目的', control: 'textarea', max: 2000 }),
  status: Object.freeze({ label: '状態', control: 'text', max: 200, help: '自由記述です。例: 進行中、保留、完了' }),
  icon: Object.freeze({ label: 'アイコン', control: 'project-icon', help: 'PNG、JPEG、WebP。256KiB以下。' }),
  validFrom: Object.freeze({ label: '開始日', control: 'date' }),
  validTo: Object.freeze({ label: '終了日', control: 'date', help: 'この日の0時から、終わったものとして扱います。空にすると終了日を消します。' }),
  role: Object.freeze({ label: '役割', control: 'text', max: 200, help: '自由記述です。例: 最終判断、進行管理' }),
  context: Object.freeze({ label: '文脈', control: 'textarea', max: 2000, help: 'どのように関わっているか' }),
});

export const GRAPH_CORRECTION_ERROR_MESSAGES = Object.freeze({
  correction_reason_required: '理由を1文で書いてください。',
  correction_reason_invalid: '理由は改行を含まない1文（500文字まで）にしてください。',
  correction_no_change: '変更がありません。変更したい項目を書き換えてください。',
  correction_digest_required: '元にした記録を確かめられません。読み直してから、もう一度編集してください。',
  correction_delete_not_allowed: '記録は削除できません。終わったものは終了日で表します。',
  correction_relation_not_allowed: 'この種類の関係は、ここでは加えられません。',
  correction_relation_change_not_allowed: '関係の種類は変えられません。今の関係を終えてから、新しい関係を加えてください。',
  correction_endpoint_change_not_allowed: '関係の相手は変えられません。今の関係を終えてから、新しい関係を加えてください。',
  correction_endpoint_type_invalid: 'この組み合わせの関係は加えられません。',
  correction_entity_type_not_allowed: 'ここで作れるのは人と会社だけです。',
  correction_name_required: '名前を書いてください。',
  entity_already_exists: '同じ名前の記録がすでにあります。今の記録を開いて確かめてください。',
  correction_field_not_allowed: 'この項目は、ここでは編集できません。',
  correction_changes_required: '変更がありません。変更したい項目を書き換えてください。',
  correction_scope_not_allowed: 'この画面では、この記録や関係は編集できません。',
  entity_not_found: '対象の記録が見つかりません。読み直してください。',
  edge_not_found: '対象の関係が見つかりません。読み直してください。',
  entity_id_ambiguous: '同じIDの記録が複数あるため編集できません。CLIで確かめてください。',
  graph_not_initialized: 'Brainbaseのデータがまだありません。',
  migration_required: 'Graphの移行が必要です。ホストは自動で移行しません。',
  readback_mismatch: '保存後に読み直した内容が一致しませんでした。読み直して確かめてください。',
  web_token_required: '起動時のトークンを確かめられません。ページを開き直してください。',
  write_protection_missing: 'このホストでは保存できません。',
  cross_origin_rejected: '別のサイトからの保存は受け付けません。',
  host_rejected: 'このアドレスからの保存は受け付けません。',
  payload_too_large: '入力が大きすぎます。',
  unsupported_media_type: 'ホストに送る形式が正しくありません。',
  network_error: 'ホストに接続できません。',
  invalid_response: 'ホストの応答を読み取れません。',
});

const DEFAULT_APPLIES_TO = Object.freeze(['search', 'get_context', 'resolve_entity']);
const DAY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/u;

// ---------------------------------------------------------------------------
// DOM helpers

export function getDocument(explicit) {
  const value = explicit ?? (typeof document === 'undefined' ? null : document);
  if (!value || typeof value.createElement !== 'function') throw new Error('document_unavailable');
  return value;
}

export function makeElement(doc, tag, { className, text, attrs = {} } = {}) {
  const element = doc.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined && text !== null) element.textContent = String(text);
  for (const [name, value] of Object.entries(attrs)) {
    if (value === undefined || value === null || value === false) continue;
    element.setAttribute(name, value === true ? '' : String(value));
  }
  return element;
}

export function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function textOrNull(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

export function notice(doc, tone, message, role = 'status') {
  return makeElement(doc, 'p', { className: `bb-graph-notice is-${tone}`, text: message, attrs: { role } });
}

export function badge(doc, label, tone = '') {
  return makeElement(doc, 'span', { className: `bb-graph-badge${tone ? ` is-${tone}` : ''}`, text: label });
}

/** A button in the workspace kit's shape; `bb-graph-link` makes a name that opens a record. */
export function button(doc, label, onClick, { className = 'bb-ws-button', attrs = {} } = {}) {
  const element = makeElement(doc, 'button', { className, text: label, attrs: { type: 'button', ...attrs } });
  element.addEventListener('click', (event) => {
    event?.preventDefault?.();
    return onClick(event);
  });
  return element;
}

export function facts(doc, rows, className = 'bb-graph-facts') {
  const list = makeElement(doc, 'dl', { className });
  for (const [label, value] of rows) {
    if (value === null || value === undefined || value === '') continue;
    const dd = makeElement(doc, 'dd');
    if (typeof value === 'object' && value.tagName) dd.append(value);
    else dd.textContent = String(value);
    list.append(makeElement(doc, 'dt', { text: label }), dd);
  }
  return list;
}

/** Ids and digests stay in this disclosure, never in the visible copy. */
export function recordDetails(doc, rows, { title = '記録の詳細' } = {}) {
  const details = makeElement(doc, 'details', { className: 'bb-graph-audit' });
  details.append(makeElement(doc, 'summary', { text: title }), facts(doc, rows, 'bb-graph-facts is-mono'));
  return details;
}

// ---------------------------------------------------------------------------
// Dates and validity

/** The calendar day written in an RFC 3339 value, without converting time zones. */
export function formatDay(value) {
  const match = typeof value === 'string' ? /^(\d{4}-\d{2}-\d{2})T/u.exec(value) : null;
  return match ? match[1] : null;
}

export function formatDateTime(value) {
  const time = typeof value === 'string' ? Date.parse(value) : Number.NaN;
  if (Number.isNaN(time)) return '日時不明';
  const date = new Date(time);
  const pad = (number) => String(number).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** Today (or `date`) as a local calendar day, the value a date input uses. */
export function localDay(date = new Date()) {
  const pad = (number) => String(number).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** Local midnight of a calendar day as RFC 3339 with the local offset. */
export function dayToRfc3339(day) {
  const match = typeof day === 'string' ? DAY_PATTERN.exec(day) : null;
  if (!match) return null;
  const local = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  if (local.getFullYear() !== Number(match[1]) || local.getMonth() !== Number(match[2]) - 1 || local.getDate() !== Number(match[3])) return null;
  const east = -local.getTimezoneOffset();
  const pad = (number) => String(number).padStart(2, '0');
  const sign = east >= 0 ? '+' : '-';
  return `${day}T00:00:00${sign}${pad(Math.floor(Math.abs(east) / 60))}:${pad(Math.abs(east) % 60)}`;
}

export function validityText(validFrom, validTo) {
  const from = formatDay(validFrom);
  const to = formatDay(validTo);
  if (from && to) return `${from} から ${to} に終了`;
  if (from) return `${from} から`;
  if (to) return `${to} に終了`;
  return '期限なし';
}

/** '有効', '開始前' or '終了' for a record at the response time. */
export function activityText(record, asOf) {
  if (record.active === true) return '有効';
  const starts = typeof record.validFrom === 'string' ? Date.parse(record.validFrom) : Number.NaN;
  const at = typeof asOf === 'string' ? Date.parse(asOf) : Number.NaN;
  if (!Number.isNaN(starts) && !Number.isNaN(at) && starts > at) return '開始前';
  return '終了';
}

/** Badge for a record's validity at the response time. */
export function activityBadge(doc, record, asOf) {
  const text = activityText(record, asOf);
  return badge(doc, text, text === '有効' ? 'success' : 'muted');
}

/** Validity in one line for a ledger cell: the period, and why a record is not in effect. */
export function validityLabel(record, asOf) {
  const period = validityText(record.validFrom, record.validTo);
  const activity = activityText(record, asOf);
  if (activity === '有効') return period;
  if (activity === '開始前') return `開始前（${period}）`;
  return period.includes('終了') ? period : `終了（${period}）`;
}

// ---------------------------------------------------------------------------
// Payload checks

export function isEntityView(value) {
  return isRecord(value) && typeof value.id === 'string' && typeof value.type === 'string' && typeof value.name === 'string'
    && typeof value.digest === 'string' && Array.isArray(value.aliases);
}

export function isEdgeView(value) {
  return isRecord(value) && typeof value.id === 'string' && typeof value.relation === 'string' && typeof value.digest === 'string'
    && (value.direction === 'incoming' || value.direction === 'outgoing')
    && isRecord(value.counterpart) && typeof value.counterpart.id === 'string' && typeof value.counterpart.name === 'string'
    && isRecord(value.provenance) && isRecord(value.provenance.reference);
}

/** A value of a label table by its own key only, so a type or relation id such as `constructor` is never read from the prototype. */
export function ownLabel(table, key) {
  return typeof key === 'string' && Object.hasOwn(table, key) ? table[key] : undefined;
}

/**
 * A relation's plain label.  An unknown relation shows the meaning its host
 * gave (when there is one) rather than its raw id.
 */
export function relationLabel(relation, meaning) {
  return ownLabel(GRAPH_RELATION_LABELS, relation)?.label ?? textOrNull(meaning) ?? relation;
}

/**
 * The relation kinds of an ontology answer as rows a reader can tell apart:
 * kinds with the same plain name are one row (所有 for owns, owned_by and
 * owns_app), and each row keeps every kind with its start and end kinds.  Rows
 * keep the order in which their first kind appears.
 */
export function groupRelationKinds(relations) {
  const rows = new Map();
  for (const item of Array.isArray(relations) ? relations : []) {
    if (!isRecord(item) || typeof item.id !== 'string') continue;
    const known = ownLabel(GRAPH_RELATION_LABELS, item.id);
    const label = relationLabel(item.id, item.meaning);
    const row = rows.get(label) ?? { label, meanings: [], kinds: [] };
    const meaning = known?.meaning ?? textOrNull(item.meaning);
    if (meaning && !row.meanings.includes(meaning)) row.meanings.push(meaning);
    row.kinds.push(item);
    rows.set(label, row);
  }
  return [...rows.values()];
}

/** A type's plain label; an unknown type (from another host's Graph) shows its raw id. */
export function typeLabel(type) {
  return ownLabel(GRAPH_ENTITY_TYPE_LABELS, type) ?? type;
}

// ---------------------------------------------------------------------------
// Client

/** A value quoted for a shell command line only when it needs quoting. */
export function shellArg(value) {
  return /^[A-Za-z0-9_./:@%+=,-]+$/u.test(value) ? value : JSON.stringify(value);
}

async function readJson(response) {
  try {
    return await response.json();
  } catch {
    return undefined;
  }
}

function errorOf(status, payload) {
  const error = isRecord(payload?.error) ? payload.error : {};
  const code = typeof error.code === 'string' && error.code ? error.code : status ? `http_${status}` : 'invalid_response';
  const detail = textOrNull(error.message);
  const known = GRAPH_CORRECTION_ERROR_MESSAGES[code];
  const message = code === 'correction_invalid' || code === 'invalid_json'
    ? `入力が保存の条件を満たしていません${detail ? `（${detail}）` : ''}。`
    : known ?? (detail ? `保存できませんでした（${detail}）。` : `保存できませんでした（HTTP ${status}）。`);
  return { code, detail, message, error };
}

/**
 * Graph routes client.  `read` resolves to one of
 * `{ state: 'ok' | 'migration_required' | 'not_initialized' | 'not_handed_over', payload }`
 * (`not_handed_over`: a host's owner-private routes when the owner has sent
 * nothing yet, see `graph-own-share.js`),
 * `{ state: 'error', code, reason, status }` or `{ state: 'invalid', reason }`.
 * `correct` resolves to `{ state: 'saved', payload }`,
 * `{ state: 'conflict', code, message, current }` or `{ state: 'error', code, message }`.
 */
export function createGraphClient({ fetcher, basePath = '/api/graph', token, tokenHeader = 'X-Brainbase-Review-Token' } = {}) {
  const request = typeof fetcher === 'function'
    ? fetcher
    : typeof globalThis.fetch === 'function' ? (path, init) => globalThis.fetch(path, init) : null;
  const base = String(basePath).replace(/\/+$/u, '');

  function url(path, params = {}) {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
      if (value === undefined || value === null || value === '') continue;
      query.set(key, String(value));
    }
    const search = query.toString();
    return `${base}${path}${search ? `?${search}` : ''}`;
  }

  return Object.freeze({
    basePath: base,
    url,
    async read(path, params) {
      if (!request) return { state: 'error', code: 'fetcher_missing', reason: '取得先が設定されていません', status: 0 };
      let response;
      try {
        response = await request(url(path, params));
      } catch (error) {
        // An injected fetcher may reject with the HTTP status it got: keep it, so a 401/403 ends the
        // session like a response answering 401/403 (INV-1), never read as a network failure.
        const status = error?.status ?? error?.response?.status;
        if (Number.isInteger(status) && status > 0) {
          return { state: 'error', code: `http_${status}`, reason: error instanceof Error ? error.message : `HTTP ${status}`, status };
        }
        return { state: 'error', code: 'network_error', reason: error instanceof Error ? error.message : 'ホストに接続できません', status: 0 };
      }
      const payload = await readJson(response);
      if (!response.ok) {
        const error = isRecord(payload?.error) ? payload.error : {};
        return {
          state: 'error',
          code: textOrNull(error.code) ?? `http_${response.status}`,
          reason: textOrNull(error.message) ?? textOrNull(error.code) ?? `HTTP ${response.status}`,
          status: response.status,
        };
      }
      if (!isRecord(payload)) return { state: 'invalid', reason: '応答の形式が不正です' };
      if (['migration_required', 'not_initialized', 'not_handed_over', 'ok'].includes(payload.status)) {
        return { state: payload.status, payload };
      }
      return { state: 'invalid', reason: '応答の形式が不正です' };
    },
    async correct(body) {
      if (!request) return { state: 'error', code: 'fetcher_missing', message: '保存先が設定されていません。' };
      let response;
      try {
        response = await request(url('/corrections'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...(token ? { [tokenHeader]: token } : {}) },
          body: JSON.stringify(body),
        });
      } catch (error) {
        // An injected fetcher may reject with the HTTP status it got: keep it, so a 401/403 ends the
        // session like a response answering 401/403 (INV-1), never read as a network failure.
        const status = error?.status ?? error?.response?.status;
        if (Number.isInteger(status) && status > 0) {
          const failure = errorOf(status, undefined);
          return { state: 'error', code: failure.code, message: failure.message, status };
        }
        return { state: 'error', code: 'network_error', message: GRAPH_CORRECTION_ERROR_MESSAGES.network_error };
      }
      const payload = await readJson(response);
      if (response.ok) {
        if (isRecord(payload) && payload.status === 'saved' && isRecord(payload.record) && typeof payload.digest === 'string') {
          return { state: 'saved', payload };
        }
        return { state: 'error', code: 'invalid_response', message: GRAPH_CORRECTION_ERROR_MESSAGES.invalid_response };
      }
      const failure = errorOf(response.status, payload);
      const current = isRecord(failure.error.current) && isRecord(failure.error.current.record) ? failure.error.current : null;
      if (response.status === 409 && current) {
        return { state: 'conflict', code: failure.code, message: failure.message, current };
      }
      return { state: 'error', code: failure.code, message: failure.message, status: response.status };
    },
  });
}

/**
 * The same client with every correction refused before anything is sent, for
 * a host that shows its Graph read-only (`canCorrect: false`).
 */
export function readOnlyGraphClient(client) {
  return Object.freeze({
    ...client,
    async correct() {
      return { state: 'error', code: 'write_protection_missing', message: GRAPH_CORRECTION_ERROR_MESSAGES.write_protection_missing };
    },
  });
}

/**
 * The corrections a host accepts (`correctionScope` of both screens).  Without
 * a scope every correction is accepted, as on the local host.
 *
 * - `entityTypes`: the kinds whose record may be corrected (default: every kind).
 * - `fields`: the record fields that may be corrected, keys of
 *   `GRAPH_CORRECTION_FIELDS` such as `name` or `goal` (default: every field).
 * - `edges: false`: relations cannot be corrected or ended.
 * - `createEdges: false`: relations cannot be added.
 * - `createEntities: false`: people and companies cannot be created.
 */
export function graphCorrectionScope(scope) {
  const given = isRecord(scope) ? scope : {};
  const listed = (value) => (Array.isArray(value) ? new Set(value.filter((item) => typeof item === 'string')) : null);
  const types = listed(given.entityTypes);
  const fields = listed(given.fields);
  return Object.freeze({
    edges: given.edges !== false,
    createEdges: given.createEdges !== false,
    createEntities: given.createEntities !== false,
    /** Whether a record of this kind may be corrected. */
    entity: (type) => types === null || types.has(type),
    /** The given record fields that may be corrected, in their order. */
    fields: (names) => names.filter((name) => fields === null || fields.has(name)),
  });
}

/** The record fields the correction form offers for an entity of this kind. */
export function graphEntityCorrectionFields(type) {
  return ['name', 'aliases', 'summary', 'validFrom', 'validTo', ...(type === 'project' ? ['goal', 'status', 'icon'] : [])];
}

/** Whether a built correction request stays inside the scope (`recordType` is the corrected entity's kind). */
function withinCorrectionScope(scope, body, recordType) {
  if (body.kind === 'create_edge') return scope.createEdges;
  if (body.kind === 'create_entity') return scope.createEntities && scope.entity(body.entity?.type);
  if (body.kind === 'update_edge') return scope.edges;
  const changed = Object.keys(body.changes ?? {});
  return scope.entity(recordType) && scope.fields(changed).length === changed.length;
}

/**
 * A host's 出典 notice with its text resolved for the selected record: the host may pass `text` as a
 * function of that record (`{ id, type, metadata }`, or null before one is read), for a notice that points
 * at it.  Returns the notice for `workspaceHostNotice`, or the value it was given.
 */
export function hostSourceNotice(sourceNotice, subject) {
  if (!sourceNotice || typeof sourceNotice.text !== 'function') return sourceNotice;
  return { ...sourceNotice, text: sourceNotice.text(subject ?? null) };
}

/**
 * A host's note that corrections are not available here, or null when it passed none.  The host may
 * pass a function of the selected record (`{ id, type, metadata }`) returning a string or an element,
 * for a note that points at that record (for example a link to where it is corrected).
 */
export function hostReadOnlyNote(doc, readOnlyNote, subject) {
  const value = typeof readOnlyNote === 'function' ? readOnlyNote(subject ?? null) : readOnlyNote;
  if (value && typeof value === 'object' && typeof value.tagName === 'string') return workspaceNotice(doc, { text: value, tone: 'info' });
  const text = textOrNull(value);
  return text ? workspaceNotice(doc, { text, tone: 'info' }) : null;
}

// ---------------------------------------------------------------------------
// Read states

function commandList(doc, commands) {
  const list = makeElement(doc, 'ol', { className: 'bb-graph-commands' });
  for (const command of commands) {
    const item = makeElement(doc, 'li');
    item.append(makeElement(doc, 'code', { text: command }));
    list.append(item);
  }
  return list;
}

/** Commands to register data, as a numbered list (used by the empty states). */
export function graphCommandList(doc, commands) {
  return commandList(doc, commands);
}

function noticeBody(doc, ...children) {
  const body = makeElement(doc, 'div', { className: 'bb-graph-notice-body' });
  body.append(...children.filter(Boolean));
  return body;
}

function retryButton(doc, onRetry) {
  return typeof onRetry === 'function' ? workspaceButton(doc, { text: '再試行', variant: 'quiet', onClick: () => onRetry() }) : null;
}

/**
 * A read state as a workspace-kit notice, or null when the caller should
 * render the payload.  Graph v1, a missing data set, an unconfirmed absence
 * and a failure are never shown as zero items.
 */
export function graphStateNotice(doc, readState, { onRetry, loadingText = '読み込んでいます。' } = {}) {
  const state = readState?.state ?? 'loading';
  if (state === 'ok') return null;
  if (state === 'loading' || state === 'idle') {
    return workspaceNotice(doc, { label: '読み込み中', text: loadingText, tone: 'info', role: 'status' });
  }
  if (state === 'migration_required') {
    const payload = readState.payload ?? {};
    const commands = [payload.command, payload.writeCommand].filter((command) => typeof command === 'string' && command);
    return workspaceNotice(doc, {
      label: '移行が必要',
      tone: 'warning',
      text: noticeBody(
        doc,
        makeElement(doc, 'p', {
          text: 'Graphの移行が必要です。このデータはGraph v1のため、表示も訂正もできません。0件ではありません。ホストは自動で移行しません。次のコマンドで、内容を確かめてから移行してください。',
        }),
        Number.isInteger(payload.legacyEntityCount) ? makeElement(doc, 'p', { text: `Graph v1には${payload.legacyEntityCount}件の記録があります。` }) : null,
        commands.length > 0 ? commandList(doc, commands) : null,
      ),
    });
  }
  if (state === 'not_initialized') {
    const payload = readState.payload ?? {};
    const dir = textOrNull(payload.source?.dataDir);
    const command = textOrNull(payload.command) ?? 'brainbase onboard:start';
    return workspaceNotice(doc, {
      label: '未登録',
      tone: 'info',
      role: 'status',
      text: noticeBody(
        doc,
        makeElement(doc, 'p', { text: 'まだ登録がありません。このデータの場所には、Brainbaseのデータがまだありません。次のコマンドで始められます。CodexやClaude Codeからは、MCPのオンボーディング（brainbase_onboarding_start）でも始められます。' }),
        commandList(doc, [dir ? `${command} --dir ${shellArg(dir)}` : command]),
      ),
    });
  }
  if (state === 'not_found') {
    return workspaceNotice(doc, { label: '見つかりません', tone: 'warning', text: readState.reason ?? '見つかりません。読み直してください。' });
  }
  if (state === 'unknown') {
    return workspaceNotice(doc, {
      label: '未確認',
      tone: 'warning',
      text: noticeBody(doc, makeElement(doc, 'p', { text: '記録の有無を確かめられません。0件ではありません。' }), retryButton(doc, onRetry)),
    });
  }
  return workspaceNotice(doc, {
    label: '読み取り失敗',
    tone: 'danger',
    text: noticeBody(
      doc,
      makeElement(doc, 'p', { className: 'bb-graph-error-primary', text: '記録を取得できませんでした。' }),
      makeElement(doc, 'small', { className: 'bb-graph-error-detail', text: `読み取れませんでした。詳細: ${readState.reason ?? '理由不明'}。0件ではありません。` }),
      retryButton(doc, onRetry),
    ),
  });
}

/**
 * Renders a read state and returns true only when the caller should render
 * the payload.  Graph v1, a missing data set and a failure are never zero items.
 */
export function renderGraphReadState(doc, container, readState, options = {}) {
  const box = graphStateNotice(doc, readState, options);
  if (!box) return true;
  container.append(box);
  return false;
}

/** Records that could not be read are counted apart from the readable ones. */
export function renderGraphIssues(doc, issues) {
  if (!Array.isArray(issues) || issues.length === 0) return null;
  const list = makeElement(doc, 'ul', { className: 'bb-graph-issue-list' });
  for (const issue of issues) {
    if (!isRecord(issue)) continue;
    const where = `${String(issue.file ?? '不明')}${Number.isInteger(issue.line) ? `（${issue.line}行目）` : ''}`;
    list.append(makeElement(doc, 'li', { text: `${where}: ${String(issue.reason ?? '理由不明')}` }));
  }
  return workspaceNotice(doc, {
    label: '一部読めません',
    tone: 'warning',
    text: noticeBody(doc, makeElement(doc, 'p', { text: `出典や変更履歴のうち、読めない記録が${issues.length}件あります。読めた記録だけを表示しています。` }), list),
  });
}

/**
 * 根拠と履歴 of one record, folded: where the record came from (the host's 出典
 * notice, which may carry its authorization), the source or correction records
 * that could not be read, and the corrections made.  None of these is a notice
 * for the whole screen (ledger D14); records that could not be read are counted
 * on the fold itself so they are not hidden.
 *
 * @param {Document} doc
 * @param {{ source?: string | Element | null, issues?: unknown[], history?: unknown[] }} parts
 */
export function renderEvidenceAndHistory(doc, { source = null, issues = [], history = [] } = {}) {
  const unreadable = (Array.isArray(issues) ? issues : []).filter(isRecord);
  const corrections = (Array.isArray(history) ? history : []).filter(isRecord);
  const details = makeElement(doc, 'details', { className: 'bb-graph-evidence' });
  const summary = makeElement(doc, 'summary', { text: '根拠と履歴' });
  if (unreadable.length > 0) summary.append(badge(doc, `読めない記録 ${unreadable.length}件`, 'warning'));
  details.append(summary);
  const section = (title, ...children) => {
    const block = makeElement(doc, 'section', { className: 'bb-graph-evidence-part' });
    block.append(makeElement(doc, 'h4', { text: title }), ...children.filter(Boolean));
    details.append(block);
  };
  if (source) {
    const body = typeof source === 'object' && typeof source.tagName === 'string' ? source : makeElement(doc, 'p', { text: String(source) });
    section('出どころ', body);
  }
  if (unreadable.length > 0) {
    const list = makeElement(doc, 'ul', { className: 'bb-graph-issue-list' });
    for (const issue of unreadable) {
      const where = `${String(issue.file ?? '不明')}${Number.isInteger(issue.line) ? `（${issue.line}行目）` : ''}`;
      list.append(makeElement(doc, 'li', { text: `${where}: ${String(issue.reason ?? '理由不明')}` }));
    }
    section(
      '読めない記録',
      makeElement(doc, 'p', { text: `この記録の出典や変更履歴のうち、壊れていて読めない記録が${unreadable.length}件あります。表示している内容は読めた記録だけから作っているため、最後の変更や出典が抜けているかもしれません。` }),
      list,
    );
  }
  if (corrections.length > 0) {
    const list = makeElement(doc, 'ol', { className: 'bb-graph-history-list' });
    for (const record of corrections) {
      const fields = Array.isArray(record.changedFields) ? record.changedFields.map((field) => FIELD_LABELS[field] ?? field).join('・') : '';
      list.append(makeElement(doc, 'li', {
        text: `${formatDateTime(record.at)} ${record.kind === 'update_entity' && fields ? `${fields}を変更` : `${CORRECTION_KIND_LABELS[record.kind] ?? '変更'}${fields ? `（${fields}）` : ''}`}。理由: ${String(record.reason ?? '')}`,
      }));
    }
    section(`変更履歴（${corrections.length}件）`, list);
  } else if (Array.isArray(history)) {
    section('変更履歴', makeElement(doc, 'p', { className: 'bb-graph-empty', text: 'この記録は、まだ変更されていません。' }));
  }
  return details;
}

// ---------------------------------------------------------------------------
// Layout

/** Moves focus back to a ledger row after the ledger was drawn again (a browser DOM only). */
export function focusLedgerRow(root, key) {
  if (typeof root?.querySelectorAll !== 'function') return;
  const row = [...root.querySelectorAll('.bb-ws-ledger-row[data-key]')].find((candidate) => candidate.getAttribute('data-key') === key);
  row?.focus?.({ preventScroll: true });
}

/** The page context the host passes: breadcrumb and source label. */
/**
 * The host's own guidance for a Graph with nothing registered, `{ label?, text }`, in place of the
 * local `brainbase onboard:*` commands (another host's Graph is not filled by this Mac's CLI).
 */
export function graphHostEmptyNotice(doc, notice) {
  if (!notice || typeof notice !== 'object' || Array.isArray(notice) || !notice.text) return null;
  const label = typeof notice.label === 'string' && notice.label.trim() ? notice.label.trim() : '未登録';
  return workspaceNotice(doc, { label, text: notice.text, tone: 'info', role: 'status' });
}

export function graphPageContext(page) {
  const crumbs = Array.isArray(page?.crumbs) ? page.crumbs.filter((crumb) => typeof crumb === 'string' && crumb) : [];
  return { crumbs, source: textOrNull(page?.source) };
}

/**
 * Puts a screen's workspace in `root` and its selected item in `rail`.  A host
 * without a right rail (no `rail`) gets the rail content after the workspace,
 * inside `root`, so the screen still works there.
 */
export function createGraphLayout(doc, { root, rail, label, className, contractVersion }) {
  return Object.freeze({
    inline: !rail,
    render(workspaceChildren, railChildren) {
      const surface = makeElement(doc, 'section', {
        className: `bb-graph ${className}`,
        attrs: { 'data-contract-version': contractVersion, 'aria-label': label },
      });
      surface.append(...workspaceChildren.filter(Boolean));
      const detail = makeElement(doc, 'div', { className: `bb-graph-rail ${className}-rail` });
      detail.append(...railChildren.filter(Boolean));
      // A view with nothing for the rail (its detail is inside the workspace) draws no inline rail.
      if (!rail && !railChildren.some(Boolean)) {
        root.replaceChildren(surface);
        return;
      }
      if (rail) {
        root.replaceChildren(surface);
        rail.replaceChildren(detail);
        return;
      }
      const inline = makeElement(doc, 'aside', { className: 'bb-graph-rail-inline', attrs: { 'aria-label': '選択中の項目' } });
      inline.append(detail);
      root.replaceChildren(surface, inline);
    },
  });
}

// ---------------------------------------------------------------------------
// Provenance and history

/** Plain-Japanese provenance: kind, and the source record it resolves to. */
/** Keys of a structured source the page may show; anything else in a host's source record stays hidden. */
const SOURCE_ENTRY_TEXT_KEYS = Object.freeze(['label', 'title', 'kind', 'ref', 'path']);
/** The most characters one shown source value may take, the ellipsis included. */
const SOURCE_TEXT_LIMIT = 160;
const SOURCE_TEXT_KEEP = SOURCE_TEXT_LIMIT - 1;

/** A source value on one line, or null; C0 and C1 control characters and DEL (newlines included) never reach the page. */
function flatSourceText(value) {
  const text = textOrNull(value);
  if (!text) return null;
  return textOrNull(text.replace(/[\u0000-\u001f\u007f-\u009f]+/gu, ' '));
}

/**
 * A shown text within the source limit, counted in Unicode code points so an
 * emoji or other astral character is never split: 160 or fewer stay whole, a
 * longer text keeps 159 code points and gains the ellipsis.
 */
function clipSourceText(text) {
  const points = Array.from(text);
  return points.length > SOURCE_TEXT_LIMIT ? `${points.slice(0, SOURCE_TEXT_KEEP).join('')}…` : text;
}

/** A short, single-line text of a source value, or null; objects and other types are never dumped. */
function sourceText(value) {
  const flat = flatSourceText(value);
  return flat ? clipSourceText(flat) : null;
}

/**
 * An `http:` / `https:` URL as shown text, or null; any other scheme
 * (javascript:, data:, file:) is dropped.  The whole value is parsed and
 * normalized first (non-ASCII is percent-encoded), and only the final text is
 * cut: a URL of 160 characters or fewer stays whole; a longer one keeps at most
 * 159 characters, dropping a `%XX` escape that would straddle that boundary,
 * and gains the ellipsis, so what is shown is at most 160 and is never a link.
 */
export function safeSourceUrl(value) {
  const text = flatSourceText(value);
  if (!text) return null;
  let href;
  try {
    const url = new URL(text);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    href = url.href;
  } catch {
    return null;
  }
  if (href.length <= SOURCE_TEXT_LIMIT) return href;
  let cut = SOURCE_TEXT_KEEP;
  const escape = href.lastIndexOf('%', cut - 1);
  if (escape >= 0 && escape > cut - 3) cut = escape;
  return `${href.slice(0, cut)}…`;
}

function sourceDay(value) {
  return formatDay(value) ?? (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/u.test(value) ? value : null);
}

/**
 * One allowlisted source entry of an organization Graph record as plain text:
 * its label (or title), then kind / ref / path, a safe URL and the day it was
 * recorded (`recorded_at` only; a camelCase `recordedAt` is not an allowed key
 * and never replaces it).  Unknown keys and nested values are not read.
 */
export function sourceEntryText(entry) {
  if (typeof entry === 'string') return sourceText(entry);
  if (!isRecord(entry)) return null;
  const [label, title, kind, ref, path] = SOURCE_ENTRY_TEXT_KEYS.map((key) => sourceText(entry[key]));
  const parts = [kind, ref, path, safeSourceUrl(entry.url), sourceDay(entry.recorded_at)].filter(Boolean);
  const head = label ?? title ?? parts.shift() ?? null;
  if (!head) return null;
  return parts.length > 0 ? `${head}（${parts.join('、')}）` : head;
}

export function provenanceSummary(provenance) {
  // Own keys only, so a kind such as `constructor` is shown as recorded text, never read from the prototype.
  const kind = ownLabel(GRAPH_SOURCE_KIND_LABELS, provenance?.sourceKind) ?? (textOrNull(provenance?.sourceKind) ?? '記録なし');
  // A host that says the record has no source (`sourceStatus: 'missing'`) is shown as such, never as a plain kind.
  if (provenance?.sourceStatus === 'missing') {
    const where = provenance?.sourceKind === 'organization_graph' ? '組織のGraph記録' : `${kind}の記録`;
    return { kind: '未登録', reference: where, unresolved: false, missing: true };
  }
  const reference = isRecord(provenance?.reference) ? provenance.reference : { status: 'none' };
  if (reference.status === 'resolved' && reference.kind === 'organization_graph_record') {
    const sources = Array.isArray(reference.sources) ? reference.sources.map(sourceEntryText).filter(Boolean) : [];
    return { kind, reference: sources.length > 0 ? sources.join('、') : null, unresolved: false };
  }
  if (reference.status === 'unresolved') {
    return { kind, reference: `出典 ${String(reference.sourceId)}（未解決）`, unresolved: true };
  }
  if (reference.status !== 'resolved') return { kind, reference: null, unresolved: false };
  if (reference.kind === 'extracted_candidate') {
    return { kind, reference: `取り込み候補「${reference.label ?? reference.candidateId}」（${reference.file}）`, unresolved: false };
  }
  if (reference.kind === 'onboarding_run_candidate') {
    const review = REVIEW_STATUS_LABELS[reference.reviewStatus] ?? reference.reviewStatus;
    return {
      kind,
      reference: `オンボーディングの候補「${reference.label ?? reference.candidateId}」（実行 ${reference.runId}${review ? `、${review}` : ''}、${reference.file}）`,
      unresolved: false,
    };
  }
  if (reference.kind === 'graph_correction') {
    return { kind, reference: `訂正 ${formatDay(reference.at) ?? ''}「${reference.reason}」（${reference.file}）`, unresolved: false };
  }
  return { kind, reference: null, unresolved: false };
}

export function renderProvenance(doc, provenance) {
  const summary = provenanceSummary(provenance);
  const wrap = makeElement(doc, 'span', { className: 'bb-graph-source' });
  wrap.append(badge(doc, summary.kind, 'muted'));
  if (summary.reference) {
    wrap.append(makeElement(doc, 'span', { className: `bb-graph-source-ref${summary.unresolved ? ' is-unresolved' : ''}`, text: summary.reference }));
  }
  return wrap;
}

export function renderCorrectionHistory(doc, history, { presentation } = {}) {
  if (!Array.isArray(history) || history.length === 0) return null;
  const details = makeElement(doc, presentation === 'inline' ? 'div' : 'details', { className: 'bb-graph-history' });
  if (presentation !== 'inline') details.append(makeElement(doc, 'summary', { text: `変更履歴（${history.length}件）` }));
  const list = makeElement(doc, 'ol', { className: 'bb-graph-history-list' });
  for (const record of history) {
    if (!isRecord(record)) continue;
    const fields = Array.isArray(record.changedFields) ? record.changedFields.map((field) => FIELD_LABELS[field] ?? field).join('・') : '';
    list.append(makeElement(doc, 'li', {
      text: `${formatDateTime(record.at)} ${record.kind === 'update_entity' && fields ? `${fields}を変更` : `${CORRECTION_KIND_LABELS[record.kind] ?? '変更'}${fields ? `（${fields}）` : ''}`}。理由: ${String(record.reason ?? '')}`,
    }));
  }
  details.append(list);
  return details;
}

// ---------------------------------------------------------------------------
// Correction form

/** Form values of an entity or relation, from a read view or a raw stored record. */
export function graphRecordValues(record) {
  const metadata = isRecord(record?.metadata) ? record.metadata : {};
  const pick = (value) => (typeof value === 'string' ? value : '');
  return {
    name: pick(record?.name),
    aliases: Array.isArray(record?.aliases) ? record.aliases.filter((alias) => typeof alias === 'string').join('、') : '',
    summary: pick(record?.summary),
    validFrom: formatDay(record?.validFrom) ?? '',
    validTo: formatDay(record?.validTo) ?? '',
    goal: pick(typeof record?.goal === 'string' ? record.goal : metadata.goal),
    status: pick(typeof record?.status === 'string' && record?.type === 'project' ? record.status : metadata.status),
    // Keep the raw value in form state for exact comparison; renderers below
    // always replace it with a short summary and never put the data URL in text.
    icon: typeof metadata.icon === 'string' ? metadata.icon : '',
    role: pick(record?.role),
    context: pick(record?.context),
  };
}

function displayValue(field, value) {
  if (field === 'validFrom' || field === 'validTo') return value ? value : 'なし';
  if (field === 'icon') {
    const summary = projectIconSummary(value);
    return summary ? `${projectIconMimeLabel(summary.mimeType)}（${Math.ceil(summary.bytes / 1024)}KiB）` : '未登録';
  }
  return value ? value : '未記入';
}

function valueRows(doc, record, fields) {
  const values = graphRecordValues(record);
  return fields.map((field) => [
    GRAPH_CORRECTION_FIELDS[field]?.label ?? FIELD_LABELS[field] ?? field,
    field === 'icon' ? renderIconValue(doc, values[field], record?.name) : displayValue(field, values[field]),
  ]);
}

function renderValues(doc, record, fields, leadingRows = []) {
  return facts(doc, [...leadingRows, ...valueRows(doc, record, fields)], 'bb-graph-facts');
}

function renderIconValue(doc, value, name) {
  const summary = projectIconSummary(value);
  const wrap = makeElement(doc, 'span', { className: 'bb-graph-icon-value' });
  wrap.append(renderProjectIcon(doc, value, name, { size: 'sm' }), makeElement(doc, 'span', {
    text: summary ? `${projectIconMimeLabel(summary.mimeType)}（${Math.ceil(summary.bytes / 1024)}KiB）` : '未登録',
  }));
  return wrap;
}

function splitAliases(value) {
  const seen = [];
  for (const part of String(value).split(/[、,，\n]/u)) {
    const alias = part.trim();
    if (alias && !seen.includes(alias)) seen.push(alias);
  }
  return seen;
}

/** Relation choices a correction can add from or to an entity of this type. */
export function newRelationOptions(anchorType, allowed = Object.keys(GRAPH_NEW_RELATIONS)) {
  return allowed.flatMap((id) => {
    const definition = GRAPH_NEW_RELATIONS[id];
    if (!definition) return [];
    if (definition.from === anchorType) return [{ id, anchorIs: 'from', counterpartType: definition.to }];
    if (definition.to === anchorType) return [{ id, anchorIs: 'to', counterpartType: definition.from }];
    return [];
  });
}

/**
 * Turns the form into a correction request.  Only fields the owner changed
 * from what the form first showed are sent, so a value someone else saved in
 * an untouched field is never overwritten.
 */
export function buildCorrectionRequest(form) {
  const reason = String(form.reason ?? '').trim();
  if (!reason) return { ok: false, message: GRAPH_CORRECTION_ERROR_MESSAGES.correction_reason_required };
  if (/[\r\n]/u.test(reason) || reason.length > 500) return { ok: false, message: GRAPH_CORRECTION_ERROR_MESSAGES.correction_reason_invalid };

  if (form.kind === 'create_edge') {
    const option = form.relationOptions.find((candidate) => candidate.id === form.draft.relation);
    if (!option) return { ok: false, message: '関わり方を選んでください。' };
    const counterpartId = String(form.draft.counterpartId ?? '');
    if (!counterpartId) return { ok: false, message: '相手を選んでください。' };
    const edge = {
      fromId: option.anchorIs === 'from' ? form.anchor.id : counterpartId,
      relation: option.id,
      toId: option.anchorIs === 'from' ? counterpartId : form.anchor.id,
    };
    const role = String(form.draft.role ?? '').trim();
    const context = String(form.draft.context ?? '').trim();
    if (role) edge.role = role;
    if (context) edge.context = context;
    if (form.draft.validFrom) {
      const validFrom = dayToRfc3339(form.draft.validFrom);
      if (!validFrom) return { ok: false, message: '開始日の形式が正しくありません。' };
      edge.validFrom = validFrom;
    }
    return { ok: true, body: { kind: 'create_edge', reason, edge } };
  }

  if (form.kind === 'create_entity') {
    const type = String(form.draft.type ?? '');
    if (!form.entityTypes.includes(type)) return { ok: false, message: '作る記録の種類を選んでください。' };
    const name = String(form.draft.name ?? '').trim();
    if (!name) return { ok: false, message: GRAPH_CORRECTION_ERROR_MESSAGES.correction_name_required };
    const entity = { type, name };
    if (form.projects.length > 0) {
      const projectCode = String(form.draft.projectCode ?? '');
      if (!form.projects.some((project) => project.code === projectCode)) return { ok: false, message: '人を加えるプロジェクトを選んでください。' };
      entity.projectCode = projectCode;
    }
    if (type === 'org' && Array.isArray(form.companyHomeOptions) && form.companyHomeOptions.length > 0) {
      const homeCompanyId = String(form.draft.homeCompanyId ?? '');
      if (!form.companyHomeOptions.some((option) => option.id === homeCompanyId)) {
        return { ok: false, message: '保存先の基準組織を選んでください。' };
      }
      entity.homeCompanyId = homeCompanyId;
    }
    const aliases = splitAliases(form.draft.aliases ?? '').filter((alias) => alias !== name);
    const summary = String(form.draft.summary ?? '').trim();
    if (aliases.length > 0) entity.aliases = aliases;
    if (summary) entity.summary = summary;
    if (form.draft.validFrom) {
      const validFrom = dayToRfc3339(form.draft.validFrom);
      if (!validFrom) return { ok: false, message: '開始日の形式が正しくありません。' };
      entity.validFrom = validFrom;
    }
    return { ok: true, body: { kind: 'create_entity', reason, entity } };
  }

  const changes = {};
  for (const field of form.fields) {
    if (field === 'icon') {
      const before = form.original[field] ?? '';
      const after = form.draft[field] ?? '';
      if (after === before) continue;
      const parsed = validateProjectIconDataUrl(after === '' ? null : after);
      if (!parsed.ok) return { ok: false, message: parsed.message };
      changes.icon = parsed.value;
      continue;
    }
    const before = String(form.original[field] ?? '');
    const after = String(form.draft[field] ?? '');
    if (after.trim() === before.trim()) continue;
    if (field === 'validFrom' || field === 'validTo') {
      if (after.trim() === '') {
        changes[field] = null;
        continue;
      }
      const value = dayToRfc3339(after.trim());
      if (!value) return { ok: false, message: `${GRAPH_CORRECTION_FIELDS[field].label}の形式が正しくありません。` };
      changes[field] = value;
    } else if (field === 'aliases') {
      changes.aliases = splitAliases(after);
    } else if (field === 'name') {
      if (!after.trim()) return { ok: false, message: '名前は空にできません。' };
      changes.name = after.trim();
    } else {
      changes[field] = after.trim() === '' ? null : after.trim();
    }
  }
  if (Object.keys(changes).length === 0) return { ok: false, message: GRAPH_CORRECTION_ERROR_MESSAGES.correction_no_change };
  const body = form.kind === 'update_entity'
    ? { kind: 'update_entity', entityId: form.targetId, expectedDigest: form.expectedDigest, reason, changes }
    : { kind: 'update_edge', edgeId: form.targetId, expectedDigest: form.expectedDigest, reason, changes };
  return { ok: true, body };
}

function readBackFields(form, payload) {
  if (form.kind === 'create_edge') return ['role', 'context', 'validFrom', 'validTo'];
  if (form.kind === 'create_entity') return ['name', 'aliases', 'summary', 'validFrom'];
  const changed = Array.isArray(payload?.correction?.changedFields) ? payload.correction.changedFields : [];
  const fields = changed.map((field) => field.replace(/^metadata\./u, '')).filter((field) => GRAPH_CORRECTION_FIELDS[field]);
  return fields.length > 0 ? fields : form.fields;
}

/** What a new record is, as rows shown before its values. */
function createdEntityRows(form, record) {
  const project = form.projects.find((candidate) => candidate.code === form.draft.projectCode);
  const homeCompany = Array.isArray(form.companyHomeOptions)
    ? form.companyHomeOptions.find((candidate) => candidate.id === form.draft.homeCompanyId)
    : null;
  return [
    ['種類', form.typeNames[record?.type] ?? typeLabel(record?.type)],
    ...(project ? [['関わるプロジェクト', project.name ?? project.code]] : []),
    ...(homeCompany ? [['保存先の基準組織', homeCompany.name]] : []),
  ];
}

/** What a new relation connects, as rows shown before its values. */
function createdRows(form, record) {
  const counterpartId = record?.fromId === form.anchor.id ? record?.toId : record?.fromId;
  const counterpart = form.candidates?.items?.find((entity) => entity.id === counterpartId);
  const relation = form.relationNames[record?.relation] ?? relationLabel(record?.relation);
  return [
    [form.relationLabel, relation],
    ['相手', counterpart ? counterpart.name : String(counterpartId ?? '')],
  ];
}

function mcpNote(payload) {
  const tools = Array.isArray(payload?.appliesTo) && payload.appliesTo.length > 0 ? payload.appliesTo : DEFAULT_APPLIES_TO;
  return `次にMCPの ${tools.join('・')} を使うときから、この内容が使われます。`;
}

function fieldControl(doc, form, field, callbacks, { appearance } = {}) {
  const definition = GRAPH_CORRECTION_FIELDS[field];
  const id = `${form.formId}-${field}`;
  const wrap = makeElement(doc, 'div', { className: 'bb-graph-field' });
  wrap.append(makeElement(doc, 'label', { text: definition.label, attrs: { for: id } }));
  if (definition.control === 'project-icon') {
    const input = makeElement(doc, 'input', { attrs: {
      id,
      name: field,
      type: 'file',
      accept: 'image/png,image/jpeg,image/webp',
    } });
    input.addEventListener('change', (event) => callbacks.onIconFile(event?.target?.files?.[0] ?? null));
    const preview = makeElement(doc, 'div', { className: 'bb-graph-icon-picker' });
    preview.append(renderProjectIcon(doc, form.draft[field], form.recordName ?? form.subject ?? 'プロジェクト', { size: 'md' }));
    const summary = projectIconSummary(form.draft[field]);
    preview.append(makeElement(doc, 'span', {
      className: 'bb-graph-icon-picker-state',
      text: summary ? `${projectIconMimeLabel(summary.mimeType)}（${Math.ceil(summary.bytes / 1024)}KiB）` : '未登録',
    }));
    if (form.draft[field]) {
      preview.append(button(doc, 'アイコンを外す', () => callbacks.onInput(field, null), { className: 'bb-ws-button is-quiet' }));
    }
    if (appearance === 'quiet') {
      input.hidden = true;
      preview.append(workspaceButton(doc, { text: '画像を選ぶ', size: 'compact', onClick: () => input.click?.() }));
    }
    wrap.append(input, preview);
    if (form.fieldErrors?.[field]) wrap.append(makeElement(doc, 'small', { className: 'bb-graph-field-error', text: form.fieldErrors[field], attrs: { role: 'alert' } }));
    if (definition.help) wrap.append(makeElement(doc, 'small', { className: 'bb-graph-help', text: definition.help }));
    return appearance === 'quiet' ? quietCorrectionField(doc, wrap, { id, label: definition.label, top: true }) : wrap;
  }
  const control = definition.control === 'textarea'
    ? makeElement(doc, 'textarea', { attrs: { id, name: field, rows: 3, maxlength: definition.max } })
    : makeElement(doc, 'input', { attrs: { id, name: field, type: definition.control === 'date' ? 'date' : 'text', maxlength: definition.max } });
  control.value = String(form.draft[field] ?? '');
  const update = (event) => callbacks.onInput(field, event?.target?.value ?? control.value);
  control.addEventListener('input', update);
  control.addEventListener('change', update);
  wrap.append(control);
  if (definition.help) wrap.append(makeElement(doc, 'small', { className: 'bb-graph-help', text: definition.help }));
  return appearance === 'quiet' ? quietCorrectionField(doc, wrap, { id, label: definition.label, top: definition.control === 'textarea' || Boolean(definition.help) }) : wrap;
}

function quietCorrectionField(doc, wrap, { id, label, top = false, required = false }) {
  const slot = makeElement(doc, 'div', { className: 'bb-graph-field-control' });
  for (const child of Array.from(wrap.children).slice(1)) slot.append(child);
  const row = workspaceFormRow(doc, { label, labelFor: id, control: slot, appearance: 'quiet', top, required });
  row.className += ' bb-graph-quiet-field'; return row;
}

function reasonControl(doc, form, callbacks, { appearance } = {}) {
  const id = `${form.formId}-reason`;
  const wrap = makeElement(doc, 'div', { className: 'bb-graph-field is-reason' });
  wrap.append(makeElement(doc, 'label', { text: '理由（1文、必須）', attrs: { for: id } }));
  const control = makeElement(doc, 'input', {
    attrs: { id, name: 'reason', type: 'text', required: true, maxlength: 500, placeholder: appearance === 'quiet' ? '1文で書いてください' : '例: 役割が変わったため。', 'aria-required': 'true' },
  });
  control.value = String(form.reason ?? '');
  const update = (event) => callbacks.onReason(event?.target?.value ?? control.value);
  control.addEventListener('input', update);
  control.addEventListener('change', update);
  wrap.append(control, makeElement(doc, 'small', { className: 'bb-graph-help', text: '変更の理由は履歴に残り、あとから「いつ何を変えたか」をたどれます。' }));
  return appearance === 'quiet' ? quietCorrectionField(doc, wrap, { id, label: '理由', required: true, top: true }) : wrap;
}

function selectControl(doc, { id, name, label, options, value, onChange, disabled = false, required = false }) {
  const wrap = makeElement(doc, 'div', { className: 'bb-graph-field' });
  wrap.append(makeElement(doc, 'label', { text: label, attrs: { for: id } }));
  const select = makeElement(doc, 'select', { attrs: { id, name, disabled, ...(required ? { required: true, 'aria-required': 'true' } : {}) } });
  for (const option of options) {
    const element = makeElement(doc, 'option', { text: option.label, attrs: { value: option.value } });
    if (option.value === value) {
      element.setAttribute('selected', 'selected');
      element.selected = true;
    }
    select.append(element);
  }
  select.value = value;
  const update = (event) => onChange(event?.target?.value ?? select.value);
  select.addEventListener('change', update);
  select.addEventListener('input', update);
  wrap.append(select);
  return wrap;
}

function candidateOptionLabel(entity) {
  const aliases = Array.isArray(entity.aliases) && entity.aliases.length > 0 ? `（${entity.aliases.join('、')}）` : '';
  return `${entity.name}${aliases}${entity.active === false ? '（終了）' : ''}`;
}

function renderCreateFields(doc, form, callbacks) {
  const group = makeElement(doc, 'div', { className: 'bb-graph-fields' });
  const option = form.relationOptions.find((candidate) => candidate.id === form.draft.relation) ?? form.relationOptions[0];
  group.append(selectControl(doc, {
    id: `${form.formId}-relation`,
    name: 'relation',
    label: form.relationLabel,
    value: form.draft.relation,
    options: form.relationOptions.map((candidate) => ({
      value: candidate.id,
      label: `${form.relationNames[candidate.id] ?? relationLabel(candidate.id)}（${GRAPH_RELATION_LABELS[candidate.id]?.meaning ?? candidate.id}）`,
    })),
    onChange: callbacks.onRelation,
  }));

  const counterpartLabel = typeLabel(option.counterpartType);
  const search = makeElement(doc, 'div', { className: 'bb-graph-field bb-graph-candidate-search' });
  const searchId = `${form.formId}-candidate-q`;
  search.append(makeElement(doc, 'label', { text: `${counterpartLabel}を名前で絞り込む`, attrs: { for: searchId } }));
  const row = makeElement(doc, 'div', { className: 'bb-graph-inline' });
  const query = makeElement(doc, 'input', { attrs: { id: searchId, name: 'candidateQuery', type: 'search', maxlength: 200 } });
  query.value = String(form.candidates.query ?? '');
  const updateQuery = (event) => { form.candidates.query = event?.target?.value ?? query.value; };
  query.addEventListener('input', updateQuery);
  query.addEventListener('change', updateQuery);
  row.append(query, button(doc, '探す', () => callbacks.onSearchCandidates(form.candidates.query)));
  search.append(row);
  group.append(search);

  const candidates = form.candidates;
  if (candidates.state === 'ok') {
    const options = [{ value: '', label: `${counterpartLabel}を選んでください` }, ...candidates.items.map((entity) => ({ value: entity.id, label: candidateOptionLabel(entity) }))];
    group.append(selectControl(doc, {
      id: `${form.formId}-counterpart`,
      name: 'counterpartId',
      label: `相手（${counterpartLabel}）`,
      value: String(form.draft.counterpartId ?? ''),
      options,
      onChange: (value) => callbacks.onInput('counterpartId', value),
    }));
    if (candidates.items.length === 0) {
      group.append(notice(doc, 'muted', `条件に合う${counterpartLabel}がいません。まだ登録していない場合は、CLIやMCPで先に登録してください。`));
    }
    if (candidates.truncated) group.append(notice(doc, 'muted', `候補が多いため、先頭の${candidates.items.length}件だけを出しています。名前で絞り込んでください。`));
  } else {
    const holder = makeElement(doc, 'div', { className: 'bb-graph-candidate-state' });
    renderGraphReadState(doc, holder, candidates, { onRetry: () => callbacks.onSearchCandidates(candidates.query), loadingText: `${counterpartLabel}の候補を読み込んでいます。` });
    group.append(holder);
  }

  for (const field of ['role', 'context', 'validFrom']) group.append(fieldControl(doc, form, field, callbacks));
  return group;
}

function renderCreateEntityFields(doc, form, callbacks) {
  const group = makeElement(doc, 'div', { className: 'bb-graph-fields' });
  if (form.entityTypes.length > 1) {
    group.append(selectControl(doc, {
      id: `${form.formId}-type`,
      name: 'type',
      label: '種類',
      value: form.draft.type,
      options: form.entityTypes.map((type) => ({ value: type, label: form.typeNames[type] ?? typeLabel(type) })),
      onChange: (value) => callbacks.onInput('type', value),
    }));
  }
  if (form.projects.length > 0) {
    group.append(selectControl(doc, {
      id: `${form.formId}-project`,
      name: 'projectCode',
      label: '関わるプロジェクト',
      value: String(form.draft.projectCode ?? ''),
      options: [
        { value: '', label: 'プロジェクトを選んでください' },
        ...form.projects.map((project) => ({ value: project.code, label: project.name ?? project.code })),
      ],
      onChange: (value) => callbacks.onInput('projectCode', value),
    }));
    group.append(notice(doc, 'muted', '人はこのプロジェクトの関係者として記録されます。会社への所属は、作った後に加えてください。'));
  }
  if (form.draft.type === 'org' && Array.isArray(form.companyHomeOptions) && form.companyHomeOptions.length > 0) {
    group.append(selectControl(doc, {
      id: `${form.formId}-home-company`,
      name: 'homeCompanyId',
      label: '保存先の基準組織（必須）',
      required: true,
      value: String(form.draft.homeCompanyId ?? ''),
      options: [
        { value: '', label: '選択してください' },
        ...form.companyHomeOptions.map((option) => ({ value: option.id, label: companyHomeOptionLabel(option) })),
      ],
      onChange: (value) => callbacks.onInput('homeCompanyId', value),
    }));
    group.append(notice(doc, 'muted', '複数の会社に所属しているため、自動では決めません。この会社を記録する基準組織を選んでください。'));
  }
  for (const field of form.fields) group.append(fieldControl(doc, form, field, callbacks));
  return group;
}

/** The projects a host offers for a new person, as `{ code, name }`, without duplicates. */
function creationProjects(projects) {
  const seen = new Set();
  return (Array.isArray(projects) ? projects : []).flatMap((project) => {
    const code = typeof project?.code === 'string' ? project.code.trim() : '';
    if (!code || seen.has(code)) return [];
    seen.add(code);
    const name = typeof project.name === 'string' && project.name.trim() ? project.name.trim() : null;
    return [{ code, name }];
  });
}

/** The writable home organizations a host offers for a new company, without duplicates. */
function creationCompanyHomeOptions(options) {
  const seen = new Set();
  return (Array.isArray(options) ? options : []).flatMap((option) => {
    if (!isRecord(option)) return [];
    const id = typeof option.id === 'string' ? option.id.trim() : '';
    if (!id || seen.has(id)) return [];
    seen.add(id);
    const name = typeof option.name === 'string' && option.name.trim() ? option.name.trim() : id;
    const projectCode = typeof option.projectCode === 'string' && option.projectCode.trim() ? option.projectCode.trim() : undefined;
    const normalized = { id, name };
    if (projectCode) normalized.projectCode = projectCode;
    if (option.isTenantGraphOrg === true) normalized.isTenantGraphOrg = true;
    return [normalized];
  });
}

function companyHomeOptionLabel(option) {
  return option.isTenantGraphOrg === true ? `${option.name}（組織設定の基準組織）` : option.name;
}

/**
 * The correction panel.  `form` is the state held by `createGraphCorrection`;
 * callbacks are the controller's handlers.
 */
export function renderCorrectionPanel(doc, form, callbacks, { appearance, showHeading = true } = {}) {
  const panel = makeElement(doc, 'section', { className: `bb-graph-correction is-${form.phase}${appearance === 'inline' ? ' bb-graph-correction--inline bb-ws-settings-inline' : ''}`, attrs: { 'aria-label': form.title, tabindex: '-1' } });
  const head = makeElement(doc, 'div', { className: 'bb-graph-correction-head' });
  head.append(makeElement(doc, 'h3', { text: form.title }));
  if (form.subject) head.append(makeElement(doc, 'p', { className: 'bb-graph-lead', text: form.subject }));
  if (showHeading) panel.append(head);

  if (form.phase === 'saved') {
    const payload = form.saved;
    const verified = payload?.readback?.verified === true && payload?.readback?.historyRecorded === true;
    panel.append(notice(doc, verified ? 'success' : 'warning', verified
      ? '保存しました。保存後に読み直し、保存した内容と一致することを確かめました。理由と前後の内容は履歴に残しました。'
      : '保存の応答はありましたが、読み直しを確かめられませんでした。読み直して確かめてください。', verified ? 'status' : 'alert'));
    const readBack = makeElement(doc, 'div', { className: 'bb-graph-readback', attrs: { 'aria-label': '読み直した内容' } });
    readBack.append(
      makeElement(doc, 'strong', { text: '読み直した内容' }),
      renderValues(doc, payload.record, readBackFields(form, payload), form.kind === 'create_edge'
        ? createdRows(form, payload.record)
        : form.kind === 'create_entity' ? createdEntityRows(form, payload.record) : []),
    );
    panel.append(readBack, notice(doc, 'accent', mcpNote(payload)));
    panel.append(recordDetails(doc, [['記録ID', payload.record?.id], ['保存した内容のdigest', payload.digest], ['訂正ID', payload.correction?.id]]));
    panel.append(button(doc, '閉じる', callbacks.onClose, { className: 'bb-ws-button is-quiet' }));
    return panel;
  }

  if (form.phase === 'conflict') {
    const exists = form.conflictCode === 'edge_already_exists';
    const entityExists = form.conflictCode === 'entity_already_exists';
    panel.append(notice(doc, 'warning', entityExists
      ? '同じ名前の記録がすでにあるため、作りませんでした。今の記録を下に示します。同じ人や会社なら、今の記録を使ってください（終わっている記録は、終了日を消すと戻せます）。入力は残しています。'
      : exists
        ? 'この関わりはすでに登録されているため、加えませんでした。今の内容を下に示します。終わった関わりをもう一度始めるときは、その関わりの終了日を消してください。入力は残しています。'
        : 'ほかの保存で内容が変わっていたため、保存しませんでした。今の内容を下に示します。入力は残しています。今の内容を確かめてから、もう一度保存してください。', 'alert'));
    const current = makeElement(doc, 'div', { className: 'bb-graph-current', attrs: { 'aria-label': '今の内容' } });
    const fields = exists ? ['role', 'context', 'validFrom', 'validTo'] : entityExists ? ['name', 'aliases', 'summary', 'validFrom', 'validTo'] : form.fields;
    current.append(makeElement(doc, 'strong', { text: '今の内容' }), renderValues(doc, form.current.record, fields, entityExists
      ? [['種類', form.typeNames[form.current.record?.type] ?? typeLabel(form.current.record?.type)]]
      : []));
    current.append(recordDetails(doc, [['記録ID', form.current.record?.id], ['今の内容のdigest', form.current.digest]]));
    panel.append(current);
  } else if (form.message) {
    panel.append(notice(doc, form.message.tone, form.message.text, form.message.tone === 'danger' ? 'alert' : 'status'));
  }

  const formElement = makeElement(doc, 'form', { className: 'bb-graph-form', attrs: { novalidate: true } });
  formElement.addEventListener('submit', (event) => {
    event?.preventDefault?.();
    // Returned so a host (or a test) can wait for the save to finish.
    return callbacks.onSubmit();
  });
  if (form.kind === 'create_edge') {
    formElement.append(renderCreateFields(doc, form, callbacks));
  } else if (form.kind === 'create_entity') {
    formElement.append(renderCreateEntityFields(doc, form, callbacks));
  } else {
    const group = makeElement(doc, 'div', { className: 'bb-graph-fields' });
    for (const field of form.fields) group.append(fieldControl(doc, form, field, callbacks, { appearance: appearance === 'inline' ? 'quiet' : undefined }));
    formElement.append(group);
  }
  formElement.append(reasonControl(doc, form, callbacks, { appearance: appearance === 'inline' ? 'quiet' : undefined }));
  const actions = makeElement(doc, 'div', { className: 'bb-graph-actions' });
  const saving = form.phase === 'saving';
  const iconReadPending = form.iconReadPending === true;
  const iconHasError = Boolean(form.fieldErrors?.icon);
  const submitLabel = saving
    ? '保存しています'
    : iconReadPending
      ? 'アイコンを読み込んでいます'
      : form.phase === 'conflict' && form.conflictCode === 'digest_conflict'
        ? '今の内容に対して保存する'
        : '保存する';
  actions.append(
    makeElement(doc, 'button', {
      className: 'bb-ws-button is-primary',
      text: submitLabel,
      attrs: { type: 'submit', disabled: saving || iconReadPending || iconHasError },
    }),
    button(doc, 'キャンセル', callbacks.onClose, { attrs: { disabled: saving } }),
  );
  if (appearance === 'inline') { const buttons = Array.from(actions.children); actions.replaceChildren(...buttons.reverse()); }
  formElement.append(actions);
  panel.append(formElement);
  return panel;
}

/**
 * Holds one open correction at a time.  `rerender` redraws the owning view;
 * `onSaved(payload, form)` lets it read the saved record back into its lists;
 * `onConflict(form)` lets it refresh what it shows.  `scope` is the host's
 * `correctionScope` (see `graphCorrectionScope`): a correction outside it is
 * not opened, a field outside it is left out of the form, and a request
 * outside it is refused before anything is sent.
 */
export function createGraphCorrection({ client, rerender, onSaved, onConflict, now = () => new Date(), scope } = {}) {
  if (!client) throw new TypeError('client is required');
  const allowed = graphCorrectionScope(scope);
  let form = null;
  let focusPending = false;
  let sequence = 0;
  let revision = 0;
  // A file read can finish after a newer selection, removal, cancellation or
  // form switch.  Invalidate the older read before touching the draft.
  let iconReadGeneration = 0;
  // Label/input ids stay unique when two screens are on one page.
  const idPrefix = `bb-graph-form-${Math.random().toString(36).slice(2, 8)}`;
  const redraw = () => { revision += 1; rerender?.(); };

  function baseForm(kind, extra) {
    sequence += 1;
    iconReadGeneration += 1;
    focusPending = true;
    return {
      kind,
      formId: `${idPrefix}-${sequence}`,
      phase: 'editing',
      message: null,
      fieldErrors: {},
      iconReadPending: false,
      reason: '',
      current: null,
      conflictCode: null,
      saved: null,
      ...extra,
    };
  }

  async function searchCandidates(query = '') {
    if (!form || form.kind !== 'create_edge') return;
    const target = form;
    const option = target.relationOptions.find((candidate) => candidate.id === target.draft.relation) ?? target.relationOptions[0];
    target.candidates = { state: 'loading', items: [], query };
    redraw();
    const result = await client.read('/search', { q: query, type: option.counterpartType, limit: 100 });
    if (form !== target) return;
    if (result.state === 'ok' && Array.isArray(result.payload.results) && result.payload.results.every(isEntityView)) {
      target.candidates = {
        state: 'ok',
        items: result.payload.results.filter((entity) => entity.id !== target.anchor.id && entity.type === option.counterpartType),
        truncated: result.payload.truncated === true,
        query,
      };
    } else if (result.state === 'ok') {
      target.candidates = { state: 'invalid', reason: '応答の形式が不正です', query };
    } else {
      target.candidates = { ...result, query };
    }
    redraw();
  }

  const callbacks = {
    onInput(field, value) {
      if (form) {
        if (field === 'icon') {
          iconReadGeneration += 1;
          form.iconReadPending = false;
          form.fieldErrors.icon = null;
          form.message = null;
        }
        form.draft[field] = value;
        if (field === 'icon' || (field === 'type' && form.kind === 'create_entity' && form.companyHomeOptions?.length > 0)) redraw();
      }
    },
    async onIconFile(file) {
      const generation = ++iconReadGeneration;
      const target = form;
      if (!target || target.kind === 'create_edge') return;
      // Selecting the file input and then cancelling is a no-op; keep the
      // current draft and any already selected icon intact.
      if (!file) {
        target.iconReadPending = false;
        target.fieldErrors.icon = null;
        target.message = null;
        redraw();
        return;
      }
      target.iconReadPending = false;
      target.message = null;
      if (typeof file.size === 'number' && file.size > PROJECT_ICON_MAX_BYTES) {
        target.fieldErrors.icon = `アイコンは${Math.floor(PROJECT_ICON_MAX_BYTES / 1024)}KiB以下にしてください。`;
        redraw();
        return;
      }
      if (typeof file.type !== 'string' || !PROJECT_ICON_MIME_TYPES.includes(file.type)) {
        target.fieldErrors.icon = 'アイコンはPNG、JPEG、WebPの画像を選んでください。';
        redraw();
        return;
      }
      target.iconReadPending = true;
      target.fieldErrors.icon = null;
      target.message = null;
      redraw();
      try {
        const value = await readProjectIconFile(file);
        const parsed = validateProjectIconDataUrl(value);
        if (!parsed.ok) throw new Error(parsed.message);
        if (form !== target || iconReadGeneration !== generation) return;
        target.draft.icon = parsed.value;
        target.iconReadPending = false;
        target.message = null;
      } catch (error) {
        if (form !== target || iconReadGeneration !== generation) return;
        target.iconReadPending = false;
        target.fieldErrors.icon = error instanceof Error ? error.message : 'アイコンを読み取れません。';
      }
      if (form === target && iconReadGeneration === generation) redraw();
    },
    onReason(value) {
      if (form) form.reason = value;
    },
    onRelation(value) {
      if (!form || form.kind !== 'create_edge') return;
      const previous = form.relationOptions.find((candidate) => candidate.id === form.draft.relation);
      const next = form.relationOptions.find((candidate) => candidate.id === value);
      if (!next) return;
      form.draft.relation = value;
      if (previous?.counterpartType !== next.counterpartType) {
        form.draft.counterpartId = '';
        void searchCandidates('');
      } else {
        redraw();
      }
    },
    onSearchCandidates: (query) => searchCandidates(query ?? ''),
    onSubmit: () => controller.submit(),
    onClose: () => controller.close(),
  };

  const controller = {
    get form() { return form; },
    get revision() { return revision; },
    get callbacks() { return callbacks; },
    /** Correct an entity.  `fields` limits what the form shows.  Null when the scope allows no field of it. */
    openEntity(record, { fields, title = '記録を編集', subject } = {}) {
      const shown = allowed.entity(record.type) ? allowed.fields(fields ?? graphEntityCorrectionFields(record.type)) : [];
      if (shown.length === 0) return null;
      const values = graphRecordValues(record);
      const original = Object.fromEntries(shown.map((field) => [field, values[field]]));
      form = baseForm('update_entity', {
        title,
        subject: subject ?? `${typeLabel(record.type)}「${record.name}」`,
        recordType: record.type,
        recordName: record.name,
        targetId: record.id,
        expectedDigest: record.digest,
        fields: shown,
        original,
        draft: { ...original },
      });
      redraw();
      return form;
    },
    /** Correct a relation.  `mode`: 'role' (role and context), 'end' (end date, today by default) or 'edit' (all).  Null outside the scope. */
    openEdge(edge, { mode = 'edit', title, subject } = {}) {
      if (!allowed.edges) return null;
      const values = graphRecordValues(edge);
      const fields = mode === 'role' ? ['role', 'context'] : mode === 'end' ? ['validTo'] : ['role', 'context', 'validTo'];
      const original = Object.fromEntries(fields.map((field) => [field, values[field]]));
      const draft = { ...original };
      if (mode === 'end' && !draft.validTo) draft.validTo = localDay(now());
      form = baseForm('update_edge', {
        title: title ?? (mode === 'role' ? '役割を編集' : mode === 'end' ? '関わりを終える' : '関係を編集'),
        subject: subject ?? null,
        targetId: edge.id,
        expectedDigest: edge.digest,
        fields,
        original,
        draft,
      });
      redraw();
      return form;
    },
    /** Add a relation to or from `anchor`.  Null outside the scope or when no relation fits. */
    openCreate(anchor, { relations, relationNames = {}, relationLabel: label = '関係の種類', title = '関係を加える', subject } = {}) {
      const relationOptions = allowed.createEdges ? newRelationOptions(anchor.type, relations) : [];
      if (relationOptions.length === 0) return null;
      form = baseForm('create_edge', {
        title,
        subject: subject ?? `${typeLabel(anchor.type)}「${anchor.name}」`,
        anchor: { id: anchor.id, type: anchor.type, name: anchor.name },
        relationOptions,
        relationNames,
        relationLabel: label,
        fields: ['role', 'context', 'validFrom'],
        original: {},
        draft: { relation: relationOptions[0].id, counterpartId: '', role: '', context: '', validFrom: '' },
        candidates: { state: 'loading', items: [], query: '' },
      });
      void searchCandidates('');
      return form;
    },
    /**
     * Create a person or a company.  `types` lists the kinds offered (only
     * `person` and `org` are created; others are dropped), `typeNames` their
     * labels.  Null outside the scope.
     */
    openCreateEntity({ types = ['person', 'org'], type, typeNames = {}, title = '記録を加える', subject, projects = [], companyHomeOptions = [] } = {}) {
      const entityTypes = allowed.createEntities
        ? types.filter((candidate) => (candidate === 'person' || candidate === 'org') && allowed.entity(candidate))
        : [];
      if (entityTypes.length === 0) return null;
      const fields = ['name', 'aliases', 'summary', 'validFrom'];
      form = baseForm('create_entity', {
        title,
        subject: subject ?? null,
        entityTypes,
        typeNames,
        fields,
        projects: entityTypes.length === 1 && entityTypes[0] === 'person' ? creationProjects(projects) : [],
        companyHomeOptions: entityTypes.includes('org') ? creationCompanyHomeOptions(companyHomeOptions) : [],
        original: Object.fromEntries(fields.map((field) => [field, ''])),
        draft: { type: entityTypes.includes(type) ? type : entityTypes[0], name: '', aliases: '', summary: '', validFrom: '', projectCode: '', homeCompanyId: '' },
      });
      redraw();
      return form;
    },
    close() {
      iconReadGeneration += 1;
      form = null;
      redraw();
    },
    async submit() {
      const target = form;
      if (!target || target.phase === 'saving') return target;
      if (target.fieldErrors?.icon) {
        target.message = { tone: 'danger', text: target.fieldErrors.icon };
        redraw();
        return target;
      }
      if (target.iconReadPending === true) {
        target.message = {
          tone: 'warning',
          text: 'アイコンを読み込んでいます。読み込みが終わってから保存してください。',
        };
        redraw();
        return target;
      }
      const built = buildCorrectionRequest(target);
      if (!built.ok) {
        target.message = { tone: 'danger', text: built.message };
        if (target.phase !== 'conflict') target.phase = 'editing';
        redraw();
        return target;
      }
      if (!withinCorrectionScope(allowed, built.body, target.recordType)) {
        target.phase = 'error';
        target.message = { tone: 'danger', text: GRAPH_CORRECTION_ERROR_MESSAGES.correction_scope_not_allowed };
        redraw();
        return target;
      }
      target.phase = 'saving';
      target.message = null;
      redraw();
      const result = await client.correct(built.body);
      if (form !== target) return target;
      if (result.state === 'saved') {
        target.phase = 'saved';
        target.saved = result.payload;
        focusPending = true;
        redraw();
        await onSaved?.(result.payload, target);
        return target;
      }
      if (result.state === 'conflict') {
        target.phase = 'conflict';
        target.conflictCode = result.code;
        target.current = result.current;
        target.message = null;
        // The owner now sees the current record; the next save is based on it
        // and still sends only the fields the owner changed.  Untouched fields
        // show the current values so the form never suggests reverting them.
        if (target.kind !== 'create_edge' && target.kind !== 'create_entity' && typeof result.current.digest === 'string') {
          target.expectedDigest = result.current.digest;
          const currentValues = graphRecordValues(result.current.record);
          for (const field of target.fields) {
            const touched = String(target.draft[field] ?? '').trim() !== String(target.original[field] ?? '').trim();
            target.original[field] = currentValues[field];
            if (!touched) target.draft[field] = currentValues[field];
          }
        }
        focusPending = true;
        redraw();
        await onConflict?.(target);
        return target;
      }
      target.phase = 'error';
      target.message = { tone: 'danger', text: result.message };
      redraw();
      return target;
    },
    /** The open panel, or null. */
    render(doc, options) {
      if (!form) return null;
      const panel = renderCorrectionPanel(doc, form, callbacks, options);
      if (focusPending) {
        focusPending = false;
        const focus = () => {
          panel.scrollIntoView?.({ block: 'nearest' });
          panel.focus?.({ preventScroll: true });
        };
        if (typeof queueMicrotask === 'function') queueMicrotask(focus);
        else setTimeout(focus, 0);
      }
      return panel;
    },
  };
  return controller;
}
