/*
 * Pure text helpers for the judgment history screen: dates, status labels,
 * missing-field labels and source chip text.  They return strings only and
 * never touch the DOM, so they can be checked on their own.
 */

import {
  NORMAL_ENTRYPOINT_LABELS,
  isRecord,
  normalEntrypoint,
  outcomeConfirmed,
  text,
} from './normalize.js';

export const MISSING_FIELD_LABELS = Object.freeze({
  entrypoint: '記録元',
  project_code: 'プロジェクト',
  'judgment.status': '判断の状態',
  'judgment.contract_unresolved': '判断契約の確定',
  'judgment.summary': '判断の内容',
  'judgment.reason': '判断の理由',
  'judgment.selected_references': '使った参照',
  'judgment.alternatives': '比べた案',
  'execution.status': '実行したか',
  'execution.result_summary': '実行の結果',
  'execution.outcome_status': '結果を確かめたか',
});

export function formatDate(value) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '日時未記録';
  try {
    return new Intl.DateTimeFormat('ja-JP', {
      timeZone: 'Asia/Tokyo', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
    }).format(date);
  } catch {
    return `${date.getMonth() + 1}/${date.getDate()} ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
  }
}

// Only a state that asks the person for something is shown in the list.
// "resolved" and an unrecorded state are kept in the record details.
export function judgmentStatusLabel(status) {
  const key = text(status);
  if (key === 'needs_clarification' || key === 'needs_classification' || key === 'needs_policy_resolution') return 'あなたの確認待ち';
  return '';
}

export function judgmentStatusDetail(status) {
  const labels = {
    resolved: '進め方が決まった',
    needs_clarification: 'あなたの確認待ち',
    needs_classification: 'あなたの確認待ち',
    needs_policy_resolution: 'あなたの確認待ち',
  };
  return labels[text(status)] ?? null;
}

// A normal record whose judgment contract never resolved lists
// judgment.contract_unresolved in missing_fields. Its summary and reason are
// withheld on purpose, so the empty text names that cause instead of saying
// nothing was recorded. Records that carry a summary or reason are unchanged.
export const JUDGMENT_CONTRACT_UNRESOLVED = 'judgment.contract_unresolved';

export function judgmentContractUnresolved(missingFields) {
  return Array.isArray(missingFields) && missingFields.includes(JUDGMENT_CONTRACT_UNRESOLVED);
}

export function missingJudgmentSummaryText(missingFields) {
  return judgmentContractUnresolved(missingFields)
    ? '判断契約が確定しなかったため内容を表示できません'
    : '判断の内容は記録されていません';
}

export function missingJudgmentReasonText(missingFields) {
  return judgmentContractUnresolved(missingFields)
    ? '判断契約が確定しなかったため理由を表示できません。'
    : '理由は記録されていません。';
}

export function normalExecutionLabel(execution) {
  const status = text(execution?.status).toLowerCase();
  // `completed` also covers answer-only turns (final.completion_status === 'complete'),
  // so it must not claim that an external action was carried out.
  const labels = { pending: 'まだ実行していません', completed: '完了しました', failed: '実行に失敗しました', held: '保留しています', cancelled: '取り消しました' };
  return labels[status] ?? '実行したかは記録されていません';
}

export function normalOutcomeLabel(record) {
  return outcomeConfirmed(record)
    ? '結果を確かめました'
    : 'まだ確かめていません。下の「この判断は良かったか」で記録できます。';
}

export function missingFieldLabels(missingFields) {
  if (!Array.isArray(missingFields)) return [];
  return [...new Set(missingFields.map((field) => MISSING_FIELD_LABELS[field] ?? field))];
}

export function normalFeedbackContentSummary(content) {
  if (!isRecord(content)) return '内容は記録されていません';
  return text(content.summary ?? content.result_summary ?? content.message ?? content.reason) || '内容は記録されていません';
}

export function normalStorageLabel(storage) {
  if (storage === 'local') return 'この端末';
  if (storage === 'server') return '組織のサーバー';
  return '接続先不明';
}

export function normalReasonLabel(reason) {
  const labels = {
    journal_scan_capped: '読み込み上限まで',
    source_not_connected: '未接続',
    unconnected: '未接続',
    mana_not_connected: '未接続',
    company_os_native_source_not_connected: '実行履歴は未接続',
    journal_unavailable: '判断の記録が見つかりません',
    journal_unreadable: '判断の記録を読み取れません',
    some_journal_records_unreadable: '一部の記録を読み取れません',
    project_scope_unverified: 'プロジェクトの範囲を確かめられていません',
    project_scope_forbidden: 'このプロジェクトを見る権限がありません',
    journal_not_directory: '記録の保存場所が正しくありません',
    journal_symlink_rejected: '記録の保存場所が正しくありません',
    permission_denied: '見る権限がありません',
    judgment_history_partial: '一部だけ取得',
    judgment_history_unavailable: '取得できません',
    judgment_journal_unavailable: '判断の記録に接続できません',
  };
  if (!reason) return '';
  return labels[reason] ?? '理由を確かめられません';
}

export function normalSourceStatusLabel(status) {
  const labels = {
    available: '取得済み',
    partial: '一部',
    unavailable: '未接続',
  };
  return labels[status] ?? '未確認';
}

export function sourceChipText(source) {
  const name = NORMAL_ENTRYPOINT_LABELS[normalEntrypoint(source.entrypoint)] ?? NORMAL_ENTRYPOINT_LABELS.unknown;
  if (source?.status === 'pending' || source?.status === 'loading') return `${name}：確認中…`;
  if (Number.isInteger(source?.retrieved)) return `${name}：${source.retrieved}件まで届きました`;
  const statusLabel = normalSourceStatusLabel(source.status);
  const reasonLabel = source.reason ? normalReasonLabel(source.reason) : '';
  const reason = reasonLabel && reasonLabel !== statusLabel ? `（${reasonLabel}）` : '';
  return `${name}：${statusLabel}${reason}`;
}

export function formatCheckedAt(value) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '';
  try {
    return new Intl.DateTimeFormat('ja-JP', {
      timeZone: 'Asia/Tokyo', hour: '2-digit', minute: '2-digit', hour12: false,
    }).format(date);
  } catch {
    return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
  }
}
