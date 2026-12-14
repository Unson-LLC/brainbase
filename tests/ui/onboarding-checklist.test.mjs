import { describe, expect, it, vi } from 'vitest';
import { renderOnboardingChecklist, ONBOARDING_CHECKLIST_VERSION } from '../../ui/onboarding-checklist.js';
import { createLocalWebShell } from '../../ui/local-web-shell.js';

class FakeElement {
  constructor(tagName) {
    this.tagName = String(tagName).toUpperCase();
    this.children = [];
    this.attributes = {};
    this.listeners = new Map();
    this.className = '';
    this.textContent = '';
    this.hidden = false;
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

  removeAttribute(name) {
    delete this.attributes[name];
  }

  addEventListener(name, callback) {
    this.listeners.set(name, callback);
  }
}

class FakeDocument {
  createElement(tagName) {
    return new FakeElement(tagName);
  }
}

function collectText(node) {
  return `${node?.textContent ?? ''}${(node?.children ?? []).map(collectText).join('')}`;
}

function findAll(node, predicate, result = []) {
  if (!node) return result;
  if (predicate(node)) result.push(node);
  for (const child of node.children ?? []) findAll(child, predicate, result);
  return result;
}

function sampleOnboardingData() {
  return {
    version: 'local-web-host.v1',
    data_dir: '/home/owner/.brainbase/personal-os',
    graph: { status: 'not_initialized', format: null, commands: ['brainbase onboard:init --dir /home/owner/.brainbase/personal-os'] },
    ledger: { status: 'not_found', run_count: 0, latest_run: null },
    mcp: { configured: false, detected_targets: [] },
    skills: { installed: false, detected_targets: [] },
    steps: [
      {
        id: 'init',
        group: 'core',
        title: 'Personal OS の初期化',
        status: 'waiting_for_user',
        actor: 'brainbase',
        summary: '正本ファイルがまだ作成されていません。',
        action: 'ターミナルで初期化コマンドを実行してください。',
        command: 'brainbase onboard:init --dir /home/owner/.brainbase/personal-os',
      },
      {
        id: 'source',
        group: 'core',
        title: '参照元の準備と認可',
        status: 'pending',
        actor: 'user',
        summary: 'Personal OS の初期化後に参照元を接続します。',
        command: 'brainbase onboard:start --target codex --dir /home/owner/.brainbase/personal-os',
      },
      {
        id: 'mcp_config',
        group: 'core',
        title: 'MCP 設定の反映とエージェント再起動',
        status: 'done',
        actor: 'user',
        summary: 'MCP 設定を検出しました（codex）。',
      },
    ],
  };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 10));

describe('onboarding checklist UI', () => {
  it('renders step cards with status badges, actor badges, copyable commands, and bottom verify button without Plan B mutations', async () => {
    const doc = new FakeDocument();
    const container = doc.createElement('div');
    const copied = [];
    const onRecheck = vi.fn();

    renderOnboardingChecklist(doc, container, {
      dataDir: '/home/owner/.brainbase/personal-os',
      onboardingStatus: { phase: 'ready', data: sampleOnboardingData(), error: null },
      onRecheck,
      onCopy: async (text) => { copied.push(text); },
    });

    const root = findAll(container, (node) => node.attributes?.['data-onboarding-checklist'] === ONBOARDING_CHECKLIST_VERSION)[0];
    expect(root).toBeDefined();

    const text = collectText(container);
    expect(text).toContain('Brainbase の初期設定');
    expect(text).toContain('完了 1 / 3');
    expect(text).toContain('あなたの操作待ち 1 件');
    expect(text).toContain('完了 ✓');
    expect(text).toContain('あなたの操作待ち');
    expect(text).toContain('未着手');
    expect(text).toContain('Brainbase');
    expect(text).toContain('あなた');
    expect(text).toContain('接続して確認');

    // Plan B actions must not exist
    expect(text).not.toContain('スキップ');
    expect(text).not.toContain('やり直し');
    expect(text).not.toContain('承認する');

    const copyBtn = findAll(container, (node) => node.attributes?.['data-copy-command']?.includes('onboard:init'))[0];
    expect(copyBtn).toBeDefined();
    copyBtn.listeners.get('click')();
    await flush();
    expect(copied).toEqual(['brainbase onboard:init --dir /home/owner/.brainbase/personal-os']);
    expect(copyBtn.textContent).toBe('コピー済み');

    const verifyBtn = findAll(container, (node) => node.attributes?.['data-action'] === 'recheck')[0];
    expect(verifyBtn).toBeDefined();
    verifyBtn.listeners.get('click')();
    expect(onRecheck).toHaveBeenCalledTimes(1);
  });

  it('shows an explicit error state with recheck button when onboarding status fails to load', () => {
    const doc = new FakeDocument();
    const container = doc.createElement('div');
    const onRecheck = vi.fn();

    renderOnboardingChecklist(doc, container, {
      dataDir: '/home/owner/.brainbase/personal-os',
      onboardingStatus: { phase: 'error', data: null, error: 'HTTP 500' },
      onRecheck,
    });

    const text = collectText(container);
    expect(text).toContain('初期設定の状態を読み取れませんでした');
    expect(text).toContain('HTTP 500');
    expect(text).toContain('未着手とは限りません');
    const verifyBtn = findAll(container, (node) => node.attributes?.['data-action'] === 'recheck')[0];
    verifyBtn.listeners.get('click')();
    expect(onRecheck).toHaveBeenCalledTimes(1);
  });

  it('replaces the uninitialized empty gate in local-web-shell with the onboarding checklist and reloads on verify', async () => {
    const doc = new FakeDocument();
    const root = doc.createElement('div');
    const calls = [];
    const fetcher = async (path) => {
      calls.push(path);
      if (path === '/api/local/status') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            version: 'local-web-host.v1',
            data_dir: '/home/owner/.brainbase/personal-os',
            journal_root: '/home/owner/.brainbase/personal-os/judgment-journal',
            graph: { status: 'not_initialized', format: null, commands: ['brainbase onboard:init --dir /home/owner/.brainbase/personal-os'] },
          }),
        };
      }
      if (path === '/api/onboarding/status') {
        return {
          ok: true,
          status: 200,
          json: async () => sampleOnboardingData(),
        };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    };

    const shell = createLocalWebShell({
      root,
      document: doc,
      fetcher,
      token: 'launch-token-0123456789',
      initialScreen: 'projects',
    });

    await flush();
    expect(calls).toEqual(['/api/local/status', '/api/onboarding/status']);
    expect(collectText(root)).toContain('Brainbase の初期設定');
    expect(collectText(root)).toContain('接続して確認');

    const verifyBtn = findAll(root, (node) => node.attributes?.['data-action'] === 'recheck')[0];
    verifyBtn.listeners.get('click')();
    await flush();
    expect(calls).toEqual(['/api/local/status', '/api/onboarding/status', '/api/local/status', '/api/onboarding/status']);
    shell.destroy();
  });
});
