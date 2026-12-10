/*
 * The resources of a business in the world (world-resource-load.v1, ADR-029).
 *
 * A host may give `businessResources(business)`: how the people's cognitive resources and the AI's
 * token resources stand for one business city.  The answer is checked with the shared contract
 * (`normalizeWorldBusinessResources` from brainbase.world-model-resources.v1); this module never
 * redefines its types or ranges.  The contract module is read only when a host gives resources, so a
 * world without them loads nothing new.
 *
 * Fail-closed: a host that throws, rejects, answers something malformed, or a contract that cannot be
 * read, is shown as 未確認 with its reason, never hidden and never as zero.  A missing value is 未確認;
 * a measured 0 is 0.  `shadow_compute_usd` is an API list-price attribution, not money spent: it is
 * shown on its own row with that note and is never added to any total.
 *
 * Styling is the common parts only (workspace-kit rail blocks and definitions, the token-backed
 * `bb-graph-badge` tones of graph-view-shared.css).  This module adds no CSS.
 */

import { makeWorkspaceElement as el, workspaceDefinition, workspaceNotice, workspaceRailBlock } from '../../workspace-kit.js';

export const WORLD_RESOURCE_LOAD_CONTRACT = 'world-resource-load.v1';

export const RESOURCE_STATE_TEXT = Object.freeze({ healthy: '正常', strained: '注意', overloaded: '逼迫', unconfirmed: '未確認' });
const RESOURCE_STATE_TONES = Object.freeze({ healthy: 'success', strained: 'warning', overloaded: 'danger', unconfirmed: null });
export const SHADOW_COMPUTE_NOTE = 'API 定価換算（実支出ではない）。どの合計にも足しません。';
export const MANAGEMENT_DOMAIN_TEXT = Object.freeze({
  'domain:customer_revenue': '顧客価値・売上',
  'domain:product_build': '製品づくり',
  'domain:internal_ops': '社内運用',
  'domain:rd_exploration': '研究・探索',
});
const READ_FAILURE_TEXT = Object.freeze({
  contract_unavailable: '資源の契約を読めない',
  request_failed: '読み取りに失敗',
});

/** Served next to workspace-kit.js: `/ui/world-model-resources.js` for `/ui/extensions/world/…`. */
export const WORLD_RESOURCE_CONTRACT_URL = new URL('../../world-model-resources.js', import.meta.url).href;

/** The default reader of the shared contract (the world view reads it once, and only when a host gives resources). */
export function loadWorldResourceContract() {
  return import(/* @vite-ignore */ WORLD_RESOURCE_CONTRACT_URL);
}

function failed(reason) {
  return { contract: WORLD_RESOURCE_LOAD_CONTRACT, status: 'failed', human_cognitive: null, ai_token: null, issues: ['host:failed'], reason };
}

function errorReason(error) {
  return error instanceof Error && error.message ? error.message : 'request_failed';
}

/**
 * Ask the host for one business's resources and check the answer.  Never throws: a failure is a
 * `failed` answer with its reason (shown as 未確認).
 */
export async function readBusinessResources(businessResources, business, loadContract = loadWorldResourceContract) {
  let contract;
  try {
    contract = await loadContract();
  } catch {
    return failed('contract_unavailable');
  }
  try {
    return { ...contract.normalizeWorldBusinessResources(await businessResources(business)), reason: null };
  } catch (error) {
    return failed(errorReason(error));
  }
}

/**
 * Ask the host for the four management domains' resources (`domain:customer_revenue` etc.), each
 * checked with the same contract.  Domains outside the four are dropped and counted.  Never throws.
 */
export async function readDomainResources(domainResources, loadContract = loadWorldResourceContract) {
  let contract;
  try {
    contract = await loadContract();
  } catch {
    return { status: 'failed', reason: 'contract_unavailable', domains: [], dropped: 0 };
  }
  try {
    const answer = await domainResources();
    if (!answer || typeof answer !== 'object' || !Array.isArray(answer.domains)) {
      return { status: 'failed', reason: 'invalid_answer', domains: [], dropped: 0 };
    }
    const known = new Set(contract.MANAGEMENT_DOMAIN_KEYS.map((key) => `domain:${key}`));
    const domains = [];
    let dropped = 0;
    for (const entry of answer.domains) {
      const id = entry && typeof entry === 'object' ? entry.id : null;
      if (typeof id !== 'string' || !known.has(id) || domains.some((domain) => domain.id === id)) {
        dropped += 1;
        continue;
      }
      domains.push({ id, resources: contract.normalizeWorldBusinessResources(entry.resources) });
    }
    return { status: 'available', reason: null, domains, dropped };
  } catch (error) {
    return { status: 'failed', reason: errorReason(error), domains: [], dropped: 0 };
  }
}

function stateBadge(doc, state) {
  const known = Object.hasOwn(RESOURCE_STATE_TEXT, state) ? state : 'unconfirmed';
  const tone = RESOURCE_STATE_TONES[known];
  return el(doc, 'span', { className: `bb-graph-badge${tone ? ` is-${tone}` : ''}`, text: RESOURCE_STATE_TEXT[known], attrs: { 'data-resource-state': known } });
}

function measured(value, format) {
  return value === null || value === undefined ? '未確認' : format(value);
}

/** A positive value that rounds to 0 at the shown precision says "未満" so it never reads as a measured 0. */
const belowPrecision = (value, rounded, smallest) => (Number(value) > 0 && rounded === 0 ? smallest : null);
const integer = (value) => belowPrecision(value, Math.round(Number(value)), '1未満') ?? Number(value).toLocaleString('ja-JP', { maximumFractionDigits: 0 });
const decimal = (value) => belowPrecision(value, Math.round(Number(value) * 10), '0.1未満') ?? Number(value).toLocaleString('ja-JP', { maximumFractionDigits: 1 });
const ratio = (value) => belowPrecision(value, Number((value * 100).toFixed(1)), '0.1%未満') ?? `${(value * 100).toFixed(1)}%`;
const usd = (value) => belowPrecision(value, Number(Number(value).toFixed(2)), '$0.01未満') ?? `$${Number(value).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** One resource row: its state, then its main values ("未確認" where a value is missing, 0 where 0 was measured). */
function resourceLine(doc, block, parts) {
  const line = el(doc, 'span');
  line.append(stateBadge(doc, block?.state ?? 'unconfirmed'));
  if (!block) {
    line.append(el(doc, 'small', { text: ' 未接続（0 とは確認できません）' }));
    return line;
  }
  line.append(el(doc, 'small', { text: ` ${parts.map(([label, value, format]) => `${label} ${measured(value, format)}`).join('・')}` }));
  return line;
}

function humanLine(doc, human) {
  return resourceLine(doc, human, [
    ['判断待ち', human?.decision_queue_depth, (value) => `${integer(value)}件`],
    ['覆し率', human?.override_ratio, ratio],
    ['判断の散らばり', human?.fragmentation_hours, (value) => `${decimal(value)}時間/日`],
  ]);
}

function aiLine(doc, ai) {
  return resourceLine(doc, ai, [
    ['消費', ai?.token_consumed, (value) => `${integer(value)} tok`],
    ['空振り率', ai?.waste_ratio, (value) => `${ratio(value)}（下界）`],
    ['入出力比', ai?.input_output_ratio, (value) => `${decimal(value)}:1`],
  ]);
}

/** The list-price attribution on its own row, with the note that it is not money spent. */
function shadowLine(doc, ai) {
  const line = el(doc, 'span', { attrs: { 'data-resource': 'shadow_compute_usd' } });
  line.append(el(doc, 'span', { text: measured(ai?.shadow_compute_usd, usd) }), el(doc, 'small', { text: ` ${SHADOW_COMPUTE_NOTE}` }));
  return line;
}

function unreadableText(result) {
  const reason = READ_FAILURE_TEXT[result.reason] ?? result.reason ?? null;
  const head = result.status === 'not_connected' ? '未接続' : '読めない';
  return `未確認（${head}${reason ? `：${reason}` : ''}）。0 とは確認できません。`;
}

/**
 * The resources block of a business city's rail: 「人の認知資源」 and 「AI のトークン資源」, plus the
 * list-price attribution kept apart.  `result` null means the answer is still being read.
 */
export function resourcesRailBlock(doc, { result }) {
  const title = '資源（人の認知・AIのトークン）';
  if (!result) {
    return workspaceRailBlock(doc, { title, content: { text: '資源を読み込んでいます…' } });
  }
  if (result.status === 'failed' || result.status === 'not_connected') {
    const unconfirmed = (label) => {
      const line = el(doc, 'span', { attrs: { 'data-resource': label } });
      line.append(stateBadge(doc, 'unconfirmed'), el(doc, 'small', { text: ` ${unreadableText(result)}` }));
      return line;
    };
    return workspaceRailBlock(doc, {
      title,
      content: workspaceDefinition(doc, [
        ['人の認知資源', unconfirmed('human_cognitive')],
        ['AI のトークン資源', unconfirmed('ai_token')],
      ]),
    });
  }
  const content = [];
  if (result.status === 'partial') {
    content.push(workspaceNotice(doc, { label: '一部未接続', tone: 'warning', text: '読めていない値は未確認です。0 とは確認できません。' }));
  }
  const human = humanLine(doc, result.human_cognitive);
  human.setAttribute('data-resource', 'human_cognitive');
  const ai = aiLine(doc, result.ai_token);
  ai.setAttribute('data-resource', 'ai_token');
  content.push(workspaceDefinition(doc, [
    ['人の認知資源', human],
    ['AI のトークン資源', ai],
    ['API 定価換算', shadowLine(doc, result.ai_token)],
  ]));
  return workspaceRailBlock(doc, { title, content });
}

/**
 * The four management domains at a glance (`domain:internal_ops` etc.).  Drawn only when the host
 * gives `domainResources`; null otherwise, so nothing is drawn.
 */
export function domainResourcesRailBlock(doc, { result }) {
  if (result === undefined) return null;
  const title = '経営ドメインの資源';
  if (result === null) return workspaceRailBlock(doc, { title, content: { text: '資源を読み込んでいます…' } });
  if (result.status !== 'available') {
    return workspaceRailBlock(doc, { title, content: { text: unreadableText(result) } });
  }
  const pairs = result.domains.map(({ id, resources }) => {
    const value = el(doc, 'span', { attrs: { 'data-domain': id } });
    if (resources.status === 'failed' || resources.status === 'not_connected') {
      value.append(stateBadge(doc, 'unconfirmed'), el(doc, 'small', { text: ` ${unreadableText(resources)}` }));
    } else {
      value.append(
        el(doc, 'small', { text: '人 ' }), stateBadge(doc, resources.human_cognitive?.state ?? 'unconfirmed'),
        el(doc, 'small', { text: ' AI ' }), stateBadge(doc, resources.ai_token?.state ?? 'unconfirmed'),
        ...(resources.status === 'partial' ? [el(doc, 'small', { text: ' 一部未接続' })] : []),
      );
    }
    return [MANAGEMENT_DOMAIN_TEXT[id], value];
  });
  const content = [workspaceDefinition(doc, pairs)];
  if (pairs.length === 0) content.unshift({ text: '経営ドメインの資源は届いていません（0 とは確認できません）。' });
  if (result.dropped > 0) content.push(el(doc, 'small', { text: `扱えない区分 ${result.dropped}件は表示していません。` }));
  return workspaceRailBlock(doc, { title, content });
}
