/* Resource domains in the World Model view (brainbase.world-model-resources.v1, ADR-029). */
import { describe, expect, it } from 'vitest';
import {
  createWorldModelView,
  normalizeWorldModelSection,
  renderWorldModelView,
  resourceDomainOfVariable,
  summarizeResourceDomain,
} from '../../ui/world-model-view.js';
import * as contract from '../../ui/world-model-resources.js';
import { FakeDocument, findAll, jsonResponse, waitFor } from './world-canvas-harness.mjs';

const NOW = '2026-12-10T12:00:00Z';
const variable = (id, meaning) => ({ definition: { type: 'variable', id, revision: '1', meaning, epistemicState: 'hypothesis' } });
const model = (id, inputs, outputs) => ({
  definition: {
    type: 'model', id, revision: '1', meaning: id, epistemicState: 'hypothesis',
    inputVariableRefs: inputs.map((ref) => ({ id: ref, revision: '1' })),
    outputVariableRefs: outputs.map((ref) => ({ id: ref, revision: '1' })),
  },
});
const observation = (id, variableId, value, occurredAt, extra = {}) => ({
  id,
  variableRef: { id: variableId, revision: '1' },
  subjectId: 'project:alpha',
  value,
  occurredAt,
  recordedAt: occurredAt,
  period: { from: occurredAt, until: occurredAt },
  sourceRef: { sourceKind: 'observation', sourceId: `synthetic-${id}` },
  ...extra,
});
const adoption = (adoptionId, modelId) => ({ adoptionId, modelRef: { id: modelId, revision: '1' }, adoptionState: 'proposed', candidate: { hypothesis: modelId } });

/** Synthetic records with gaps: a stale value, a registered-but-unobserved variable, a measured 0, a partial waste ratio. */
function payloads(overrides = {}) {
  return {
    variables: { records: [
      variable('var.resource.human.decision_queue_depth', '判断待ち'),
      variable('var.resource.human.custom_focus', '独自の集中度'),
      variable('var.resource.ai.token_consumed', 'トークン消費'),
      variable('var.allocation.ai_share_actual', 'AI配分（実績）'),
      variable('var.revenue.monthly', '月の売上'),
    ] },
    models: { records: [
      model('model.resource.cognitive_bottleneck_amplification', ['var.resource.human.decision_queue_depth'], ['var.resource.ai.waste_ratio']),
      model('model.sales', ['var.revenue.monthly'], []),
    ] },
    observations: { observations: [
      observation('o-queue', 'var.resource.human.decision_queue_depth', 12, '2026-12-09T08:00:00Z'),
      observation('o-load', 'var.resource.human.cognitive_load_state', 'strained', '2026-12-10T09:00:00Z'),
      observation('o-tokens', 'var.resource.ai.token_consumed', 0, '2026-12-10T06:00:00Z'),
      observation('o-waste', 'var.resource.ai.waste_ratio', { tauTotal: 1000, tauLowOutputNoOutcome: 128, attributionRatio: 0.99, exitLogConnected: true }, '2026-12-10T06:00:00Z'),
      observation('o-share', 'var.allocation.ai_share_actual', 0.545, '2026-12-10T06:00:00Z'),
      observation('o-revenue', 'var.revenue.monthly', 100, '2026-12-10T06:00:00Z'),
    ] },
    adoptions: { adoptions: [adoption('a-resource', 'model.resource.cognitive_bottleneck_amplification'), adoption('a-sales', 'model.sales')] },
    ...overrides,
  };
}

function stateOf(raw = payloads()) {
  return Object.fromEntries(['variables', 'models', 'observations', 'adoptions'].map((section) => [section, normalizeWorldModelSection(section, raw[section])]));
}

function render(state, options = {}) {
  const doc = new FakeDocument();
  const root = doc.createElement('main');
  renderWorldModelView(root, state, {}, { document: doc, now: NOW, resourceContract: contract, ...options });
  return root;
}

const sectionOf = (root, label) => findAll(root, (node) => node.tagName === 'SECTION' && node.getAttribute('aria-label') === label)[0];
const ledgerRows = (root, label) => {
  const ledger = findAll(root, (node) => node.getAttribute?.('aria-label') === label && node.classList?.contains('bb-ws-ledger'))[0];
  return ledger ? findAll(ledger, (node) => node.classList?.contains('bb-ws-ledger-row') && !node.classList.contains('bb-ws-ledger-head')) : [];
};
const summaryRow = (root, domain) => ledgerRows(root, '資源の現在地').find((row) => row.textContent.includes(domain));

function serialize(node) {
  return {
    tag: node.tagName,
    className: node.className,
    attributes: { ...node.attributes },
    text: node.children?.length ? '' : node.textContent,
    children: (node.children ?? []).map(serialize),
  };
}

describe('resource domain of a Variable', () => {
  it('uses the standard catalog first, including var.allocation.*', () => {
    expect(resourceDomainOfVariable('var.resource.human.cognitive_load_state', contract)).toBe('human_cognitive');
    expect(resourceDomainOfVariable('var.resource.ai.shadow_compute_usd', contract)).toBe('ai_token');
    expect(resourceDomainOfVariable('var.allocation.leverage_ratio', contract)).toBe('resource_allocation');
    for (const spec of contract.STANDARD_RESOURCE_VARIABLES) expect(resourceDomainOfVariable(spec.id, contract)).toBe(spec.resourceDomain);
  });

  it('falls back to the ID prefix, keeps var.resource.allocation.* for compatibility, and leaves others outside (資源外)', () => {
    expect(resourceDomainOfVariable('var.resource.human.custom_focus', contract)).toBe('human_cognitive');
    expect(resourceDomainOfVariable('var.resource.ai.custom_lane', contract)).toBe('ai_token');
    expect(resourceDomainOfVariable('var.allocation.custom', contract)).toBe('resource_allocation');
    expect(resourceDomainOfVariable('var.resource.allocation.custom', contract)).toBe('resource_allocation');
    expect(resourceDomainOfVariable('var.revenue.monthly', contract)).toBeNull();
    expect(resourceDomainOfVariable('var.resource.human.', contract)).toBeNull();
    expect(resourceDomainOfVariable(42, contract)).toBeNull();
  });
});

describe('the resource summary (現在地)', () => {
  it('counts fresh, unconfirmed and not-connected variables per domain and never rounds a gap to 0', () => {
    const state = stateOf();
    const human = summarizeResourceDomain(state, 'human_cognitive', NOW, contract);
    // 8 standard + 1 registered custom. Fresh: cognitive_load_state. Stale (>24h): decision_queue_depth. Registered without observation: custom_focus.
    expect(human).toMatchObject({ total: 9, observed: 1, unconfirmed: 2, notConnected: 6 });
    expect(human.evaluation).toMatchObject({ label: '注意', state: 'strained' });
    const ai = summarizeResourceDomain(state, 'ai_token', NOW, contract);
    // token_consumed measured 0 still counts as a fresh observation.
    expect(ai).toMatchObject({ total: 6, observed: 2, unconfirmed: 0, notConnected: 4 });
    expect(ai.evaluation).toMatchObject({ state: 'partial', label: '空振り率 12.8%（下界・一部未接続）' });
    const allocation = summarizeResourceDomain(state, 'resource_allocation', NOW, contract);
    expect(allocation).toMatchObject({ total: 5, observed: 1, unconfirmed: 0, notConnected: 4 });
  });

  it('says 未確認 (null) instead of 0 when the observations cannot be confirmed', () => {
    const state = stateOf(payloads({ observations: { observations: [] } }));
    expect(state.observations.state).toBe('unknown');
    const human = summarizeResourceDomain(state, 'human_cognitive', NOW, contract);
    expect(human.observed).toBeNull();
    expect(human.notConnected).toBeNull();
    expect(human.unconfirmed).toBe(9);
    expect(human.evaluation.label).toBe('未確認');
    const root = render(state);
    const row = summaryRow(root, 'human_cognitive');
    expect(row.textContent).toContain('未確認');
    expect(row.textContent).not.toContain('0件');
  });

  it('treats a state older than 24h as 未確認 and keeps a measured 0 waste ratio as 0', () => {
    const raw = payloads();
    raw.observations.observations = [
      observation('o-load', 'var.resource.human.cognitive_load_state', 'overloaded', '2026-12-09T11:59:00Z'),
      observation('o-waste', 'var.resource.ai.waste_ratio', 0, '2026-12-10T11:00:00Z'),
    ];
    const state = stateOf(raw);
    expect(summarizeResourceDomain(state, 'human_cognitive', NOW, contract).evaluation).toMatchObject({ label: '未確認', note: '鮮度24時間超' });
    expect(summarizeResourceDomain(state, 'ai_token', NOW, contract).evaluation.label).toBe('空振り率 0.0%（下界）');
  });

  it('runs the evaluators on recorded inputs (fail-closed reasons are kept)', () => {
    const raw = payloads();
    raw.observations.observations = [
      observation('o-load', 'var.resource.human.cognitive_load_state', { granularity: 'project', needsYou: 30, doneItems: 10 }, '2026-12-10T11:00:00Z'),
      observation('o-waste', 'var.resource.ai.waste_ratio', { tauTotal: 1000, tauLowOutputNoOutcome: 128, attributionRatio: 0.9, exitLogConnected: true }, '2026-12-10T11:00:00Z'),
    ];
    const state = stateOf(raw);
    expect(summarizeResourceDomain(state, 'human_cognitive', NOW, contract).evaluation).toMatchObject({ label: '逼迫', state: 'overloaded' });
    expect(summarizeResourceDomain(state, 'ai_token', NOW, contract).evaluation).toMatchObject({ label: '未確認', note: '理由: attribution_below_threshold' });
    raw.observations.observations[1] = observation('o-waste', 'var.resource.ai.waste_ratio', { tauTotal: 1000, tauLowOutputNoOutcome: 128, tauIdleOrDupVerifyRun: 100, attributionRatio: 0.99, exitLogConnected: true }, '2026-12-10T11:00:00Z');
    expect(summarizeResourceDomain(stateOf(raw), 'ai_token', NOW, contract).evaluation).toMatchObject({ state: 'complete', label: '空振り率 22.8%（下界）' });
  });

  it('draws one summary ledger with badges from the shared tones and 一部未接続 named out loud', () => {
    const root = render(stateOf());
    const block = sectionOf(root, '資源ドメイン');
    expect(block).toBeDefined();
    const human = summaryRow(root, 'human_cognitive');
    expect(human.textContent).toContain('1件');
    expect(human.textContent).toContain('2件');
    expect(human.textContent).toContain('6件');
    const badge = findAll(human, (node) => node.classList?.contains('bb-graph-badge'))[0];
    expect(badge.textContent).toBe('注意');
    expect(badge.className).toBe('bb-graph-badge is-warning');
    const ai = summaryRow(root, 'ai_token');
    expect(ai.textContent).toContain('一部未接続');
    expect(summaryRow(root, 'resource_allocation').textContent).toContain('評価器なし');
  });
});

describe('the resource-domain filter', () => {
  const keysOf = (root, label) => ledgerRows(root, label).map((row) => row.getAttribute('data-row-key') ?? row.textContent);

  it.each([
    ['all', ['o-queue', 'o-load', 'o-tokens', 'o-waste', 'o-share', 'o-revenue'], 0],
    ['human_cognitive', ['o-queue', 'o-load'], 4],
    ['ai_token', ['o-tokens', 'o-waste'], 4],
    ['resource_allocation', ['o-share'], 5],
  ])('%s shows only its observations and says how many it hides', (domain, shown, hidden) => {
    const root = render(stateOf(), { resourceDomain: domain });
    const rows = ledgerRows(root, '観測');
    expect(rows).toHaveLength(shown.length);
    for (const id of shown) expect(rows.some((row) => row.textContent.includes(`観測ID ${id}`))).toBe(true);
    const observed = sectionOf(root, '観測');
    if (hidden) expect(observed.textContent).toContain(`ほかの${hidden}件を隠しています`);
    else expect(observed.textContent).not.toContain('絞り込み中');
    const pressed = findAll(root, (node) => node.tagName === 'BUTTON' && node.getAttribute('aria-pressed') === 'true');
    expect(pressed.map((button) => button.getAttribute('data-resource-domain'))).toEqual([domain]);
  });

  it('filters variables, models and adoptions by the domains they touch; 資源外 shows only under 全て', () => {
    const ai = render(stateOf(), { resourceDomain: 'ai_token' });
    const viewText = sectionOf(ai, '変数とモデル').textContent;
    expect(viewText).toContain('トークン消費');
    expect(viewText).toContain('model.resource.cognitive_bottleneck_amplification');
    expect(viewText).not.toContain('月の売上');
    expect(viewText).not.toContain('model.sales');
    const adoptions = ledgerRows(ai, 'モデルの採用');
    expect(adoptions).toHaveLength(1);
    expect(adoptions[0].textContent).toContain('model.resource.cognitive_bottleneck_amplification');
    const all = render(stateOf(), { resourceDomain: 'all' });
    expect(sectionOf(all, '変数とモデル').textContent).toContain('月の売上');
    expect(ledgerRows(all, 'モデルの採用')).toHaveLength(2);
  });

  it('classifies an adoption by the model revision it names, and leaves an unloaded revision unconfirmed', () => {
    const custom = (revision, input) => ({ definition: {
      type: 'model', id: 'model.custom', revision, meaning: `rev${revision}`, epistemicState: 'hypothesis',
      inputVariableRefs: [{ id: input, revision: '1' }],
    } });
    const adoptedAt = (revision) => ({ adoptionId: `a-custom-${revision}`, modelRef: { id: 'model.custom', revision }, adoptionState: 'proposed', candidate: {} });
    const adoptionShown = (root) => ledgerRows(root, 'モデルの採用').some((row) => row.textContent.includes('model.custom@1'));
    // Only the latest revision (@2, AI) is listed; the adoption names @1 (cognitive), which is not loaded.
    const latestOnly = stateOf(payloads({
      variables: { records: [] }, observations: { observations: [] },
      models: { records: [custom('2', 'var.resource.ai.custom')] },
      adoptions: { adoptions: [adoptedAt('1')] },
    }));
    expect(adoptionShown(render(latestOnly, { resourceDomain: 'all' }))).toBe(true);
    for (const domain of ['ai_token', 'human_cognitive']) {
      const root = render(latestOnly, { resourceDomain: domain });
      expect(adoptionShown(root)).toBe(false);
      expect(sectionOf(root, 'モデルの採用').textContent).toContain('1件は参照するモデルの版を読めないため、資源ドメインは未確認です');
    }
    // When the named revision is loaded, its own inputs decide the domain.
    const both = stateOf(payloads({
      variables: { records: [] }, observations: { observations: [] },
      models: { records: [custom('2', 'var.resource.ai.custom'), custom('1', 'var.resource.human.custom')] },
      adoptions: { adoptions: [adoptedAt('1')] },
    }));
    expect(adoptionShown(render(both, { resourceDomain: 'human_cognitive' }))).toBe(true);
    expect(adoptionShown(render(both, { resourceDomain: 'ai_token' }))).toBe(false);
  });

  it('switches through the controller when a domain button is pressed', async () => {
    const doc = new FakeDocument();
    const root = doc.createElement('main');
    const raw = payloads();
    const fetcher = async (path) => jsonResponse(200, raw[path.split('/').at(-1)]);
    const view = createWorldModelView({ root, document: doc, fetcher, now: () => NOW });
    await waitFor(() => sectionOf(root, '資源ドメイン'));
    expect(view.resourceDomain).toBe('all');
    const button = findAll(root, (node) => node.tagName === 'BUTTON' && node.getAttribute('data-resource-domain') === 'ai_token')[0];
    button.dispatch('click');
    expect(view.resourceDomain).toBe('ai_token');
    expect(sectionOf(root, '資源ドメイン').getAttribute('data-resource-domain')).toBe('ai_token');
    expect(ledgerRows(root, '観測')).toHaveLength(2);
  });

  it('keeps every record and says the summary is 未確認 when the contract cannot be read', async () => {
    const doc = new FakeDocument();
    const root = doc.createElement('main');
    const raw = payloads();
    const fetcher = async (path) => jsonResponse(200, raw[path.split('/').at(-1)]);
    createWorldModelView({ root, document: doc, fetcher, now: () => NOW, resourceDomain: 'ai_token', loadResourceContract: () => Promise.reject(new Error('404')) });
    await waitFor(() => root.textContent.includes('契約を読めません'));
    expect(sectionOf(root, '資源ドメイン')).toBeUndefined();
    expect(ledgerRows(root, '観測')).toHaveLength(6);
  });
});

describe('compatibility', () => {
  it('draws a World Model without resource records exactly as without the contract', () => {
    const raw = payloads({
      variables: { records: [variable('var.revenue.monthly', '月の売上')] },
      models: { records: [model('model.sales', ['var.revenue.monthly'], [])] },
      observations: { observations: [observation('o-revenue', 'var.revenue.monthly', 100, '2026-12-10T06:00:00Z')] },
      adoptions: { adoptions: [adoption('a-sales', 'model.sales')] },
    });
    const withContract = render(stateOf(raw), { resourceDomain: 'ai_token' });
    const without = render(stateOf(raw), { resourceContract: undefined, now: undefined });
    expect(sectionOf(withContract, '資源ドメイン')).toBeUndefined();
    expect(serialize(withContract)).toEqual(serialize(without));
  });

  it('keeps the view contract version', () => {
    const root = render(stateOf());
    expect(findAll(root, (node) => node.getAttribute?.('data-contract-version'))[0].getAttribute('data-contract-version')).toBe('brainbase.world-model-view.v1');
  });
});

describe('R1 regressions (#1284)', () => {
  it('P1-1: counts a fresh evaluator observation that evaluates to 未確認 as 未確認, not as 最新観測あり', () => {
    const raw = payloads();
    raw.observations.observations = [
      observation('o-waste', 'var.resource.ai.waste_ratio', { status: 'unconfirmed', value: null }, '2026-12-10T11:00:00Z'),
      observation('o-load', 'var.resource.human.cognitive_load_state', { granularity: 'project', needsYou: 30, doneItems: 10, readStatus: 'failed' }, '2026-12-10T11:00:00Z'),
      observation('o-tokens', 'var.resource.ai.token_consumed', { status: 'unconfirmed', value: null }, '2026-12-10T11:00:00Z'),
    ];
    const ai = summarizeResourceDomain(stateOf(raw), 'ai_token', NOW, contract);
    expect(ai.evaluation.label).toBe('未確認');
    expect(ai).toMatchObject({ observed: 0, unconfirmed: 2 });
    // An evaluator that fails closed (attribution below threshold) is 未確認 in the counts too.
    raw.observations.observations = [observation('o-waste', 'var.resource.ai.waste_ratio', { tauTotal: 1000, tauLowOutputNoOutcome: 128, attributionRatio: 0.9, exitLogConnected: true }, '2026-12-10T11:00:00Z')];
    expect(summarizeResourceDomain(stateOf(raw), 'ai_token', NOW, contract)).toMatchObject({ observed: 0, unconfirmed: 2 }); // + registered token_consumed without observation
    // A numeric partial and a measured 0 still count as 最新観測あり.
    raw.observations.observations = [
      observation('o-waste', 'var.resource.ai.waste_ratio', { status: 'partial', value: 0.128 }, '2026-12-10T11:00:00Z'),
      observation('o-tokens', 'var.resource.ai.token_consumed', 0, '2026-12-10T11:00:00Z'),
    ];
    expect(summarizeResourceDomain(stateOf(raw), 'ai_token', NOW, contract)).toMatchObject({ observed: 2, unconfirmed: 0 });
  });

  it('P1-2: keeps a positive waste ratio below display precision apart from a measured 0', () => {
    const raw = payloads();
    raw.observations.observations = [observation('o-waste', 'var.resource.ai.waste_ratio', 0.0004, '2026-12-10T11:00:00Z')];
    const label = summarizeResourceDomain(stateOf(raw), 'ai_token', NOW, contract).evaluation.label;
    expect(label).toBe('空振り率 0.1%未満（下界）');
    expect(label).not.toContain('0.0%');
    raw.observations.observations = [observation('o-waste', 'var.resource.ai.waste_ratio', { status: 'partial', value: 0.0004 }, '2026-12-10T11:00:00Z')];
    expect(summarizeResourceDomain(stateOf(raw), 'ai_token', NOW, contract).evaluation.label).toBe('空振り率 0.1%未満（下界・一部未接続）');
  });

  it('P1-3: says 未確認 / 一部未接続 for counts and the latest state when observations are partly unreadable', () => {
    const raw = payloads({ observations: { state: 'partial', observations: [observation('o-tokens', 'var.resource.ai.token_consumed', 0, '2026-12-10T06:00:00Z')], absence_confirmed: false, unreadable: { count: 1, codes: ['authorization_denied'] } } });
    const state = stateOf(raw);
    expect(state.observations.state).toBe('partial');
    for (const domain of ['human_cognitive', 'ai_token', 'resource_allocation']) {
      const summary = summarizeResourceDomain(state, domain, NOW, contract);
      expect(summary).toMatchObject({ partial: true, observed: null, unconfirmed: null, notConnected: null });
      if (domain !== 'resource_allocation') expect(summary.evaluation).toMatchObject({ state: 'unconfirmed', label: '未確認（一部未接続）' });
    }
    // Even with a fresh, readable waste ratio the evaluator state is not presented as the latest.
    raw.observations.observations.push(observation('o-waste', 'var.resource.ai.waste_ratio', 0.2, '2026-12-10T11:00:00Z'));
    expect(summarizeResourceDomain(stateOf(raw), 'ai_token', NOW, contract).evaluation.label).toBe('未確認（一部未接続）');
    const root = render(state);
    const block = sectionOf(root, '資源ドメイン');
    expect(block.textContent).toContain('一部未接続');
    for (const domain of ['human_cognitive', 'ai_token', 'resource_allocation']) {
      const row = summaryRow(root, domain);
      expect(row.textContent).toContain('未確認');
      expect(row.textContent).not.toMatch(/\d+件/u);
    }
  });
  it('R2: a recorded status 未確認 wins over the evaluator re-run on the same record', () => {
    const raw = payloads();
    raw.observations.observations = [
      observation('o-waste', 'var.resource.ai.waste_ratio', { status: 'unconfirmed', tauTotal: 1000, tauLowOutputNoOutcome: 128, attributionRatio: 0.99, exitLogConnected: true }, '2026-12-10T11:00:00Z'),
      observation('o-load', 'var.resource.human.cognitive_load_state', { status: 'unconfirmed', granularity: 'project', needsYou: 30, doneItems: 10 }, '2026-12-10T11:00:00Z'),
    ];
    const state = stateOf(raw);
    expect(state.observations.state).toBe('ready');
    const ai = summarizeResourceDomain(state, 'ai_token', NOW, contract);
    expect(ai.observed).toBe(0);
    expect(ai.evaluation).toMatchObject({ label: '未確認', state: 'unconfirmed' });
    expect(ai.evaluation.label).not.toContain('空振り率');
    const human = summarizeResourceDomain(state, 'human_cognitive', NOW, contract);
    expect(human.observed).toBe(0);
    expect(human.evaluation).toMatchObject({ label: '未確認', state: 'unconfirmed' });
  });
});
