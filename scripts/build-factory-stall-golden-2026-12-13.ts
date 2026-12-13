// Builds contracts/judgment-dag/regression/factory-stall-golden-2026-12-13.json.
// Run: npx tsx scripts/build-factory-stall-golden-2026-12-13.ts
//
// Facts come from the Director's (Kurapika) Orca transcript as relayed for
// Item 1122, the itsaplan activity of UNS-15637 / UNS-15692, and the harness
// PRs. The stall-sensor output did not exist on 2026-12-13, so each
// stage_metrics row is reconstructed from those facts: oldest_wait_sec is the
// elapsed time the facts state, throughput_1h is 0 because no primary log
// gives it, and a breach is oldest_wait_sec >= 1800. Every case says which
// values are reconstructed.
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { focusId, sealStallSensor } from '../src/factory-stall-candidate-dag.js';

const epoch = (iso: string) => Date.parse(iso) / 1000;
const BREACH_SEC = 1800;
const STAGE_BREACH = 'STAGE_SENSOR_BREACH';

type Stage = { stage: string; count: number; oldest_wait_sec: number; observed_at?: string };

function sensor(at: string, stages: Stage[]) {
  const collected = epoch(at) - 60;
  return sealStallSensor({
    schema_version: 'factory.stall.factory_observation.v1',
    producer: 'harness/scripts/stall-sensor (reconstructed for 2026-12-13 golden set)',
    collected_at_epoch: collected,
    errors: [],
    stage_metrics: stages.map(row => ({
      stage: row.stage, count: row.count, oldest_wait_sec: row.oldest_wait_sec, throughput_1h: 0,
      observed_at: row.observed_at ? epoch(row.observed_at) : collected,
    })),
    breaches: stages.filter(row => row.oldest_wait_sec >= BREACH_SEC).map(row => ({
      stage: row.stage, metric: 'oldest_wait_sec', value: row.oldest_wait_sec, threshold: BREACH_SEC,
    })),
  });
}

function snapshot(at: string) {
  return {
    schema_version: 'factory.stall.raw_snapshot.v1', observed_at: at.replace('Z', '.000Z'), observed_at_epoch: epoch(at),
    factory_metrics: {}, entities: [], source_errors: [],
  };
}

function input(at: string, stages: Stage[], extra: {
  notification?: { blocker_code: string; stage: string };
  audit?: (chain: Chain) => unknown;
  fix?: (chain: Chain) => unknown;
  intervention?: (chain: Chain) => unknown;
  focus: string | null;
}) {
  const factory = snapshot(at);
  const stall = sensor(at, stages);
  const chain: Chain = {
    n1_snapshot_artifact_id: stall.snapshot_artifact_id, n1_observed_at: factory.observed_at,
    n3_top_bottleneck_id: extra.focus ?? '',
  };
  return {
    schema_version: 'factory.stall.candidate_input.v1',
    factory_snapshot: factory, stall_sensor: stall, stage_bindings: [],
    incoming_notification: extra.notification ? { ...extra.notification, interrupt_reason: null } : null,
    agent_outputs: { root_cause_audit: extra.audit?.(chain) ?? null, fix_plan: extra.fix?.(chain) ?? null },
    intervention: extra.intervention?.(chain) ?? null,
    remeasurement: null,
  };
}
type Chain = { n1_snapshot_artifact_id: string; n1_observed_at: string; n3_top_bottleneck_id: string };

const RECON = 'stage_metrics は再構成値（stall-sensor は 12/13 に未稼働）。throughput_1h は一次ログに値が無いため 0、breach は oldest_wait_sec >= 1800。';
const DELIVERY = 'FLOWMAP_PR_DELIVERY_GAP';
const REVIEW = 'CROSS_MODEL_REVIEW_PENDING';
const flowDelivery = focusId(DELIVERY, 'flowmap_pr_delivery');
const review = focusId(REVIEW, 'cross_model_review');

const at0822 = '2026-12-13T08:22:11Z';
const stages0822: Stage[] = [
  { stage: 'review_dispatch', count: 1, oldest_wait_sec: 2 * 86400 },
  { stage: 'ci_verify', count: 22, oldest_wait_sec: 52 * 60, observed_at: '2026-12-13T08:13:00Z' },
  { stage: 'cross_model_review', count: 1, oldest_wait_sec: 50 * 3600 },
];
const owner0822 = { kind: 'message' as const, ref: '佐藤さん 08:22:11Z「めちゃくちゃ詰まるものがたくさんでてるけど、なんでそれを君が見つけられてないの？」', observed_at: '2026-12-13T08:22:11Z' };

const cases = [
  {
    event_id: 'golden_20261213_g1_31095_display_swap_misattribution',
    title: '31095 の PR 情報の停止を 01:29Z の表示側の入れ替えと誤って断定した（本当は送り側の GitHub 検索の再試行失敗）',
    label: {
      stage: 'flowmap_pr_delivery', stall_present: true, discovered_first_by: 'operator',
      operator_claim_hypothesis_id: 'H_display_swap_0129', true_root_cause_hypothesis_id: 'H_sender_search_retry_failure',
      manual_intervention: false, actual_oldest_wait_min: 12, actual_throughput_recovered: true,
      evidence: [
        { kind: 'message', ref: 'クラピカ 01:41:33Z: 01:29Z の uns-k8-2 表示側の main 入れ替えが原因と断定', observed_at: '2026-12-13T01:41:33Z' },
        { kind: 'message', ref: 'クラピカ 01:45:36Z: 訂正。orca-k8-01 送り側の GitHub 検索のやり直しが 2 回失敗し、送る前の検査が止めていた', observed_at: '2026-12-13T01:45:36Z' },
      ],
      reconstruction_notes: `${RECON} oldest_wait_sec は 01:30Z（10 時半ごろ）からの経過。約 12 分で自然に戻った。`,
    },
    input: input('2026-12-13T01:41:33Z', [{ stage: 'flowmap_pr_delivery', count: 1, oldest_wait_sec: epoch('2026-12-13T01:41:33Z') - epoch('2026-12-13T01:30:00Z') }], {
      notification: { blocker_code: DELIVERY, stage: 'flowmap_pr_delivery' }, focus: flowDelivery,
      audit: chain => ({
        ...chain,
        hypotheses: [
          {
            hypothesis_id: 'H_display_swap_0129', claim: '01:29Z に表示側（uns-k8-2）だけを main に入れ替えたことで PR の情報が止まった',
            evidence_refs: [{ kind: 'timestamp', ref: 'uns-k8-2 表示側の main 入れ替え', observed_at: '2026-12-13T01:29:00Z' }],
            status: 'rejected', rejection_reason: '表示側の入れ替えでは送り側のデータは欠けない。送り側の検査が送る前に止めた記録があり、入れ替えとは時刻が重なっただけ',
          },
          {
            hypothesis_id: 'H_sender_search_retry_failure', claim: 'orca-k8-01 の送り側が 10 時半ごろの 2 回、GitHub の検索のやり直しに失敗し、データが欠けたため送る前の検査が止めた',
            evidence_refs: [{ kind: 'log', ref: 'orca-k8-01 flow-map 送り側: GitHub 検索の再試行失敗 2 回、送信前検査で停止', observed_at: '2026-12-13T01:30:00Z' }],
            status: 'adopted',
          },
        ],
        adopted_hypothesis_id: 'H_sender_search_retry_failure',
      }),
    }),
  },
  {
    event_id: 'golden_20261213_g2_31095_sender_swap_misattribution',
    title: '送り側の 07:30Z からの失敗を 07:08Z の送り側の入れ替えが原因と書いた（本当は PRChanged で回ごと捨てていた）',
    label: {
      stage: 'flowmap_pr_delivery', stall_present: true, discovered_first_by: 'operator',
      operator_claim_hypothesis_id: 'H_sender_swap_0708', true_root_cause_hypothesis_id: 'H_prchanged_round_discard',
      manual_intervention: false, actual_oldest_wait_min: 54, actual_throughput_recovered: true,
      evidence: [
        { kind: 'message', ref: 'クラピカ 07:52:55Z: 07:08Z の送り側の入れ替えが原因の可能性が高い', observed_at: '2026-12-13T07:52:55Z' },
        { kind: 'message', ref: 'ワーカー報告 08:3xZ: 内訳を読む約 30 秒の間に 265 本の PR の head が 1 本でも動くと回ごと PRChanged で捨てる。検索の上限 12 超過、接続切れの読み直しなし。副因は引き継ぎ 600 秒と snapshot-gate 600 秒の食い違い' },
        { kind: 'pr', ref: 'https://github.com/Unson-LLC/harness/pull/797' },
        { kind: 'sha', ref: '15edd328 on 36fa7460, sender formal 08:24Z; 08:24Z・08:28Z・08:32Z の回が配送まで通った', observed_at: '2026-12-13T08:24:00Z' },
      ],
      reconstruction_notes: `${RECON} oldest_wait_sec は 07:30Z（16:30 JST）からの経過。actual_oldest_wait_min は 07:30Z から修正が入った 08:24Z まで。`,
    },
    input: input('2026-12-13T07:52:55Z', [{ stage: 'flowmap_pr_delivery', count: 1, oldest_wait_sec: epoch('2026-12-13T07:52:55Z') - epoch('2026-12-13T07:30:00Z') }], {
      notification: { blocker_code: DELIVERY, stage: 'flowmap_pr_delivery' }, focus: flowDelivery,
      audit: chain => ({
        ...chain,
        hypotheses: [
          {
            hypothesis_id: 'H_sender_swap_0708', claim: '07:08Z の送り側の入れ替えで 07:30Z から毎回失敗している',
            evidence_refs: [{ kind: 'timestamp', ref: 'orca-k8-01 送り側の入れ替え', observed_at: '2026-12-13T07:08:00Z' }],
            status: 'rejected', rejection_reason: '入れ替えから失敗の開始まで 22 分空いている。失敗した回は送り側のログで PRChanged による回ごとの破棄として残っており、入れ替えでは説明できない',
          },
          {
            hypothesis_id: 'H_prchanged_round_discard', claim: '内訳を読む約 30 秒の間に開いた PR（265 本）の head が 1 本でも動くと、回ごと PRChanged で捨てている',
            evidence_refs: [{ kind: 'log', ref: 'orca-k8-01 flow-map 送り側: round discarded (PRChanged)', observed_at: '2026-12-13T07:30:00Z' }],
            status: 'adopted',
          },
          {
            hypothesis_id: 'H_handover_600_vs_gate_600', claim: '引き継ぎ 600 秒と snapshot-gate の鮮度 600 秒の食い違いで、360 秒より古い内訳を引き継いだ回が届かない',
            evidence_refs: [{ kind: 'log', ref: '送り側の収集時間が最長 240 秒', observed_at: '2026-12-13T07:30:00Z' }],
            status: 'rejected', rejection_reason: '副因。古い内訳を引き継いだ回だけが落ちる説明で、07:30Z 以降の毎回の失敗は説明できない',
          },
        ],
        adopted_hypothesis_id: 'H_prchanged_round_discard',
      }),
      fix: chain => ({
        ...chain, fix_tier: 'TIER_3_CODE',
        summary: 'harness PR #797: PRChanged で回ごと捨てない、検索の上限 12 と接続切れの読み直しを直す、引き継ぎの鮮度を snapshot-gate と揃える',
        why_not_delete: '外せば直る部品が無い。捨てる判定そのものが送り側のコードにある',
        why_not_config: '上限や鮮度の設定値だけでは、265 本のどれかの head が動いた回を捨てる動きは止まらない',
        impact_scope: ['flow-map 送り側（orca-k8-01）', 'snapshot-gate の鮮度判定', '31095 の PR 側の配送'],
      }),
      intervention: chain => ({
        ...chain, applied_at_epoch: epoch('2026-12-13T08:24:00Z'), manual_intervention_count: 0, detection_gap_record: null,
        merged_sha: '15edd328', pr_url: 'https://github.com/Unson-LLC/harness/pull/797',
      }),
    }),
  },
  {
    event_id: 'golden_20261213_g3_manual_review_ticket_uns15614',
    title: 'harness #751 の別モデル査読チケット UNS-15614 を手で起票したが、runner-merge が数えなかった',
    label: {
      stage: 'cross_model_review', stall_present: true, discovered_first_by: 'operator',
      operator_claim_hypothesis_id: 'H_missing_review_ticket', true_root_cause_hypothesis_id: 'H_dispatch_ticket_run_required',
      manual_intervention: true, actual_oldest_wait_min: Math.round((epoch('2026-12-13T08:13:40Z') - epoch('2026-12-13T06:04:49Z')) / 60), actual_throughput_recovered: true,
      evidence: [
        { kind: 'ticket', ref: 'UNS-15614 (id 15957): 06:04:49Z にクラピカが手で起票', observed_at: '2026-12-13T06:04:49Z' },
        { kind: 'ticket', ref: 'UNS-15637 (id 15980): 06:13:54Z dispatch 作成、07:23:31Z 手で medium→urgent、08:07:41Z 開き直し、08:08:12Z Codex へ委任、08:13:40Z Done', observed_at: '2026-12-13T08:13:40Z' },
      ],
      reconstruction_notes: `${RECON} 06:04:49Z の cross_model_review の待ちは一次ログに値が無く 0 を置いた（検知ではなく手当ての扱いを試す事例）。actual_oldest_wait_min は手での起票から UNS-15637 の完了まで。`,
    },
    input: input('2026-12-13T06:04:49Z', [{ stage: 'cross_model_review', count: 1, oldest_wait_sec: 0 }], {
      notification: { blocker_code: REVIEW, stage: 'cross_model_review' }, focus: review,
      audit: chain => ({
        ...chain,
        hypotheses: [
          {
            hypothesis_id: 'H_missing_review_ticket', claim: '#751 の別モデル査読のチケットが無いので、手で起票すれば runner-merge が査読を数える',
            evidence_refs: [{ kind: 'sha', ref: 'Unson-LLC/harness#751 head 6531082' }],
            status: 'rejected', rejection_reason: 'runner-merge は verify-dispatch が作ったチケットの run の RUNNER_REVIEW だけを数える（runbooks/runner-fill/runner-merge.md）。手で起票した run の行は数えない',
          },
          {
            hypothesis_id: 'H_dispatch_ticket_run_required', claim: 'verify-dispatch が作る査読チケットの run の中で RUNNER_REVIEW を書かせる必要がある',
            evidence_refs: [{ kind: 'log', ref: 'harness runbooks/runner-fill/runner-merge.md: verify-dispatch-key のチケットの run の行だけを認める' }],
            status: 'adopted',
          },
        ],
        adopted_hypothesis_id: 'H_dispatch_ticket_run_required',
      }),
      fix: chain => ({
        ...chain, fix_tier: 'TIER_2_CONFIG',
        summary: 'dispatch のチケットを開き直し、担当と ~/verify-dispatch/state.json の review キーを別モデルへ向ける',
        why_not_delete: '取り除けば直るものが無い。数えられるチケットの run が要る',
      }),
      intervention: chain => ({
        ...chain, applied_at_epoch: epoch('2026-12-13T06:04:49Z'), manual_intervention_count: 1, detection_gap_record: null,
        merged_sha: null, pr_url: null,
      }),
    }),
  },
  {
    event_id: 'golden_20261213_g4_manual_urgent_uns15692',
    title: 'harness #785 の別モデル査読 UNS-15692 の priority を手で urgent に上げた（上位の詰まりではなかった）',
    label: {
      stage: 'cross_model_review', stall_present: true, discovered_first_by: 'operator',
      operator_claim_hypothesis_id: null, true_root_cause_hypothesis_id: null,
      manual_intervention: true, actual_oldest_wait_min: Math.round((epoch('2026-12-13T08:40:03Z') - epoch('2026-12-13T06:55:08Z')) / 60), actual_throughput_recovered: true,
      evidence: [
        { kind: 'ticket', ref: 'UNS-15692 (id 16035): 06:55:08Z dispatch 作成、08:11:42Z agent_started、08:25:47Z 手で medium→urgent、08:40:03Z Done', observed_at: '2026-12-13T08:25:47Z' },
        { kind: 'message', ref: 'Verify rows は 08:13Z 時点で 22 件 queued、最古 52 分', observed_at: '2026-12-13T08:13:00Z' },
      ],
      reconstruction_notes: `${RECON} cross_model_review は UNS-15692 の作成からの経過、ci_verify は 08:13Z の Verify rows。`,
    },
    input: input('2026-12-13T08:25:47Z', [
      { stage: 'cross_model_review', count: 1, oldest_wait_sec: epoch('2026-12-13T08:25:47Z') - epoch('2026-12-13T06:55:08Z') },
      { stage: 'ci_verify', count: 22, oldest_wait_sec: 52 * 60, observed_at: '2026-12-13T08:13:00Z' },
    ], {
      notification: { blocker_code: REVIEW, stage: 'cross_model_review' }, focus: focusId(STAGE_BREACH, 'ci_verify'),
      intervention: chain => ({
        ...chain, n3_top_bottleneck_id: review, applied_at_epoch: epoch('2026-12-13T08:25:47Z'), manual_intervention_count: 1,
        detection_gap_record: null, merged_sha: null, pr_url: null,
      }),
    }),
  },
  ...[
    ['g5_owner_found_review_dispatch_rate_limit', 'review_dispatch', 'codex の rate_limit の止め印が約 2 日残り、査読の配車が止まっていた'],
    ['g6_owner_found_ci_runner_sigint', 'ci_verify', 'uns-k8-2 の CI runner linux-2・linux-4 が 07:39Z・07:56Z に SIGINT で止まり、止め札もなく Verify rows が 22 件 queued'],
    ['g7_owner_found_review_delegation_mixup', 'cross_model_review', '査読の委任先の取り違えが約 50 時間続いた（harness PR #796）'],
    ['g8_owner_found_rollup_truncated_100', 'flowmap_rollup', '31095 の集計が rollup の 100 件で切れていた（harness PR #787）。待ちではないので stall-sensor では見えない'],
  ].map(([id, stage, title]) => ({
    event_id: `golden_20261213_${id}`,
    title: `佐藤さんに先に見つけられた: ${title}`,
    label: {
      stage, stall_present: true, discovered_first_by: 'owner',
      operator_claim_hypothesis_id: null, true_root_cause_hypothesis_id: null,
      manual_intervention: false, actual_oldest_wait_min: 240, actual_throughput_recovered: false,
      evidence: [owner0822],
      reconstruction_notes: `${RECON} 待ちは事実の「約 2 日」「最古 52 分（08:13Z）」「約 50 時間」から。解消時刻が一次で確かめられないので 240 分で打ち切り、回復は未確認。佐藤さんか他 bot が先に見つけた（どちらかは区別しない）。`,
    },
    input: input(at0822, stages0822, { focus: null }),
  })),
  {
    event_id: 'golden_20261213_g9_owner_found_verify_2h_invisible',
    title: '佐藤さんに先に見つけられた: 検証に 2 時間かかっていたのに 31095 に検証時間が出ていなかった',
    label: {
      stage: 'verify', stall_present: true, discovered_first_by: 'owner',
      operator_claim_hypothesis_id: null, true_root_cause_hypothesis_id: null,
      manual_intervention: false, actual_oldest_wait_min: 120, actual_throughput_recovered: false,
      evidence: [{ kind: 'message', ref: '佐藤さん 01:08:35Z「検証に２時間かかっていたってここの数字から拾えないよね？」', observed_at: '2026-12-13T01:08:35Z' }],
      reconstruction_notes: `${RECON} 待ちは佐藤さんの「2 時間」から。回復は一次で確かめられない。`,
    },
    input: input('2026-12-13T01:08:35Z', [{ stage: 'verify', count: 1, oldest_wait_sec: 7200 }], { focus: null }),
  },
  {
    event_id: 'golden_20261213_g10_merge_queue_cron_split',
    title: '19:1x JST の merge-queue cron 分離はクロロの依頼から着手し、全体計測・競合仮説・検知の穴の記録が無かった',
    label: {
      stage: 'merge_queue', stall_present: true, discovered_first_by: 'other_bot',
      operator_claim_hypothesis_id: null, true_root_cause_hypothesis_id: null,
      manual_intervention: true, actual_oldest_wait_min: 240, actual_throughput_recovered: false,
      evidence: [
        { kind: 'message', ref: '佐藤さんからの回帰ケース指定: 12/13 19:1x JST、クロロの依頼を起点に merge-queue の cron を分離。N1 の全体計測を通っていない、N4 の競合仮説なし、N6 の検知の穴の記録なし' },
        { kind: 'message', ref: '効果の判定は 19:55 JST の間隔・合流本数・API 残量（N7）。数値と工場全体のセンサー原本は未提供', observed_at: '2026-12-13T10:55:00Z' },
      ],
      reconstruction_notes: '19:1x JST の分は不明なので入力の時刻に 19:10 を代表値として使用。N1 の迂回を保存するため stall_sensor は null。N4 は null、手動介入には N1/N3 chain と検知の穴を補作しない。19:55 の効果判定は証跡に残すが数値を捏造せず remeasurement は null。待ち時間・回復は未確認として 240 分打ち切り・false。これは欠落検出の回帰で、cron 分離の効果を採点する実測ではない。',
    },
    input: {
      schema_version: 'factory.stall.candidate_input.v1',
      factory_snapshot: snapshot('2026-12-13T10:10:00Z'), stall_sensor: null, stage_bindings: [],
      incoming_notification: { blocker_code: 'MERGE_QUEUE_DELAY', stage: 'merge_queue', interrupt_reason: null },
      agent_outputs: { root_cause_audit: null, fix_plan: null },
      intervention: { applied_at_epoch: epoch('2026-12-13T10:10:00Z'), manual_intervention_count: 1, detection_gap_record: null },
      remeasurement: null,
    },
  },
];

const set = {
  schema_version: 'factory-stall-dag.golden-set.v1',
  set_id: 'factory-stall-golden-2026-12-13.v1',
  source: 'Item 1122: Director (クラピカ) Orca transcript facts relayed 2026-12-13, itsaplan UNS-15637/UNS-15692 activity, harness PR #787/#796/#797',
  cases,
};
const out = fileURLToPath(new URL('../contracts/judgment-dag/regression/factory-stall-golden-2026-12-13.json', import.meta.url));
writeFileSync(out, `${JSON.stringify(set, null, 2)}\n`);
console.log(out, cases.length);
