/*
 * Read-only onboarding checklist view for the local single-owner Web host.
 *
 * Projects GET /api/onboarding/status into a guided step list showing:
 * - status badge (完了 ✓ / あなたの操作待ち / 未着手)
 * - actor badge (Brainbase / あなた)
 * - next action guidance and copyable CLI command
 * - bottom "接続して確認" card for reloading and diagnosing local state
 *
 * Scope (Plan A): read-only projection and next-step guidance only.
 * Skip, restart, and approval mutations are intentionally excluded.
 */

export const ONBOARDING_CHECKLIST_VERSION = 'brainbase.onboarding-checklist.v1';

const STATUS_META = Object.freeze({
  done: Object.freeze({ label: '完了 ✓', className: 'is-done' }),
  waiting_for_user: Object.freeze({ label: 'あなたの操作待ち', className: 'is-waiting' }),
  pending: Object.freeze({ label: '未着手', className: 'is-pending' }),
});

const ACTOR_META = Object.freeze({
  brainbase: Object.freeze({ label: 'Brainbase', className: 'is-brainbase' }),
  user: Object.freeze({ label: 'あなた', className: 'is-user' }),
});

const GRAPH_DIAGNOSIS = Object.freeze({
  ready: 'Graph v2 準備完了',
  migration_required: 'Graph v1（移行が必要）',
  not_initialized: '未初期化',
  unreadable: '読み取りエラー',
});

function makeElement(doc, tag, { className, text, attrs = {} } = {}) {
  const element = doc.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined && text !== null) element.textContent = String(text);
  for (const [name, value] of Object.entries(attrs)) {
    if (value === undefined || value === null || value === false) continue;
    element.setAttribute(name, value === true ? '' : String(value));
  }
  return element;
}

function defaultCopy(text) {
  if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    return navigator.clipboard.writeText(text);
  }
  return Promise.reject(new Error('clipboard_unavailable'));
}

function renderStepCard(doc, step, index, copyCommand) {
  const statusInfo = STATUS_META[step.status] ?? STATUS_META.pending;
  const actorInfo = ACTOR_META[step.actor] ?? ACTOR_META.user;

  const item = makeElement(doc, 'li', {
    className: `bb-onb-step ${statusInfo.className}`,
    attrs: {
      'data-step-id': step.id,
      'data-step-status': step.status,
      'data-step-actor': step.actor,
    },
  });

  const head = makeElement(doc, 'div', { className: 'bb-onb-step-head' });
  const titleWrap = makeElement(doc, 'div', { className: 'bb-onb-step-title-wrap' });
  titleWrap.append(
    makeElement(doc, 'span', { className: 'bb-onb-step-index', text: String(index + 1) }),
    makeElement(doc, 'h3', { className: 'bb-onb-step-title', text: step.title }),
  );

  const badges = makeElement(doc, 'div', { className: 'bb-onb-badges' });
  badges.append(
    makeElement(doc, 'span', {
      className: `bb-onb-badge bb-onb-actor ${actorInfo.className}`,
      text: actorInfo.label,
    }),
    makeElement(doc, 'span', {
      className: `bb-onb-badge bb-onb-status ${statusInfo.className}`,
      text: statusInfo.label,
    }),
  );

  head.append(titleWrap, badges);
  item.append(head);

  if (step.summary) {
    item.append(makeElement(doc, 'p', { className: 'bb-onb-step-summary', text: step.summary }));
  }

  if (step.action || step.command) {
    const nextBox = makeElement(doc, 'div', { className: 'bb-onb-step-next' });
    if (step.action) {
      nextBox.append(makeElement(doc, 'p', { className: 'bb-onb-step-action', text: step.action }));
    }
    if (step.command) {
      const cmdRow = makeElement(doc, 'div', { className: 'bb-onb-command-row' });
      const code = makeElement(doc, 'code', { className: 'bb-onb-command-code', text: step.command });
      const copyBtn = makeElement(doc, 'button', {
        className: 'bb-onb-copy-button',
        text: 'コピー',
        attrs: { type: 'button', 'data-copy-command': step.command },
      });
      copyBtn.addEventListener('click', () => {
        Promise.resolve(copyCommand(step.command)).then(
          () => { copyBtn.textContent = 'コピー済み'; },
          () => { copyBtn.textContent = 'コピー失敗'; },
        );
      });
      cmdRow.append(code, copyBtn);
      nextBox.append(cmdRow);
    }
    item.append(nextBox);
  }

  return item;
}

function renderDiagnosisSummary(doc, data) {
  const list = makeElement(doc, 'dl', { className: 'bb-onb-diagnosis-list' });
  const addRow = (label, value, tone = '') => {
    const row = makeElement(doc, 'div', { className: `bb-onb-diagnosis-row${tone ? ` ${tone}` : ''}` });
    row.append(
      makeElement(doc, 'dt', { className: 'bb-onb-diagnosis-label', text: label }),
      makeElement(doc, 'dd', { className: 'bb-onb-diagnosis-value', text: value }),
    );
    list.append(row);
  };

  const graphStatus = data.graph?.status ?? 'unreadable';
  addRow('Graph', GRAPH_DIAGNOSIS[graphStatus] ?? '不明', graphStatus === 'ready' ? 'is-ok' : 'is-warn');

  const mcpTargets = Array.isArray(data.mcp?.detected_targets) ? data.mcp.detected_targets : [];
  addRow(
    'MCP 設定',
    data.mcp?.configured ? `検出済み（${mcpTargets.join(', ')}）` : '未検出',
    data.mcp?.configured ? 'is-ok' : 'is-warn',
  );

  const skillTargets = Array.isArray(data.skills?.detected_targets) ? data.skills.detected_targets : [];
  addRow(
    '公開スキル',
    data.skills?.installed ? `配置済み（${skillTargets.join(', ')}）` : '未配置',
    data.skills?.installed ? 'is-ok' : '',
  );

  const ledgerStatus = data.ledger?.status ?? 'not_found';
  const ledgerText = ledgerStatus === 'ready'
    ? (data.ledger.latest_run ? `進行中（${data.ledger.latest_run.state}）` : '履歴なし')
    : ledgerStatus === 'unreadable'
      ? `読み取り不可（${data.ledger.error ?? '形式不正'}）`
      : '未開始';
  addRow('オンボーディング', ledgerText, ledgerStatus === 'unreadable' ? 'is-danger' : '');

  return list;
}

/**
 * Renders the read-only onboarding checklist into `container`.
 *
 * `onboardingStatus` shape: `{ phase: 'loading' | 'ready' | 'error', data, error }`.
 */
export function renderOnboardingChecklist(doc, container, {
  dataDir = '',
  onboardingStatus = { phase: 'loading', data: null, error: null },
  onRecheck,
  onCopy,
} = {}) {
  container.replaceChildren();
  const root = makeElement(doc, 'section', {
    className: 'bb-onb',
    attrs: {
      'data-onboarding-checklist': ONBOARDING_CHECKLIST_VERSION,
      'aria-label': 'Brainbase 初期設定チェックリスト',
    },
  });

  const header = makeElement(doc, 'header', { className: 'bb-onb-header' });
  header.append(
    makeElement(doc, 'h2', { className: 'bb-onb-title', text: 'Brainbase の初期設定' }),
    makeElement(doc, 'p', {
      className: 'bb-onb-lead',
      text: '現在の状態を読み取って、完了済みの手順と次に必要な操作を表示しています。',
    }),
  );
  if (dataDir) {
    header.append(makeElement(doc, 'p', { className: 'bb-onb-datadir', text: `データ保存先: ${dataDir}` }));
  }
  root.append(header);

  if (onboardingStatus.phase === 'loading') {
    root.append(makeElement(doc, 'p', { className: 'bb-onb-state', text: '初期設定の状態を確認しています…' }));
    container.append(root);
    return root;
  }

  if (onboardingStatus.phase === 'error' || !onboardingStatus.data) {
    const errBox = makeElement(doc, 'div', { className: 'bb-onb-error', attrs: { role: 'alert' } });
    errBox.append(
      makeElement(doc, 'p', {
        text: `初期設定の状態を読み取れませんでした（理由: ${onboardingStatus.error ?? '不明'}）。未着手とは限りません。`,
      }),
    );
    if (typeof onRecheck === 'function') {
      const retry = makeElement(doc, 'button', {
        className: 'bb-onb-primary-button',
        text: '接続して確認',
        attrs: { type: 'button', 'data-action': 'recheck' },
      });
      retry.addEventListener('click', () => void onRecheck());
      errBox.append(retry);
    }
    root.append(errBox);
    container.append(root);
    return root;
  }

  const data = onboardingStatus.data;
  const steps = Array.isArray(data.steps) ? data.steps : [];
  const doneCount = steps.filter((step) => step.status === 'done').length;
  const waitingCount = steps.filter((step) => step.status === 'waiting_for_user').length;

  const progress = makeElement(doc, 'div', { className: 'bb-onb-progress' });
  progress.append(
    makeElement(doc, 'span', { className: 'bb-onb-progress-count', text: `完了 ${doneCount} / ${steps.length}` }),
    makeElement(doc, 'span', {
      className: 'bb-onb-progress-waiting',
      text: waitingCount > 0 ? `あなたの操作待ち ${waitingCount} 件` : '操作待ちなし',
    }),
  );
  root.append(progress);

  const copyCommand = typeof onCopy === 'function' ? onCopy : defaultCopy;
  const list = makeElement(doc, 'ol', { className: 'bb-onb-list' });
  steps.forEach((step, index) => {
    list.append(renderStepCard(doc, step, index, copyCommand));
  });
  root.append(list);

  const footer = makeElement(doc, 'section', {
    className: 'bb-onb-verify-card',
    attrs: { 'aria-label': '接続診断と再確認' },
  });
  footer.append(
    makeElement(doc, 'h3', { className: 'bb-onb-verify-title', text: '接続診断' }),
    renderDiagnosisSummary(doc, data),
  );
  if (typeof onRecheck === 'function') {
    const verifyBtn = makeElement(doc, 'button', {
      className: 'bb-onb-primary-button',
      text: '接続して確認',
      attrs: { type: 'button', 'data-action': 'recheck' },
    });
    verifyBtn.addEventListener('click', () => void onRecheck());
    footer.append(verifyBtn);
  }
  root.append(footer);

  container.append(root);
  return root;
}
