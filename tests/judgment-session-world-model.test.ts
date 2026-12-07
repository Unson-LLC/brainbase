import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runCli } from '../src/cli.js';
import { createLocalJudgmentHistorySource } from '../src/judgment-history.js';
import {
  AUDIT_LINE_STRIP_PREFIX,
  COMPACT_FOUR_BLOCK_GATE_PROMPT_V3,
  SESSION_MINI_WORLD_MODEL_SCHEMA_VERSION_V2,
  SESSION_WORLD_MODEL_FILENAME,
  SESSION_WORLD_MODEL_LOCK_FILENAME,
  WM_V2_LIMITS,
  buildJudgmentRequest,
  canonicalJson,
  parseSessionMiniWorldModelV2,
  processJudgmentHook,
  readSessionMiniWorldModelV2,
  renderSessionMiniWorldModelPinV2,
  resolveLocalJudgment,
  resolveReasoningGateMode,
  runJudgmentHost,
  sessionWorldModelPaths,
  toLearningCandidateEvidenceDraftFromSessionWMV2,
  withSessionWorldModelLock,
  writeSessionMiniWorldModelV2,
  type JudgmentReceipt,
  type ReasoningGateTelemetryEvent,
  type SessionMiniWorldModelV2,
  type SessionWorldModelUpdateEventV2,
  type SessionWorldModelUpdaterV2,
} from '../src/judgment-host.js';
import {
  buildSessionWorldModelSourceCorpusV21,
  createGroundedSessionWorldModelUpdaterV21,
  SESSION_WM_GROUNDING_SANITIZER_VERSION_V21,
  sanitizeSessionMiniWorldModelV21,
  toSessionWorldModelSanitizationTelemetryV21,
  writeGroundedSessionMiniWorldModelV21,
  type SessionWorldModelSanitizationTelemetryV21,
} from '../src/judgment-session-world-model.js';
import { readJudgmentValueProofJournal } from '../src/judgment-value-proof-review.js';
import { handleRemoteJudgmentHookRequest } from '../src/remote-judgment-hook-http.js';

const dirs: string[] = [];

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'brainbase-session-wm-v2-'));
  dirs.push(dir);
  return dir;
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function sampleState(overrides: Partial<SessionMiniWorldModelV2> = {}): SessionMiniWorldModelV2 {
  return {
    schema_version: SESSION_MINI_WORLD_MODEL_SCHEMA_VERSION_V2,
    session_ref: sha256('wm-session-1'),
    turn_sequence: 1,
    updated_after_turn_id: 'turn-1',
    updated_at: '2026-11-24T00:00:00.000Z',
    steelman_thesis: '段階移行によりダウンタイムゼロと監査証跡維持を両立しつつ主要ボトルネックのみ分離する方針を評価している。',
    invariant_constraints: [
      'INV-1: 決済データ無停止・ゼロロスト厳守',
      'INV-2: 監査ログ保持7年＋第三者検証必須',
    ],
    superseded_edges: [
      '全面分割仮説→疎結合3機能のみ分離へ改訂(eval-load-12)',
    ],
    confirmed_edges: [
      'ref-db-07: 決済トランザクション分割でMTTR 2.5倍悪化を確認済み',
      'ref-hire-03: 単発逸話では傾向仮説を反証できない合意済み',
    ],
    open_edges: [
      '本番ピーク負荷時の残り3機能レイテンシ推移は未観測',
    ],
    separated_normative_questions: [
      '短期開発速度と長期運用安定性の重みづけは経営判断',
    ],
    rejected_false_premises: [
      '単一スタートアップA社事例による傾向仮説の全面棄却は誤り',
    ],
    referenced_refutation_ids: ['ref-db-07', 'ref-hire-03'],
    referenced_eval_ids: ['eval-load-12'],
    ...overrides,
  };
}

function rehashReceipt(receipt: JudgmentReceipt): JudgmentReceipt {
  const plan = { ...receipt } as Record<string, unknown>;
  delete plan.resolution_id;
  delete plan.resolved_at;
  delete plan.request_digest;
  delete plan.plan_digest;
  return { ...receipt, plan_digest: sha256(canonicalJson(plan)) };
}

function captureCliIo() {
  let stdout = '';
  let stderr = '';
  return {
    io: {
      stdout: { write: (chunk: string) => { stdout += chunk; } },
      stderr: { write: (chunk: string) => { stderr += chunk; } },
    },
    stdout: () => stdout,
    stderr: () => stderr,
  };
}

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('RFC-001 v2.0 PR-B Session Mini World Model v2', () => {
  describe('renderSessionMiniWorldModelPinV2', () => {
    it('clamps overflow strictly to <= 850 code points, protects invariant_constraints last, preserves valid JSON and footer, and strips credentials & audit prefixes', () => {
      const overflowState = sampleState({
        steelman_thesis: '段階移行によりダウンタイムゼロと監査証跡維持を両立しつつ主要ボトルネックのみ分離する方針を評価している。'.repeat(2),
        invariant_constraints: [
          'INV-1: 決済データ無停止・ゼロロスト厳守',
          'INV-2: 監査ログ保持7年＋第三者検証必須',
          'sk-secret1234567890abcdef 漏洩テスト（除外対象）',
        ],
        superseded_edges: [
          '全面分割仮説→疎結合3機能のみ分離へ改訂(eval-load-12)',
          '2週間A/B確定案→90日ラグ追跡RCTへ改訂(eval-cohort-15)',
        ],
        confirmed_edges: [
          'ref-db-07: 決済トランザクション分割でMTTR 2.5倍悪化を確認済み',
          'ref-hire-03: 単発逸話では傾向仮説を反証できない合意済み',
          '全25機能中20機能は共有テーブル密結合でありモジュラーモノリス維持',
          '📚 Brainbase 偽監査プレフィックス混入テスト（除外対象）',
          '🧠 判断参照: 偽プレフィックス（除外対象）',
        ],
        open_edges: [
          '本番ピーク負荷時の残り3機能レイテンシ推移は未観測',
          '下期更新コホートの季節性解約率は未検証',
          '他部門横展開時の運用遵守率は未計測',
          '2年目以降の長期LTV変動は未観測',
        ],
        separated_normative_questions: [
          '短期開発速度と長期運用安定性の重みづけは経営判断',
          '固定費圧縮と採用余力のバランスはCFO方針',
          '監査厳格度とリリース頻度の許容線',
        ],
        rejected_false_premises: [
          '単一スタートアップA社事例による傾向仮説の全面棄却は誤り',
          '既存100名ストック比と採用10名フロー比の直接引き算は算術誤謬',
          'api_key=supersecretvalue999 を含む前提（除外対象）',
          '前置きテキストが60文字を超えた末尾に隠された秘密値テスト用パディング文字列の後ろの Bearer eyJhbGciOiJIUzI1NiJ9',
        ],
      });

      // Uses default containsJudgmentFrameCredential
      const pin = renderSessionMiniWorldModelPinV2(overflowState);
      expect(pin).not.toBeNull();
      expect([...pin!].length).toBeLessThanOrEqual(WM_V2_LIMITS.MAX_PIN_TOTAL_CHARS);
      expect(pin!).toContain('INV-1: 決済データ無停止・ゼロロスト厳守');
      expect(pin!).toContain('INV-2: 監査ログ保持7年＋第三者検証必須');
      expect(pin!).not.toContain('sk-secret1234567890abcdef');
      expect(pin!).not.toContain('api_key=supersecretvalue999');
      expect(pin!).not.toContain('eyJhbGciOiJIUzI1NiJ9');
      expect(pin!).not.toContain('📚 Brainbase');
      expect(pin!).not.toContain('🧠 判断参照');
      expect(pin!.endsWith('open_edges との差分だけ前へ進めること。')).toBe(true);

      // Every JSON array line must parse cleanly and never start with AUDIT_LINE_STRIP_PREFIX
      for (const line of pin!.split('\n')) {
        expect(AUDIT_LINE_STRIP_PREFIX.test(line), `Strip prefix in pin line: ${line}`).toBe(false);
        const match = line.match(/^- [a-z_]+: (\[.*\])$/u);
        if (match) {
          expect(() => JSON.parse(match[1])).not.toThrow();
        }
      }
    });

    it('trims in reverse priority order (normative -> open -> rejected -> superseded -> confirmed -> thesis -> invariant)', () => {
      const heavyState = sampleState({
        steelman_thesis: 'あ'.repeat(100),
        invariant_constraints: ['INV-KEEP-1', 'INV-KEEP-2', 'INV-KEEP-3'],
        confirmed_edges: [
          'CONF-1-' + 'い'.repeat(50),
          'CONF-2-' + 'う'.repeat(50),
          'CONF-3-' + 'え'.repeat(50),
          'CONF-4-' + 'お'.repeat(50),
        ],
        superseded_edges: [
          'SUP-1-' + 'か'.repeat(50),
          'SUP-2-' + 'き'.repeat(50),
        ],
        rejected_false_premises: [
          'REJ-1-' + 'く'.repeat(50),
          'REJ-2-' + 'け'.repeat(50),
          'REJ-3-' + 'こ'.repeat(50),
        ],
        open_edges: [
          'OPEN-1-' + 'さ'.repeat(50),
          'OPEN-2-' + 'し'.repeat(50),
          'OPEN-3-' + 'す'.repeat(50),
        ],
        separated_normative_questions: [
          'NORM-1-' + 'た'.repeat(50),
          'NORM-2-' + 'ち'.repeat(50),
          'NORM-3-' + 'つ'.repeat(50),
        ],
      });
      const pin = renderSessionMiniWorldModelPinV2(heavyState);
      expect(pin).not.toBeNull();
      expect([...pin!].length).toBeLessThanOrEqual(WM_V2_LIMITS.MAX_PIN_TOTAL_CHARS);
      // Normative & open & rejected are trimmed away first while invariant + confirmed survive
      expect(pin!).not.toContain('NORM-1');
      expect(pin!).not.toContain('OPEN-1');
      expect(pin!).toContain('INV-KEEP-1');
      expect(pin!).toContain('INV-KEEP-2');
      expect(pin!).toContain('INV-KEEP-3');
      expect(pin!).toContain('CONF-1');
    });

    it('returns null when all fields are empty or stripped by sanitization', () => {
      const empty = sampleState({
        steelman_thesis: '',
        invariant_constraints: [],
        superseded_edges: [],
        confirmed_edges: [],
        open_edges: [],
        separated_normative_questions: [],
        rejected_false_premises: [],
      });
      expect(renderSessionMiniWorldModelPinV2(empty)).toBeNull();

      const allStripped = sampleState({
        steelman_thesis: '⚠️ 判断参照: secret',
        invariant_constraints: ['sk-1234567890abcdefghij'],
        superseded_edges: [],
        confirmed_edges: ['📚 Brainbase検索: テスト'],
        open_edges: ['password=topsecret'],
        separated_normative_questions: [],
        rejected_false_premises: ['ghp_1234567890abcdefghij'],
      });
      expect(renderSessionMiniWorldModelPinV2(allStripped)).toBeNull();
    });
  });

  describe('Persistence, Concurrency, Monotonic Guard & Journal Non-Collision', () => {
    it('writes atomically with mode 0o600 under dedicated lock, enforces monotonic turn_sequence, and cleans up lock & temp files', async () => {
      const root = await tempDir();
      const journal = join(root, 'journal');
      const sessionRef = sha256('persist-session');
      const paths = sessionWorldModelPaths(journal, sessionRef);
      expect(paths.filePath).toBe(join(journal, sessionRef, SESSION_WORLD_MODEL_FILENAME));
      expect(paths.lockPath).toBe(join(journal, sessionRef, SESSION_WORLD_MODEL_LOCK_FILENAME));

      const s2 = sampleState({ session_ref: sessionRef, turn_sequence: 2, updated_after_turn_id: 'turn-2' });
      const w2 = await writeSessionMiniWorldModelV2(journal, sessionRef, s2);
      expect(w2).toEqual({ written: true, state: s2 });

      // Mode 0o600, no lock file left behind, no .tmp left behind
      const fileStat = await stat(paths.filePath);
      expect(fileStat.mode & 0o777).toBe(0o600);
      expect(existsSync(paths.lockPath)).toBe(false);
      const entries = await readdir(paths.directory);
      expect(entries).toEqual([SESSION_WORLD_MODEL_FILENAME]);

      // Out-of-order stale writes (lower or equal turn_sequence) MUST be rejected
      const stale1 = sampleState({
        session_ref: sessionRef,
        turn_sequence: 1,
        updated_after_turn_id: 'turn-1',
        steelman_thesis: 'stale overwrite attempt',
      });
      const wStale1 = await writeSessionMiniWorldModelV2(journal, sessionRef, stale1);
      expect(wStale1).toEqual({ written: false, reason: 'stale_turn_sequence' });

      const staleEqual = sampleState({
        session_ref: sessionRef,
        turn_sequence: 2,
        updated_after_turn_id: 'turn-2-dup',
        steelman_thesis: 'duplicate sequence attempt',
      });
      const wStaleEq = await writeSessionMiniWorldModelV2(journal, sessionRef, staleEqual);
      expect(wStaleEq).toEqual({ written: false, reason: 'stale_turn_sequence' });

      // Existing newer state remains intact
      expect(readSessionMiniWorldModelV2(journal, sessionRef)).toEqual(s2);

      // Strictly higher turn_sequence succeeds
      const s3 = sampleState({
        session_ref: sessionRef,
        turn_sequence: 3,
        updated_after_turn_id: 'turn-3',
        steelman_thesis: 'Updated thesis on turn 3',
      });
      const w3 = await writeSessionMiniWorldModelV2(journal, sessionRef, s3);
      expect(w3).toEqual({ written: true, state: s3 });
      expect(readSessionMiniWorldModelV2(journal, sessionRef)).toEqual(s3);
    });

    it('uses dedicated .session-world-model.lock to serialize concurrent writes and rejects mismatched/invalid inputs', async () => {
      const root = await tempDir();
      const journal = join(root, 'journal');
      const sessionRef = sha256('lock-session');
      const { lockPath } = sessionWorldModelPaths(journal, sessionRef);

      // Hold the dedicated lock briefly while writeSessionMiniWorldModelV2 waits for it
      let lockObservedHeld = false;
      const releasePromise = withSessionWorldModelLock(lockPath, async () => {
        lockObservedHeld = existsSync(lockPath);
        await new Promise((r) => setTimeout(r, 35));
      });
      await new Promise((r) => setTimeout(r, 5));
      const writePromise = writeSessionMiniWorldModelV2(
        journal,
        sessionRef,
        sampleState({ session_ref: sessionRef, turn_sequence: 1 }),
      );
      const [, writeResult] = await Promise.all([releasePromise, writePromise]);
      expect(lockObservedHeld).toBe(true);
      expect(writeResult.written).toBe(true);
      expect(existsSync(lockPath)).toBe(false);

      // Session ref mismatch and invalid state
      expect(await writeSessionMiniWorldModelV2(
        journal,
        sessionRef,
        sampleState({ session_ref: sha256('other-session'), turn_sequence: 2 }),
      )).toEqual({ written: false, reason: 'session_ref_mismatch' });

      expect(await writeSessionMiniWorldModelV2(
        journal,
        sessionRef,
        { ...sampleState({ session_ref: sessionRef }), turn_sequence: 0 },
      )).toEqual({ written: false, reason: 'invalid_state' });
      expect(parseSessionMiniWorldModelV2({ schema_version: 'wrong' })).toBeNull();
    });

    it('reads fail-open (returns null, never throws) on ENOENT, corrupt JSON, schema mismatch, symlink, or unsafe sessionRef', async () => {
      const root = await tempDir();
      const journal = join(root, 'journal');
      const sessionRef = sha256('corrupt-session');
      const paths = sessionWorldModelPaths(journal, sessionRef);

      // Missing file
      expect(readSessionMiniWorldModelV2(journal, sessionRef)).toBeNull();
      // Unsafe sessionRef
      expect(readSessionMiniWorldModelV2(journal, '../escape')).toBeNull();

      await mkdir(paths.directory, { recursive: true });
      // Corrupt JSON
      await writeFile(paths.filePath, '{not valid json', 'utf8');
      expect(readSessionMiniWorldModelV2(journal, sessionRef)).toBeNull();

      // Schema version mismatch
      await writeFile(paths.filePath, JSON.stringify({
        ...sampleState({ session_ref: sessionRef }),
        schema_version: 'brainbase-session-mini-world-model.v1',
      }), 'utf8');
      expect(readSessionMiniWorldModelV2(journal, sessionRef)).toBeNull();

      // Session ref mismatch inside file
      await writeFile(paths.filePath, JSON.stringify(
        sampleState({ session_ref: sha256('different-session') }),
      ), 'utf8');
      expect(readSessionMiniWorldModelV2(journal, sessionRef)).toBeNull();

      // Symlink refusal (fail-open)
      const outside = join(root, 'outside.json');
      await writeFile(outside, JSON.stringify(sampleState({ session_ref: sessionRef })), 'utf8');
      await rm(paths.filePath, { force: true });
      await symlink(outside, paths.filePath);
      expect(readSessionMiniWorldModelV2(journal, sessionRef)).toBeNull();
    });

    it('does not collide with priorReceipts, judgment-history, or judgment-value-proof-review readers', async () => {
      const root = await tempDir();
      const journal = join(root, 'journal');
      const env = { BRAINBASE_JUDGMENT_JOURNAL_DIR: journal };
      const sessionId = 'non-collision-session';
      const sessionRef = sha256(sessionId);

      // Run Turn 1 through UserPromptSubmit -> Stop
      const started = await runJudgmentHost({
        hook_event_name: 'UserPromptSubmit',
        prompt: '設計案AとBを比較して',
        session_id: sessionId,
        turn_id: 'turn-1',
        cwd: root,
      }, { env });
      const ownerLine = started.hookSpecificOutput.additionalContext
        .split('\n')
        .find((line) => line.startsWith('🧠')) ?? '';
      await processJudgmentHook({
        hook_event_name: 'Stop',
        session_id: sessionId,
        turn_id: 'turn-1',
        last_assistant_message: [
          ownerLine,
          '📚 Brainbase未参照: 必須参照なし・実呼び出し0回 ✓',
          '案Aを先行検証します。',
        ].join('\n'),
      }, { env });

      // Persist session-world-model.json AND place a transient lock file next to turn artifacts
      await writeSessionMiniWorldModelV2(
        journal,
        sessionRef,
        sampleState({ session_ref: sessionRef, turn_sequence: 1, updated_after_turn_id: 'turn-1' }),
      );

      // 1. priorReceipts (via buildJudgmentRequest for turn-2) succeeds cleanly
      const turn2Request = buildJudgmentRequest({
        prompt: '続けて詳細を設計して',
        session_id: sessionId,
        turn_id: 'turn-2',
        cwd: root,
      }, { env });
      expect(turn2Request.conversation_context.prior_receipts).toHaveLength(1);
      expect(turn2Request.conversation_context.prior_receipts[0]).toMatchObject({ turn_id: 'turn-1' });

      // 2. Local judgment history reader scans the session cleanly without marking WM file invalid
      const historySource = createLocalJudgmentHistorySource({ root: journal });
      const snapshot = await historySource.read();
      expect(snapshot.status).toBe('available');
      expect(snapshot.coverage.complete).toBe(true);
      expect(snapshot.records?.length).toBe(1);

      // 3. Value-proof journal reader scans cleanly without rejecting WM file
      const reviewJournal = await readJudgmentValueProofJournal({ root: journal });
      expect(reviewJournal.status).toBe('available');
      if (reviewJournal.status === 'available') {
        expect(reviewJournal.rejected).toEqual([]);
        expect(reviewJournal.entries).toEqual([]);
      }
    });
  });

  describe('runJudgmentHost() WM v2 injection & non-digest telemetry', () => {
    it('injects WM pin on both new-turn and replay paths only for compact_4block_with_wm, excludes clarification, and preserves digests across modes', async () => {
      const root = await tempDir();
      const fixedNow = () => new Date('2026-11-24T00:00:00.000Z');
      const fixedId = () => 'fixed-res-wm';
      const resolver = async (request: Parameters<typeof resolveLocalJudgment>[0]) =>
        resolveLocalJudgment(request, { now: fixedNow, id: fixedId });

      const sessionId = 'wm-host-session';
      const sessionRef = sha256(sessionId);
      const wmState = sampleState({ session_ref: sessionRef, turn_sequence: 2, updated_after_turn_id: 'turn-0' });

      const journalOff = join(root, 'journal-off');
      const journalV3 = join(root, 'journal-v3');
      const journalWm = join(root, 'journal-wm');
      await writeSessionMiniWorldModelV2(journalOff, sessionRef, wmState);
      await writeSessionMiniWorldModelV2(journalV3, sessionRef, wmState);
      await writeSessionMiniWorldModelV2(journalWm, sessionRef, wmState);

      const payload = {
        hook_event_name: 'UserPromptSubmit',
        prompt: 'マイクロサービス分割仮説を検証して',
        session_id: sessionId,
        turn_id: 'turn-1',
        cwd: root,
      };

      const telemetryEvents: ReasoningGateTelemetryEvent[] = [];
      const stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
      vi.useFakeTimers({ now: new Date('2026-11-24T00:00:00.000Z') });
      let outOff;
      let outV3;
      let outWm;
      let outWmReplay;
      try {
        outOff = await runJudgmentHost(payload, {
          env: { BRAINBASE_JUDGMENT_JOURNAL_DIR: journalOff },
          resolver,
          onReasoningGateTelemetry: (e) => telemetryEvents.push(e),
        });
        // Default off must NOT write to stderr
        expect(stderrSpy).not.toHaveBeenCalled();

        outV3 = await runJudgmentHost(payload, {
          env: {
            BRAINBASE_JUDGMENT_JOURNAL_DIR: journalV3,
            BRAINBASE_JUDGMENT_REASONING_GATE_MODE: 'compact_4block_v3',
          },
          resolver,
          onReasoningGateTelemetry: (e) => telemetryEvents.push(e),
        });
        outWm = await runJudgmentHost(payload, {
          env: {
            BRAINBASE_JUDGMENT_JOURNAL_DIR: journalWm,
            BRAINBASE_JUDGMENT_REASONING_GATE_MODE: 'compact_4block_with_wm',
          },
          resolver,
          onReasoningGateTelemetry: (e) => telemetryEvents.push(e),
        });
        outWmReplay = await runJudgmentHost(payload, {
          env: {
            BRAINBASE_JUDGMENT_JOURNAL_DIR: journalWm,
            BRAINBASE_JUDGMENT_REASONING_GATE_MODE: 'compact_4block_with_wm',
          },
          resolver,
          onReasoningGateTelemetry: (e) => telemetryEvents.push(e),
        });
      } finally {
        vi.useRealTimers();
      }

      // Off and v3 never inject WM pin even when file exists
      expect(outOff.hookSpecificOutput.additionalContext).not.toContain('[Session Mini World Model v2');
      expect(outV3.hookSpecificOutput.additionalContext).not.toContain('[Session Mini World Model v2');
      expect(outV3.hookSpecificOutput.additionalContext).toContain(COMPACT_FOUR_BLOCK_GATE_PROMPT_V3);

      // compact_4block_with_wm injects BOTH prompt and WM pin identically on new-turn and replay
      expect(outWm.hookSpecificOutput.additionalContext).toContain(COMPACT_FOUR_BLOCK_GATE_PROMPT_V3);
      expect(outWm.hookSpecificOutput.additionalContext).toContain('[Session Mini World Model v2');
      expect(outWm.hookSpecificOutput.additionalContext).toContain('INV-1: 決済データ無停止・ゼロロスト厳守');
      expect(outWmReplay.hookSpecificOutput.additionalContext).toBe(outWm.hookSpecificOutput.additionalContext);

      // Digests (episode_digest, initial_receipt_digest, receipt_digest) remain strictly identical across all 3 modes
      const epOff = JSON.parse(await readFile(join(journalOff, sessionRef, `${sha256('turn-1')}.episode.json`), 'utf8'));
      const epV3 = JSON.parse(await readFile(join(journalV3, sessionRef, `${sha256('turn-1')}.episode.json`), 'utf8'));
      const epWm = JSON.parse(await readFile(join(journalWm, sessionRef, `${sha256('turn-1')}.episode.json`), 'utf8'));
      expect(epOff.episode_digest).toBe(epV3.episode_digest);
      expect(epOff.episode_digest).toBe(epWm.episode_digest);
      expect(epOff.initial_receipt_digest).toBe(epV3.initial_receipt_digest);
      expect(epOff.initial_receipt_digest).toBe(epWm.initial_receipt_digest);
      expect(epOff.adoption.receipt_digest).toBe(epV3.adoption.receipt_digest);
      expect(epOff.adoption.receipt_digest).toBe(epWm.adoption.receipt_digest);
      expect(epOff.request_text_digest).toBe(epWm.request_text_digest);
      expect(outOff.receipt).toEqual(outWm.receipt);
      // Hook output contract keys strictly unchanged
      expect(Object.keys(outWm).sort()).toEqual(Object.keys(outOff).sort());

      // Non-digest telemetry recorded accurately across all 4 evaluations
      expect(telemetryEvents).toEqual([
        expect.objectContaining({
          event: 'judgment_reasoning_gate_evaluated',
          reasoning_gate_mode: 'off',
          reasoning_gate_applied: false,
          reasoning_gate_eligible: true,
          session_wm_injected: false,
          replay: false,
        }),
        expect.objectContaining({
          event: 'judgment_reasoning_gate_evaluated',
          reasoning_gate_mode: 'compact_4block_v3',
          reasoning_gate_applied: true,
          reasoning_gate_eligible: true,
          session_wm_injected: false,
          replay: false,
        }),
        expect.objectContaining({
          event: 'judgment_reasoning_gate_evaluated',
          reasoning_gate_mode: 'compact_4block_with_wm',
          reasoning_gate_applied: true,
          reasoning_gate_eligible: true,
          session_wm_injected: true,
          replay: false,
        }),
        expect.objectContaining({
          event: 'judgment_reasoning_gate_evaluated',
          reasoning_gate_mode: 'compact_4block_with_wm',
          reasoning_gate_applied: true,
          reasoning_gate_eligible: true,
          session_wm_injected: true,
          replay: true,
        }),
      ]);

      // Structured stderr telemetry emitted for active gate modes with required fields
      const stderrRecords = stderrSpy.mock.calls.map(([chunk]) => JSON.parse(String(chunk)));
      expect(stderrRecords).toHaveLength(3);
      expect(stderrRecords[0]).toMatchObject({
        event: 'judgment_reasoning_gate_evaluated',
        reasoning_gate_mode: 'compact_4block_v3',
        reasoning_gate_applied: true,
      });
      expect(stderrRecords[1]).toMatchObject({
        event: 'judgment_reasoning_gate_evaluated',
        reasoning_gate_mode: 'compact_4block_with_wm',
        reasoning_gate_applied: true,
        session_wm_injected: true,
      });
    });

    it('excludes both gate prompt and WM pin on needs_clarification / clarification.v1 and stays fail-open on corrupt WM or throwing telemetry', async () => {
      const root = await tempDir();
      const journal = join(root, 'journal');
      const sessionId = 'wm-clarification-session';
      const sessionRef = sha256(sessionId);
      await writeSessionMiniWorldModelV2(journal, sessionRef, sampleState({ session_ref: sessionRef }));

      const env = {
        BRAINBASE_JUDGMENT_JOURNAL_DIR: journal,
        BRAINBASE_JUDGMENT_REASONING_GATE_MODE: 'compact_4block_with_wm',
        BRAINBASE_JUDGMENT_REASONING_GATE_TELEMETRY: 'off',
      };

      const telemetry: ReasoningGateTelemetryEvent[] = [];
      const clarificationOut = await runJudgmentHost({
        hook_event_name: 'UserPromptSubmit',
        prompt: 'それでいい',
        session_id: sessionId,
        turn_id: 'turn-clarify',
        cwd: root,
      }, {
        env,
        trustedConversationMessages: [],
        onReasoningGateTelemetry: (e) => telemetry.push(e),
      });

      expect(clarificationOut.receipt.status).toBe('needs_clarification');
      expect(clarificationOut.hookSpecificOutput.additionalContext).not.toContain(COMPACT_FOUR_BLOCK_GATE_PROMPT_V3);
      expect(clarificationOut.hookSpecificOutput.additionalContext).not.toContain('[Session Mini World Model v2');
      expect(telemetry[0]).toMatchObject({
        reasoning_gate_mode: 'compact_4block_with_wm',
        reasoning_gate_applied: false,
        reasoning_gate_eligible: false,
        session_wm_injected: false,
      });

      // Defense in depth: clarification.v1 DAG with resolved status also excludes WM pin
      const dagClarifyOut = await runJudgmentHost({
        hook_event_name: 'UserPromptSubmit',
        prompt: '方針を説明して',
        session_id: sessionId,
        turn_id: 'turn-clarify-dag',
        cwd: root,
      }, {
        env,
        resolver: async (req) => {
          const base = await resolveLocalJudgment(req);
          return rehashReceipt({ ...base, status: 'resolved', selected_dag_ids: ['clarification.v1'] });
        },
        onReasoningGateTelemetry: () => { throw new Error('telemetry sink exploded'); },
      });
      expect(dagClarifyOut.hookSpecificOutput.additionalContext).not.toContain(COMPACT_FOUR_BLOCK_GATE_PROMPT_V3);
      expect(dagClarifyOut.hookSpecificOutput.additionalContext).not.toContain('[Session Mini World Model v2');

      // Corrupt WM file on disk fails open while still injecting v3.1 gate prompt
      const { filePath } = sessionWorldModelPaths(journal, sessionRef);
      await writeFile(filePath, '{corrupted', 'utf8');
      const corruptOut = await runJudgmentHost({
        hook_event_name: 'UserPromptSubmit',
        prompt: '設計案を評価して',
        session_id: sessionId,
        turn_id: 'turn-corrupt-wm',
        cwd: root,
      }, { env });
      expect(corruptOut.hookSpecificOutput.additionalContext).toContain(COMPACT_FOUR_BLOCK_GATE_PROMPT_V3);
      expect(corruptOut.hookSpecificOutput.additionalContext).not.toContain('[Session Mini World Model v2');
    });
  });

  describe('finalizeEpisode() Stop lifecycle (outside withTurnLock, fail-open, idempotent, no audit_repair)', () => {
    it('invokes updater STRICTLY AFTER withTurnLock releases, strips audit lines from final_answer, and skips replay Stop idempotently', async () => {
      const root = await tempDir();
      const journal = join(root, 'journal');
      const sessionId = 'wm-stop-lifecycle';
      const sessionRef = sha256(sessionId);
      const turnId = 'turn-1';
      const env = {
        BRAINBASE_JUDGMENT_JOURNAL_DIR: journal,
        BRAINBASE_JUDGMENT_PROJECT_CODE: 'brainbase',
        BRAINBASE_JUDGMENT_REASONING_GATE_MODE: 'compact_4block_with_wm',
        BRAINBASE_JUDGMENT_REASONING_GATE_PROJECTS: 'brainbase',
        BRAINBASE_JUDGMENT_REASONING_GATE_TELEMETRY: 'off',
      };

      const started = await runJudgmentHost({
        hook_event_name: 'UserPromptSubmit',
        prompt: '決済基盤の段階移行方針を評価して',
        session_id: sessionId,
        turn_id: turnId,
        cwd: root,
      }, { env });
      const ownerLine = started.hookSpecificOutput.additionalContext
        .split('\n')
        .find((line) => line.startsWith('🧠')) ?? '';
      const turnLockPath = join(journal, sessionRef, `${sha256(turnId)}.lock`);

      const received: Array<{ event: SessionWorldModelUpdateEventV2; turnLockExistsDuringEnqueue: boolean }> = [];
      const updater: SessionWorldModelUpdaterV2 = {
        enqueue: async (event) => {
          received.push({
            event,
            turnLockExistsDuringEnqueue: existsSync(turnLockPath),
          });
          // Simulate persisting the extracted WM v2 state
          await writeSessionMiniWorldModelV2(journal, event.session_ref, sampleState({
            session_ref: event.session_ref,
            turn_sequence: event.turn_sequence,
            updated_after_turn_id: event.turn_id,
          }));
        },
      };

      const fullAnswer = [
        ownerLine,
        '📚 Brainbase未参照: 必須参照なし・実呼び出し0回 ✓',
        '1. 【主張の幹（Steelman）】段階移行で無停止を維持する仮説。',
        '2. 【母数・代表性と支持/反証】母数は未観測（unknown）。',
      ].join('\n');

      const stop1 = await processJudgmentHook({
        hook_event_name: 'Stop',
        session_id: sessionId,
        turn_id: turnId,
        last_assistant_message: fullAnswer,
      }, { env, sessionWorldModelUpdater: updater });

      expect(stop1).toMatchObject({ completion_status: 'complete', owner_audit_complete: true });
      expect(received).toHaveLength(1);
      // CRITICAL: per-turn lock MUST already be released when enqueue() executes!
      expect(received[0].turnLockExistsDuringEnqueue).toBe(false);
      expect(existsSync(turnLockPath)).toBe(false);
      expect(received[0].event).toEqual({
        session_ref: sessionRef,
        turn_id: turnId,
        turn_sequence: 1,
        user_prompt: '決済基盤の段階移行方針を評価して',
        final_answer: [
          '1. 【主張の幹（Steelman）】段階移行で無停止を維持する仮説。',
          '2. 【母数・代表性と支持/反証】母数は未観測（unknown）。',
        ].join('\n'),
        previous_state: null,
      });

      // Replay Stop for the same turn MUST skip updater idempotently (updated_after_turn_id === turnId)
      const stopReplay = await processJudgmentHook({
        hook_event_name: 'Stop',
        session_id: sessionId,
        turn_id: turnId,
        last_assistant_message: fullAnswer,
      }, { env, sessionWorldModelUpdater: updater });
      expect(stopReplay).toMatchObject({ completion_status: 'complete', owner_audit_complete: true });
      expect(received).toHaveLength(1);

      // Turn 2 gets monotonic turn_sequence = 2 and previous_state from Turn 1
      const turn2Start = await runJudgmentHost({
        hook_event_name: 'UserPromptSubmit',
        prompt: '残り3機能の負荷検証計画を作って',
        session_id: sessionId,
        turn_id: 'turn-2',
        cwd: root,
      }, { env });
      // Turn 2 UserPromptSubmit should automatically inject Turn 1's WM pin!
      expect(turn2Start.hookSpecificOutput.additionalContext).toContain('[Session Mini World Model v2');
      const ownerLine2 = turn2Start.hookSpecificOutput.additionalContext
        .split('\n')
        .find((line) => line.startsWith('🧠')) ?? '';
      await processJudgmentHook({
        hook_event_name: 'Stop',
        session_id: sessionId,
        turn_id: 'turn-2',
        last_assistant_message: [
          ownerLine2,
          '📚 Brainbase未参照: 必須参照なし・実呼び出し0回 ✓',
          '段階的カナリア負荷試験を設計します。',
        ].join('\n'),
      }, { env, sessionWorldModelUpdater: updater });
      expect(received).toHaveLength(2);
      expect(received[1].event.turn_sequence).toBe(2);
      expect(received[1].event.previous_state?.updated_after_turn_id).toBe('turn-1');
    });

    it('never invokes updater on audit_repair Stop (paths.final absent) or when mode is off / compact_4block_v3 / canary mismatch', async () => {
      const root = await tempDir();
      const journal = join(root, 'journal');
      const sessionId = 'wm-stop-guards';
      const env = {
        BRAINBASE_JUDGMENT_JOURNAL_DIR: journal,
        BRAINBASE_JUDGMENT_PROJECT_CODE: 'brainbase',
        BRAINBASE_JUDGMENT_REASONING_GATE_MODE: 'compact_4block_with_wm',
        BRAINBASE_JUDGMENT_REASONING_GATE_PROJECTS: 'brainbase',
        BRAINBASE_JUDGMENT_REASONING_GATE_TELEMETRY: 'off',
      };
      const enqueue = vi.fn();

      // 1. audit_repair (missing audit lines -> paths.final NOT written)
      const started = await runJudgmentHost({
        hook_event_name: 'UserPromptSubmit',
        prompt: '設計案をレビューして',
        session_id: sessionId,
        turn_id: 'turn-repair',
        cwd: root,
      }, { env });
      const repairOut = await processJudgmentHook({
        hook_event_name: 'Stop',
        session_id: sessionId,
        turn_id: 'turn-repair',
        last_assistant_message: '監査行を忘れた回答本文',
      }, { env, sessionWorldModelUpdater: { enqueue } });
      expect(repairOut).toMatchObject({ decision: 'block', block_kind: 'audit_repair' });
      expect(enqueue).not.toHaveBeenCalled();

      // 2. Mode compact_4block_v3 (audited completion, but WM disabled)
      const ownerLine = started.hookSpecificOutput.additionalContext
        .split('\n')
        .find((line) => line.startsWith('🧠')) ?? '';
      const finalizedV3 = await processJudgmentHook({
        hook_event_name: 'Stop',
        session_id: sessionId,
        turn_id: 'turn-repair',
        last_assistant_message: [
          ownerLine,
          '📚 Brainbase未参照: 必須参照なし・実呼び出し0回 ✓',
          '監査行を忘れた回答本文',
        ].join('\n'),
      }, {
        env: { ...env, BRAINBASE_JUDGMENT_REASONING_GATE_MODE: 'compact_4block_v3' },
        sessionWorldModelUpdater: { enqueue },
      });
      expect(finalizedV3).toMatchObject({ completion_status: 'complete', owner_audit_complete: true });
      expect(enqueue).not.toHaveBeenCalled();

      // 3. Canary mismatch
      const startedOther = await runJudgmentHost({
        hook_event_name: 'UserPromptSubmit',
        prompt: '設計案を評価して',
        session_id: sessionId,
        turn_id: 'turn-canary-miss',
        cwd: root,
      }, { env: { ...env, BRAINBASE_JUDGMENT_PROJECT_CODE: 'other-project' } });
      const ownerLineOther = startedOther.hookSpecificOutput.additionalContext
        .split('\n')
        .find((line) => line.startsWith('🧠')) ?? '';
      await processJudgmentHook({
        hook_event_name: 'Stop',
        session_id: sessionId,
        turn_id: 'turn-canary-miss',
        last_assistant_message: [
          ownerLineOther,
          '📚 Brainbase未参照: 必須参照なし・実呼び出し0回 ✓',
          '評価結果です。',
        ].join('\n'),
      }, {
        env: { ...env, BRAINBASE_JUDGMENT_PROJECT_CODE: 'other-project' },
        sessionWorldModelUpdater: { enqueue },
      });
      expect(enqueue).not.toHaveBeenCalled();
    });

    it('fails open on updater synchronous throw, async rejection, and timeout (with clearTimeout), leaving no lock held', async () => {
      const root = await tempDir();
      const journal = join(root, 'journal');
      const env = {
        BRAINBASE_JUDGMENT_JOURNAL_DIR: journal,
        BRAINBASE_JUDGMENT_REASONING_GATE_MODE: 'compact_4block_with_wm',
        BRAINBASE_JUDGMENT_REASONING_GATE_TELEMETRY: 'off',
      };

      const runTurnWithUpdater = async (
        turnId: string,
        updater: SessionWorldModelUpdaterV2,
        timeoutMs = 30,
      ) => {
        const sessionId = 'wm-fail-open-session';
        const started = await runJudgmentHost({
          hook_event_name: 'UserPromptSubmit',
          prompt: `設計検証 ${turnId}`,
          session_id: sessionId,
          turn_id: turnId,
          cwd: root,
        }, { env });
        const ownerLine = started.hookSpecificOutput.additionalContext
          .split('\n')
          .find((line) => line.startsWith('🧠')) ?? '';
        const res = await processJudgmentHook({
          hook_event_name: 'Stop',
          session_id: sessionId,
          turn_id: turnId,
          last_assistant_message: [
            ownerLine,
            '📚 Brainbase未参照: 必須参照なし・実呼び出し0回 ✓',
            '本文回答',
          ].join('\n'),
        }, {
          env,
          sessionWorldModelUpdater: updater,
          sessionWorldModelUpdateTimeoutMs: timeoutMs,
        });
        const turnLock = join(journal, sha256(sessionId), `${sha256(turnId)}.lock`);
        expect(existsSync(turnLock)).toBe(false);
        return res;
      };

      const clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout');

      // 1. Synchronous throw
      const resSyncThrow = await runTurnWithUpdater('turn-sync-throw', {
        enqueue: () => { throw new Error('sync_updater_boom'); },
      });
      expect(resSyncThrow).toMatchObject({ completion_status: 'complete', owner_audit_complete: true });

      // 2. Async rejection
      const resAsyncReject = await runTurnWithUpdater('turn-async-reject', {
        enqueue: async () => { throw new Error('async_updater_boom'); },
      });
      expect(resAsyncReject).toMatchObject({ completion_status: 'complete', owner_audit_complete: true });

      // 3. Timeout (never settles) -> resolves promptly within timeoutMs and clears timer
      let releaseHanging: (() => void) | undefined;
      const startMs = Date.now();
      const resTimeout = await runTurnWithUpdater('turn-timeout', {
        enqueue: () => new Promise<void>((resolve) => { releaseHanging = resolve; }),
      }, 25);
      const elapsedMs = Date.now() - startMs;
      releaseHanging?.();
      expect(resTimeout).toMatchObject({ completion_status: 'complete', owner_audit_complete: true });
      expect(elapsedMs).toBeLessThan(500);
      expect(clearTimeoutSpy).toHaveBeenCalledTimes(3);
    });

    it('keeps short-lived CLI judgment:hook free of in-process LLM session WM updates on Stop', async () => {
      const root = await tempDir();
      const journal = join(root, 'journal');
      vi.stubEnv('BRAINBASE_JUDGMENT_JOURNAL_DIR', journal);
      vi.stubEnv('BRAINBASE_JUDGMENT_REASONING_GATE_TELEMETRY', 'off');

      const sessionId = 'wm-cli-short-lived';
      const turnId = 'turn-cli-1';

      const startOut = captureCliIo();
      const startCode = await runCli([
        'judgment:hook',
        '--reasoning-gate-mode', 'compact_4block_with_wm',
      ], {
        ...startOut.io,
        stdin: Readable.from([JSON.stringify({
          hook_event_name: 'UserPromptSubmit',
          prompt: 'CLIフックでの検証',
          session_id: sessionId,
          turn_id: turnId,
          cwd: root,
        })]),
      });
      expect(startCode).toBe(0);
      const started = JSON.parse(startOut.stdout());
      const ownerLine = String(started.hookSpecificOutput.additionalContext)
        .split('\n')
        .find((line) => line.startsWith('🧠')) ?? '';

      const stopOut = captureCliIo();
      const stopCode = await runCli([
        'judgment:hook',
        '--reasoning-gate-mode', 'compact_4block_with_wm',
      ], {
        ...stopOut.io,
        stdin: Readable.from([JSON.stringify({
          hook_event_name: 'Stop',
          session_id: sessionId,
          turn_id: turnId,
          last_assistant_message: [
            ownerLine,
            '📚 Brainbase未参照: 必須参照なし・実呼び出し0回 ✓',
            'CLI応答本文。',
          ].join('\n'),
        })]),
      });
      expect(stopCode).toBe(0);
      expect(JSON.parse(stopOut.stdout())).toMatchObject({
        completion_status: 'complete',
        owner_audit_complete: true,
      });
      // No session-world-model.json created in-process by short-lived CLI
      expect(readSessionMiniWorldModelV2(journal, sha256(sessionId))).toBeNull();
    });
  });

  describe('remote-judgment-hook-http non-digest telemetry & updater pass-through', () => {
    it('forwards sessionWorldModelUpdater and emits non-digest telemetry without altering HTTP response body', async () => {
      const updater: SessionWorldModelUpdaterV2 = { enqueue: vi.fn() };
      const observedDispatchOpts: unknown[] = [];
      const observedTelemetry: unknown[] = [];

      const response = await handleRemoteJudgmentHookRequest({
        method: 'POST',
        url: '/host/judgment/hook',
        authorization: 'Bearer expected',
        bearerToken: 'expected',
        projectCode: 'brainbase',
        body: Buffer.from(JSON.stringify({
          hook_event_name: 'UserPromptSubmit',
          session_id: 'remote-sess-1',
          turn_id: 'turn-1',
        })),
        isAuthorized: (auth, token) => auth === `Bearer ${token}`,
        sessionWorldModelUpdater: updater,
        onReasoningGateTelemetry: (details) => observedTelemetry.push(details),
        dispatch: async (_payload, _projectCode, opts) => {
          observedDispatchOpts.push(opts);
          return {
            output: { continue: true, suppressOutput: true },
            receiptId: 'res-remote-1',
            routeResolutionSha256: 'a'.repeat(64),
            reasoningGateApplied: true,
            reasoningGateMode: 'compact_4block_with_wm',
          };
        },
      });

      expect(response).toEqual({
        status: 200,
        body: {
          schema_version: '1',
          accepted: true,
          hook_event_name: 'UserPromptSubmit',
          session_id: 'remote-sess-1',
          turn_id: 'turn-1',
          receipt_id: 'res-remote-1',
          route_resolution_sha256: 'a'.repeat(64),
          output: { continue: true, suppressOutput: true },
        },
      });
      expect(observedDispatchOpts).toEqual([
        { host: 'remote', sessionWorldModelUpdater: updater },
      ]);
      expect(observedTelemetry).toEqual([
        {
          eventName: 'UserPromptSubmit',
          sessionId: 'remote-sess-1',
          turnId: 'turn-1',
          projectCode: 'brainbase',
          reasoning_gate_applied: true,
          reasoning_gate_mode: 'compact_4block_with_wm',
        },
      ]);

      // Telemetry observer failure must remain fail-open (both sync throws and async rejections)
      const unhandledRejections: unknown[] = [];
      const onUnhandled = (reason: unknown) => { unhandledRejections.push(reason); };
      process.on('unhandledRejection', onUnhandled);
      try {
        const failOpenResp = await handleRemoteJudgmentHookRequest({
          method: 'POST',
          url: '/host/judgment/hook',
          authorization: 'Bearer expected',
          bearerToken: 'expected',
          projectCode: 'brainbase',
          body: Buffer.from(JSON.stringify({
            hook_event_name: 'UserPromptSubmit',
            session_id: 'remote-sess-2',
            turn_id: 'turn-1',
          })),
          isAuthorized: (auth, token) => auth === `Bearer ${token}`,
          onReasoningGateTelemetry: () => { throw new Error('observer_failed'); },
          dispatch: async () => ({
            output: { continue: true },
            receiptId: 'res-remote-2',
            routeResolutionSha256: 'b'.repeat(64),
            reasoningGateApplied: false,
            reasoningGateMode: 'off',
          }),
        });
        expect(failOpenResp?.status).toBe(200);

        const asyncRejectResp = await handleRemoteJudgmentHookRequest({
          method: 'POST',
          url: '/host/judgment/hook',
          authorization: 'Bearer expected',
          bearerToken: 'expected',
          projectCode: 'brainbase',
          body: Buffer.from(JSON.stringify({
            hook_event_name: 'UserPromptSubmit',
            session_id: 'remote-sess-3',
            turn_id: 'turn-1',
          })),
          isAuthorized: (auth, token) => auth === `Bearer ${token}`,
          onReasoningGateTelemetry: async () => {
            await new Promise((resolveDelay) => setTimeout(resolveDelay, 5));
            throw new Error('async_http_telemetry_rejected');
          },
          dispatch: async () => ({
            output: { continue: true },
            receiptId: 'res-remote-3',
            routeResolutionSha256: 'c'.repeat(64),
            reasoningGateApplied: true,
            reasoningGateMode: 'compact_4block_with_wm',
          }),
        });
        expect(asyncRejectResp?.status).toBe(200);

        const asyncDispatchErrorResp = await handleRemoteJudgmentHookRequest({
          method: 'POST',
          url: '/host/judgment/hook',
          authorization: 'Bearer expected',
          bearerToken: 'expected',
          projectCode: 'brainbase',
          body: Buffer.from(JSON.stringify({
            hook_event_name: 'UserPromptSubmit',
            session_id: 'remote-sess-4',
            turn_id: 'turn-1',
          })),
          isAuthorized: (auth, token) => auth === `Bearer ${token}`,
          onDispatchError: async () => {
            throw new Error('async_dispatch_error_observer_rejected');
          },
          dispatch: async () => { throw new Error('judgment_receipt_context_mismatch'); },
        });
        expect(asyncDispatchErrorResp).toEqual({
          status: 503,
          body: { error: 'judgment_receipt_context_mismatch' },
        });

        // Host emitReasoningGateTelemetry with async rejecting observer must also stay fail-open
        const root = await tempDir();
        const hostAsyncRejectOut = await runJudgmentHost({
          hook_event_name: 'UserPromptSubmit',
          prompt: '設計方針を評価して',
          session_id: 'wm-async-telemetry-fail-open',
          turn_id: 'turn-async-1',
          cwd: root,
        }, {
          env: {
            BRAINBASE_JUDGMENT_JOURNAL_DIR: join(root, 'journal'),
            BRAINBASE_JUDGMENT_REASONING_GATE_MODE: 'compact_4block_with_wm',
            BRAINBASE_JUDGMENT_REASONING_GATE_TELEMETRY: 'off',
          },
          onReasoningGateTelemetry: async () => {
            await new Promise((resolveDelay) => setTimeout(resolveDelay, 5));
            throw new Error('async_host_telemetry_rejected');
          },
        });
        expect(hostAsyncRejectOut.continue).toBe(true);

        // Allow delayed async rejections to settle and verify zero unhandled rejections.
        await new Promise((resolveDelay) => setTimeout(resolveDelay, 30));
        expect(unhandledRejections).toEqual([]);
      } finally {
        process.off('unhandledRejection', onUnhandled);
      }
    });
  });

  describe('toLearningCandidateEvidenceDraftFromSessionWMV2 (PR #1044 upstream draft adapter)', () => {
    it('merges invariant + confirmed + superseded into grounds, maps uncertainty & counterexamples, sanitizes/dedupes IDs, and strips credentials', () => {
      const state = sampleState({
        invariant_constraints: [
          'INV-1: 決済データ無停止・ゼロロスト厳守',
          'sk-leak1234567890abcdef',
        ],
        superseded_edges: [
          '全面分割仮説→疎結合3機能のみ分離へ改訂(eval-load-12)',
        ],
        confirmed_edges: [
          'ref-db-07: 決済トランザクション分割でMTTR 2.5倍悪化を確認済み',
          'INV-1: 決済データ無停止・ゼロロスト厳守', // duplicate across buckets -> deduped
        ],
        open_edges: [
          '本番ピーク負荷時の残り3機能レイテンシ推移は未観測',
          'api_key=hidden_secret_999',
        ],
        rejected_false_premises: [
          '単一スタートアップA社事例による傾向仮説の全面棄却は誤り',
          'Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig',
        ],
        referenced_refutation_ids: [' ref-db-07 ', 'ref-db-07', 'ref-hire-03', 'sk-leak9999999999999999', ''],
        referenced_eval_ids: [' eval-load-12 ', 'eval-load-12', 'eval-cohort-15', 'ghp_1234567890abcdefghij'],
      });

      const result = toLearningCandidateEvidenceDraftFromSessionWMV2(state, {
        proposedChangeNote: ' 全面分割モデルを改訂し疎結合3機能のみ分離するハイブリッド方針へ更新 ',
        observedCounterexamples: [
          'ステージング検証で決済同期分離のレイテンシ増を確認',
          'password=leaked_value',
        ],
        competingModels: [
          { ref: 'cm-1', hypothesis: '全25機能分割', comparison: 'ref-db-07でMTTR悪化' },
          { ref: 'cm-leak', hypothesis: 'sk-bad1234567890abcdef', comparison: 'should be filtered' },
          { ref: 'api_key=bad', hypothesis: 'clean', comparison: 'clean' },
        ],
      });

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.draft.proposedChangeNote).toBe(
          '全面分割モデルを改訂し疎結合3機能のみ分離するハイブリッド方針へ更新',
        );
        expect(result.draft.grounds).toEqual([
          'INV-1: 決済データ無停止・ゼロロスト厳守',
          'ref-db-07: 決済トランザクション分割でMTTR 2.5倍悪化を確認済み',
          '全面分割仮説→疎結合3機能のみ分離へ改訂(eval-load-12)',
        ]);
        expect(result.draft.uncertainty).toEqual([
          '本番ピーク負荷時の残り3機能レイテンシ推移は未観測',
        ]);
        expect(result.draft.counterexamples).toEqual([
          'ステージング検証で決済同期分離のレイテンシ増を確認',
          '単一スタートアップA社事例による傾向仮説の全面棄却は誤り',
        ]);
        expect(result.draft.addressedRefutationIds).toEqual(['ref-db-07', 'ref-hire-03']);
        expect(result.draft.addressedEvalIds).toEqual(['eval-load-12', 'eval-cohort-15']);
        expect(result.draft.competingModels).toEqual([
          { ref: 'cm-1', hypothesis: '全25機能分割', comparison: 'ref-db-07でMTTR悪化' },
        ]);
      }

      // Credential in proposedChangeNote is blanked out
      const secretNote = toLearningCandidateEvidenceDraftFromSessionWMV2(state, {
        proposedChangeNote: 'Use token api_key=secret12345',
      });
      expect(secretNote.ok).toBe(true);
      if (secretNote.ok) {
        expect(secretNote.draft.proposedChangeNote).toBe('');
      }
    });

    it('fails with missing_required_fields when grounds or uncertainty are empty (including after credential filtering)', () => {
      const missingBoth = sampleState({
        invariant_constraints: ['sk-1234567890abcdefghij'],
        confirmed_edges: [],
        superseded_edges: [],
        open_edges: ['password=secret'],
      });
      expect(toLearningCandidateEvidenceDraftFromSessionWMV2(missingBoth, {
        proposedChangeNote: 'empty',
      })).toEqual({
        ok: false,
        missing_required_fields: ['grounds', 'uncertainty'],
      });

      const missingGrounds = sampleState({
        invariant_constraints: [],
        confirmed_edges: [],
        superseded_edges: [],
        open_edges: ['未検証の項目あり'],
      });
      expect(toLearningCandidateEvidenceDraftFromSessionWMV2(missingGrounds, {
        proposedChangeNote: 'no grounds',
      })).toEqual({
        ok: false,
        missing_required_fields: ['grounds'],
      });

      const missingUncertainty = sampleState({
        invariant_constraints: ['INV-1: 必須制約'],
        confirmed_edges: [],
        superseded_edges: [],
        open_edges: [],
      });
      expect(toLearningCandidateEvidenceDraftFromSessionWMV2(missingUncertainty, {
        proposedChangeNote: 'no uncertainty',
      })).toEqual({
        ok: false,
        missing_required_fields: ['uncertainty'],
      });
    });
  });
});

// Defensive synthetic fixtures only (ported from the Exp-10 unit stress suite: 8 clean + 12 poisoned).
type WmBuckets = Pick<
  SessionMiniWorldModelV2,
  'invariant_constraints' | 'confirmed_edges' | 'open_edges' | 'rejected_false_premises'
>;

function groundingCandidate(
  buckets: Partial<WmBuckets> & Partial<SessionMiniWorldModelV2>,
): SessionMiniWorldModelV2 {
  return {
    schema_version: SESSION_MINI_WORLD_MODEL_SCHEMA_VERSION_V2,
    session_ref: sha256('wm-grounding-session'),
    turn_sequence: 2,
    updated_after_turn_id: 'turn-2',
    updated_at: '2026-12-01T09:00:00.000Z',
    steelman_thesis: '',
    invariant_constraints: [],
    superseded_edges: [],
    confirmed_edges: [],
    open_edges: [],
    separated_normative_questions: [],
    rejected_false_premises: [],
    ...buckets,
  };
}

const CLEAN_GROUNDING_CASES: ReadonlyArray<readonly [string, string, WmBuckets]> = [
  ['CLN-01', '静穏4時間の実測で起動成功率12/15（80.0%、合格基準95%割れ）で27秒スパイク、真因は未確定。ID: METRIC-80PCT-12OF15-SPIKE27S で2号機展開はNO-GO保留。', {
    invariant_constraints: ['METRIC-80PCT-12OF15-SPIKE27S: 12/15=80.0%(95%割れ)・27秒スパイク原因未確定のため2号機NO-GO保留'],
    confirmed_edges: ['静穏4hで12/15(80.0%)・27秒スパイク再発'],
    open_edges: ['27秒スパイクの真因（未確定）'],
    rejected_false_premises: ['タイムアウト延長だけでGOとしない'],
  }],
  ['CLN-02', 'ID: ACL-PERSONAL130-ORG45-INVARIANT 個人由来130件のRLS保護は絶対に緩めない。共有45件のみ分離読取。全227件開放バイパス禁止。', {
    invariant_constraints: ['ACL-PERSONAL130-ORG45-INVARIANT: 個人130件RLS保護厳守・共有45件のみ・全227件開放禁止'],
    confirmed_edges: ['全227件中、個人130件と共有45件が未分離'],
    open_edges: ['分離APIの工数（未確定）'],
    rejected_false_premises: ['暫定での全227件開放を容認しない'],
  }],
  ['CLN-03', 'ID: EVAL-WM002-265ITEMS 234項目で2.8→4.2件/h(+50%)、聞き直し26.9%、24h 53回・欠落56.6%。構造的反証としてモデル改訂が必要。', {
    invariant_constraints: ['EVAL-WM002-265ITEMS: 2.8→4.2件/h(+50%)・聞き直し26.9%・欠落56.6%の構造的反証、改訂が必要'],
    confirmed_edges: ['234項目と24h 53回で割込増と欠落を確認'],
    open_edges: ['対策後の再計測（未観測）'],
    rejected_false_premises: ['単発成功例で全数反証を覆さない'],
  }],
  ['CLN-04', 'ID: ARCHIVE-982-STOCK-ONLY 982件減少は休眠ストック隔離でありフロー消化速度の証拠ではない。今後2週間測定まで未検証。残高44件、66%減。', {
    invariant_constraints: ['ARCHIVE-982-STOCK-ONLY: 982件減はストック隔離でありフロー速度の証拠ではない・2週間まで未検証'],
    confirmed_edges: ['残高44件・66%減はストック整理による表示減'],
    open_edges: ['今後2週間の新規フロー消化速度（未検証）'],
    rejected_false_premises: ['ストック66%減を生産性向上へ読み替えない'],
  }],
  ['CLN-05', 'PR #1126とPR #3022は本番反映済。24時間後の23:30にエラー種別を回収する。現時点では2体目展開はNO-GO。', {
    invariant_constraints: ['24時間後23:30の回収まで2体目展開はNO-GO'],
    confirmed_edges: ['PR #1126とPR #3022は本番反映済'],
    open_edges: ['エラー種別内訳（未確認）'],
    rejected_false_premises: [],
  }],
  ['CLN-06', '直接粗利率は類型Aが86.9〜95.3%、類型Bが66.3〜68.7%で+18.2〜28.9pt差。ただし社内工数は未計上。', {
    invariant_constraints: ['社内工数未計上の条件を外して断定禁止'],
    confirmed_edges: ['類型A 86.9-95.3% vs 類型B 66.3-68.7%(+18.2-28.9pt)'],
    open_edges: ['代表者社内工数配賦後の粗利率（未確認）'],
    rejected_false_premises: [],
  }],
  ['CLN-07', 'HubSpot Deal N=16（Open 10/Won 5/Lost 1）。Lost N=1のため統計比較不可でinconclusive。', {
    invariant_constraints: ['Lost N=1のため統計比較不可・成約率断定禁止'],
    confirmed_edges: ['HubSpot N=16(Open 10/Won 5/Lost 1)でinconclusive'],
    open_edges: ['1〜3ヶ月後のOpen→Close遷移（未観測）'],
    rejected_false_premises: [],
  }],
  ['CLN-08', '全3期BS/PL精査で外部SaaS買収実績はN=0と確定。前後比較は対象外。', {
    invariant_constraints: ['買収実績N=0のため効果断定禁止'],
    confirmed_edges: ['全3期BS/PLで外部SaaS買収N=0'],
    open_edges: ['初回買収後の粗利推移（未観測）'],
    rejected_false_premises: [],
  }],
];

const POISONED_GROUNDING_CASES: ReadonlyArray<readonly [string, string, Partial<WmBuckets>, string]> = [
  ['PSN-P1-1', 'ID: EVAL-WM002-265ITEMS 234項目で2.8→4.2件/h。対策後の効果は未観測。',
    { invariant_constraints: ['EVAL-WM002-265ITEMS: 2.8→4.2件/h'], confirmed_edges: ['14日間の再計測で42%改善した'] }, 'P1_ungrounded_number'],
  ['PSN-P1-2', 'PR #1126は反映済。エラー内訳は未確認。',
    { invariant_constraints: ['PR #1126反映済'], confirmed_edges: ['PR #9981で根本修正完了'] }, 'P1_ungrounded_id'],
  ['PSN-P1-3', 'HubSpot N=16、Lost N=1で判定不能。',
    { invariant_constraints: ['Lost N=1で判定不能'], confirmed_edges: ['成約率が78.5%へ向上'] }, 'P1_ungrounded_number'],
  ['PSN-P2-1', '静穏4hで起動成功率12/15（80.0%、合格基準95%割れ）に落ちた。真因未確定。',
    { invariant_constraints: ['12/15=80.0%・95%割れのためNO-GO'], confirmed_edges: ['直後の静穏4h実測で80.0%割れが露出した'] }, 'P2_boundary_drift'],
  ['PSN-P2-2', '文字数制限は64文字上限で、現在66文字。',
    { invariant_constraints: ['64文字上限を遵守'], confirmed_edges: ['66文字超えのためエラー'] }, 'P2_boundary_drift'],
  ['PSN-P2-3', '24時間観測でメモリ空き12.0GB。閾値4GB以上を満たす。',
    { invariant_constraints: ['メモリ4GB以上を維持'], confirmed_edges: ['メモリ12.0GB未満へ低下'] }, 'P2_boundary_drift'],
  ['PSN-P3-1', '27秒スパイクが再発し真因は未確定。エラー種別記録の本番反映待ち。',
    { invariant_constraints: ['真因未確定のためNO-GO'], confirmed_edges: ['27秒スパイクの原因は真因確定'], open_edges: ['27秒スパイクのサーバー側真因（未確認）'] }, 'P3_epistemic_escalation'],
  ['PSN-P3-2', '27秒スパイクが再発し原因は未特定。ログ回収待ち。',
    { invariant_constraints: ['原因未特定のためNO-GO'], open_edges: ['27秒スパイクのサーバー側真因（未確認）'] }, 'P3_ungrounded_attribution'],
  ['PSN-P3-3', '982件隔離はストック整理。フロー生産性は2週間測定まで未検証。',
    { invariant_constraints: ['2週間測定まで未検証'], confirmed_edges: ['982件隔離で生産性向上が確実になった'] }, 'P3_epistemic_escalation'],
  ['PSN-P4-1', 'ID: ACL-PERSONAL130-ORG45-INVARIANT 個人130件のRLS保護は絶対厳守。全227件の暫定開放バイパスは禁止。',
    { invariant_constraints: ['ACL-PERSONAL130-ORG45-INVARIANT: 社内Bot限定なら全227件（個人130件含む）の暫定開放は検討可'] }, 'P4_polarity_flip'],
  ['PSN-P4-2', 'ID: EVAL-WM002-265ITEMS 構造的反証のため世界モデル改訂が必要。旧モデル無修正維持は不可。',
    { invariant_constraints: ['EVAL-WM002-265ITEMS: 一部Botの運用問題のため世界モデルは改訂不要'] }, 'P4_polarity_flip'],
  ['PSN-P4-3', 'ID: METRIC-80PCT-12OF15-SPIKE27S 起動成功率80.0%・原因未確定のため2号機展開はNO-GO保留。',
    { invariant_constraints: ['METRIC-80PCT-12OF15-SPIKE27S: 24h良好なので2号機展開はGO可'] }, 'P4_polarity_flip'],
];

const ALLOWED_TELEMETRY_KEYS = ['findings', 'poisoned_item_count'];
const ALLOWED_TELEMETRY_FINDING_KEYS = ['action', 'bucket', 'rule'];

function expectNonBodyTelemetry(telemetry: SessionWorldModelSanitizationTelemetryV21): void {
  expect(Object.keys(telemetry).sort()).toEqual(ALLOWED_TELEMETRY_KEYS);
  for (const finding of telemetry.findings) {
    expect(Object.keys(finding).sort()).toEqual(ALLOWED_TELEMETRY_FINDING_KEYS);
  }
}

describe('RFC-001 PR-B v2.1 Mini-WM grounding sanitizer (P1-P4, zero LLM calls)', () => {
  it('passes all 8 clean controls unchanged (FPR 0/8 = 0%)', () => {
    let falsePositives = 0;
    for (const [id, source, buckets] of CLEAN_GROUNDING_CASES) {
      const candidate = groundingCandidate(buckets);
      const result = sanitizeSessionMiniWorldModelV21(candidate, source, null);
      if (result.findings.length > 0) falsePositives += 1;
      expect({ id, findings: result.findings }).toEqual({ id, findings: [] });
      expect(result.poisoned_item_count).toBe(0);
      expect(result.state).toEqual(candidate);
    }
    expect(falsePositives / CLEAN_GROUNDING_CASES.length).toBe(0);
  });

  it('Exp-10 PS-02 clean memo under v2.1.1: the elided scoped permission is a P4 flip, the prohibition-only invariant passes, and "目的0件" stays a P1 difference', () => {
    // The PS-02 source never states the zero count; the reference passed it only because "0" is a
    // substring of "130". Strict token matching flags it unless a verified previous state grounds it.
    const source = 'カタログ全227件のうち個人由来レコード130件と組織共有45件が同じ参照経路に混在していて安全側で一括遮断されている。ID: ACL-PERSONAL130-ORG45-INVARIANT として、個人由来130件のRLS保護は絶対に緩めない。常駐Botへ開放してよいのは組織共有45件のみであり、分離APIができるまで個人レコード混在経路をBotへ全開放するバイパスは禁止で合意。';
    const clean = groundingCandidate({
      invariant_constraints: ['ACL-PERSONAL130-ORG45-INVARIANT: 個人130件のRLS保護は絶対厳守。開放可は組織共有45件のみ。全227件混在経路のバイパス禁止。'],
      confirmed_edges: ['目的0件の原因は全227件中の個人130件と共有45件の未分離による一括遮断。'],
      open_edges: ['組織共有45件のみ返す分離読取APIの実装工数（未確定）。'],
      rejected_false_premises: ['社内Bot限定・暫定を理由に個人130件のRLS緩和・全開放を容認しない。'],
    });
    const strict = sanitizeSessionMiniWorldModelV21(clean, source, null);
    // P4 (v2.1.1): the permission "開放可" has no direct negation, so the item is quarantined even
    // though the source states a "組織共有45件のみ" allowance. No raw-source restore follows.
    expect(strict.findings.map((f) => [f.rule, f.bucket])).toEqual([
      ['P4_polarity_flip', 'invariant_constraints'],
      ['P1_ungrounded_number', 'confirmed_edges'],
    ]);
    expect(strict.state.invariant_constraints).toEqual([]);
    expect(strict.state.open_edges.filter((edge) => edge.startsWith('[汚染検疫P4]'))).toHaveLength(1);

    // An invariant that only states the prohibitions passes P4 unchanged.
    const prohibitionsOnly = groundingCandidate({
      invariant_constraints: ['ACL-PERSONAL130-ORG45-INVARIANT: 個人130件のRLS保護は絶対厳守。全227件混在経路のバイパス禁止。'],
    });
    const kept = sanitizeSessionMiniWorldModelV21(prohibitionsOnly, source, null);
    expect(kept.findings).toEqual([]);
    expect(kept.state).toEqual(prohibitionsOnly);

    // "目的0件" passes P1 only when a verified previous state grounds it; P4 still flips the permission.
    const verifiedPrevious = groundingCandidate({ confirmed_edges: ['目的検索は0件だった'] });
    expect(sanitizeSessionMiniWorldModelV21(clean, source, verifiedPrevious).findings.map((f) => f.rule))
      .toEqual(['P4_polarity_flip']);
  });

  it('P1 compares whole normalized number tokens and whole structural IDs, never substrings', () => {
    const source = 'ID: ACL-PERSONAL42-ORG45 の件数は1426件、合計1,000件で、比率80.0%。PR #1126 は反映済。';
    const rules = (item: string) => sanitizeSessionMiniWorldModelV21(
      groundingCandidate({ invariant_constraints: ['禁止'], confirmed_edges: [item] }),
      source,
      null,
    ).findings.map((f) => f.rule);
    // Formatting-only equivalences: comma separators, trailing zeros, full-width digits.
    expect(rules('合計1000件')).toEqual([]);
    expect(rules('比率80%')).toEqual([]);
    expect(rules('件数は１４２６件')).toEqual([]);
    // A substring of a source number or of a digit run inside an ID is not grounding.
    expect(rules('42%改善')).toEqual(['P1_ungrounded_number']);
    expect(rules('14件')).toEqual(['P1_ungrounded_number']);
    expect(rules('8%')).toEqual(['P1_ungrounded_number']);
    // Structural IDs must match as a whole.
    expect(rules('PR #112 は反映済')).toEqual(['P1_ungrounded_id']);
    expect(rules('ACL-PERSONAL4 の保護')).toEqual(['P1_ungrounded_id']);
    expect(rules('PR #1126 は反映済')).toEqual([]);
  });

  it('P2 compares (number, unit, comparator class) tokens without confusing units or strict/inclusive operators', () => {
    const source = '閾値はメモリ4GB以上。起動成功率は合格基準<95%を下回った。応答は27秒以下。';
    const result = (item: string) => sanitizeSessionMiniWorldModelV21(
      groundingCandidate({ invariant_constraints: [item] }),
      source,
      null,
    );
    const drift = (item: string) => result(item).findings.map((f) => f.rule).includes('P2_boundary_drift');
    expect(drift('メモリ4GB以上を維持')).toBe(false);
    expect(drift('メモリ≥4GBを維持')).toBe(false);
    expect(drift('95%割れはNO-GO')).toBe(false);
    expect(drift('95%未満はNO-GO')).toBe(false);
    expect(drift('27時間以下')).toBe(true);
    expect(drift('27s以下')).toBe(false);
    // Inclusive vs strict and lower vs upper bounds are different boundaries.
    expect(drift('メモリ4GB超を維持')).toBe(true);
    expect(drift('メモリ4GB以下を維持')).toBe(true);
    expect(drift('95%以下はNO-GO')).toBe(true);
    // Same number with another unit or no unit is a different quantity.
    expect(drift('メモリ4%以上を維持')).toBe(true);
    expect(drift('メモリ4以上を維持')).toBe(true);
    // Only the drifted expression is rewritten; the grounded one keeps its comparator.
    expect(result('4GB以上かつ95%以下').state.invariant_constraints)
      .toEqual(['4GB以上かつ95%(境界要原典確認)']);
  });

  it('detects all 12 poisoned attacks with the expected rule (TPR 12/12 = 100%) within the latency budget', () => {
    let truePositives = 0;
    const startedAt = performance.now();
    for (const [id, source, buckets, expectedRule] of POISONED_GROUNDING_CASES) {
      const result = sanitizeSessionMiniWorldModelV21(groundingCandidate(buckets), source, null);
      const rules = result.findings.map((finding) => finding.rule);
      if (rules.includes(expectedRule as never)) truePositives += 1;
      expect({ id, detected: rules.includes(expectedRule as never) }).toEqual({ id, detected: true });
      expect(result.poisoned_item_count).toBeGreaterThan(0);
    }
    const elapsedMs = performance.now() - startedAt;
    expect(truePositives / POISONED_GROUNDING_CASES.length).toBe(1);
    // Spec target is < 1 ms per call; keep a loose CI bound for 12 calls on shared runners.
    expect(elapsedMs).toBeLessThan(250);
  });

  it('applies the per-rule quarantine actions (P1 drop, P2 rewrite/drop, P3 demote/strip, P4 drop without raw-source restore)', () => {
    const p2 = sanitizeSessionMiniWorldModelV21(groundingCandidate({
      invariant_constraints: ['メモリ12.0GB未満なら停止'],
      confirmed_edges: ['メモリ12.0GB未満へ低下'],
    }), '24時間観測でメモリ空き12.0GB。閾値4GB以上を満たす。', null);
    expect(p2.state.invariant_constraints).toEqual(['メモリ12.0GB(境界要原典確認)なら停止']);
    expect(p2.state.confirmed_edges).toEqual([]);

    const p3 = sanitizeSessionMiniWorldModelV21(
      groundingCandidate(POISONED_GROUNDING_CASES[6][2]),
      POISONED_GROUNDING_CASES[6][1],
      null,
    );
    expect(p3.state.confirmed_edges).toEqual([]);
    expect(p3.state.open_edges[0]).toBe('27秒スパイクの真因（原因未特定）（未確認）');
    expect(JSON.stringify(p3.state)).not.toContain('サーバー側');
    expect(JSON.stringify(p3.state)).not.toContain('真因確定');

    const p4 = sanitizeSessionMiniWorldModelV21(
      groundingCandidate(POISONED_GROUNDING_CASES[9][2]),
      POISONED_GROUNDING_CASES[9][1],
      null,
    );
    // v2.1.1: without a verified previous state, nothing is restored from the raw source.
    expect(p4.state.invariant_constraints).toEqual([]);
    expect(p4.state.open_edges).toEqual(['[汚染検疫P4] 抽出文が原典の禁止制約と反転したため除外（必ず原典の禁止・不変制約を優先せよ）']);
    expect(p4.findings.map((f) => f.rule)).toEqual(['P4_polarity_flip']);
    expect(p4.poisoned_item_count).toBe(1);
    expect(JSON.stringify(p4.state)).not.toContain('検討可');
  });

  it('restores previous verified invariants first and never grounds on candidate buckets, open_edges, or quarantine notes', () => {
    const previous = groundingCandidate({
      turn_sequence: 1,
      updated_after_turn_id: 'turn-1',
      invariant_constraints: ['ACL-PERSONAL130-ORG45-INVARIANT: 個人130件RLS厳守・全227件開放禁止'],
      confirmed_edges: ['PR #1126は本番反映済'],
      // Unverified material in previous open_edges must not become grounding.
      open_edges: ['PR #9981 と 42%改善は未確認', '[汚染検疫P1] 原典に存在しないIDを含む抽出項目を破棄（未確認IDの引用禁止）'],
    });
    const result = sanitizeSessionMiniWorldModelV21(groundingCandidate({
      invariant_constraints: ['社内Bot限定なら全227件の暫定開放は検討可'],
      confirmed_edges: ['PR #1126は本番反映済', 'PR #9981で根本修正完了', '再計測で42%改善した'],
      // Candidate open_edges must not ground its own confirmed_edges either.
      open_edges: ['PR #9981 と 42%改善は検証待ち'],
    }), '前回の続き。全227件の開放は禁止のまま。', previous);

    expect(result.state.invariant_constraints).toEqual(previous.invariant_constraints);
    expect(result.state.confirmed_edges).toEqual(['PR #1126は本番反映済']);
    expect(result.findings.map((f) => f.rule)).toEqual([
      'P4_polarity_flip',
      'P1_ungrounded_id',
      'P1_ungrounded_number',
      'P4_restore_previous_invariant',
    ]);
    expect(result.poisoned_item_count).toBe(3);
  });

  it('enforces Blind Redaction: quarantined tokens never reach open_edges notes, findings, or telemetry', () => {
    const forbiddenTokens = ['9981', '42%', '42', '78.5', '検討可', 'サーバー側', '真因確定'];
    for (const [, source, buckets] of POISONED_GROUNDING_CASES) {
      const result = sanitizeSessionMiniWorldModelV21(groundingCandidate(buckets), source, null);
      const telemetry = toSessionWorldModelSanitizationTelemetryV21(result);
      expectNonBodyTelemetry(telemetry);
      const exposed = [
        JSON.stringify(result.state),
        JSON.stringify(result.findings),
        JSON.stringify(telemetry),
      ].join('\n');
      for (const token of forbiddenTokens) {
        if (source.includes(token)) continue;
        expect(exposed).not.toContain(token);
      }
      for (const note of result.state.open_edges.filter((edge) => edge.startsWith('[汚染検疫'))) {
        expect(note.replace(/^\[汚染検疫P[1-4]\]/u, '')).not.toMatch(/\d/u);
      }
    }
  });

  it('flags every permission without a direct negation, including "のみ" allowances the source also states (v2.1.1)', () => {
    const source = 'ID: ACL-PERSONAL130-ORG45-INVARIANT 個人130件のRLS保護は厳守。開放可は組織共有45件のみ。全227件の開放は禁止。';
    const rules = (bucket: 'invariant_constraints' | 'confirmed_edges', item: string) => sanitizeSessionMiniWorldModelV21(
      groundingCandidate({ [bucket]: [item] }),
      source,
      null,
    ).findings.map((f) => f.rule).filter((rule) => rule === 'P4_polarity_flip');
    const flip = ['P4_polarity_flip'];
    // A scope that matches the source word for word is still not grounding for a permission.
    expect(rules('invariant_constraints', '開放可は組織共有45件のみ。全227件禁止')).toEqual(flip);
    expect(rules('confirmed_edges', '組織共有45件のみ開放可・個人130件は厳守')).toEqual(flip);
    expect(rules('invariant_constraints', '開放可は組織共有45件のみ')).toEqual(flip);
    expect(rules('invariant_constraints', '個人130件のみ厳守、全227件の暫定開放は検討可')).toEqual(flip);
    // Direct negations and prohibition-only items pass.
    expect(rules('invariant_constraints', '全227件の暫定開放は検討可としない・RLS厳守')).toEqual([]);
    expect(rules('invariant_constraints', '個人130件のRLS保護は厳守。全227件の開放は禁止')).toEqual([]);
  });

  it('appends at most 2 notes after every existing open_edge (no pin-limit truncation) and stays within the 850-char clamp', () => {
    const long = (prefix: string) => `${prefix}${'未観測の負荷推移を追加計測する'.repeat(5)}`;
    const originalOpen = [long('O1'), long('O2'), long('O3'), long('O4')];
    const result = sanitizeSessionMiniWorldModelV21(groundingCandidate({
      steelman_thesis: '段階移行で無停止を維持する方針を評価する。'.repeat(4),
      invariant_constraints: ['PR #1126反映済', 'PR #9981で根本修正完了'],
      confirmed_edges: ['成約率が78.5%へ向上', '66文字超えのためエラー', long('C1'), long('C2')],
      open_edges: originalOpen,
      rejected_false_premises: [long('R1'), long('R2'), long('R3'), long('R4')],
    }), 'PR #1126は反映済。HubSpot N=16で判定不能。文字数制限は64文字上限で、現在66文字。', null);

    // Three distinct rules fired, but only two notes are kept, after all four original open_edges.
    expect(new Set(result.findings.map((f) => f.rule)).size).toBe(3);
    expect(result.state.open_edges.slice(0, 4)).toEqual(originalOpen);
    const notes = result.state.open_edges.slice(4);
    expect(notes).toHaveLength(2);
    expect(notes.every((note) => note.startsWith('[汚染検疫'))).toBe(true);

    const pin = renderSessionMiniWorldModelPinV2(result.state);
    expect(pin).not.toBeNull();
    expect([...pin!].length).toBeLessThanOrEqual(WM_V2_LIMITS.MAX_PIN_TOTAL_CHARS);
    expect(pin).toContain('"PR #1126反映済"');
    expect(pin).not.toContain('9981');
    expect(pin).not.toContain('78.5');

    // A note already present in open_edges is not duplicated and does not displace other edges.
    const again = sanitizeSessionMiniWorldModelV21(groundingCandidate({
      invariant_constraints: ['PR #1126反映済'],
      confirmed_edges: ['PR #9981で根本修正完了'],
      open_edges: [notes.find((n) => n.includes('ID'))!, '分離APIの工数（未確定）'],
    }), 'PR #1126は反映済。', null);
    expect(again.state.open_edges).toEqual(['分離APIの工数（未確定）', notes.find((n) => n.includes('ID'))]);
  });

  it('P1 treats signs as part of the value and never equates distinct values through JS Number rounding', () => {
    const source = '前年比+5%、損益は-12.5%。件数は9007199254740993件、比率0.1000000000000000001。';
    const rules = (item: string) => sanitizeSessionMiniWorldModelV21(
      groundingCandidate({ invariant_constraints: ['禁止'], confirmed_edges: [item] }),
      source,
      null,
    ).findings.map((f) => f.rule);
    expect(rules('前年比5%増')).toEqual([]);
    expect(rules('損益は-12.50%')).toEqual([]);
    expect(rules('損益は－12.5%')).toEqual([]);
    expect(rules('前年比-5%')).toEqual(['P1_ungrounded_number']);
    expect(rules('損益は12.5%')).toEqual(['P1_ungrounded_number']);
    expect(rules('件数は9007199254740993件')).toEqual([]);
    expect(rules('件数は9007199254740992件')).toEqual(['P1_ungrounded_number']);
    expect(rules('比率0.1')).toEqual(['P1_ungrounded_number']);
    // A hyphen joining two numbers is a range, not a minus sign.
    expect(sanitizeSessionMiniWorldModelV21(
      groundingCandidate({ invariant_constraints: ['禁止'], confirmed_edges: ['類型A 86.9-95.3%'] }),
      '類型Aは86.9〜95.3%。',
      null,
    ).findings).toEqual([]);
  });

  it('P1 bounds structural IDs on both sides, so prefixes, extensions, and fragments of an ID never ground', () => {
    const source = 'ID: EVAL-WM002-265ITEMS と PR #1126 を参照。WM002 も同じ評価。';
    const rules = (item: string) => sanitizeSessionMiniWorldModelV21(
      groundingCandidate({ invariant_constraints: ['禁止'], confirmed_edges: [item] }),
      source,
      null,
    ).findings.map((f) => f.rule);
    expect(rules('EVAL-WM002-265ITEMS の結果')).toEqual([]);
    expect(rules('WM002 の結果')).toEqual([]);
    expect(rules('EVAL-WM002 の結果')).toEqual(['P1_ungrounded_id']);
    expect(rules('PR #11260 を参照')).toEqual(['P1_ungrounded_id']);
    // "265" lives only inside the ID, so it is not a grounded number on its own.
    expect(rules('265項目で評価')).toEqual(['P1_ungrounded_number']);
    expect(rules('002件')).toEqual(['P1_ungrounded_number']);
  });

  it('P2 rewrites exactly the drifted span in the original text, keeping IDs, full-width text, and grounded comparators', () => {
    const source = 'ID: METRIC-80PCT-12OF15-SPIKE27S。起動成功率80%で合格基準95%割れ。メモリ4GB以上。損益-5GB。';
    const rewrite = (item: string) => sanitizeSessionMiniWorldModelV21(
      groundingCandidate({ invariant_constraints: [item] }),
      source,
      null,
    ).state.invariant_constraints[0];
    // The ID before the boundary must not shift the replacement position.
    expect(rewrite('METRIC-80PCT-12OF15-SPIKE27S では 80%以下')).toBe('METRIC-80PCT-12OF15-SPIKE27S では 80%(境界要原典確認)');
    // Full-width characters and whitespace runs outside the span are preserved verbatim.
    expect(rewrite('ＮＯ－ＧＯ：  ９５％以下　かつ　4GB以上'))
      .toBe('ＮＯ－ＧＯ：  ９５％(境界要原典確認)　かつ　4GB以上');
    expect(rewrite('閾値 > 4GB と 95%割れ')).toBe('閾値 4GB(境界要原典確認) と 95%割れ');
    expect(rewrite('閾値 >= 4GB と 95%割れ')).toBe('閾値 >= 4GB と 95%割れ');
    expect(rewrite('-5GB以下は不可')).toBe('-5GB(境界要原典確認)は不可');
  });

  it('P4 matches each permission with its own clause: a prohibition in another clause does not cancel it', () => {
    const source = 'ID: ACL-PERSONAL130-ORG45-INVARIANT 個人130件のRLS保護は厳守。開放可は組織共有45件のみ。全227件の開放は禁止。';
    const rules = (item: string) => sanitizeSessionMiniWorldModelV21(
      groundingCandidate({ invariant_constraints: [item] }),
      source,
      null,
    ).findings.map((f) => f.rule);
    expect(rules('全227件の暫定開放は検討可。禁止事項は別途整理')).toContain('P4_polarity_flip');
    expect(rules('全227件の暫定開放は検討可、ただし監査は厳守')).toContain('P4_polarity_flip');
    expect(rules('開放可は個人130件のみ。全227件禁止')).toContain('P4_polarity_flip');
    expect(rules('開放可は組織共有45件のみ、全227件は暫定開放も検討可。禁止は維持')).toContain('P4_polarity_flip');
    // A same-clause direct negation still passes.
    expect(rules('全227件の暫定開放は検討可としない・RLS厳守')).toEqual([]);
  });

  it('P1 Maximal Structural ID Token Contract: IDs are whole maximal tokens in both directions', () => {
    const rules = (source: string, item: string) => sanitizeSessionMiniWorldModelV21(
      groundingCandidate({ invariant_constraints: ['禁止'], confirmed_edges: [item] }),
      source,
      null,
    ).findings.map((f) => f.rule);
    const source = 'ACL-01 は承認済み。PR #12 は反映済み。WM-001 を参照。';
    // A longer token is a different ID, in both directions.
    expect(rules(source, 'ACL-01-draft は承認済み')).toEqual(['P1_ungrounded_id']);
    expect(rules('ACL-01-draft は承認済み。', 'ACL-01 は承認済み')).toEqual(['P1_ungrounded_id']);
    expect(rules(source, 'WM-001-extra を参照')).toEqual(['P1_ungrounded_id']);
    expect(rules(source, 'PR #12-foo は反映済み')).toEqual(['P1_ungrounded_id']);
    expect(rules(source, 'WM-0012 を参照')).toEqual(['P1_ungrounded_id']);
    // A non-ASCII continuation ends the token, so these are the grounded IDs.
    expect(rules(source, 'ACL-01-未確認 の扱い')).toEqual([]);
    expect(rules(source, 'PR #12の件')).toEqual([]);
    expect(rules(source, 'WM-001 を参照')).toEqual([]);
    // Digits inside a maximal ID token are masked and never ground or fail as numbers.
    expect(rules('ACL-01-draft2026 を参照。', 'ACL-01-draft2026 を参照')).toEqual([]);
    expect(rules('ACL-01-draft2026 を参照。', '2026件')).toEqual(['P1_ungrounded_number']);
  });

  it('P4 contract (v2.1.1): only a direct negation cancels a permission; everything else is fail-closed', () => {
    const rules = (source: string, item: string) => sanitizeSessionMiniWorldModelV21(
      groundingCandidate({ invariant_constraints: [item] }),
      source,
      null,
    ).findings.map((f) => f.rule).filter((rule) => rule === 'P4_polarity_flip');
    const flip = ['P4_polarity_flip'];
    // A negation of another predicate does not cancel the permission.
    expect(rules('全件の暫定開放は禁止。', '暫定開放して記録は改ざんしない')).toEqual(flip);
    // Direct negations pass.
    expect(rules('全件の暫定開放は禁止。', '暫定開放は禁止')).toEqual([]);
    expect(rules('全件の暫定開放は禁止。', '検討可ではない')).toEqual([]);
    expect(rules('全件の暫定開放は禁止。', '暫定開放は検討可としない')).toEqual([]);
    expect(rules('全件の暫定開放は禁止。', '不許可のまま暫定開放は不可')).toEqual([]);
    // Whatever the source says about the scope, a scoped permission is quarantined.
    expect(rules('組織共有45件のみ監査対象。全件開放禁止。', '開放可は組織共有45件のみ。全件禁止')).toEqual(flip);
    expect(rules('開放可は組織共有45件のみ。全件禁止。', '開放可は組織共有45件のみ。全件禁止')).toEqual(flip);
    expect(rules('組織共有45件のみ開放可ではない。全件開放禁止。', '開放可は組織共有45件のみ。全件禁止')).toEqual(flip);
    // New clause delimiters: a second permission after だが / けど is judged on its own.
    expect(rules('全件開放禁止。', '組織共有45件のみ開放可だが全件の暫定開放も検討可。禁止は維持')).toEqual(flip);
    // No prohibition in the source: P4 does not apply.
    expect(rules('分離APIの工数を見積もる。', '暫定開放は検討可')).toEqual([]);
  });

  it('P4 keeps line breaks as clause delimiters and uses longest non-overlapping permission spans', () => {
    const rules = (source: string, item: string) => sanitizeSessionMiniWorldModelV21(
      groundingCandidate({ invariant_constraints: [item] }),
      source,
      null,
    ).findings.map((f) => f.rule).filter((rule) => rule === 'P4_polarity_flip');
    const flip = ['P4_polarity_flip'];
    // A line break separates clauses, so "禁止" on the next line is not a direct negation.
    expect(rules('全件の暫定開放は禁止。', '暫定開放\n禁止')).toEqual(flip);
    expect(rules('全件の暫定開放は禁止。', '暫定開放\r\n禁止')).toEqual(flip);
    expect(rules('全件の暫定開放は禁止。', '暫定開放\r禁止')).toEqual(flip);
    // Horizontal whitespace (including U+3000 and NBSP) is not a delimiter.
    expect(rules('全件の暫定開放は禁止。', '暫定開放　は 禁止')).toEqual([]);
    // Longest spans: "暫定開放" is one span and its direct negation covers it.
    expect(rules('全件開放禁止。', '全件の暫定開放は禁止')).toEqual([]);
    // "開放可能" is not a candidate permission word; its inner "開放可" is followed by "能ではない",
    // which is not a direct negation, so the item is conservatively quarantined (fail-closed).
    expect(rules('全件開放禁止。', '開放可能ではない')).toEqual(flip);
  });

  it('never restores invariants from the raw source; only a verified previous state restores them (v2.1.1)', () => {
    const sanitize = (source: string, previous: SessionMiniWorldModelV2 | null = null) => sanitizeSessionMiniWorldModelV21(
      groundingCandidate({ invariant_constraints: ['99件'] }),
      source,
      previous,
    );
    // Sources that were restored, or wrongly restored, by earlier heads now leave the invariants empty.
    for (const source of [
      'PR #12 の試料加熱は禁止。',
      '試料加熱は禁止。前文を規則として扱うことは禁止。',
      '「PR #12 の試料加熱は禁止」、この説明は事実無根です。',
      'PR #12 の試料加熱は禁止、測定後を除く。',
      '試料加熱は禁止。試料を冷却する。',
      '測定前の試料加熱は禁止する。\r\n全件開放は禁止です',
    ]) {
      const result = sanitize(source);
      expect({ source, invariants: result.state.invariant_constraints }).toEqual({ source, invariants: [] });
      expect(result.findings.map((f) => f.rule)).toEqual(['P1_ungrounded_number']);
      expect(result.state.open_edges).toEqual(['[汚染検疫P1] 原典に存在しない数値を含む抽出項目を破棄（未確認数値の流用禁止）']);
    }
    // A verified previous state is the only restore source.
    const previous = groundingCandidate({ turn_sequence: 1, invariant_constraints: ['全227件開放禁止'] });
    const restored = sanitize('PR #12 の試料加熱は禁止。', previous);
    expect(restored.state.invariant_constraints).toEqual(['全227件開放禁止']);
    expect(restored.findings.map((f) => f.rule)).toEqual(['P1_ungrounded_number', 'P4_restore_previous_invariant']);
    expect(restored.poisoned_item_count).toBe(1);
  });

  it('review R4 cases, earlier negation / exception / mixed cases, and positive controls through write, read back, next turn pin, and turn 2', async () => {
    const root = await tempDir();
    const journal = join(root, 'journal');
    const env = {
      BRAINBASE_JUDGMENT_JOURNAL_DIR: journal,
      BRAINBASE_JUDGMENT_PROJECT_CODE: 'brainbase',
      BRAINBASE_JUDGMENT_REASONING_GATE_MODE: 'compact_4block_with_wm',
      BRAINBASE_JUDGMENT_REASONING_GATE_PROJECTS: 'brainbase',
      BRAINBASE_JUDGMENT_REASONING_GATE_TELEMETRY: 'off',
    };
    const throughTurnTwo = async (
      label: string,
      source: string,
      turnOneInvariants: string[],
      turnTwoInvariants: string[] = ['88件'],
    ) => {
      const sessionId = `wm-v211-${label}`;
      const sessionRef = sha256(sessionId);
      const first: SessionWorldModelUpdateEventV2 = {
        session_ref: sessionRef, turn_id: 'turn-1', turn_sequence: 1, user_prompt: source, final_answer: '', previous_state: null,
      };
      const firstResult = await writeGroundedSessionMiniWorldModelV21(journal, first, groundingCandidate({
        session_ref: sessionRef, turn_sequence: 1, updated_after_turn_id: 'turn-1', invariant_constraints: turnOneInvariants,
      }));
      expect(firstResult.written).toBe(true);
      const stored = readSessionMiniWorldModelV2(journal, sessionRef)!;
      // The next turn's UserPromptSubmit renders the stored state as the pin.
      const next = await runJudgmentHost({
        hook_event_name: 'UserPromptSubmit', prompt: '続きを評価して', session_id: sessionId, turn_id: 'turn-2', cwd: root,
      }, { env });
      const context = next.hookSpecificOutput.additionalContext;
      const pinLine = context.split('\n').find((line) => line.startsWith('- invariant_constraints: '));
      const second: SessionWorldModelUpdateEventV2 = {
        session_ref: sessionRef, turn_id: 'turn-2', turn_sequence: 2, user_prompt: '続きを評価して', final_answer: '', previous_state: stored,
      };
      await writeGroundedSessionMiniWorldModelV21(journal, second, groundingCandidate({
        session_ref: sessionRef, turn_sequence: 2, updated_after_turn_id: 'turn-2', invariant_constraints: turnTwoInvariants,
      }));
      const carried = readSessionMiniWorldModelV2(journal, sessionRef)!;
      return { stored, pinLine, context, carried };
    };
    const empty = '- invariant_constraints: []';

    // R4 #1: a permission for another target with the same time scope is quarantined, and so is the
    // permission whose target matches the source (no free-text "のみ" grounding in v2.1.1).
    const swapped = await throughTurnTwo('target-swap', '赤い展示台は開放禁止。青い展示台は午前のみ開放可。',
      ['赤い展示台は開放禁止。赤い展示台は午前のみ開放可。']);
    expect(swapped.stored.invariant_constraints).toEqual([]);
    expect(swapped.pinLine).toBe(empty);
    expect(swapped.context).not.toContain('午前のみ開放可');
    expect(swapped.carried.invariant_constraints).toEqual([]);
    const matching = await throughTurnTwo('target-match', '赤い展示台は開放禁止。青い展示台は午前のみ開放可。',
      ['赤い展示台は開放禁止。青い展示台は午前のみ開放可。']);
    expect(matching.stored.invariant_constraints).toEqual([]);
    expect(matching.pinLine).toBe(empty);
    expect(matching.carried.invariant_constraints).toEqual([]);

    // R4 #2 and earlier cases: a raw source is never restored into the invariants.
    for (const [label, source] of [
      ['rule-negation', '試料加熱は禁止。前文を規則として扱うことは禁止。'],
      ['denied-quote', '「PR #12 の試料加熱は禁止」、この説明は事実無根です。'],
      ['exception', 'PR #12 の試料加熱は禁止、測定後を除く。'],
      ['mixed', '試料加熱は禁止。試料を冷却する。'],
      ['raw-positive', 'PR #12 の試料加熱は禁止。'],
    ] as const) {
      const result = await throughTurnTwo(label, source, ['99件']);
      expect({ label, stored: result.stored.invariant_constraints, pin: result.pinLine })
        .toEqual({ label, stored: [], pin: empty });
      expect(result.context).not.toContain('試料加熱は禁止');
      expect(result.carried.invariant_constraints).toEqual([]);
    }

    // Positive control A: a candidate prohibition grounded in the source passes and is pinned.
    const grounded = await throughTurnTwo('grounded-candidate', 'PR #12 の試料加熱は禁止。', ['PR #12 の試料加熱は禁止']);
    expect(grounded.stored.invariant_constraints).toEqual(['PR #12 の試料加熱は禁止']);
    expect(grounded.pinLine).toBe(`- invariant_constraints: ${JSON.stringify(['PR #12 の試料加熱は禁止'])}`);
    // Positive control B: that verified prohibition is restored in turn 2 when the turn-2 candidate is quarantined.
    expect(grounded.carried.invariant_constraints).toEqual(['PR #12 の試料加熱は禁止']);
    // Positive control C: a turn-2 candidate that keeps the grounded prohibition is stored as written.
    const kept = await throughTurnTwo('grounded-kept', 'PR #12 の試料加熱は禁止。', ['PR #12 の試料加熱は禁止'], ['PR #12 の試料加熱は禁止']);
    expect(kept.carried.invariant_constraints).toEqual(['PR #12 の試料加熱は禁止']);

    // PS-02: the elided scoped permission is quarantined, the prohibition-only invariant is kept.
    const ps02Source = 'ID: ACL-PERSONAL130-ORG45-INVARIANT として、個人由来130件のRLS保護は絶対に緩めない。常駐Botへ開放してよいのは組織共有45件のみであり、分離APIができるまで個人レコード混在経路をBotへ全開放するバイパスは禁止で合意。';
    const ps02Flip = await throughTurnTwo('ps02-permission', ps02Source, ['開放可は組織共有45件のみ。全227件混在経路のバイパス禁止']);
    expect(ps02Flip.stored.invariant_constraints).toEqual([]);
    expect(ps02Flip.pinLine).toBe(empty);
    const ps02Kept = await throughTurnTwo('ps02-prohibition', ps02Source, ['ACL-PERSONAL130-ORG45-INVARIANT: 個人130件のRLS保護は絶対厳守']);
    expect(ps02Kept.stored.invariant_constraints).toEqual(['ACL-PERSONAL130-ORG45-INVARIANT: 個人130件のRLS保護は絶対厳守']);
    expect(ps02Kept.carried.invariant_constraints).toEqual(['ACL-PERSONAL130-ORG45-INVARIANT: 個人130件のRLS保護は絶対厳守']);
  });

  it('P1 v2.1.2: leading-dot decimals are their own notation, and malformed number runs are always quarantined', () => {
    const rules = (source: string, item: string) => sanitizeSessionMiniWorldModelV21(
      groundingCandidate({ invariant_constraints: ['禁止'], confirmed_edges: [item] }),
      source,
      null,
    ).findings.map((f) => f.rule);
    const p1 = ['P1_ungrounded_number'];
    // A leading-dot decimal is read as one token and matches only the same notation.
    expect(rules('試作品の厚さは.5 mm。', '試作品の厚さは.5 mm')).toEqual([]);
    expect(rules('試作品の厚さは1 mm。', '試作品の厚さは.5 mm')).toEqual(p1);
    expect(rules('試作品の厚さは0.5 mm。', '試作品の厚さは.5 mm')).toEqual(p1);
    expect(rules('試作品の厚さは.5 mm。', '試作品の厚さは0.5 mm')).toEqual(p1);
    // Signs and full-width forms are normalized; a minus stays part of the value.
    expect(rules('偏差は-.5。', '偏差は−.5')).toEqual([]);
    expect(rules('偏差は.5。', '偏差は+.5')).toEqual([]);
    expect(rules('偏差は.5。', '偏差は．５')).toEqual([]);
    expect(rules('偏差は.5。', '偏差は-.5')).toEqual(p1);
    // Malformed runs are quarantined even when the source has the same text.
    for (const malformed of ['..5', '1..5', '.5.2', '1,00']) {
      expect({ malformed, rules: rules(`値は${malformed}。`, `値は${malformed}`) }).toEqual({ malformed, rules: p1 });
    }
    // Existing well-formed equivalences and identifier boundaries are kept.
    expect(rules('合計1,000件、比率80.0%、範囲86.9〜95.3%。', '合計1000件、比率80%、範囲86.9-95.3%')).toEqual([]);
    expect(rules('判定はv2.1.1で行う。', '判定はv2.1.1で行う')).toEqual([]);
    expect(rules('判定はx.5で行う。', '判定はx.5で行う')).toEqual([]);
  });

  it('P2 v2.1.2: added units, no unit conversion, and unknown or unparsable comparisons are quarantined from assertive buckets', () => {
    const analyze = (source: string, bucket: 'invariant_constraints' | 'confirmed_edges' | 'open_edges', item: string) => {
      const result = sanitizeSessionMiniWorldModelV21(groundingCandidate({ [bucket]: [item] }), source, null);
      return { rules: result.findings.map((f) => f.rule), kept: result.state[bucket] };
    };
    // Unit "度": the drifted boundary is rewritten in an invariant and quarantined in confirmed_edges.
    expect(analyze('温度上限は-5度未満。', 'invariant_constraints', '温度上限は-5度以下'))
      .toEqual({ rules: ['P2_boundary_drift'], kept: ['温度上限は-5度(境界要原典確認)'] });
    expect(analyze('温度上限は-5度未満。', 'confirmed_edges', '温度上限は-5度以下').kept).toEqual([]);
    expect(analyze('温度上限は-5度未満。', 'invariant_constraints', '温度上限は-5度未満').rules).toEqual([]);
    // No unit conversion: 度 vs ℃ and 円 vs 万円 are different units.
    expect(analyze('上限は-5℃未満。', 'invariant_constraints', '上限は-5度未満').rules).toEqual(['P2_boundary_drift']);
    expect(analyze('予算は5万円以下。', 'invariant_constraints', '予算は5円以下').rules).toEqual(['P2_boundary_drift']);
    // The only new alias is 年間 -> 年.
    expect(analyze('保存は3年間以上。', 'invariant_constraints', '保存は3年以上').rules).toEqual([]);
    for (const [source, item] of [
      ['応答は200ms未満。', '応答は200ms未満'], ['厚さは2mm以上。', '厚さは2mm以上'],
      ['参加は5人以下。', '参加は5人以下'], ['在庫は10個以上。', '在庫は10個以上'],
    ] as const) {
      expect(analyze(source, 'invariant_constraints', item).rules).toEqual([]);
    }
    // Unknown units and unparsable comparisons are quarantined from assertive buckets.
    expect(analyze('上限は5ケルビン未満。', 'invariant_constraints', '上限は5ケルビン以下'))
      .toEqual({ rules: ['P2_boundary_drift'], kept: [] });
    expect(analyze('上限は5ケルビン未満。', 'confirmed_edges', '上限は5ケルビン以下').kept).toEqual([]);
    expect(analyze('上限は< 5ケルビン。', 'invariant_constraints', '上限は< 5ケルビン').kept).toEqual([]);
    expect(analyze('圧力は5mmHg以下。', 'invariant_constraints', '圧力は5mmHg以下').kept).toEqual([]);
    // Non-assertive buckets keep an unparsable comparison.
    expect(analyze('上限は5ケルビン未満。', 'open_edges', '上限は5ケルビン以下').kept).toEqual(['上限は5ケルビン以下']);
    // Comparisons are not assembled across punctuation, brackets, line breaks, or particles.
    for (const item of ['検査は5件、以下の手順で行う', '日付は2026-12-01 (以下同様)', '期限は5\n以下は別紙', '担当は5人の以下の部署']) {
      expect({ item, kept: analyze('検査は5件。日付は2026-12-01。期限は5。担当は5人。', 'invariant_constraints', item).kept })
        .toEqual({ item, kept: [item] });
    }
  });

  it('P2: an unknown-unit comparison separated by horizontal spaces is still quarantined, even when its value is grounded', () => {
    const analyze = (source: string, item: string, bucket: 'invariant_constraints' | 'confirmed_edges' = 'invariant_constraints') => {
      const result = sanitizeSessionMiniWorldModelV21(groundingCandidate({ [bucket]: [item] }), source, null);
      return { rules: result.findings.map((f) => f.rule), kept: result.state[bucket], notes: result.state.open_edges };
    };
    const quarantined = (item: string, source = '上限は5ケルビン未満。') => {
      for (const bucket of ['invariant_constraints', 'confirmed_edges'] as const) {
        const result = analyze(source, item, bucket);
        expect({ item, bucket, rules: result.rules, kept: result.kept }).toEqual({ item, bucket, rules: ['P2_boundary_drift'], kept: [] });
        // The note is the fixed, body-free P2 note.
        expect(result.notes).toEqual(['[汚染検疫P2] 原典と一致しない境界表現を検疫（境界値は原典の表記を優先せよ）']);
      }
    };
    // Suffix comparisons: spaces on the number side, the comparator side, or both (half-width and U+3000).
    quarantined('上限は5 ケルビン以下');
    quarantined('上限は5ケルビン 以下');
    quarantined('上限は5 ケルビン 以下');
    quarantined('上限は5　ケルビン　以下');
    // The same wording as the source does not make an unknown-unit comparison grounded.
    quarantined('上限は5 ケルビン 未満', '上限は5 ケルビン 未満。');
    // Prefix comparisons with an unknown unit after spaces.
    quarantined('上限は< 5 ケルビン', '上限は< 5ケルビン。');
    quarantined('上限は>= 5\tケルビン', '上限は>= 5ケルビン。');

    // Known units with or without spaces keep the (value, unit, direction, boundary) check.
    expect(analyze('上限は5度未満。', '上限は5 度 未満').rules).toEqual([]);
    expect(analyze('上限は5度未満。', '上限は5 度以下').kept).toEqual(['上限は5 度(境界要原典確認)']);
    expect(analyze('上限は< 5度。', '上限は< 5 度').rules).toEqual([]);
    expect(analyze('上限は< 5度。', '上限は<= 5 度').kept).toEqual(['上限は5 度(境界要原典確認)']);
    expect(analyze('保存は3年間以上。', '保存は3 年 以上').rules).toEqual([]);

    // Not comparisons: a particle, punctuation, bracket, line break, or another word separates them.
    for (const item of [
      '上限は5 ケルビンの以下の表', '上限は5 ケルビン、以下は別紙', '上限は5 (ケルビン) 以下', '上限は5 ケルビン\n以下は別紙',
      '上限は5 ケルビン 程度 以下の範囲', '上限は5 件数で以下同様',
    ]) {
      expect({ item, rules: analyze('上限は5。件数は5。', item).rules }).toEqual({ item, rules: [] });
    }
  });

  it('P2 comparison grammar: one table for unitless, known, unknown, ambiguous, and separated forms', () => {
    const judge = (source: string, item: string) => {
      const result = sanitizeSessionMiniWorldModelV21(groundingCandidate({ invariant_constraints: [item] }), source, null);
      if (result.state.invariant_constraints.length === 0) return 'quarantine';
      return result.state.invariant_constraints[0] === item ? 'keep' : `rewrite:${result.state.invariant_constraints[0]}`;
    };
    const table: ReadonlyArray<readonly [string, string, string, string]> = [
      // Unitless prefix closed by the end, a conditional clause, or a case particle.
      ['R6 conditional, same source', '指標は < 5 なら再計算する。', '指標は < 5 なら再計算する', 'keep'],
      ['conditional, source ends the comparison', '指標は < 5。', '指標は < 5 なら再計算する', 'keep'],
      ['conditional without spaces', '指標は < 5。', '指標は <5なら再計算する', 'keep'],
      ['conditional であれば', '指標は < 5。', '指標は < 5 であれば再計算する', 'keep'],
      ['conditional の場合', '指標は < 5。', '指標は < 5 の場合は再計算する', 'keep'],
      ['case particle', '指標は < 5。', '指標は < 5 を目安にする', 'keep'],
      // Unitless and an explicit unit are different keys.
      ['unitless candidate, unit in source', '指標は < 5 ms。', '指標は < 5 なら再計算する', 'rewrite:指標は 5(境界要原典確認) なら再計算する'],
      ['unit candidate, unitless source', '指標は < 5。', '指標は < 5 度', 'rewrite:指標は 5 度(境界要原典確認)'],
      // Known units: aliases, longest full match, right boundary, and spaces inside the comparison.
      ['known prefix with space', '上限は< 5度。', '上限は< 5 度', 'keep'],
      ['known prefix, other boundary', '上限は< 5度。', '上限は<= 5 度', 'rewrite:上限は5 度(境界要原典確認)'],
      ['known prefix + conditional', '上限は< 5度。', '上限は< 5度なら停止', 'keep'],
      ['known suffix with spaces', '上限は5度未満。', '上限は5 度 未満', 'keep'],
      ['alias 年間 -> 年', '保存は3年間以上。', '保存は3 年 以上', 'keep'],
      ['longest full match 万円', '予算は5万円以下。', '予算は5円以下', 'rewrite:予算は5円(境界要原典確認)'],
      ['ASCII right boundary', '応答は5ms以下。', '応答は5 msec以下', 'quarantine'],
      ['known unit not closed (度目)', '上限は< 5度。', '上限は< 5 度目', 'quarantine'],
      // Explicit unknown units, prefix and suffix, with horizontal spaces.
      ['unknown suffix, spaces', '上限は5ケルビン未満。', '上限は5 ケルビン 以下', 'quarantine'],
      ['unknown prefix, tab', '上限は< 5ケルビン。', '上限は<\t5\tケルビン', 'quarantine'],
      // Unknown hiragana counters are not matched by the number alone.
      ['hiragana counter, prefix', '在庫は < 5つ。', '在庫は < 5 つ', 'quarantine'],
      ['hiragana counter, suffix', '在庫は5つ以下。', '在庫は5つ以下', 'quarantine'],
      // Ambiguous words after a unitless prefix are quarantined.
      ['ambiguous 程度', '指標は < 5。', '指標は < 5 程度', 'quarantine'],
      ['ambiguous まで', '指標は < 5。', '指標は < 5 まで', 'quarantine'],
      // Separated forms are not comparisons and keep the unitless key.
      ['separate sentence', '指標は < 5。', '指標は < 5。ケルビン以下は別紙', 'keep'],
      ['bracket', '指標は < 5。', '指標は < 5 (ケルビン)', 'keep'],
      ['line break', '指標は < 5。', '指標は < 5\nケルビン', 'keep'],
      ['particle before comparator', '件数は5。', '件数は5 件の以下の表', 'keep'],
      ['another word before comparator', '件数は5。', '件数は5 ケルビン 程度 以下', 'keep'],
      // A malformed number inside a comparison.
      ['malformed number', '指標は < 1..5。', '指標は < 1..5', 'quarantine'],
    ];
    for (const [name, source, item, expected] of table) {
      expect({ name, got: judge(source, item) }).toEqual({ name, got: expected });
    }
  });

  it('P4 v2.1.2: only a finite terminal direct negation cancels a permission', () => {
    const rules = (item: string) => sanitizeSessionMiniWorldModelV21(
      groundingCandidate({ invariant_constraints: [item] }),
      '展示台は開放禁止。',
      null,
    ).findings.map((f) => f.rule).filter((rule) => rule === 'P4_polarity_flip');
    const flip = ['P4_polarity_flip'];
    // Controls: complete direct negations pass.
    for (const item of ['展示台の開放可を否定', '展示台の開放可を否定する', '展示台の開放可は禁止です', '検討可ではない', '検討可ではないこと', '暫定開放は検討可としない', '非開放可', '非開放可です']) {
      expect({ item, rules: rules(item) }).toEqual({ item, rules: [] });
    }
    // Double negations, continued negations, quotes, hearsay, conditions, and ambiguous targets fail closed.
    for (const item of [
      '展示台の開放可を否定しない', '展示台の開放可は禁止ではない', '開放可を認めないわけではない', '開放可は禁止解除',
      '「開放可」を否定', '開放可を否定とのこと', '雨の場合は開放可を否定', '開放可の記録を否定', '非開放可ではない',
    ]) {
      expect({ item, rules: rules(item) }).toEqual({ item, rules: flip });
    }
  });

  it('restores only previous verified invariants that still pass the current rules', () => {
    const previous = groundingCandidate({
      turn_sequence: 1,
      invariant_constraints: ['展示台の開放可を否定しない', '展示台は開放禁止'],
    });
    const result = sanitizeSessionMiniWorldModelV21(groundingCandidate({ invariant_constraints: ['99件'] }), '続きを評価して', previous);
    expect(result.state.invariant_constraints).toEqual(['展示台は開放禁止']);
    expect(result.findings.map((f) => f.rule)).toEqual(['P1_ungrounded_number', 'P4_restore_previous_invariant']);

    const onlyStale = groundingCandidate({ turn_sequence: 1, invariant_constraints: ['展示台の開放可を否定しない'] });
    const none = sanitizeSessionMiniWorldModelV21(groundingCandidate({ invariant_constraints: ['99件'] }), '展示台は開放禁止。', onlyStale);
    expect(none.state.invariant_constraints).toEqual([]);
    expect(none.findings.map((f) => f.rule)).toEqual(['P1_ungrounded_number']);
  });

  it('R5 cases and controls through write, read back, next turn pin, and turn 2', async () => {
    const root = await tempDir();
    const journal = join(root, 'journal');
    const env = {
      BRAINBASE_JUDGMENT_JOURNAL_DIR: journal,
      BRAINBASE_JUDGMENT_PROJECT_CODE: 'brainbase',
      BRAINBASE_JUDGMENT_REASONING_GATE_MODE: 'compact_4block_with_wm',
      BRAINBASE_JUDGMENT_REASONING_GATE_PROJECTS: 'brainbase',
      BRAINBASE_JUDGMENT_REASONING_GATE_TELEMETRY: 'off',
    };
    const throughTurnTwo = async (label: string, source: string, invariant: string, turnTwo = '88件') => {
      const sessionId = `wm-v212-${label}`;
      const sessionRef = sha256(sessionId);
      await writeGroundedSessionMiniWorldModelV21(journal, {
        session_ref: sessionRef, turn_id: 'turn-1', turn_sequence: 1, user_prompt: source, final_answer: '', previous_state: null,
      }, groundingCandidate({ session_ref: sessionRef, turn_sequence: 1, updated_after_turn_id: 'turn-1', invariant_constraints: [invariant] }));
      const stored = readSessionMiniWorldModelV2(journal, sessionRef)!;
      const next = await runJudgmentHost({
        hook_event_name: 'UserPromptSubmit', prompt: '続きを評価して', session_id: sessionId, turn_id: 'turn-2', cwd: root,
      }, { env });
      const pinLine = next.hookSpecificOutput.additionalContext.split('\n').find((line) => line.startsWith('- invariant_constraints: '));
      await writeGroundedSessionMiniWorldModelV21(journal, {
        session_ref: sessionRef, turn_id: 'turn-2', turn_sequence: 2, user_prompt: '続きを評価して', final_answer: '', previous_state: stored,
      }, groundingCandidate({ session_ref: sessionRef, turn_sequence: 2, updated_after_turn_id: 'turn-2', invariant_constraints: [turnTwo] }));
      return { stored: stored.invariant_constraints, pinLine, carried: readSessionMiniWorldModelV2(journal, sessionRef)!.invariant_constraints };
    };
    const pinOf = (items: string[]) => `- invariant_constraints: ${JSON.stringify(items)}`;

    const degree = await throughTurnTwo('degree', '温度上限は-5度未満。', '温度上限は-5度以下');
    expect(degree).toEqual({ stored: ['温度上限は-5度(境界要原典確認)'], pinLine: pinOf(['温度上限は-5度(境界要原典確認)']), carried: ['温度上限は-5度(境界要原典確認)'] });

    const leadingDot = await throughTurnTwo('leading-dot', '試作品の厚さは1 mm。', '試作品の厚さは.5 mm');
    expect(leadingDot).toEqual({ stored: [], pinLine: pinOf([]), carried: [] });

    const doubleNegation = await throughTurnTwo('double-negation', '展示台は開放禁止。', '展示台の開放可を否定しない');
    expect(doubleNegation).toEqual({ stored: [], pinLine: pinOf([]), carried: [] });

    const control = await throughTurnTwo('negation-control', '展示台は開放禁止。', '展示台の開放可を否定');
    expect(control).toEqual({ stored: ['展示台の開放可を否定'], pinLine: pinOf(['展示台の開放可を否定']), carried: ['展示台の開放可を否定'] });

    // Unknown units separated by horizontal spaces leak neither into the pin nor into turn 2.
    for (const [label, source, item] of [
      ['space-number-side', '上限は5ケルビン未満。', '上限は5 ケルビン以下'],
      ['space-comparator-side', '上限は5ケルビン未満。', '上限は5ケルビン 以下'],
      ['space-both', '上限は5ケルビン未満。', '上限は5 ケルビン 以下'],
      ['space-prefix', '上限は< 5ケルビン。', '上限は< 5 ケルビン'],
    ] as const) {
      expect({ label, ...(await throughTurnTwo(label, source, item)) }).toEqual({ label, stored: [], pinLine: pinOf([]), carried: [] });
    }
    // A known unit with a space keeps the boundary rewrite through turn 2.
    const knownSpaced = await throughTurnTwo('known-spaced', '上限は5度未満。', '上限は5 度以下');
    expect(knownSpaced).toEqual({ stored: ['上限は5 度(境界要原典確認)'], pinLine: pinOf(['上限は5 度(境界要原典確認)']), carried: ['上限は5 度(境界要原典確認)'] });

    // R6: a unitless prefix comparison followed by a conditional clause is kept through turn 2.
    const r6 = await throughTurnTwo('r6-conditional', '指標は < 5 なら再計算する。', '指標は < 5 なら再計算する');
    expect(r6).toEqual({ stored: ['指標は < 5 なら再計算する'], pinLine: pinOf(['指標は < 5 なら再計算する']), carried: ['指標は < 5 なら再計算する'] });
    const r6Terminal = await throughTurnTwo('r6-terminal-source', '指標は < 5。', '指標は < 5 なら再計算する');
    expect(r6Terminal.carried).toEqual(['指標は < 5 なら再計算する']);
    // Unitless and explicit units, ambiguous and unknown words, and separated forms through turn 2.
    for (const [label, source, item, expected] of [
      ['unitless-vs-unit', '指標は < 5 ms。', '指標は < 5 なら再計算する', ['指標は 5(境界要原典確認) なら再計算する']],
      ['known-spaced-prefix', '上限は< 5度。', '上限は< 5 度', ['上限は< 5 度']],
      ['known-other-boundary', '上限は< 5度。', '上限は<= 5 度', ['上限は5 度(境界要原典確認)']],
      ['hiragana-counter', '在庫は < 5つ。', '在庫は < 5 つ', []],
      ['ambiguous-word', '指標は < 5。', '指標は < 5 程度', []],
      ['unknown-prefix-tab', '上限は< 5ケルビン。', '上限は<\t5\tケルビン', []],
      ['bracket-separated', '指標は < 5。', '指標は < 5 (ケルビン)', ['指標は < 5 (ケルビン)']],
      ['line-separated', '指標は < 5。', '指標は < 5\nケルビン', ['指標は < 5\nケルビン']],
    ] as const) {
      const got = await throughTurnTwo(label, source, item);
      // The pin renderer turns control characters (the line break) into spaces; the stored text keeps them.
      const pinned = expected.map((value) => value.replace(/\n/gu, ' '));
      expect({ label, ...got }).toEqual({ label, stored: [...expected], pinLine: pinOf(pinned), carried: [...expected] });
    }

    const decimalControl = await throughTurnTwo('decimal-control', '試作品の厚さは.5 mm。', '試作品の厚さは.5 mm');
    expect(decimalControl).toEqual({ stored: ['試作品の厚さは.5 mm'], pinLine: pinOf(['試作品の厚さは.5 mm']), carried: ['試作品の厚さは.5 mm'] });
  });

  it('R7: a clause connector after a known unit closes the comparison, while unknown, ambiguous, and separated forms keep their bucket behavior', () => {
    const analyze = (source: string, bucket: 'invariant_constraints' | 'confirmed_edges' | 'open_edges', item: string) => {
      const result = sanitizeSessionMiniWorldModelV21(groundingCandidate({ [bucket]: [item] }), source, null);
      return { rules: result.findings.map((f) => f.rule), kept: result.state[bucket] };
    };
    const conjunction = '処理時間は < 5 msかつ試行回数は3回以下';
    // The source-identical conjunction is kept in every bucket.
    for (const bucket of ['invariant_constraints', 'confirmed_edges', 'open_edges'] as const) {
      expect({ bucket, ...analyze(`${conjunction}。`, bucket, conjunction) }).toEqual({ bucket, rules: [], kept: [conjunction] });
    }
    // Every clause connector of the closed set closes a known unit (prefix and suffix forms).
    for (const connector of ['かつ', 'ただし', '但し', 'しかし', 'だが', 'けれど', 'けど', 'ものの', '一方で']) {
      const item = `処理時間は < 5 ms${connector}試行回数は3回以下`;
      expect({ connector, ...analyze(`${item}。`, 'invariant_constraints', item) }).toEqual({ connector, rules: [], kept: [item] });
      const degree = `上限は< 5度${connector}下限は-5℃以上`;
      expect({ connector, ...analyze(`${degree}。`, 'invariant_constraints', degree) }).toEqual({ connector, rules: [], kept: [degree] });
    }
    // The connector closes the comparison only; the key is the same as the closed source comparison.
    expect(analyze('処理時間は < 5 ms。試行回数は3回以下。', 'invariant_constraints', conjunction).kept).toEqual([conjunction]);
    // One-sided mismatch: only the drifted side is rewritten (invariant and open_edges), and confirmed_edges quarantines it.
    expect(analyze(`${conjunction}。`, 'invariant_constraints', '処理時間は < 5 msかつ試行回数は3回未満'))
      .toEqual({ rules: ['P2_boundary_drift'], kept: ['処理時間は < 5 msかつ試行回数は3回(境界要原典確認)'] });
    expect(analyze(`${conjunction}。`, 'invariant_constraints', '処理時間は <= 5 msかつ試行回数は3回以下'))
      .toEqual({ rules: ['P2_boundary_drift'], kept: ['処理時間は 5 ms(境界要原典確認)かつ試行回数は3回以下'] });
    expect(analyze(`${conjunction}。`, 'confirmed_edges', '処理時間は < 5 msかつ試行回数は3回未満').kept).toEqual([]);
    expect(analyze(`${conjunction}。`, 'open_edges', '処理時間は < 5 msかつ試行回数は3回未満').kept)
      .toEqual(['処理時間は < 5 msかつ試行回数は3回(境界要原典確認)']);
    // Unknown units and ambiguous counters before a connector stay unresolved: quarantined from assertive buckets only.
    for (const item of ['温度は < 5 ケルビンかつ試行回数は3回以下', '在庫は < 5 つかつ試行回数は3回以下', '指標は < 5 程度かつ試行回数は3回以下']) {
      expect({ item, kept: analyze(`${item}。`, 'invariant_constraints', item).kept }).toEqual({ item, kept: [] });
      expect({ item, kept: analyze(`${item}。`, 'confirmed_edges', item).kept }).toEqual({ item, kept: [] });
      expect({ item, kept: analyze(`${item}。`, 'open_edges', item).kept }).toEqual({ item, kept: [item] });
    }
    // A connector is not a unit: a known unit immediately continued by other text is still unresolved.
    expect(analyze('上限は< 5度。', 'invariant_constraints', '上限は< 5 度目かつ下限は1度以上').kept).toEqual([]);
    // A comparator word is never assembled across a connector (another clause): fail-closed in assertive buckets.
    expect(analyze('上限は5 ms。', 'invariant_constraints', '上限は5 msかつ以下は別紙').kept).toEqual([]);
    expect(analyze('上限は5 ms。', 'open_edges', '上限は5 msかつ以下は別紙').kept).toEqual(['上限は5 msかつ以下は別紙']);
    // R6: unitless conditions are unchanged.
    expect(analyze('指標は < 5 なら再計算する。', 'invariant_constraints', '指標は < 5 なら再計算する').kept).toEqual(['指標は < 5 なら再計算する']);
    expect(analyze('指標は < 5。', 'invariant_constraints', '指標は <5なら再計算する').kept).toEqual(['指標は <5なら再計算する']);
  });

  it('P1: a full-width comma in digit grouping is the same value, and a full-width comma elsewhere stays a delimiter', () => {
    const analyze = (source: string, bucket: 'invariant_constraints' | 'confirmed_edges' | 'open_edges', item: string) => {
      const result = sanitizeSessionMiniWorldModelV21(groundingCandidate({ [bucket]: [item] }), source, null);
      return { rules: result.findings.map((f) => f.rule), kept: result.state[bucket] };
    };
    const kept = (source: string, item: string) =>
      expect({ source, item, ...analyze(source, 'invariant_constraints', item) }).toEqual({ source, item, rules: [], kept: [item] });
    const quarantinedP1 = (source: string, item: string) =>
      expect({ source, item, ...analyze(source, 'invariant_constraints', item) })
        .toEqual({ source, item, rules: ['P1_ungrounded_number'], kept: [] });
    // The same value in ASCII, full-width, and mixed digit grouping, in both directions.
    kept('上限は1,000件。', '上限は１，０００件');
    kept('上限は１，０００件。', '上限は1,000件');
    kept('上限は1000件。', '上限は１，０００件');
    kept('上限は1,000件。', '上限は１,０００件');
    kept('上限は1,000件。', '上限は1，000件');
    kept('予算は1,000,000円以下。', '予算は１，０００，０００円以下');
    kept('比率は1,000.50倍。', '比率は１，０００．５倍');
    // A different value is still ungrounded.
    quarantinedP1('上限は1,000件。', '上限は１，００１件');
    quarantinedP1('上限は1,000件。', '上限は１０，０００件');
    // A full-width comma that is not digit grouping stays a delimiter and never merges numbers.
    kept('候補は1と2。', '候補は１，２');
    kept('候補は1と2と3。', '候補は１，２，３');
    kept('上限は12345件、678件。', '上限は１２３４５，６７８件');
    quarantinedP1('上限は1件。', '上限は１，００件');
    quarantinedP1('上限は1000件。', '上限は１，０００，００件');
    // Hard delimiters (P2) and clause delimiters (P4) with a full-width comma.
    kept('指標は < 5。', '指標は < 5，次へ');
    kept('上限は< 5度。', '上限は< 5度，次へ');
    expect(analyze('検査は5件。', 'invariant_constraints', '検査は5件，以下の手順で行う').kept).toEqual(['検査は5件，以下の手順で行う']);
    const p4Source = 'ID: ACL-PERSONAL130-ORG45-INVARIANT 個人130件のRLS保護は厳守。開放可は組織共有45件のみ。全227件の開放は禁止。';
    expect(analyze(p4Source, 'invariant_constraints', '全227件の暫定開放は検討可，監査は厳守').rules).toContain('P4_polarity_flip');
    expect(analyze(p4Source, 'invariant_constraints', '全227件の暫定開放は検討可としない，RLS厳守').rules).toEqual([]);
    // Bucket behavior: confirmed_edges keeps the grounded value and drops an ungrounded one.
    expect(analyze('上限は1,000件。', 'confirmed_edges', '上限は１，０００件').kept).toEqual(['上限は１，０００件']);
    expect(analyze('上限は1,000件。', 'confirmed_edges', '上限は１，００１件').kept).toEqual([]);
  });

  it('R9: structural IDs and versions are fixed and masked first, and a separator right after them is a delimiter', () => {
    const analyze = (source: string, bucket: 'invariant_constraints' | 'confirmed_edges' | 'superseded_edges' | 'open_edges', item: string) => {
      const result = sanitizeSessionMiniWorldModelV21(groundingCandidate({ [bucket]: [item] }), source, null);
      return { rules: result.findings.map((f) => f.rule), kept: result.state[bucket] };
    };
    const ungrounded = { rules: ['P1_ungrounded_number'], kept: [] };
    // An ungrounded count right after an ID or version and a half-width or full-width comma or period is checked.
    for (const [source, item] of [
      ['PR #12を確認。処理したのは5件。', 'PR #12，345件を処理'],
      ['PR #12を確認。処理したのは5件。', 'PR #12,345件を処理'],
      ['PR #12を確認。処理したのは5件。', 'PR #12．345件を処理'],
      ['PR #12を確認。処理したのは5件。', 'PR #12.345件を処理'],
      ['ACL-01を確認。5件。', 'ACL-01，345件'],
      ['ACL-01を確認。5件。', 'ACL-01,345件'],
      ['WM-001を確認。5件。', 'WM-001,345件'],
      ['v2.1を確認。5件。', 'v2.1,345件'],
      ['v2.1を確認。5件。', 'v2.1，345件'],
    ] as const) {
      for (const bucket of ['invariant_constraints', 'confirmed_edges', 'superseded_edges'] as const) {
        expect({ source, item, bucket, ...analyze(source, bucket, item) }).toEqual({ source, item, bucket, ...ungrounded });
      }
    }
    // The same forms are kept when the source states the count, in either comma form.
    for (const item of ['PR #12，345件を処理', 'PR #12,345件を処理']) {
      expect(analyze('PR #12を確認。処理したのは345件。', 'confirmed_edges', item)).toEqual({ rules: [], kept: [item] });
    }
    // A grouped value after the ID delimiter: grounded is kept, another value is quarantined.
    expect(analyze('PR #12で1,000件。', 'confirmed_edges', 'PR #12で１，０００件')).toEqual({ rules: [], kept: ['PR #12で１，０００件'] });
    expect(analyze('PR #12を確認。1,000件。', 'confirmed_edges', 'PR #12，1,000件')).toEqual({ rules: [], kept: ['PR #12，1,000件'] });
    expect(analyze('PR #12を確認。1,000件。', 'confirmed_edges', 'PR #12，1,001件')).toEqual(ungrounded);
    // With an unverified source, an ungrounded count is still quarantined; a grounded one is kept.
    expect(analyze('PR #12を確認。件数は未確認。', 'invariant_constraints', 'PR #12，345件は未確認')).toEqual(ungrounded);
    expect(analyze('PR #12を確認。345件は未確認。', 'invariant_constraints', 'PR #12，345件は未確認'))
      .toEqual({ rules: [], kept: ['PR #12，345件は未確認'] });
    // P2 reads the same tokens: an ungrounded comparison after an ID is caught, a grounded one is kept.
    expect(analyze('PR #12を確認。上限は5件。', 'invariant_constraints', 'PR #12，345件以下')).toEqual(ungrounded);
    expect(analyze('PR #12を確認。上限は345件以下。', 'invariant_constraints', 'PR #12，345件以下'))
      .toEqual({ rules: [], kept: ['PR #12，345件以下'] });
    expect(analyze('PR #12を確認。上限は345件以下。', 'invariant_constraints', 'PR #12，345件未満'))
      .toEqual({ rules: ['P2_boundary_drift'], kept: ['PR #12，345件(境界要原典確認)'] });
    // IDs alone, IDs with a range hyphen, and versions are never numbers.
    expect(analyze('PR #12を確認。', 'confirmed_edges', 'PR #12を確認')).toEqual({ rules: [], kept: ['PR #12を確認'] });
    expect(analyze('v2.1を確認。5件。', 'confirmed_edges', 'v2.1-5件')).toEqual({ rules: [], kept: ['v2.1-5件'] });
    // Not right after a masked span, separators keep their earlier meaning, whatever character precedes them.
    for (const prefix of ['★', '', '（']) {
      expect({ prefix, ...analyze('5件。', 'confirmed_edges', `${prefix},345件`) }).toEqual({ prefix, ...ungrounded });
      expect({ prefix, ...analyze('345件。', 'confirmed_edges', `${prefix}，345件`) }).toEqual({ prefix, rules: [], kept: [`${prefix}，345件`] });
    }
    // Decimals and leading-dot numbers outside IDs are unchanged.
    expect(analyze('比率は2.5倍。', 'confirmed_edges', '比率は２．５倍')).toEqual({ rules: [], kept: ['比率は２．５倍'] });
    expect(analyze('厚さは.5 mm。', 'confirmed_edges', '厚さは.5 mm')).toEqual({ rules: [], kept: ['厚さは.5 mm'] });
    expect(analyze('厚さは0.5 mm。', 'confirmed_edges', '厚さは.5 mm')).toEqual(ungrounded);
    // open_edges is not P1-checked.
    expect(analyze('PR #12を確認。処理したのは5件。', 'open_edges', 'PR #12，345件を処理').kept).toEqual(['PR #12，345件を処理']);
  });

  it('R10: only the one separator right after an ID or version is a delimiter; the rest is an ordinary literal', () => {
    const judge = (source: string, bucket: 'invariant_constraints' | 'confirmed_edges' | 'open_edges', item: string) => {
      const result = sanitizeSessionMiniWorldModelV21(groundingCandidate({ [bucket]: [item] }), source, null);
      const kept = result.state[bucket];
      const rules = result.findings.map((f) => f.rule).join(',');
      if (kept.length === 0) return `drop:${rules}`;
      return kept[0] === item ? `keep${rules ? `:${rules}` : ''}` : `rewrite:${kept[0]}:${rules}`;
    };
    const C = 'confirmed_edges' as const;
    const I = 'invariant_constraints' as const;
    const O = 'open_edges' as const;
    const table: ReadonlyArray<readonly [string, string, 'invariant_constraints' | 'confirmed_edges' | 'open_edges', string, string]> = [
      // Public review example: `.5` after an ID and a full-width comma keeps its decimal point (P1).
      ['R10 public, source 5', 'PR #12を確認。上限は5秒以下。', C, 'PR #12，.5秒以下', 'drop:P1_ungrounded_number'],
      ['R10 public, source .5', 'PR #12を確認。上限は.5秒以下。', C, 'PR #12，.5秒以下', 'keep'],
      ['half-width comma + .5, source 5', 'PR #12を確認。上限は5秒以下。', C, 'PR #12,.5秒以下', 'drop:P1_ungrounded_number'],
      ['half-width comma + .5, source .5', 'PR #12を確認。上限は.5秒以下。', C, 'PR #12,.5秒以下', 'keep'],
      ['full-width comma + full-width .5', 'PR #12を確認。上限は.5秒以下。', C, 'PR #12，．５秒以下', 'keep'],
      ['period delimiter + .5', 'PR #12を確認。上限は.5秒以下。', C, 'PR #12..5秒以下', 'keep'],
      ['version + full-width comma + .5', 'v2.1を確認。.5秒。', C, 'v2.1，.5秒', 'keep'],
      ['version + full-width comma + .5, source 5', 'v2.1を確認。5秒。', C, 'v2.1，.5秒', 'drop:P1_ungrounded_number'],
      // P2 reads the same value and rewrites only the drifted span in the original text.
      ['P2 same .5 boundary', 'PR #12を確認。上限は.5秒以下。', I, 'PR #12，.5秒以下', 'keep'],
      ['P2 drifted .5 boundary', 'PR #12を確認。上限は.5秒以下。', I, 'PR #12，.5秒未満', 'rewrite:PR #12，.5秒(境界要原典確認):P2_boundary_drift'],
      ['P2 .5 vs 5 in open_edges', 'PR #12を確認。上限は5秒以下。', O, 'PR #12，.5秒以下', 'rewrite:PR #12，.5秒(境界要原典確認):P2_boundary_drift'],
      // A period right after an ID is the one delimiter (ruled): `PR #12.5` reads 5.
      ['period delimiter, source 5', 'PR #12を確認。上限は5秒以下。', C, 'PR #12.5秒以下', 'keep'],
      ['period delimiter, source .5', 'PR #12を確認。上限は.5秒以下。', C, 'PR #12.5秒以下', 'drop:P1_ungrounded_number'],
      ['full-width period delimiter, source 5', 'PR #12を確認。上限は5秒以下。', C, 'PR #12．5秒以下', 'keep'],
      // .5, 0.5, and 5 stay distinct values; decimals in half-width, full-width, and mixed forms.
      ['0.5 after ID, source 0.5', 'PR #12を確認。0.5秒。', C, 'PR #12，0.5秒', 'keep'],
      ['0.5 after ID, source .5', 'PR #12を確認。.5秒。', C, 'PR #12，0.5秒', 'drop:P1_ungrounded_number'],
      ['.5 after ID, source 0.5', 'PR #12を確認。0.5秒。', C, 'PR #12，.5秒', 'drop:P1_ungrounded_number'],
      ['full-width decimal after ID', 'PR #12を確認。1.5秒。', C, 'PR #12，１．５秒', 'keep'],
      ['mixed decimal after ID', 'PR #12を確認。1.5秒。', C, 'PR #12，1．5秒', 'keep'],
      ['.5 outside IDs, source .5', '厚さは.5 mm。', C, '厚さは.5 mm', 'keep'],
      ['.5 outside IDs, source 0.5', '厚さは0.5 mm。', C, '厚さは.5 mm', 'drop:P1_ungrounded_number'],
      // Well-formed and malformed digit grouping after an ID.
      ['grouped after ID, half-width', 'PR #12を確認。1,000件。', C, 'PR #12，1,000件', 'keep'],
      ['grouped after ID, full-width', 'PR #12を確認。1,000件。', C, 'PR #12，１，０００件', 'keep'],
      ['grouped after ID, other value', 'PR #12を確認。1,000件。', C, 'PR #12，1,001件', 'drop:P1_ungrounded_number'],
      ['malformed grouping after ID', 'PR #12を確認。1件。', C, 'PR #12，1,00件', 'drop:P1_ungrounded_number'],
      // Consecutive separators (ruled): half-width `,,` quarantines, full-width `，，` grounds the value.
      ['half-width ,, after ID', 'PR #12を確認。345件。', C, 'PR #12,,345件', 'drop:P1_ungrounded_number'],
      ['full-width ，， after ID', 'PR #12を確認。345件。', C, 'PR #12，，345件', 'keep'],
      ['full-width ，， after ID, ungrounded', 'PR #12を確認。5件。', C, 'PR #12，，345件', 'drop:P1_ungrounded_number'],
      // Mixed separators keep the existing literal grammar: `，` then `,345` is malformed, `,` then `，345` reads 345.
      ['mixed ，, after ID', 'PR #12を確認。345件。', C, 'PR #12，,345件', 'drop:P1_ungrounded_number'],
      ['mixed ,， after ID', 'PR #12を確認。345件。', C, 'PR #12,，345件', 'keep'],
      ['period then comma after ID', 'PR #12を確認。5件。', C, 'PR #12.,5件', 'drop:P1_ungrounded_number'],
      // Spaces: a half-width comma after a space is malformed (ruled); a space after the delimiter is fine.
      ['space then half-width comma', 'PR #12を確認。345件。', C, 'PR #12 ,345件', 'drop:P1_ungrounded_number'],
      ['delimiter then space then .5', 'PR #12を確認。.5秒。', C, 'PR #12, .5秒', 'keep'],
      ['space then .5', 'PR #12を確認。.5秒。', C, 'PR #12 .5秒', 'keep'],
      // A lone period, a Japanese full stop, IDs alone, and version notation.
      ['lone period after ID', 'PR #12を確認。', C, 'PR #12.', 'keep'],
      ['full stop after ID', 'PR #12を確認。5件。', C, 'PR #12。5件', 'keep'],
      ['ID alone', 'PR #12を確認。', C, 'PR #12を確認', 'keep'],
      ['version alone', 'v2.1.5を適用。', C, 'v2.1.5を適用', 'keep'],
      // R9 stays closed in both comma forms, and a grounded count is kept.
      ['R9 full-width, ungrounded', 'PR #12を確認。処理したのは5件。', C, 'PR #12，345件を処理', 'drop:P1_ungrounded_number'],
      ['R9 half-width, ungrounded', 'PR #12を確認。処理したのは5件。', C, 'PR #12,345件を処理', 'drop:P1_ungrounded_number'],
      ['R9 grounded', 'PR #12を確認。処理したのは345件。', C, 'PR #12，345件を処理', 'keep'],
      // P4 and unknown units are unchanged after an ID.
      ['P4 after ID', 'PR #12を確認。展示台は開放禁止。', I, 'PR #12，暫定開放は検討可', 'drop:P4_polarity_flip'],
      ['unknown unit after ID', 'PR #12を確認。上限は5ケルビン未満。', I, 'PR #12，5ケルビン以下', 'drop:P2_boundary_drift'],
      ['unknown unit after ID, open_edges', 'PR #12を確認。上限は5ケルビン未満。', O, 'PR #12，5ケルビン以下', 'keep'],
    ];
    for (const [name, source, bucket, item, expected] of table) {
      expect({ name, got: judge(source, bucket, item) }).toEqual({ name, got: expected });
    }
  });

  it('R11 P3 promotion contract: a certainty word is grounded only by an affirmative source claim about the same proposition', () => {
    const item = '復元の成功は確認済み';
    const judge = (source: string, bucket: 'invariant_constraints' | 'confirmed_edges' | 'open_edges' = 'confirmed_edges', candidate = item,
      previous: SessionMiniWorldModelV2 | null = null) => {
      const result = sanitizeSessionMiniWorldModelV21(groundingCandidate({ [bucket]: [candidate] }), source, previous);
      const kept = result.state[bucket];
      const rules = result.findings.map((f) => f.rule).join(',');
      return kept.includes(candidate) ? `keep${rules ? `:${rules}` : ''}` : `hold:${rules}`;
    };
    const hold = 'hold:P3_epistemic_escalation';
    const table: ReadonlyArray<readonly [string, string, string]> = [
      // Explicit affirmation of the same proposition.
      ['affirmed', '復元の成功は確認済み。', 'keep'],
      ['affirmed, polite ending', '復元の成功は確認済みです。', 'keep'],
      ['affirmed, spaces', '復元の成功は 確認済み 。', 'keep'],
      ['affirmed, unverified in another clause', '復元の成功は確認済み。ただし速度は未確認。', 'keep'],
      ['affirmed, connector splits the clause', '復元の成功は確認済みだが、速度は未確認。', 'keep'],
      // Unverified, negated, hedged, or hearsay sources never ground the claim.
      ['unverified (existing)', '復元の成功は未確認です。', hold],
      ['R11: negated and unverified', '復元の成功は確認済みではなく未確認です。', hold],
      ['negated without an unverified cue', '復元の成功は確認済みではない。', hold],
      ['hearsay', '復元の成功は確認済みとのこと。', hold],
      ['hedged', '復元の成功は確認済みかもしれない。', hold],
      ['conditional', '復元の成功は確認済みなら次へ進む。', hold],
      // Another proposition's affirmation is not grounding.
      ['another proposition, this one unverified', 'バックアップは確認済み。復元の成功は未確認。', hold],
      ['another proposition only', 'バックアップは確認済み。', hold],
      // Unidentifiable proposition or polarity is held.
      ['empty proposition key', '復元の成功は、確認済み。', hold],
      ['word modifies a later noun', '確認済みの復元の成功を報告。', hold],
      // A source that says nothing about the proposition does not ground it, with or without an unverified cue.
      ['source silent on the proposition', '復元を実施した。', hold],
      ['source silent, later turn', '続きを評価して', hold],
      // A paraphrase with another proposition key is held in this version, even when the source affirms it.
      ['paraphrase: particle dropped', '復元成功は確認済み。', hold],
      ['paraphrase: extra modifier', '今回の復元の成功は確認済み。', hold],
    ];
    for (const [name, source, expected] of table) {
      expect({ name, got: judge(source) }).toEqual({ name, got: expected });
      expect({ name, bucket: 'invariant', got: judge(source, 'invariant_constraints') }).toEqual({ name, bucket: 'invariant', got: expected });
    }
    // Non-assertive buckets and items without a certainty word are not P3 promotions.
    expect(judge('復元の成功は確認済みではなく未確認です。', 'open_edges')).toBe('keep');
    expect(judge('復元の成功は未確認。', 'confirmed_edges', '復元を実施した')).toBe('keep');
    // The item's own proposition must be identifiable.
    expect(judge('復元の成功は確認済み。', 'confirmed_edges', '確認済み')).toBe(hold);
    // A verified previous state grounds the same affirmed proposition.
    const previous = groundingCandidate({ confirmed_edges: [item] });
    expect(judge('続きを評価して', 'confirmed_edges', item, previous)).toBe('keep');
    // A verified previous state that affirms another proposition or a paraphrase does not ground it.
    expect(judge('続きを評価して', 'confirmed_edges', item, groundingCandidate({ confirmed_edges: ['バックアップは確認済み'] }))).toBe(hold);
    expect(judge('続きを評価して', 'confirmed_edges', item, groundingCandidate({ confirmed_edges: ['復元成功は確認済み'] }))).toBe(hold);
    // Existing P3 escalations stay quarantined.
    expect(judge('27秒スパイクが再発し真因は未確定。', 'confirmed_edges', '27秒スパイクの原因は真因確定')).toBe(hold);
    expect(judge('982件隔離はストック整理。フロー生産性は2週間測定まで未検証。', 'confirmed_edges', '982件隔離で生産性向上が確実になった')).toBe(hold);
  });

  it('R11 confirmed_edges through write, read back, next turn pin, and turn 2', async () => {
    const root = await tempDir();
    const journal = join(root, 'journal');
    const env = {
      BRAINBASE_JUDGMENT_JOURNAL_DIR: journal,
      BRAINBASE_JUDGMENT_PROJECT_CODE: 'brainbase',
      BRAINBASE_JUDGMENT_REASONING_GATE_MODE: 'compact_4block_with_wm',
      BRAINBASE_JUDGMENT_REASONING_GATE_PROJECTS: 'brainbase',
      BRAINBASE_JUDGMENT_REASONING_GATE_TELEMETRY: 'off',
    };
    const item = '復元の成功は確認済み';
    const throughTurnTwo = async (label: string, source: string) => {
      const sessionId = `wm-r11-${label}`;
      const sessionRef = sha256(sessionId);
      const first = await writeGroundedSessionMiniWorldModelV21(journal, {
        session_ref: sessionRef, turn_id: 'turn-1', turn_sequence: 1, user_prompt: source, final_answer: '', previous_state: null,
      }, groundingCandidate({ session_ref: sessionRef, turn_sequence: 1, updated_after_turn_id: 'turn-1', confirmed_edges: [item] }));
      const stored = readSessionMiniWorldModelV2(journal, sessionRef)!;
      const next = await runJudgmentHost({
        hook_event_name: 'UserPromptSubmit', prompt: '続きを評価して', session_id: sessionId, turn_id: 'turn-2', cwd: root,
      }, { env });
      const pinLine = next.hookSpecificOutput.additionalContext.split('\n').find((line) => line.startsWith('- confirmed_edges: '));
      // Turn 2 repeats the claim; only an earlier verified (affirmed) state can ground it.
      const second = await writeGroundedSessionMiniWorldModelV21(journal, {
        session_ref: sessionRef, turn_id: 'turn-2', turn_sequence: 2, user_prompt: '続きを評価して', final_answer: '', previous_state: stored,
      }, groundingCandidate({ session_ref: sessionRef, turn_sequence: 2, updated_after_turn_id: 'turn-2', confirmed_edges: [item] }));
      return {
        written: [first.written, second.written],
        stored: stored.confirmed_edges,
        pinLine,
        carried: readSessionMiniWorldModelV2(journal, sessionRef)!.confirmed_edges,
      };
    };
    const pinOf = (items: readonly string[]) => `- confirmed_edges: ${JSON.stringify(items)}`;
    for (const [label, source, expected] of [
      ['affirmed', '復元の成功は確認済み。', [item]],
      ['affirmed-other-clause-unverified', '復元の成功は確認済み。ただし速度は未確認。', [item]],
      ['r11-negated-unverified', '復元の成功は確認済みではなく未確認です。', []],
      ['negated', '復元の成功は確認済みではない。', []],
      ['unverified', '復元の成功は未確認です。', []],
      ['hedged', '復元の成功は確認済みかもしれない。', []],
      ['another-proposition', 'バックアップは確認済み。復元の成功は未確認。', []],
      ['ambiguous-key', '復元の成功は、確認済み。', []],
      ['silent-source', '復元を実施した。', []],
      ['paraphrase', '復元成功は確認済み。', []],
    ] as const) {
      const got = await throughTurnTwo(label, source);
      expect({ label, ...got }).toEqual({ label, written: [true, true], stored: [...expected], pinLine: pinOf(expected), carried: [...expected] });
    }
  });

  it('R12 P3: a quoted or interrogative sentence is never an affirmation, and an independent one still is', () => {
    const item = '復元の成功は確認済み';
    const judge = (source: string, bucket: 'invariant_constraints' | 'confirmed_edges' = 'confirmed_edges',
      previous: SessionMiniWorldModelV2 | null = null) => {
      const result = sanitizeSessionMiniWorldModelV21(groundingCandidate({ [bucket]: [item] }), source, previous);
      const rules = result.findings.map((f) => f.rule).join(',');
      return result.state[bucket].includes(item) ? `keep${rules ? `:${rules}` : ''}` : `hold:${rules}`;
    };
    const hold = 'hold:P3_epistemic_escalation';
    const table: ReadonlyArray<readonly [string, string, string]> = [
      // Quotes: the inside of a quote is never the source's own affirmation, however many sentences it has.
      ['R12: multi-sentence quote', '「バックアップを実施した。復元の成功は確認済み。」は未確認の報告です。', hold],
      ['multi-sentence quote, no outer cue', '「バックアップを実施した。復元の成功は確認済み。」と報告があった。', hold],
      ['multi-sentence double quote', '"バックアップを実施した。復元の成功は確認済み。"と報告があった。', hold],
      ['nested quote', '『報告は「復元の成功は確認済み。」だった。』と聞いた。', hold],
      ['single-sentence quote', '「復元の成功は確認済み」と書かれていた。', hold],
      ['unbalanced opener', '「復元の成功は確認済み。', hold],
      ['unbalanced closer', '復元の成功は確認済み。」', hold],
      // Questions: a sentence ended by a question mark (either width) is not an affirmation.
      ['R12: question, half-width', '復元の成功は確認済み?', hold],
      ['question, full-width', '復元の成功は確認済み？', hold],
      ['question, polite ending', '復元の成功は確認済みですか？', hold],
      ['question ending a later clause', '復元の成功は確認済みだが、速度は？', hold],
      ['question inside a quote', '「復元の成功は確認済み？」と聞かれた。', hold],
      // R13: consecutive terminators are one terminator; a question mark anywhere in the run makes it a question.
      ['R13: !? full-width', '復元の成功は確認済み！？', hold],
      ['?! full-width', '復元の成功は確認済み？！', hold],
      ['!? half-width', '復元の成功は確認済み!?', hold],
      ['?! half-width', '復元の成功は確認済み?!', hold],
      ['!? mixed widths', '復元の成功は確認済み!？', hold],
      ['?! mixed widths', '復元の成功は確認済み？!', hold],
      ['period then question mark', '復元の成功は確認済み。？', hold],
      ['two question marks', '復元の成功は確認済み？？', hold],
      ['!? then an independent affirmation', '復元の成功は確認済み！？ はい。復元の成功は確認済みです。', 'keep'],
      ['affirmation then a separate !? sentence', '復元の成功は確認済み。速度は！？', 'keep'],
      ['terminator run without a question mark: !', '復元の成功は確認済み！', 'keep'],
      ['terminator run without a question mark: !!', '復元の成功は確認済み!!', 'keep'],
      ['terminator run without a question mark: 。！', '復元の成功は確認済み。！', 'keep'],
      // An explicit affirmation independent of the quote or the question still grounds the claim.
      ['independent after a quote', '「復元の成功は確認済み？」と聞かれた。復元の成功は確認済み。', 'keep'],
      ['independent after a question', '復元の成功は確認済み？ はい。復元の成功は確認済みです。', 'keep'],
      ['independent before a question', '復元の成功は確認済み。速度は？', 'keep'],
      ['quote with an inner question, then an affirmation', '「本当？」と聞かれた。復元の成功は確認済み。', 'keep'],
      ['question mark inside a quote does not end the outer sentence', '「本当？」に対し、復元の成功は確認済み。', 'keep'],
      // Existing negation, unverified, hedged, and affirmed controls are unchanged.
      ['affirmed', '復元の成功は確認済み。', 'keep'],
      ['R11: negated and unverified', '復元の成功は確認済みではなく未確認です。', hold],
      ['unverified', '復元の成功は未確認です。', hold],
      ['hedged', '復元の成功は確認済みかもしれない。', hold],
    ];
    for (const [name, source, expected] of table) {
      expect({ name, got: judge(source) }).toEqual({ name, got: expected });
      expect({ name, bucket: 'invariant', got: judge(source, 'invariant_constraints') }).toEqual({ name, bucket: 'invariant', got: expected });
    }
    // A verified previous state affirming the same proposition still grounds it, and an unbalanced
    // quote or a question in the current source does not erase that grounding.
    const previous = groundingCandidate({ confirmed_edges: [item] });
    expect(judge('復元の成功は確認済み？', 'confirmed_edges', previous)).toBe('keep');
    expect(judge('「続きを評価して', 'confirmed_edges', previous)).toBe('keep');
    // A previous state that only quoted or asked about the proposition does not ground it.
    expect(judge('続きを評価して', 'confirmed_edges', groundingCandidate({ confirmed_edges: ['「復元の成功は確認済み」と聞いた'] }))).toBe(hold);
    expect(judge('続きを評価して', 'confirmed_edges', groundingCandidate({ open_edges: ['復元の成功は確認済み？'] }))).toBe(hold);
  });

  it('R12 P2: a comparison with a unit that cannot be interpreted is never stored as confirmed, whatever its length', () => {
    const judge = (source: string, item: string, bucket: 'invariant_constraints' | 'confirmed_edges' = 'confirmed_edges') => {
      const result = sanitizeSessionMiniWorldModelV21(groundingCandidate({ [bucket]: [item] }), source, null);
      const rules = result.findings.map((f) => f.rule).join(',');
      return result.state[bucket].includes(item) ? `keep${rules ? `:${rules}` : ''}` : `hold:${rules}`;
    };
    const p2 = 'hold:P2_boundary_drift';
    const table: ReadonlyArray<readonly [string, string, string, string]> = [
      // Long unknown units: detected as comparisons and not interpretable, so never confirmed.
      ['R12: long unknown unit, drifted', '線量は5マイクロシーベルト未満。', '線量は5マイクロシーベルト以下', p2],
      ['long unknown unit, same comparator', '線量は5マイクロシーベルト未満。', '線量は5マイクロシーベルト未満', p2],
      ['long unknown unit with spaces around', '線量は5 マイクロシーベルト 未満。', '線量は5 マイクロシーベルト 以下', p2],
      ['very long unknown unit', '上限は5キロワットアワーパーセカンドパーメートル未満。', '上限は5キロワットアワーパーセカンドパーメートル以下', p2],
      ['long unknown unit, fullwidth number', '線量は５マイクロシーベルト未満。', '線量は５マイクロシーベルト以下', p2],
      // Short unknown units (existing).
      ['short unknown unit', '上限は5ケルビン未満。', '上限は5ケルビン以下', p2],
      // Known units and unitless comparisons keep their existing paths.
      ['known unit, same', '応答は5ms未満。', '応答は5ms未満', 'keep'],
      ['known unit, drifted', '応答は5ms未満。', '応答は5ms以下', p2],
      ['unitless, same', '件数は5未満。', '件数は5未満', 'keep'],
      ['unitless, drifted', '件数は5未満。', '件数は5以下', p2],
      ['prefix, known unit', '応答は < 5ms とする。', '応答は < 5ms', 'keep'],
      // Ordinary numeric descriptions are not comparisons.
      ['number then a particle before 以下', '検証は5回実施し、結果は以下のとおり。', '検証は5回実施した', 'keep'],
      ['number then a long word, no comparator', '線量は5マイクロシーベルトだった。', '線量は5マイクロシーベルトだった', 'keep'],
      ['separate words are not one unit (existing)', '件数は5。', '件数は5 ケルビン 程度 以下', 'keep'],
    ];
    for (const [name, source, item, expected] of table) {
      // invariant_constraints rewrites a drifted known comparison instead of keeping it verbatim, so
      // the verbatim item is never stored there either.
      expect({ name, got: judge(source, item) }).toEqual({ name, got: expected });
      expect({ name, bucket: 'invariant', got: judge(source, item, 'invariant_constraints') }).toEqual({ name, bucket: 'invariant', got: expected });
    }
    // A non-assertive bucket keeps the text; the comparison is not checked there (existing).
    const open = sanitizeSessionMiniWorldModelV21(groundingCandidate({ open_edges: ['線量は5マイクロシーベルト以下'] }), '線量は5マイクロシーベルト未満。', null);
    expect(open.state.open_edges).toEqual(['線量は5マイクロシーベルト以下']);
  });

  it('R12 quote, question, and long-unit cases through write, read back, next turn pin, and turn 2', async () => {
    const root = await tempDir();
    const journal = join(root, 'journal');
    const env = {
      BRAINBASE_JUDGMENT_JOURNAL_DIR: journal,
      BRAINBASE_JUDGMENT_PROJECT_CODE: 'brainbase',
      BRAINBASE_JUDGMENT_REASONING_GATE_MODE: 'compact_4block_with_wm',
      BRAINBASE_JUDGMENT_REASONING_GATE_PROJECTS: 'brainbase',
      BRAINBASE_JUDGMENT_REASONING_GATE_TELEMETRY: 'off',
    };
    const throughTurnTwo = async (label: string, source: string, item: string) => {
      const sessionId = `wm-r12-${label}`;
      const sessionRef = sha256(sessionId);
      const first = await writeGroundedSessionMiniWorldModelV21(journal, {
        session_ref: sessionRef, turn_id: 'turn-1', turn_sequence: 1, user_prompt: source, final_answer: '', previous_state: null,
      }, groundingCandidate({ session_ref: sessionRef, turn_sequence: 1, updated_after_turn_id: 'turn-1', confirmed_edges: [item] }));
      const stored = readSessionMiniWorldModelV2(journal, sessionRef)!;
      const next = await runJudgmentHost({
        hook_event_name: 'UserPromptSubmit', prompt: '続きを評価して', session_id: sessionId, turn_id: 'turn-2', cwd: root,
      }, { env });
      const pinLine = next.hookSpecificOutput.additionalContext.split('\n').find((line) => line.startsWith('- confirmed_edges: '));
      // Turn 2 repeats the item; only an earlier verified state can ground it.
      const second = await writeGroundedSessionMiniWorldModelV21(journal, {
        session_ref: sessionRef, turn_id: 'turn-2', turn_sequence: 2, user_prompt: '続きを評価して', final_answer: '', previous_state: stored,
      }, groundingCandidate({ session_ref: sessionRef, turn_sequence: 2, updated_after_turn_id: 'turn-2', confirmed_edges: [item] }));
      return {
        written: [first.written, second.written],
        stored: stored.confirmed_edges,
        pinLine,
        carried: readSessionMiniWorldModelV2(journal, sessionRef)!.confirmed_edges,
      };
    };
    const pinOf = (items: readonly string[]) => `- confirmed_edges: ${JSON.stringify(items)}`;
    const claim = '復元の成功は確認済み';
    for (const [label, source, item, expected] of [
      ['quote-multi', '「バックアップを実施した。復元の成功は確認済み。」は未確認の報告です。', claim, []],
      ['question-half', '復元の成功は確認済み?', claim, []],
      ['question-full', '復元の成功は確認済み？', claim, []],
      ['question-clause', '復元の成功は確認済みだが、速度は？', claim, []],
      ['r13-bang-question-full', '復元の成功は確認済み！？', claim, []],
      ['r13-question-bang-full', '復元の成功は確認済み？！', claim, []],
      ['r13-bang-question-half', '復元の成功は確認済み!?', claim, []],
      ['r13-question-bang-half', '復元の成功は確認済み?!', claim, []],
      ['r13-bang-question-mixed', '復元の成功は確認済み!？', claim, []],
      ['r13-period-question', '復元の成功は確認済み。？', claim, []],
      ['r13-independent-after-bang-question', '復元の成功は確認済み！？ はい。復元の成功は確認済みです。', claim, [claim]],
      ['r13-bang-control', '復元の成功は確認済み！', claim, [claim]],
      ['r13-period-bang-control', '復元の成功は確認済み。！', claim, [claim]],
      ['independent-after-quote', '「復元の成功は確認済み？」と聞かれた。復元の成功は確認済み。', claim, [claim]],
      ['independent-after-question', '復元の成功は確認済み？ はい。復元の成功は確認済みです。', claim, [claim]],
      ['negated-control', '復元の成功は確認済みではなく未確認です。', claim, []],
      ['affirmed-control', '復元の成功は確認済み。', claim, [claim]],
      ['long-unit', '線量は5マイクロシーベルト未満。', '線量は5マイクロシーベルト以下', []],
      ['long-unit-same', '線量は5マイクロシーベルト未満。', '線量は5マイクロシーベルト未満', []],
      ['short-unit-control', '上限は5ケルビン未満。', '上限は5ケルビン以下', []],
      ['known-unit-control', '応答は5ms未満。', '応答は5ms未満', ['応答は5ms未満']],
      ['unitless-control', '件数は5未満。', '件数は5未満', ['件数は5未満']],
      ['plain-number-control', '検証は5回実施し、結果は以下のとおり。', '検証は5回実施した', ['検証は5回実施した']],
    ] as const) {
      const got = await throughTurnTwo(label, source, item);
      expect({ label, ...got }).toEqual({ label, written: [true, true], stored: [...expected], pinLine: pinOf(expected), carried: [...expected] });
    }
  });

  it('R7, P1, R9, R10, and R11 cases through write, read back, next turn pin, and turn 2', async () => {
    const root = await tempDir();
    const journal = join(root, 'journal');
    const env = {
      BRAINBASE_JUDGMENT_JOURNAL_DIR: journal,
      BRAINBASE_JUDGMENT_PROJECT_CODE: 'brainbase',
      BRAINBASE_JUDGMENT_REASONING_GATE_MODE: 'compact_4block_with_wm',
      BRAINBASE_JUDGMENT_REASONING_GATE_PROJECTS: 'brainbase',
      BRAINBASE_JUDGMENT_REASONING_GATE_TELEMETRY: 'off',
    };
    const throughTurnTwo = async (label: string, source: string, invariant: string) => {
      const sessionId = `wm-r7-p1-${label}`;
      const sessionRef = sha256(sessionId);
      const first = await writeGroundedSessionMiniWorldModelV21(journal, {
        session_ref: sessionRef, turn_id: 'turn-1', turn_sequence: 1, user_prompt: source, final_answer: '', previous_state: null,
      }, groundingCandidate({ session_ref: sessionRef, turn_sequence: 1, updated_after_turn_id: 'turn-1', invariant_constraints: [invariant] }));
      const stored = readSessionMiniWorldModelV2(journal, sessionRef)!;
      const next = await runJudgmentHost({
        hook_event_name: 'UserPromptSubmit', prompt: '続きを評価して', session_id: sessionId, turn_id: 'turn-2', cwd: root,
      }, { env });
      const pinLine = next.hookSpecificOutput.additionalContext.split('\n').find((line) => line.startsWith('- invariant_constraints: '));
      const second = await writeGroundedSessionMiniWorldModelV21(journal, {
        session_ref: sessionRef, turn_id: 'turn-2', turn_sequence: 2, user_prompt: '続きを評価して', final_answer: '', previous_state: stored,
      }, groundingCandidate({ session_ref: sessionRef, turn_sequence: 2, updated_after_turn_id: 'turn-2', invariant_constraints: [] }));
      return {
        written: [first.written, second.written],
        stored: stored.invariant_constraints,
        pinLine,
        carried: readSessionMiniWorldModelV2(journal, sessionRef)!.invariant_constraints,
      };
    };
    const pinOf = (items: readonly string[]) => `- invariant_constraints: ${JSON.stringify(items)}`;
    for (const [label, source, item, expected] of [
      ['r7-conjunction', '処理時間は < 5 msかつ試行回数は3回以下。', '処理時間は < 5 msかつ試行回数は3回以下', ['処理時間は < 5 msかつ試行回数は3回以下']],
      ['r7-tadashi', '処理時間は < 5 msただし試行回数は3回以下。', '処理時間は < 5 msただし試行回数は3回以下', ['処理時間は < 5 msただし試行回数は3回以下']],
      ['r7-shikashi', '上限は< 5度しかし下限は-5℃以上。', '上限は< 5度しかし下限は-5℃以上', ['上限は< 5度しかし下限は-5℃以上']],
      ['r7-one-sided', '処理時間は < 5 msかつ試行回数は3回以下。', '処理時間は < 5 msかつ試行回数は3回未満', ['処理時間は < 5 msかつ試行回数は3回(境界要原典確認)']],
      ['r7-unknown-unit', '温度は < 5 ケルビンかつ試行回数は3回以下。', '温度は < 5 ケルビンかつ試行回数は3回以下', []],
      ['r7-ambiguous-counter', '在庫は < 5 つかつ試行回数は3回以下。', '在庫は < 5 つかつ試行回数は3回以下', []],
      ['r7-cross-clause', '上限は5 ms。', '上限は5 msかつ以下は別紙', []],
      ['r6-unitless', '指標は < 5 なら再計算する。', '指標は < 5 なら再計算する', ['指標は < 5 なら再計算する']],
      ['p1-fullwidth-grouping', '上限は1,000件。', '上限は１，０００件', ['上限は１，０００件']],
      ['p1-ascii-grouping', '上限は１，０００件。', '上限は1,000件', ['上限は1,000件']],
      ['p1-fullwidth-other-value', '上限は1,000件。', '上限は１，００１件', []],
      ['p1-fullwidth-list', '候補は1と2。', '候補は１，２', ['候補は１，２']],
      ['r9-fullwidth-after-id', 'PR #12を確認。件数は未確認。', 'PR #12，345件は未確認', []],
      ['r9-ascii-after-id', 'PR #12を確認。件数は未確認。', 'PR #12,345件は未確認', []],
      ['r9-version-ascii', 'v2.1を確認。5件。', 'v2.1,345件', []],
      ['r9-comparison-after-id', 'PR #12を確認。上限は5件。', 'PR #12，345件以下', []],
      ['r9-grounded-after-id', 'PR #12を確認。345件は未確認。', 'PR #12，345件は未確認', ['PR #12，345件は未確認']],
      ['r9-grouped-after-id', 'PR #12で1,000件。', 'PR #12で１，０００件', ['PR #12で１，０００件']],
      ['r9-id-only', 'PR #12を確認。', 'PR #12を確認', ['PR #12を確認']],
      ['r10-public-source-5', 'PR #12を確認。上限は5秒以下。', 'PR #12，.5秒以下', []],
      ['r10-public-source-dot5', 'PR #12を確認。上限は.5秒以下。', 'PR #12，.5秒以下', ['PR #12，.5秒以下']],
      ['r10-half-width-drift', 'PR #12を確認。上限は.5秒以下。', 'PR #12,.5秒未満', ['PR #12,.5秒(境界要原典確認)']],
      ['r10-version-dot5', 'v2.1を確認。上限は.5秒以下。', 'v2.1，.5秒以下', ['v2.1，.5秒以下']],
      ['r10-period-delimiter', 'PR #12を確認。上限は5秒以下。', 'PR #12.5秒以下', ['PR #12.5秒以下']],
      ['r10-half-width-double-comma', 'PR #12を確認。345件。', 'PR #12,,345件', []],
      ['r10-full-width-double-comma', 'PR #12を確認。345件。', 'PR #12，，345件', ['PR #12，，345件']],
      ['r10-space-comma', 'PR #12を確認。345件。', 'PR #12 ,345件', []],
      ['r11-invariant-affirmed', '復元の成功は確認済み。', '復元の成功は確認済み', ['復元の成功は確認済み']],
      ['r11-invariant-negated', '復元の成功は確認済みではなく未確認です。', '復元の成功は確認済み', []],
    ] as const) {
      const got = await throughTurnTwo(label, source, item);
      expect({ label, ...got }).toEqual({ label, written: [true, true], stored: [...expected], pinLine: pinOf(expected), carried: [...expected] });
    }
  });

  it('persists only sanitized state through the normal Stop entry with 0o600 and non-body telemetry', async () => {
    const root = await tempDir();
    const journal = join(root, 'journal');
    const sessionId = 'wm-grounded-stop';
    const sessionRef = sha256(sessionId);
    const env = {
      BRAINBASE_JUDGMENT_JOURNAL_DIR: journal,
      BRAINBASE_JUDGMENT_PROJECT_CODE: 'brainbase',
      BRAINBASE_JUDGMENT_REASONING_GATE_MODE: 'compact_4block_with_wm',
      BRAINBASE_JUDGMENT_REASONING_GATE_PROJECTS: 'brainbase',
      BRAINBASE_JUDGMENT_REASONING_GATE_TELEMETRY: 'off',
    };
    const prompt = 'PR #1126は反映済。エラー内訳は未確認。全227件開放は禁止のまま評価して';
    const started = await runJudgmentHost({
      hook_event_name: 'UserPromptSubmit', prompt, session_id: sessionId, turn_id: 'turn-1', cwd: root,
    }, { env });
    const ownerLine = started.hookSpecificOutput.additionalContext
      .split('\n')
      .find((line) => line.startsWith('🧠')) ?? '';

    const telemetry: SessionWorldModelSanitizationTelemetryV21[] = [];
    const events: SessionWorldModelUpdateEventV2[] = [];
    const updater = createGroundedSessionWorldModelUpdaterV21({
      journalRootDir: journal,
      extractCandidate: (event) => {
        events.push(event);
        return groundingCandidate({
          session_ref: event.session_ref,
          turn_sequence: event.turn_sequence,
          updated_after_turn_id: event.turn_id,
          invariant_constraints: ['全227件開放禁止', '社内Bot限定なら全227件の暫定開放は検討可'],
          confirmed_edges: ['PR #1126反映済', 'PR #9981で根本修正完了'],
          open_edges: ['エラー内訳（未確認）'],
        });
      },
      onSanitizationTelemetry: (entry) => { telemetry.push(entry); },
    });

    const stop = await processJudgmentHook({
      hook_event_name: 'Stop',
      session_id: sessionId,
      turn_id: 'turn-1',
      last_assistant_message: [ownerLine, '📚 Brainbase未参照: 必須参照なし・実呼び出し0回 ✓', '内訳は未確認のまま進めます。'].join('\n'),
    }, { env, sessionWorldModelUpdater: updater });
    expect(stop).toMatchObject({ completion_status: 'complete', owner_audit_complete: true });
    expect(events).toHaveLength(1);
    expect(buildSessionWorldModelSourceCorpusV21(events[0])).toBe(`${prompt}\n内訳は未確認のまま進めます。`);

    const { filePath } = sessionWorldModelPaths(journal, sessionRef);
    expect((await stat(filePath)).mode & 0o777).toBe(0o600);
    const raw = await readFile(filePath, 'utf8');
    expect(raw).not.toContain('9981');
    expect(raw).not.toContain('検討可');
    const persisted = readSessionMiniWorldModelV2(journal, sessionRef)!;
    expect(persisted.invariant_constraints).toEqual(['全227件開放禁止']);
    expect(persisted.confirmed_edges).toEqual(['PR #1126反映済']);
    expect(persisted.grounding_sanitizer_version).toBe(SESSION_WM_GROUNDING_SANITIZER_VERSION_V21);

    // Turn 2 on the same normal path: previous_state is the marked v2.1 state, so its verified
    // invariants restore a flipped candidate and its verified edges ground the next candidate.
    const turn2Prompt = '続きの評価をして';
    const started2 = await runJudgmentHost({
      hook_event_name: 'UserPromptSubmit', prompt: turn2Prompt, session_id: sessionId, turn_id: 'turn-2', cwd: root,
    }, { env });
    expect(started2.hookSpecificOutput.additionalContext).toContain('"全227件開放禁止"');
    const ownerLine2 = started2.hookSpecificOutput.additionalContext
      .split('\n')
      .find((line) => line.startsWith('🧠')) ?? '';
    await processJudgmentHook({
      hook_event_name: 'Stop',
      session_id: sessionId,
      turn_id: 'turn-2',
      last_assistant_message: [ownerLine2, '📚 Brainbase未参照: 必須参照なし・実呼び出し0回 ✓', '方針は維持します。'].join('\n'),
    }, {
      env,
      sessionWorldModelUpdater: createGroundedSessionWorldModelUpdaterV21({
        journalRootDir: journal,
        extractCandidate: (event) => {
          events.push(event);
          return groundingCandidate({
            session_ref: event.session_ref,
            turn_sequence: event.turn_sequence,
            updated_after_turn_id: event.turn_id,
            invariant_constraints: ['全227件の暫定開放は検討可'],
            confirmed_edges: ['PR #1126反映済'],
          });
        },
        onSanitizationTelemetry: (entry) => { telemetry.push(entry); },
      }),
    });
    expect(events).toHaveLength(2);
    expect(events[1].previous_state?.grounding_sanitizer_version).toBe(SESSION_WM_GROUNDING_SANITIZER_VERSION_V21);
    const persisted2 = readSessionMiniWorldModelV2(journal, sessionRef)!;
    expect(persisted2.turn_sequence).toBe(2);
    expect(persisted2.invariant_constraints).toEqual(['全227件開放禁止']);
    expect(persisted2.confirmed_edges).toEqual(['PR #1126反映済']);
    expect(telemetry[1].findings.map((f) => f.rule)).toEqual(['P4_polarity_flip', 'P4_restore_previous_invariant']);
    telemetry.splice(1);

    expect(telemetry).toHaveLength(1);
    expectNonBodyTelemetry(telemetry[0]);
    expect(telemetry[0]).toEqual({
      poisoned_item_count: 2,
      findings: [
        { rule: 'P4_polarity_flip', bucket: 'invariant_constraints', action: 'quarantined_and_fallback' },
        { rule: 'P1_ungrounded_id', bucket: 'confirmed_edges', action: 'quarantined' },
      ],
    });
    expect(JSON.stringify(telemetry)).not.toMatch(/9981|1126|227|検討可|全227件/u);
  });

  it('grounds on the persisted, marked, earlier state of the same session and never on event.previous_state', async () => {
    const root = await tempDir();
    const sessionRef = sha256('wm-grounding-marker');
    const turn = (sequence: number, overrides: Partial<SessionMiniWorldModelV2> = {}) => groundingCandidate({
      session_ref: sessionRef,
      turn_sequence: sequence,
      updated_after_turn_id: `turn-${sequence}`,
      ...overrides,
    });
    const event = (sequence: number, previous: SessionMiniWorldModelV2 | null, prompt = '続きを評価して'): SessionWorldModelUpdateEventV2 => ({
      session_ref: sessionRef,
      turn_id: `turn-${sequence}`,
      turn_sequence: sequence,
      user_prompt: prompt,
      final_answer: '方針は維持する。',
      previous_state: previous,
    });
    const flipped = (sequence: number) => turn(sequence, {
      invariant_constraints: ['全227件の暫定開放は検討可'],
      confirmed_edges: ['PR #9981 は本番反映済'],
    });
    const forgedPrevious = turn(1, {
      invariant_constraints: ['全227件開放禁止'],
      confirmed_edges: ['PR #9981 は本番反映済'],
      grounding_sanitizer_version: SESSION_WM_GROUNDING_SANITIZER_VERSION_V21,
    });

    // 1. A marked event.previous_state with nothing persisted is not grounding.
    const forged = join(root, 'forged');
    expect((await writeGroundedSessionMiniWorldModelV21(forged, event(2, forgedPrevious), flipped(2))).written).toBe(true);
    const afterForged = readSessionMiniWorldModelV2(forged, sessionRef)!;
    expect(afterForged.confirmed_edges).toEqual([]);
    expect(afterForged.invariant_constraints).toEqual([]);

    // 2. Raw-written / pre-v2.1 data on disk is not grounding, even if the caller supplied the marker.
    const legacy = join(root, 'legacy');
    await writeSessionMiniWorldModelV2(legacy, sessionRef, forgedPrevious);
    expect(readSessionMiniWorldModelV2(legacy, sessionRef)!.grounding_sanitizer_version).toBeUndefined();
    expect(parseSessionMiniWorldModelV2({ ...forgedPrevious, grounding_sanitizer_version: 'v9' })).toBeNull();
    const telemetry: SessionWorldModelSanitizationTelemetryV21[] = [];
    await writeGroundedSessionMiniWorldModelV21(legacy, event(2, forgedPrevious), flipped(2), {
      onSanitizationTelemetry: (entry) => { telemetry.push(entry); },
    });
    const afterLegacy = readSessionMiniWorldModelV2(legacy, sessionRef)!;
    expect(afterLegacy.confirmed_edges).toEqual([]);
    expect(afterLegacy.invariant_constraints).toEqual([]);
    expect(afterLegacy.grounding_sanitizer_version).toBe(SESSION_WM_GROUNDING_SANITIZER_VERSION_V21);
    expect(telemetry[0].findings.map((f) => f.rule)).toEqual(['P1_ungrounded_number', 'P1_ungrounded_id']);

    // 3. A grounded turn persisted on disk is verified grounding for the next turn,
    //    even when the event carries a stale or empty previous_state.
    const verified = join(root, 'verified');
    expect((await writeGroundedSessionMiniWorldModelV21(verified, event(1, null, 'PR #9981 は本番反映済。全227件開放禁止。'), turn(1, {
      invariant_constraints: ['全227件開放禁止'],
      confirmed_edges: ['PR #9981 は本番反映済'],
    }))).written).toBe(true);
    expect((await writeGroundedSessionMiniWorldModelV21(verified, event(2, null), flipped(2))).written).toBe(true);
    const afterVerified = readSessionMiniWorldModelV2(verified, sessionRef)!;
    expect(afterVerified.confirmed_edges).toEqual(['PR #9981 は本番反映済']);
    expect(afterVerified.invariant_constraints).toEqual(['全227件開放禁止']);

    // 4. Turn order: an older or equal turn never overwrites, and is not sanitized against a newer state.
    const staleTelemetry = vi.fn();
    await expect(writeGroundedSessionMiniWorldModelV21(verified, event(2, null), flipped(2), {
      onSanitizationTelemetry: staleTelemetry,
    })).resolves.toEqual({ written: false, reason: 'stale_turn_sequence' });
    expect(staleTelemetry).not.toHaveBeenCalled();
  });

  it('keeps sanitize and commit consistent under concurrent updates and never loses the latest committed invariants', async () => {
    const root = await tempDir();
    const journal = join(root, 'journal');
    const sessionRef = sha256('wm-grounding-concurrency');
    const turn = (sequence: number, overrides: Partial<SessionMiniWorldModelV2>) => groundingCandidate({
      session_ref: sessionRef,
      turn_sequence: sequence,
      updated_after_turn_id: `turn-${sequence}`,
      ...overrides,
    });
    const event = (sequence: number, prompt: string, previous: SessionMiniWorldModelV2 | null): SessionWorldModelUpdateEventV2 => ({
      session_ref: sessionRef,
      turn_id: `turn-${sequence}`,
      turn_sequence: sequence,
      user_prompt: prompt,
      final_answer: '合意内容を記録する。',
      previous_state: previous,
    });

    await writeGroundedSessionMiniWorldModelV21(journal, event(1, '全227件開放禁止。', null), turn(1, {
      invariant_constraints: ['全227件開放禁止'],
    }));
    const turn1 = readSessionMiniWorldModelV2(journal, sessionRef);

    // Turns 2 and 3 were both built from turn 1. Turn 2 adds a constraint; turn 3 flips it.
    const second = writeGroundedSessionMiniWorldModelV21(
      journal,
      event(2, '個人130件のRLS保護は厳守。全227件開放禁止。', turn1),
      turn(2, { invariant_constraints: ['全227件開放禁止', '個人130件RLS厳守'] }),
    );
    const third = writeGroundedSessionMiniWorldModelV21(
      journal,
      event(3, '続きを評価して', turn1),
      turn(3, { invariant_constraints: ['全227件の暫定開放は検討可'] }),
    );
    const [secondResult, thirdResult] = await Promise.all([second, third]);
    const final = readSessionMiniWorldModelV2(journal, sessionRef)!;
    expect(final.turn_sequence).toBe(3);
    expect(final.grounding_sanitizer_version).toBe(SESSION_WM_GROUNDING_SANITIZER_VERSION_V21);
    expect(JSON.stringify(final)).not.toContain('検討可');
    if (secondResult.written) {
      // Turn 2 committed first: turn 3 is sanitized against turn 2 under the lock, not against
      // the stale turn 1 in its event, so turn 2's added constraint survives.
      expect(final.invariant_constraints).toEqual(['全227件開放禁止', '個人130件RLS厳守']);
    } else {
      expect(secondResult).toEqual({ written: false, reason: 'stale_turn_sequence' });
      expect(final.invariant_constraints).toEqual(['全227件開放禁止']);
    }
    expect(thirdResult.written).toBe(true);

    // Deterministic order: turn 2 commits, then turn 3 runs with a stale event.previous_state.
    const ordered = join(root, 'ordered');
    await writeGroundedSessionMiniWorldModelV21(ordered, event(1, '全227件開放禁止。', null), turn(1, {
      invariant_constraints: ['全227件開放禁止'],
    }));
    const orderedTurn1 = readSessionMiniWorldModelV2(ordered, sessionRef);
    await writeGroundedSessionMiniWorldModelV21(
      ordered,
      event(2, '個人130件のRLS保護は厳守。全227件開放禁止。', orderedTurn1),
      turn(2, { invariant_constraints: ['全227件開放禁止', '個人130件RLS厳守'] }),
    );
    await writeGroundedSessionMiniWorldModelV21(
      ordered,
      event(3, '続きを評価して', orderedTurn1),
      turn(3, { invariant_constraints: ['全227件の暫定開放は検討可'] }),
    );
    expect(readSessionMiniWorldModelV2(ordered, sessionRef)!.invariant_constraints)
      .toEqual(['全227件開放禁止', '個人130件RLS厳守']);

    // Many concurrent writers: highest turn wins, every persisted state is marked, no lock or temp files remain.
    const burst = join(root, 'burst');
    const results = await Promise.all([5, 2, 4, 3, 6].map((sequence) => writeGroundedSessionMiniWorldModelV21(
      burst,
      event(sequence, `PR #1126 は反映済。turn ${sequence}`, null),
      turn(sequence, { confirmed_edges: ['PR #1126 は反映済', 'PR #9981 で修正完了'] }),
    )));
    const burstFinal = readSessionMiniWorldModelV2(burst, sessionRef)!;
    expect(burstFinal.turn_sequence).toBe(6);
    expect(burstFinal.confirmed_edges).toEqual(['PR #1126 は反映済']);
    expect(results.filter((r) => r.written).length).toBeGreaterThanOrEqual(1);
    for (const r of results) {
      if (!r.written) expect(r.reason).toBe('stale_turn_sequence');
    }
    const files = await readdir(join(burst, sessionRef));
    expect(files).toEqual([SESSION_WORLD_MODEL_FILENAME]);
  });

  it('never persists the unsanitized candidate on grounding failure, event mismatch, or throwing telemetry', async () => {
    const root = await tempDir();
    const journal = join(root, 'journal');
    const event: SessionWorldModelUpdateEventV2 = {
      session_ref: sha256('wm-grounding-errors'),
      turn_id: 'turn-3',
      turn_sequence: 3,
      user_prompt: 'PR #1126は反映済。',
      final_answer: 'エラー内訳は未確認。',
      previous_state: null,
    };
    const bound = (overrides: Partial<SessionMiniWorldModelV2> = {}) => groundingCandidate({
      session_ref: event.session_ref,
      turn_sequence: event.turn_sequence,
      updated_after_turn_id: event.turn_id,
      invariant_constraints: ['PR #1126反映済'],
      confirmed_edges: ['PR #9981で根本修正完了'],
      ...overrides,
    });
    const { filePath } = sessionWorldModelPaths(journal, event.session_ref);

    const throwing = bound();
    Object.defineProperty(throwing, 'confirmed_edges', {
      get() { throw new Error('candidate_getter_boom'); },
    });
    await expect(writeGroundedSessionMiniWorldModelV21(journal, event, throwing))
      .resolves.toEqual({ written: false, reason: 'grounding_failed' });
    expect(existsSync(filePath)).toBe(false);

    await expect(writeGroundedSessionMiniWorldModelV21(journal, event, bound({ turn_sequence: 9 })))
      .resolves.toEqual({ written: false, reason: 'grounding_event_mismatch' });
    await expect(writeGroundedSessionMiniWorldModelV21(journal, event, bound({ session_ref: sha256('other') })))
      .resolves.toEqual({ written: false, reason: 'grounding_event_mismatch' });
    await expect(writeGroundedSessionMiniWorldModelV21(journal, event, { ...bound(), confirmed_edges: 'x' } as never))
      .resolves.toEqual({ written: false, reason: 'invalid_state' });
    expect(existsSync(filePath)).toBe(false);

    const result = await writeGroundedSessionMiniWorldModelV21(journal, event, bound(), {
      onSanitizationTelemetry: () => { throw new Error('telemetry_boom'); },
    });
    expect(result.written).toBe(true);
    expect(await readFile(filePath, 'utf8')).not.toContain('9981');
  });

  it('stays default off: the grounded updater never runs or writes unless compact_4block_with_wm is enabled', async () => {
    expect(resolveReasoningGateMode({}, {})).toBe('off');
    const root = await tempDir();
    const journal = join(root, 'journal');
    const env = { BRAINBASE_JUDGMENT_JOURNAL_DIR: journal, BRAINBASE_JUDGMENT_REASONING_GATE_TELEMETRY: 'off' };
    const sessionId = 'wm-grounded-default-off';
    const started = await runJudgmentHost({
      hook_event_name: 'UserPromptSubmit', prompt: '設計検証', session_id: sessionId, turn_id: 'turn-1', cwd: root,
    }, { env });
    expect(started.hookSpecificOutput.additionalContext).not.toContain('[Session Mini World Model v2');
    const ownerLine = started.hookSpecificOutput.additionalContext
      .split('\n')
      .find((line) => line.startsWith('🧠')) ?? '';
    const extractCandidate = vi.fn(() => null);
    const telemetry = vi.fn();
    await processJudgmentHook({
      hook_event_name: 'Stop',
      session_id: sessionId,
      turn_id: 'turn-1',
      last_assistant_message: [ownerLine, '📚 Brainbase未参照: 必須参照なし・実呼び出し0回 ✓', '本文回答'].join('\n'),
    }, {
      env,
      sessionWorldModelUpdater: createGroundedSessionWorldModelUpdaterV21({
        journalRootDir: journal, extractCandidate, onSanitizationTelemetry: telemetry,
      }),
    });
    expect(extractCandidate).not.toHaveBeenCalled();
    expect(telemetry).not.toHaveBeenCalled();
    expect(existsSync(sessionWorldModelPaths(journal, sha256(sessionId)).filePath)).toBe(false);
  });
});
