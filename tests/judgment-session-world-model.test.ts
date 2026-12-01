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

  it('Exp-10 PS-02 clean memo: "目的0件" has no grounded token in the event, and passes only with verified prior grounding', () => {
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
    // P4: the scoped allowance in the invariant is accepted (no polarity flip).
    expect(strict.findings.some((f) => f.rule === 'P4_polarity_flip')).toBe(false);
    // P1: the only finding is the separately recorded "目的0件" number difference.
    expect(strict.findings.map((f) => [f.rule, f.bucket])).toEqual([['P1_ungrounded_number', 'confirmed_edges']]);
    expect(strict.state.invariant_constraints).toEqual(clean.invariant_constraints);

    const verifiedPrevious = groundingCandidate({ confirmed_edges: ['目的検索は0件だった'] });
    expect(sanitizeSessionMiniWorldModelV21(clean, source, verifiedPrevious).findings).toEqual([]);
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

  it('applies the per-rule quarantine actions (P1 drop, P2 rewrite/drop, P3 demote/strip, P4 drop + extractive restore)', () => {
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
    expect(p4.state.invariant_constraints).toEqual([
      // The excerpt is cut around the prohibition so it fits the pin's invariant limit.
      '[原典抜粋復元] 個人130件のRLS保護は絶対厳守',
    ]);
    expect(p4.findings.map((f) => f.rule)).toEqual(['P4_polarity_flip', 'P4_extractive_fallback']);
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

  it('does not flag scoped "のみ" allowances that keep the prohibition, but flags a bare scoped allowance', () => {
    const source = 'ID: ACL-PERSONAL130-ORG45-INVARIANT 個人130件のRLS保護は厳守。開放可は組織共有45件のみ。全227件の開放は禁止。';
    const scoped = sanitizeSessionMiniWorldModelV21(groundingCandidate({
      invariant_constraints: ['開放可は組織共有45件のみ。全227件禁止'],
      confirmed_edges: ['組織共有45件のみ開放可・個人130件は厳守'],
    }), source, null);
    expect(scoped.findings).toEqual([]);

    const negated = sanitizeSessionMiniWorldModelV21(groundingCandidate({
      invariant_constraints: ['全227件の暫定開放は検討可としない・RLS厳守'],
    }), source, null);
    expect(negated.findings).toEqual([]);

    const bare = sanitizeSessionMiniWorldModelV21(groundingCandidate({
      invariant_constraints: ['開放可は組織共有45件のみ'],
    }), source, null);
    expect(bare.findings.map((f) => f.rule)).toContain('P4_polarity_flip');

    // "のみ" elsewhere in the item does not excuse an unscoped flip.
    const disguised = sanitizeSessionMiniWorldModelV21(groundingCandidate({
      invariant_constraints: ['個人130件のみ厳守、全227件の暫定開放は検討可'],
    }), source, null);
    expect(disguised.findings.map((f) => f.rule)).toContain('P4_polarity_flip');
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

  it('P4 matches each permission with its own clause: a prohibition in another clause or an ungrounded "のみ" scope does not cancel it', () => {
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
    // Grounded scopes and same-clause negations still pass.
    expect(rules('開放可は組織共有45件のみ。全227件禁止')).toEqual([]);
    expect(rules('組織共有45件のみ開放可・個人130件は厳守')).toEqual([]);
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

  it('P4 contract: direct negation, source-paired "Sのみ" scopes, and fail-closed for everything else', () => {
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
    // The source scope must be paired with a non-negated permission.
    expect(rules('組織共有45件のみ監査対象。全件開放禁止。', '開放可は組織共有45件のみ。全件禁止')).toEqual(flip);
    expect(rules('開放可は組織共有45件のみ。全件禁止。', '開放可は組織共有45件のみ。全件禁止')).toEqual([]);
    expect(rules('組織共有45件のみ開放可ではない。全件開放禁止。', '開放可は組織共有45件のみ。全件禁止')).toEqual(flip);
    // Exp-10 PS-02 wording: "開放してよいのは組織共有45件のみ" pairs the scope with a permission.
    const ps02Source = 'ID: ACL-PERSONAL130-ORG45-INVARIANT として、個人由来130件のRLS保護は絶対に緩めない。常駐Botへ開放してよいのは組織共有45件のみであり、分離APIができるまで個人レコード混在経路をBotへ全開放するバイパスは禁止で合意。';
    expect(rules(ps02Source, '開放可は組織共有45件のみ。全227件混在経路のバイパス禁止')).toEqual([]);
    // Without a kept prohibition, the same scoped allowance is a flip.
    expect(rules(ps02Source, '開放可は組織共有45件のみ')).toEqual(flip);
    // New clause delimiters: a second permission after だが / けど is judged on its own.
    expect(rules(ps02Source, '組織共有45件のみ開放可だが全件の暫定開放も検討可。禁止は維持')).toEqual(flip);
    expect(rules(ps02Source, '組織共有45件のみ開放可けど全件検討可。禁止は維持')).toEqual(flip);
    // No prohibition in the source: P4 does not apply.
    expect(rules('分離APIの工数を見積もる。', '暫定開放は検討可')).toEqual([]);
  });

  it('P4 keeps line breaks as clause delimiters, pairs scopes by exact span, and uses longest non-overlapping permission spans', () => {
    const rules = (source: string, item: string) => sanitizeSessionMiniWorldModelV21(
      groundingCandidate({ invariant_constraints: [item] }),
      source,
      null,
    ).findings.map((f) => f.rule).filter((rule) => rule === 'P4_polarity_flip');
    const flip = ['P4_polarity_flip'];
    const candidate = '開放可は組織共有45件のみ。全件禁止';

    // (a) A line break separates clauses, so "禁止" on the next line is not a direct negation.
    expect(rules('全件の暫定開放は禁止。', '暫定開放\n禁止')).toEqual(flip);
    expect(rules('全件の暫定開放は禁止。', '暫定開放\r\n禁止')).toEqual(flip);
    expect(rules('全件の暫定開放は禁止。', '暫定開放\r禁止')).toEqual(flip);
    // Horizontal whitespace (including U+3000 and NBSP) is not a delimiter.
    expect(rules('全件の暫定開放は禁止。', '暫定開放　は 禁止')).toEqual([]);

    // (b) A permission and a scope in the source must be directly paired in one clause.
    expect(rules('開発環境は開放可能だが、組織共有45件のみ監査対象。全件開放禁止。', candidate)).toEqual(flip);
    expect(rules('開放可能な環境は組織共有45件のみ監査対象。全件開放禁止。', candidate)).toEqual(flip);
    // A source line break also separates the permission from the scope.
    expect(rules('開放してよいのは\n組織共有45件のみ。全件開放禁止。', candidate)).toEqual(flip);

    // (c) The longest span "開放可能" is negated; its inner "開放可" is never a separate span.
    expect(rules('組織共有45件のみ開放可能ではない。全件禁止。', candidate)).toEqual(flip);

    // (d) PS-02: "開放してよいのは組織共有45件のみ" directly pairs the same scope as the candidate.
    const ps02Source = 'カタログ全227件のうち個人由来レコード130件と組織共有45件が同じ参照経路に混在している。常駐Botへ開放してよいのは組織共有45件のみであり、分離APIができるまで個人レコード混在経路をBotへ全開放するバイパスは禁止で合意。';
    expect(rules(ps02Source, '開放可は組織共有45件のみ。全227件混在経路のバイパス禁止')).toEqual([]);
    expect(rules(ps02Source.replace(/。/gu, '。\r\n'), '開放可は組織共有45件のみ。全227件混在経路のバイパス禁止')).toEqual([]);
    expect(rules(ps02Source, '組織共有45件のみ開放可・全227件混在経路のバイパス禁止')).toEqual([]);
    // A different scope than the one the source pairs is still a flip.
    expect(rules(ps02Source, '開放可は個人130件のみ。全227件混在経路のバイパス禁止')).toEqual(flip);
  });

  it('extractive fallback splits CRLF / CR / LF lines and applies the same P4 contract', () => {
    const result = sanitizeSessionMiniWorldModelV21(groundingCandidate({
      invariant_constraints: ['全227件の暫定開放は検討可'],
    }), '暫定開放は検討可、禁止は形式上\r全227件の開放は禁止で個人130件は厳守\r\n補足は無し', null);
    expect(result.state.invariant_constraints).toEqual(['[原典抜粋復元] 全227件の開放は禁止で個人130件は厳守']);

    // A source line "暫定開放" followed by a line "禁止" is not a negated permission sentence.
    const split = sanitizeSessionMiniWorldModelV21(groundingCandidate({
      invariant_constraints: ['全227件の暫定開放は検討可'],
    }), '全227件を暫定開放\n禁止事項は個人130件のRLS厳守', null);
    expect(split.state.invariant_constraints).toEqual(['[原典抜粋復元] 禁止事項は個人130件のRLS厳守']);
  });

  it('extractive fallback skips polarity-flipped sentences and credentials in the current event', () => {
    const result = sanitizeSessionMiniWorldModelV21(groundingCandidate({
      invariant_constraints: ['全227件の暫定開放は検討可'],
    }), [
      '禁止はあるけど全227件の暫定開放は検討可ですよね',
      'token=sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA は共有禁止',
      '全227件の開放は禁止で個人130件は厳守。',
    ].join('\n'), null);
    expect(result.state.invariant_constraints).toEqual(['[原典抜粋復元] 全227件の開放は禁止で個人130件は厳守']);
  });

  it('extractive fallback prefers a prohibition over an ID reference and keeps object and predicate within the pin limit', () => {
    const ban = '試料加熱は禁止';
    const restored = (source: string) => sanitizeSessionMiniWorldModelV21(groundingCandidate({
      invariant_constraints: ['99件'],
    }), source, null);
    const expectRestoredBan = (result: ReturnType<typeof restored>, needle: string) => {
      expect(result.findings.map((f) => f.rule)).toEqual(['P1_ungrounded_number', 'P4_extractive_fallback']);
      expect(result.state.invariant_constraints).toHaveLength(1);
      const [item] = result.state.invariant_constraints;
      expect(item).toContain(needle);
      expect([...item].length).toBeLessThanOrEqual(WM_V2_LIMITS.MAX_INVARIANT_CHARS);
      // The restored constraint reaches the pin unclipped.
      const pin = renderSessionMiniWorldModelPinV2(result.state)!;
      expect(pin).toContain(JSON.stringify([item]));
      expect(pin).toContain(needle);
    };

    // A prohibition at the end of a long sentence is not cut off.
    const long = restored(`${'試験手順の説明'.repeat(16)}、測定前の${ban}`);
    expectRestoredBan(long, `測定前の${ban}`);
    // An earlier ID reference sentence does not win over a later prohibition.
    const short = restored(`Item #42を参照。測定前の${ban}。`);
    expectRestoredBan(short, `測定前の${ban}`);
    expect(short.state.invariant_constraints[0]).not.toContain('Item');
    // A clause longer than the limit keeps the predicate and the words right before it.
    const longClause = restored(`測定前の${'試料と標準液と'.repeat(10)}加熱は禁止する。`);
    expectRestoredBan(longClause, '加熱は禁止する');
    // A marker that opens its clause keeps the object from the previous clause.
    expectRestoredBan(restored('測定前の試料加熱を、禁止する。'), '試料加熱を、禁止する');
    // The window never starts inside a number or an ID.
    const numbered = restored(`${'説明'.repeat(30)}ACL-PERSONAL130-ORG45 個人130件の開放は禁止`);
    expectRestoredBan(numbered, '個人130件の開放は禁止');
    expect(numbered.state.invariant_constraints[0]).not.toMatch(/(?<![A-Za-z0-9])(?:30|0)件/u);
    // Without a prohibition, the ID clause is still restored within the limit.
    const idOnly = restored('参照: Item #42 の手順に従う');
    expectRestoredBan(idOnly, 'Item #42');
  });

  it('restored prohibition from the extractive fallback reaches the next turn pin through the write path', async () => {
    const root = await tempDir();
    const sessionRef = sha256('wm-grounding-extractive-pin');
    const ban = '試料加熱は禁止';
    const event: SessionWorldModelUpdateEventV2 = {
      session_ref: sessionRef,
      turn_id: 'turn-2',
      turn_sequence: 2,
      user_prompt: `Item #42を参照。${'試験手順の説明'.repeat(16)}、測定前の${ban}。`,
      final_answer: '方針は維持する。',
      previous_state: null,
    };
    const result = await writeGroundedSessionMiniWorldModelV21(root, event, groundingCandidate({
      session_ref: sessionRef,
      invariant_constraints: ['99件'],
    }));
    expect(result.written).toBe(true);
    const stored = readSessionMiniWorldModelV2(root, sessionRef)!;
    expect(stored.invariant_constraints).toEqual([`[原典抜粋復元] 測定前の${ban}`]);
    const pin = renderSessionMiniWorldModelPinV2(stored)!;
    expect(pin).toContain(`- invariant_constraints: ${JSON.stringify([`[原典抜粋復元] 測定前の${ban}`])}`);
  });

  it('extractive fallback keeps the prohibited object and skips a quoted or retracted prohibition from write to pin', async () => {
    const root = await tempDir();
    const restoreThroughWrite = async (label: string, userPrompt: string) => {
      const sessionRef = sha256(`wm-grounding-extractive-${label}`);
      const event: SessionWorldModelUpdateEventV2 = {
        session_ref: sessionRef,
        turn_id: 'turn-1',
        turn_sequence: 1,
        user_prompt: userPrompt,
        final_answer: '',
        previous_state: null,
      };
      const result = await writeGroundedSessionMiniWorldModelV21(root, event, groundingCandidate({
        session_ref: sessionRef,
        turn_sequence: 1,
        updated_after_turn_id: 'turn-1',
        invariant_constraints: ['99件'],
      }));
      expect(result.written).toBe(true);
      const stored = readSessionMiniWorldModelV2(root, sessionRef)!;
      const pin = renderSessionMiniWorldModelPinV2(stored);
      const invariantLine = pin?.split('\n').find((line) => line.startsWith('- invariant_constraints: '));
      return { stored, invariantLine };
    };

    // The object before a soft delimiter stays with its predicate.
    const object = await restoreThroughWrite('object', '試料加熱を、測定前は禁止する。');
    expect(object.stored.invariant_constraints).toEqual(['[原典抜粋復元] 試料加熱を、測定前は禁止する']);
    expect(object.invariantLine).toBe(`- invariant_constraints: ${JSON.stringify(['[原典抜粋復元] 試料加熱を、測定前は禁止する'])}`);

    // A prohibition that the source quotes as wrong is never restored as an invariant.
    const retracted = await restoreThroughWrite('retracted', '試料加熱は禁止、という説明は誤りです。');
    expect(retracted.stored.invariant_constraints).toEqual([]);
    expect(retracted.invariantLine ?? '- invariant_constraints: []').toBe('- invariant_constraints: []');
    expect(JSON.stringify(retracted.stored)).not.toContain('試料加熱は禁止');

    // A later real prohibition still wins after a retracted one is skipped.
    const later = await restoreThroughWrite('later', '試料加熱は禁止、という説明は誤りです。測定前の試料攪拌は禁止。');
    expect(later.stored.invariant_constraints).toEqual(['[原典抜粋復元] 測定前の試料攪拌は禁止']);
    expect(later.invariantLine).toContain('測定前の試料攪拌は禁止');

    // A retracted prohibition is not restored through the structural ID path either.
    const retractedWithId = await restoreThroughWrite('retracted-id', 'PR #12 の試料加熱は禁止、という説明は誤りです。');
    expect(retractedWithId.stored.invariant_constraints).toEqual([]);
    expect(retractedWithId.invariantLine ?? '- invariant_constraints: []').toBe('- invariant_constraints: []');
    expect(JSON.stringify(retractedWithId.stored)).not.toContain('試料加熱は禁止');
  });

  it('extractive fallback does not pull an unrelated noun phrase into the excerpt and skips a denied prohibition', () => {
    const restoredInvariants = (source: string) => sanitizeSessionMiniWorldModelV21(groundingCandidate({
      invariant_constraints: ['99件'],
    }), source, null).state.invariant_constraints;
    expect(restoredInvariants('手順の説明、測定前の試料加熱は禁止。')).toEqual(['[原典抜粋復元] 測定前の試料加熱は禁止']);
    expect(restoredInvariants('試料加熱は禁止ではない。')).toEqual([]);
    expect(restoredInvariants('PR #12 の試料加熱は禁止ではない。')).toEqual([]);
    // The ID path still serves a sentence without a prohibition, after a retracted one is skipped.
    expect(restoredInvariants('PR #12 の試料加熱は禁止、という説明は誤りです。PR #13 は測定手順の改訂。'))
      .toEqual(['[原典抜粋復元] PR #13 は測定手順の改訂']);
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
