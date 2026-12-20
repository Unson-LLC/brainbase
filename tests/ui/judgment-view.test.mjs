import { afterEach, describe, expect, it } from 'vitest';
import {
  createJudgmentViewSurface,
  createJudgmentViewUI,
  JUDGMENT_VIEW_WRITE_MODE,
  normalizeJudgmentView,
  renderJudgmentView,
} from '../../ui/judgment-view.js';
import { SURFACE_INVALIDATION_CHANNEL } from '../../ui/surface-cache.js';

class FakeElement {
  constructor(tagName) {
    this.tagName = String(tagName).toUpperCase();
    this.children = [];
    this.attributes = {};
    this.listeners = new Map();
    this.className = '';
    this.textContent = '';
  }

  append(...children) {
    for (const child of children) {
      if (child === null || child === undefined) continue;
      child.parentNode = this;
      this.children.push(child);
    }
  }

  replaceChildren(...children) {
    this.children = [];
    this.append(...children);
  }

  setAttribute(name, value) {
    this.attributes[name] = String(value);
  }

  addEventListener(name, callback) {
    this.listeners.set(name, callback);
  }
}

class FakeDocument {
  createElement(tagName) { return new FakeElement(tagName); }
}

function collectText(node) {
  if (!node) return '';
  return `${node.textContent ?? ''}${(node.children ?? []).map(collectText).join('')}`;
}

function findAll(node, tagName) {
  const found = [];
  if (node?.tagName === String(tagName).toUpperCase()) found.push(node);
  for (const child of node?.children ?? []) found.push(...findAll(child, tagName));
  return found;
}

function view(overrides = {}) {
  return {
    contract_version: 'judgment-view.v1',
    mode: 'historical',
    status: 'resolved',
    run: {
      status: 'resolved',
      value: { runId: 'run-1', status: 'completed', question: 'どの方式か', composition: { id: 'composition', version: '1.0.0' }, parentDag: { id: 'parent', version: '1.0.0' }, problemSnapshot: { snapshot_id: 'sha256:bbbb', problem_id: 'problem-1', revision: '3' } },
    },
    conclusion: { status: 'resolved', value: { source: 'parent-run-artifact', runId: 'run-1', dag: { id: 'parent', version: '1.0.0' }, value: { choice: 'pilot' } } },
    problem: { status: 'resolved', value: { snapshotId: 'sha256:bbbb', problemId: 'problem-1', revision: '3', question: 'どの方式か', references: [{ kind: 'objective', id: 'objective-1', revision: '2', digest: 'sha256:oooo' }] } },
    objective: {
      status: 'resolved',
      value: {
        ref: { id: 'objective-1', type: 'objective', revision: '2', digest: 'sha256:oooo' },
        meaning: '総対応負荷を減らす', desiredState: '週120分以下', adoptionState: 'approved', epistemicState: 'supported', beneficiaryIds: ['front-desk'],
        criteria: { status: 'resolved', items: [{ variableRef: { id: 'variable-1', type: 'variable', revision: '1', digest: 'sha256:vvvv' }, operator: 'at_most', target: 120, variable: { meaning: '総対応時間', subject: 'front-desk', valueKind: 'number', aggregation: 'sum', granularity: 'week' } }], absence_confirmed: false },
      },
    },
    evidence: { status: 'resolved', items: [{ source: 'subdag', invocationId: 'technical', kind: 'observation', id: 'evidence-1', revision: '1' }], absence_confirmed: false },
    childRuns: { status: 'resolved', items: [{ invocationId: 'operations', dag: { id: 'operations', version: '1.0.0' }, status: 'held', question: '運用できるか', conclusion: { answer: '保留' }, uncertainty: { level: 'high' }, applicability: { scope: 'project' }, reason: '追加確認が必要' }], absence_confirmed: false },
    resultEvaluation: { status: 'resolved', value: { evaluationId: 'evaluation-1', achievement: 'achieved', criteria: [], predictionComparisons: [], evaluatedAt: '2026-03-31T00:00:00.000Z', outcomeCaseRef: { id: 'outcome-1', revision: '1', digest: 'sha256:eeee' } } },
    judgmentValidity: { status: 'resolved', value: { status: 'indeterminate', basis: '実証期間が短い', evidenceRefs: ['evidence-1'] } },
    ...overrides,
  };
}

const previousDocument = globalThis.document;
afterEach(() => {
  if (previousDocument === undefined) delete globalThis.document;
  else globalThis.document = previousDocument;
});

describe('judgment view UI contract', () => {
  it('does not turn an unconfirmed empty collection into an empty success', () => {
    const normalized = normalizeJudgmentView(view({
      evidence: { status: 'resolved', items: [], absence_confirmed: false },
      childRuns: { status: 'resolved', items: [], absence_confirmed: true },
    }));

    expect(normalized.evidence).toMatchObject({ status: 'unknown', items: null, absence_confirmed: false });
    expect(normalized.childRuns).toMatchObject({ status: 'resolved', items: [], absence_confirmed: true });
  });

  it('does not trust a resolved top-level status when a section is permission denied', () => {
    const normalized = normalizeJudgmentView(view({
      status: 'resolved',
      objective: { status: 'permission_denied', reason: 'Objectiveへの権限がありません' },
    }));

    expect(normalized.objective.status).toBe('permission_denied');
    expect(normalized.status).toBe('permission_denied');
  });

  it('does not render an empty Objective value as confirmed', () => {
    const normalized = normalizeJudgmentView(view({
      status: 'resolved',
      objective: { status: 'resolved', value: {} },
    }));

    expect(normalized.objective.status).toBe('unknown');
    expect(normalized.objective.value).toBeUndefined();
    expect(normalized.status).toBe('unknown');
  });

  it('rejects a malformed Objective criterion instead of filtering it out', () => {
    const normalized = normalizeJudgmentView(view({
      objective: {
        ...view().objective,
        value: {
          ...view().objective.value,
          criteria: { status: 'resolved', items: [{ variableRef: { id: 'variable-1', type: 'model', revision: '1', digest: 'sha256:vvvv' }, operator: 'at_most', target: 120, variable: {} }], absence_confirmed: false },
        },
      },
    }));

    expect(normalized.objective).toMatchObject({ status: 'unknown' });
    expect(normalized.objective.value).toBeUndefined();
  });

  it('renders historical trace, conclusion-to-evidence anchor, held child, and separate evaluation states', () => {
    const root = new FakeElement('div');
    const surface = renderJudgmentView(root, view(), { document: new FakeDocument() });
    const text = collectText(surface);

    expect(text).toContain('判断の追跡');
    expect(text).toContain('当時版（historical）');
    expect(text).toContain('pilot');
    expect(text).toContain('根拠へ移動');
    expect(text).toContain('保留');
    expect(text).toContain('結果の達成度');
    expect(text).toContain('判断時点の妥当性');
    expect(findAll(root, 'a').some((link) => link.attributes.href === '#judgment-view-evidence')).toBe(true);
  });

  it('loads through the host API path without adding tenant or principal parameters', async () => {
    const root = new FakeElement('div');
    const paths = [];
    const controller = createJudgmentViewUI({
      root,
      document: new FakeDocument(),
      runId: 'run/1',
      evaluationId: 'evaluation-1',
      autoLoad: false,
      fetcher: async (path) => { paths.push(path); return view(); },
    });

    await controller.load();
    expect(paths).toEqual(['/judgment-views/run%2F1?evaluationId=evaluation-1']);
    expect(paths[0]).not.toMatch(/tenant|principal|scope/);
    expect(controller.state.model.conclusion.value.value.choice).toBe('pilot');
  });
});

/*
 * Shape C W2-8: the judgment trace reads through ui/surface-cache.js.  It has no
 * adoption, confirmation or other write, so INV-5〜8 are fixed as 該当操作なし.
 */
describe('judgment view on the surface cache (INV-1〜8)', () => {
  const ORG_SCOPE = { orgId: 'org-a', personId: 'person-1', sessionEpoch: 'epoch-7' };
  const response = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
  const settle = async () => { for (let index = 0; index < 5; index += 1) await new Promise((resolve) => setTimeout(resolve, 0)); };
  const choice = (value) => view({ conclusion: { ...view().conclusion, value: { ...view().conclusion.value, value: { choice: value } } } });
  const byClass = (node, className) => {
    const found = [];
    if (String(node?.className ?? '').split(' ').includes(className)) found.push(node);
    for (const child of node?.children ?? []) found.push(...byClass(child, className));
    return found;
  };
  const stale = (node) => {
    const found = [];
    if (node?.attributes?.['data-surface-state'] === 'stale_error') found.push(node);
    for (const child of node?.children ?? []) found.push(...stale(child));
    return found;
  };

  function mount(options = {}) {
    const calls = [];
    const waiting = [];
    const fetcher = (path, init = {}) => {
      calls.push({ path, method: init.method ?? 'GET' });
      return new Promise((resolve) => waiting.push(resolve));
    };
    const root = new FakeElement('div');
    const controller = createJudgmentViewUI({ root, document: new FakeDocument(), runId: 'run-1', fetcher, autoLoad: false, ...options });
    const answer = async (status, body, index = 0) => { waiting.splice(index, 1)[0](response(status, body)); await settle(); };
    return { root, controller, calls, waiting, answer };
  }

  it('INV-1 reads under the org:person:sessionEpoch scope, and the local host under its personal scope', () => {
    expect(mount().controller.surface.scopeKey).toBe('personal:owner:local');
    expect(mount({ scope: ORG_SCOPE }).controller.surface.scopeKey).toBe('org-a:person-1:epoch-7');
  });

  it('INV-1 an invalidation from another tab, or a 403 read, clears the trace at once', async () => {
    const listeners = [];
    const window = { addEventListener: (name, callback) => { if (name === 'storage') listeners.push(callback); }, removeEventListener() {}, localStorage: { setItem() {}, removeItem() {} } };
    const { root, controller, answer } = mount({ scope: ORG_SCOPE, surfaceWindow: window });
    void controller.load();
    await answer(200, choice('pilot'));
    expect(collectText(root)).toContain('pilot');
    for (const callback of listeners) callback({ key: SURFACE_INVALIDATION_CHANNEL, newValue: JSON.stringify({ type: 'session-invalidated', scopeKey: 'org-a:person-1:epoch-7' }) });
    expect(collectText(root)).not.toContain('pilot');
    expect(collectText(root)).toContain('ログインの状態が変わった');
    void controller.load();
    await answer(403, { error: 'forbidden' });
    expect(controller.surface.read()).toMatchObject({ state: 'empty', data: undefined });
    expect(collectText(root)).not.toContain('pilot');
  });

  for (const [how, rejection] of [
    ['an injected api rejecting with status 403', () => Object.assign(new Error('forbidden'), { status: 403 })],
    ['a fetcher rejecting with response.status 401', () => Object.assign(new Error('unauthorized'), { response: { status: 401 } })],
  ]) {
    it(`INV-1 ${how} ends the session: the last trace is not kept as stale`, async () => {
      const broadcasts = [];
      const window = { addEventListener() {}, removeEventListener() {}, localStorage: { setItem: (key, value) => broadcasts.push(JSON.parse(value)), removeItem() {} } };
      let calls = 0;
      const root = new FakeElement('div');
      const controller = createJudgmentViewUI({
        root, document: new FakeDocument(), runId: 'run-1', autoLoad: false, surfaceWindow: window,
        api: async () => {
          calls += 1;
          if (calls === 1) return choice('pilot');
          throw rejection();
        },
      });
      await controller.load();
      expect(collectText(root)).toContain('pilot');
      await controller.load();
      expect(controller.surface.read()).toMatchObject({ state: 'empty', data: undefined });
      expect(collectText(root)).not.toContain('pilot');
      expect(collectText(root)).toContain('ログインの状態が変わった');
      expect(broadcasts.filter((message) => message.type === 'session-invalidated')).toHaveLength(1);
      controller.destroy();
    });
  }

  it('INV-1 a 403 read answering after destroy() still clears the host-held surface', async () => {
    const surface = createJudgmentViewSurface();
    const { controller, answer } = mount({ surface });
    void controller.load();
    await answer(200, choice('pilot'));
    expect(surface.read().state).toBe('ready');
    const pending = controller.load();
    controller.destroy();
    await answer(403, { error: 'forbidden' });
    await pending;
    expect(surface.read()).toMatchObject({ state: 'empty', data: undefined });
    surface.dispose();
  });

  it('INV-2 a failed re-read keeps the trace but says it is not the latest, until a re-read succeeds', async () => {
    const { root, controller, answer } = mount();
    void controller.load();
    await answer(200, choice('pilot'));
    void controller.load();
    await answer(502, { error: 'bad gateway' });
    expect(controller.surface.read().state).toBe('stale_error');
    expect(collectText(root)).toContain('pilot');
    expect(stale(root)).toHaveLength(1);
    void controller.load();
    expect(stale(root)).toHaveLength(1);
    await answer(200, choice('rollout'));
    expect(stale(root)).toHaveLength(0);
    expect(collectText(root)).toContain('rollout');
  });

  it('INV-3 該当操作なし: the trace arrives as one complete answer, and a partial snapshot is never drawn', async () => {
    const surface = createJudgmentViewSurface();
    const { root, controller } = mount({ surface });
    void controller.load();
    surface.accept(surface.read().requestGen, { data: normalizeJudgmentView(choice('partial')), isComplete: false });
    expect(collectText(root)).not.toContain('partial');
    expect(byClass(root, 'bb-ws-skeleton')).toHaveLength(1);
  });

  it('INV-4 the first read shows the common skeleton; an older read answering last, or after detach, is dropped; attach shows the cache at once', async () => {
    const { root, controller, waiting, answer } = mount();
    void controller.load();
    expect(byClass(root, 'bb-ws-skeleton')).toHaveLength(1);
    expect(collectText(root)).not.toContain('未確認');
    void controller.load();
    await answer(200, choice('newest'), 1);
    await answer(200, choice('older'), 0);
    expect(collectText(root)).toContain('newest');
    void controller.load();
    controller.detach();
    expect(root.children).toEqual([]);
    await answer(200, choice('late'));
    expect(root.children).toEqual([]);
    controller.attach();
    expect(collectText(root)).toContain('newest');
    expect(waiting).toHaveLength(1);
    controller.destroy();
  });

  it('INV-5 該当操作なし: the surface has no adoption or confirmation; it only reads', async () => {
    const { controller, calls, answer } = mount();
    void controller.load();
    await answer(200, choice('pilot'));
    expect(JUDGMENT_VIEW_WRITE_MODE).toBe('none');
    expect(calls.map((call) => call.method)).toEqual(['GET']);
    expect(Object.keys(controller).filter((key) => /adopt|confirm|approve|submit|save/iu.test(key))).toEqual([]);
  });

  for (const [inv, what] of [['INV-6', 'no pending overlay over the canonical trace'], ['INV-7', 'no write to roll back'], ['INV-8', 'no write to race with a read']]) {
    it(`${inv} 該当操作なし: the trace is read only, so there is ${what}`, async () => {
      const { controller, calls, answer } = mount();
      void controller.load();
      await answer(200, choice('pilot'));
      expect(controller.state.model.conclusion.value.value).toEqual({ choice: 'pilot' });
      expect(calls.every((call) => call.method === 'GET')).toBe(true);
    });
  }
});
