import { describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  handleJudgmentFrameToolCall,
  judgmentFramePublicFrameDigest,
  judgmentFrameTools,
  type JudgmentFrameKind,
  type JudgmentFrameSourceRecord,
  type JudgmentFrameToolDependencies,
} from '../src/judgment-frame.js';

const RECORDS: Record<JudgmentFrameKind, JudgmentFrameSourceRecord[]> = {
  constraint: [],
  philosophy: [{
    id: 'phi_guardrails', entity_type: 'philosophy', lifecycle_status: 'active',
    payload: { display_name: '自律実行はガードレール上で回す', statement: '承認・証跡なしの無制御自動化は採らない。', status: 'active' },
  }],
  objective: [{
    id: 'fnd_objective_fewer_waits', entity_type: 'objective', lifecycle_status: 'active',
    payload: { foundation: { revision: '1', adoptionState: 'draft', desiredState: '人間の不要な承認待ちが減る。' } },
  }],
  model: [{
    id: 'fnd_model_wm_001', entity_type: 'model', lifecycle_status: 'active',
    payload: { foundation: { revision: '2', adoptionState: 'approved', meaning: '判断待ちが進行を制約する。' } },
  }],
};

function dependencies(records = RECORDS, requested: Array<[JudgmentFrameKind, number]> = []): JudgmentFrameToolDependencies {
  return {
    loadRecords: async (kind, limit) => {
      requested.push([kind, limit]);
      return { status: 'ok', records: records[kind] };
    },
  };
}

async function catalogDigest(): Promise<string> {
  const result = await handleJudgmentFrameToolCall('brainbase_judgment_frame_catalog', {}, dependencies());
  return (result as { data: { catalog_digest: string } }).data.catalog_digest;
}

const PUBLIC_FRAME = { summary: '承認境界を決める', reason: '安全に自動化するため' };

async function frame(overrides: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
  return {
    record_version: 'judgment-frame-record.v1',
    catalog_digest: await catalogDigest(),
    selections: [
      { ref: 'phi_guardrails', kind: 'philosophy', why: '承認の境界を変える判断だから' },
      { ref: 'fnd_objective_fewer_waits', kind: 'objective', why: '承認待ちを減らすのが目的だから' },
      { ref: 'fnd_model_wm_001', kind: 'model', why: '判断待ちの仮説で結果を予測するため' },
    ],
    options: [{
      label: 'アーキテクチャ変更だけ承認を戻す',
      uses: [
        { ref: 'phi_guardrails', role: 'constraint', verdict: 'satisfied', note: '本番反映と権限変更の承認は残す' },
        { ref: 'fnd_objective_fewer_waits', role: 'criterion', note: '定型PRの承認待ちが無くなる' },
        { ref: 'fnd_model_wm_001', role: 'prediction', note: '進行が速くなる' },
      ],
    }],
    chosen_option: 'アーキテクチャ変更だけ承認を戻す',
    public_frame: PUBLIC_FRAME,
    ...overrides,
  };
}

describe('判断の枠組みのMCPツール', () => {
  it('昇格した両 Tier 1 制約の違反・緊張を記録結果に返す', async () => {
    const ids = ['fnd_unson_philosophy_long_term_v1', 'phi_people_as_partners'];
    const deps = dependencies({
      ...RECORDS,
      philosophy: ids.map((id) => ({
        id, entity_type: 'philosophy', lifecycle_status: 'active',
        payload: { statement: 'Tier 1 constraint fixture', tier: 1, priority: 'core', status: 'active' },
      })),
    });
    const catalogResult = await handleJudgmentFrameToolCall('brainbase_judgment_frame_catalog', {}, deps);
    const digest = (catalogResult as { data: { catalog_digest: string } }).data.catalog_digest;
    for (const [violated, tension] of [ids, [...ids].reverse()]) {
      const result = await handleJudgmentFrameToolCall('brainbase_judgment_frame_record', await frame({
        catalog_digest: digest,
        selections: [
          ...ids.map((ref) => ({ ref, kind: 'philosophy', why: '選択肢を制約するため' })),
          { ref: 'fnd_objective_fewer_waits', kind: 'objective', why: '承認待ちを減らすため' },
        ],
        none: { model: 'モデルを使わない制約の比較' },
        options: [{
          label: 'A',
          uses: [
            { ref: violated, role: 'constraint', verdict: 'violated', note: '制約に反する' },
            { ref: tension, role: 'constraint', verdict: 'tension', note: '制約と緊張関係にある' },
            { ref: 'fnd_objective_fewer_waits', role: 'criterion', note: '待ち時間を短縮する' },
          ],
        }],
        chosen_option: 'A',
      }), deps);
      expect(result).toMatchObject({
        status: 'ok',
        data: { escalations: [
          { code: 'chosen_violates_philosophy', refs: [violated] },
          { code: 'chosen_philosophy_tension', refs: [tension] },
        ] },
      });
    }
  });

  it('2つのツールを読み取りとして公開し、記録の入力定義にoneOfを使わない', () => {
    expect(judgmentFrameTools.map((tool) => tool.name)).toEqual(['brainbase_judgment_frame_catalog', 'brainbase_judgment_frame_record']);
    expect(judgmentFrameTools.every((tool) => tool.annotations?.readOnlyHint === true)).toBe(true);
    // Codex renders only oneOf variants into the model-facing type (Unson-LLC/brainbase#622).
    expect(JSON.stringify(judgmentFrameTools[1].inputSchema)).not.toContain('oneOf');
    expect(judgmentFrameTools[1].inputSchema).toMatchObject({
      required: expect.arrayContaining(['public_frame']),
      properties: {
        public_frame: {
          type: 'object',
          additionalProperties: false,
          required: ['summary', 'reason'],
          properties: {
            summary: { type: 'string', minLength: 1, maxLength: 2_000 },
            reason: { type: 'string', minLength: 1, maxLength: 2_000 },
          },
        },
      },
    });
  });

  it('3種を上限付きで読み、ダイジェスト付きの一覧を返す', async () => {
    const requested: Array<[JudgmentFrameKind, number]> = [];
    const result = await handleJudgmentFrameToolCall('brainbase_judgment_frame_catalog', {}, dependencies(RECORDS, requested));
    expect(result).toMatchObject({
      status: 'ok',
      data: {
        schema_version: 'brainbase-judgment-frame-catalog-v1',
        counts: { philosophy: 1, objective: 1, model: 1, constraint: 0 },
        excluded_count: 0,
      },
    });
    const data = (result as { data: Record<string, unknown> }).data;
    expect(data.catalog_digest).toMatch(/^sha256:[a-f0-9]{64}$/);
    expect(String(data.catalog)).toContain('- fnd_model_wm_001 [adopted_unverified] 判断待ちが進行を制約する。');
    expect(requested).toEqual([['philosophy', 500], ['objective', 500], ['model', 500], ['constraint', 500]]);
  });

  it('上限いっぱいの応答は欠けている恐れがあるので一覧を作らない', async () => {
    const full = Array.from({ length: 500 }, (_, index) => ({ ...RECORDS.model[0], id: `fnd_model_${index}` }));
    const result = await handleJudgmentFrameToolCall('brainbase_judgment_frame_catalog', {}, dependencies({ ...RECORDS, model: full }));
    expect(result).toMatchObject({ status: 'error', error: { code: 'judgment_frame_catalog_truncated' } });
  });

  it('Graphを読めなければ空の一覧ではなく、読み取り側の失敗をそのまま返す', async () => {
    const unavailable = await handleJudgmentFrameToolCall('brainbase_judgment_frame_catalog', {}, {
      loadRecords: async () => ({ status: 'unavailable', code: 'brainbase_api_unavailable', message: 'down' }),
    });
    expect(unavailable).toMatchObject({ status: 'unavailable', error: { code: 'brainbase_api_unavailable' } });
    const thrown = await handleJudgmentFrameToolCall('brainbase_judgment_frame_catalog', {}, {
      loadRecords: async () => { throw new Error('socket hang up'); },
    });
    expect(thrown).toMatchObject({ status: 'unavailable', error: { code: 'judgment_frame_catalog_unavailable' } });
  });

  it('一覧から選び、種類どおりに使った記録を受け付ける', async () => {
    const result = await handleJudgmentFrameToolCall('brainbase_judgment_frame_record', await frame(), dependencies());
    expect(result).toEqual({
      status: 'ok',
      data: {
        schema_version: 'brainbase-judgment-frame-v1',
        catalog_digest: await catalogDigest(),
        selections: [
          { ref: 'phi_guardrails', kind: 'philosophy' },
          { ref: 'fnd_objective_fewer_waits', kind: 'objective' },
          { ref: 'fnd_model_wm_001', kind: 'model' },
        ],
        option_count: 1,
        chosen_option: 'アーキテクチャ変更だけ承認を戻す',
        escalations: [],
        prediction_checks: { held: 0, failed: 0, unchecked: 1 },
        public_frame: { ...PUBLIC_FRAME, digest: judgmentFramePublicFrameDigest(PUBLIC_FRAME) },
        digest: expect.stringMatching(/^sha256:[a-f0-9]{64}$/),
      },
    });
  });

  it('明示された公開frameだけを同じ値で返し、frameの変更をdigestへ含める', async () => {
    const input = await frame({
      public_frame: {
        summary: ' 本番変更の承認境界を維持する ',
        reason: '無制御な自動化を避けるため',
      },
    });
    const result = await handleJudgmentFrameToolCall('brainbase_judgment_frame_record', input, dependencies());
    expect(result).toMatchObject({
      status: 'ok',
      data: {
        public_frame: {
          ...input.public_frame,
          digest: judgmentFramePublicFrameDigest(input.public_frame as { summary: string; reason: string }),
        },
        digest: expect.stringMatching(/^sha256:[a-f0-9]{64}$/),
      },
    });
    expect(result.status === 'ok' && Object.keys(result.data.public_frame as object).sort())
      .toEqual(['digest', 'reason', 'summary']);

    const changed = await handleJudgmentFrameToolCall('brainbase_judgment_frame_record', await frame({
      public_frame: {
        summary: ' 本番変更の承認境界を維持する ',
        reason: '所有者に再確認してもらうため',
      },
    }), dependencies());
    expect(result.status === 'ok' && changed.status === 'ok' && result.data.digest)
      .not.toBe(changed.status === 'ok' && changed.data.digest);
  });

  it('新規記録では欠落・null・空オブジェクトを拒否する', async () => {
    const { public_frame: _, ...withoutFrame } = await frame();
    for (const input of [withoutFrame, { ...withoutFrame, public_frame: null }, { ...withoutFrame, public_frame: {} }]) {
      const result = await handleJudgmentFrameToolCall('brainbase_judgment_frame_record', input, dependencies());
      expect(result).toMatchObject({
        status: 'error',
        error: {
          code: 'judgment_frame_invalid',
          details: { issues: [{ code: 'frame_public_absent', path: 'public_frame' }] },
        },
      });
    }
  });

  it('公開frameの未知key、credential、制御文字を拒否する', async () => {
    for (const public_frame of [
      { summary: '要約', reason: '理由', extra: '拒否' },
      { summary: 'api_key=secret-value', reason: '理由' },
      { summary: '要約', reason: '理由\n改行' },
      { summary: ' '.repeat(2_001), reason: '理由' },
      { summary: '   ', reason: '理由' },
      { summary: '要約', reason: '' },
      { summary: '要約' },
    ]) {
      const result = await handleJudgmentFrameToolCall('brainbase_judgment_frame_record', await frame({ public_frame }), dependencies());
      expect(result).toMatchObject({ status: 'error', error: { code: 'judgment_frame_invalid' } });
      const details = (result as { error: { details: { issues: Array<{ code: string; path: string }> } } }).error.details;
      expect(details.issues.some((issue) => issue.code === 'frame_public_invalid')).toBe(true);
    }
  });

  it('一覧に無い参照と変わった一覧を拒否し、今の一覧のダイジェストを返す', async () => {
    const result = await handleJudgmentFrameToolCall('brainbase_judgment_frame_record', await frame({
      catalog_digest: `sha256:${'0'.repeat(64)}`,
      selections: [{ ref: 'fnd_model_invented', kind: 'model', why: '作った参照' }],
    }), dependencies());
    expect(result).toMatchObject({ status: 'error', error: { code: 'judgment_frame_invalid' } });
    const details = (result as { error: { details: { issues: Array<{ code: string }>; current_catalog_digest: string } } }).error.details;
    expect(details.issues.map((issue) => issue.code)).toEqual(expect.arrayContaining(['frame_catalog_mismatch', 'frame_ref_unknown']));
    expect(details.current_catalog_digest).toBe(await catalogDigest());
  });

  it('一覧の取得は引数を受け付けず、ほかのツール名には応答しない', async () => {
    expect(await handleJudgmentFrameToolCall('brainbase_judgment_frame_catalog', { project_code: 'x' }, dependencies()))
      .toMatchObject({ status: 'error', error: { code: 'judgment_frame_catalog_input_invalid' } });
    expect(await handleJudgmentFrameToolCall('search', {}, dependencies())).toBeNull();
  });
});

it('counts, renders and evaluates a decision rule with a constraint verdict', async () => {
  const deps = dependencies({ ...RECORDS, constraint: [{
    id: 'rule', entity_type: 'constraint', payload: { foundation: { type: 'constraint', condition: 'Check sources', meaning: 'Summary', adoptionState: 'approved' } },
  }] });
  const result = await handleJudgmentFrameToolCall('brainbase_judgment_frame_catalog', {}, deps);
  expect(result?.status).toBe('ok');
  if (result?.status !== 'ok') return;
  expect(result.data.counts).toEqual({ philosophy: 1, objective: 1, model: 1, constraint: 1 });
  expect(result.data.catalog).toContain('## 判断ルール');
  expect(result.data.catalog).toContain('rule [active] Check sources');
  const record = (verdict?: string) => handleJudgmentFrameToolCall('brainbase_judgment_frame_record', {
    record_version: 'judgment-frame-record.v1', catalog_digest: result.data.catalog_digest,
    selections: [{ ref: 'rule', kind: 'constraint', why: 'Source review' }],
    none: { philosophy: 'Outside scope', objective: 'Outside scope', model: 'Outside scope' },
    options: [{ label: 'A', uses: [{ ref: 'rule', role: 'constraint', note: 'Reviewed', verdict }] }],
    chosen_option: 'A', public_frame: PUBLIC_FRAME,
  }, deps);
  expect((await record('satisfied'))?.status).toBe('ok');
  expect((await record())?.status).toBe('error');
});

it.each([undefined, 'false', 'true'])('omits unadopted rules from counts, digest and selection with draft filter %s', async (setting) => {
  vi.stubEnv('BRAINBASE_CATALOG_EXCLUDE_DRAFT', setting);
  onTestFinished(() => { vi.unstubAllEnvs(); });
  const records = {
    ...RECORDS,
    model: [...RECORDS.model, { id: 'draft-model', entity_type: 'model', payload: { status: 'draft', statement: 'Draft model' } }],
  };
  const deps = dependencies({ ...records, constraint: [
    { id: 'draft-rule', entity_type: 'constraint', payload: { foundation: { adoptionState: 'draft', condition: 'Draft rule' } } },
    { id: 'proposed-rule', entity_type: 'constraint', payload: { adoptionState: 'proposed', condition: 'Proposed rule' } },
  ] });
  const baseline = await handleJudgmentFrameToolCall('brainbase_judgment_frame_catalog', {}, dependencies(records));
  const result = await handleJudgmentFrameToolCall('brainbase_judgment_frame_catalog', {}, deps);
  if (baseline?.status !== 'ok' || result?.status !== 'ok') throw new Error('Expected catalogs');
  const drafts = setting === 'true' ? 0 : 1;
  expect(result.data.counts).toEqual({ philosophy: 1, objective: drafts, model: 1 + drafts, constraint: 0 });
  expect(result.data.catalog).toBe(baseline.data.catalog);
  expect(result.data.catalog_digest).toBe(baseline.data.catalog_digest);
  const selection = await handleJudgmentFrameToolCall('brainbase_judgment_frame_record', {
    record_version: 'judgment-frame-record.v1', catalog_digest: result.data.catalog_digest,
    selections: [{ ref: 'draft-rule', kind: 'constraint', why: 'Review' }],
    none: { philosophy: 'Outside scope', objective: 'Outside scope', model: 'Outside scope' },
    options: [{ label: 'A', uses: [{ ref: 'draft-rule', role: 'constraint', note: 'Reviewed', verdict: 'satisfied' }] }],
    chosen_option: 'A', public_frame: PUBLIC_FRAME,
  }, deps);
  expect(selection).toMatchObject({ status: 'error', error: { details: {
    issues: expect.arrayContaining([expect.objectContaining({ code: 'frame_ref_unknown' })]),
  } } });
});
