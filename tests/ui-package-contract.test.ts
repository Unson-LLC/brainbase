import { readdir, readFile } from 'node:fs/promises';

import { describe, expect, it } from 'vitest';

const manifestUrl = new URL('../package.json', import.meta.url);

describe('OSS共通UIの公開契約', () => {
  it('共通UIの部品を公開パッケージへ収録する', async () => {
    const manifest = JSON.parse(await readFile(manifestUrl, 'utf8'));

    expect(manifest.files).toContain('ui');
    expect(manifest.exports).toMatchObject({
      './foundation-http': {
        types: './dist/foundation-http.d.ts',
        import: './dist/foundation-http.js',
      },
      './graph-web-http': {
        types: './dist/graph-web-http.d.ts',
        import: './dist/graph-web-http.js',
      },
      './graph-web': {
        types: './dist/graph-web.d.ts',
        import: './dist/graph-web.js',
      },
      './graph-corrections': {
        types: './dist/graph-corrections.d.ts',
        import: './dist/graph-corrections.js',
      },
      './ui/outcome-knowledge': './ui/outcome-knowledge.js',
      './ui/outcome-knowledge.css': './ui/outcome-knowledge.css',
      './ui/judgment-view': './ui/judgment-view.js',
      './ui/judgment-view.css': './ui/judgment-view.css',
      './ui/objective-editor': './ui/objective-editor.js',
      './ui/objective-editor.css': './ui/objective-editor.css',
      './ui/value-proof-review': './ui/value-proof-review.js',
      './ui/value-proof-review.css': './ui/value-proof-review.css',
      './ui/objective-editor-http-port': './ui/objective-editor-http-port.js',
      './ui/world-model-view': './ui/world-model-view.js',
      './ui/world-model-view.css': './ui/world-model-view.css',
      './ui/area-nav': './ui/area-nav.js',
      './ui/area-nav.css': './ui/area-nav.css',
      './ui/inbox': './ui/inbox.js',
      './ui/inbox.css': './ui/inbox.css',
      './ui/local-web-shell': './ui/local-web-shell.js',
      './ui/local-web-shell.css': './ui/local-web-shell.css',
      './ui/meeting-minutes': './ui/meeting-minutes.js',
      './ui/meeting-minutes.css': './ui/meeting-minutes.css',
      './ui/workspace-kit': './ui/workspace-kit.js',
      './ui/workspace-kit.css': './ui/workspace-kit.css',
      './ui/graph-view-shared': './ui/graph-view-shared.js',
      './ui/graph-view-shared.css': './ui/graph-view-shared.css',
      './ui/project-icon': './ui/project-icon.js',
      './ui/graph-own-share': './ui/graph-own-share.js',
      './ui/graph-projects-view': './ui/graph-projects-view.js',
      './ui/graph-projects-view.css': './ui/graph-projects-view.css',
      './ui/project-workspace': './ui/project-workspace.js',
      './ui/project-workspace.css': './ui/project-workspace.css',
      './ui/project-graph': './ui/project-graph.js',
      './ui/project-graph-vendor.js': './ui/project-graph-vendor.js',
      './ui/graph-registry-view': './ui/graph-registry-view.js',
      './ui/graph-registry-view.css': './ui/graph-registry-view.css',
      './ui/graph-ontology-view': './ui/graph-ontology-view.js',
      './ui/graph-ontology-view.css': './ui/graph-ontology-view.css',
      './ui/brainbase-tokens.css': './ui/brainbase-tokens.css',
    });
  });

  it('Mana委任の画面は組織版の画面なので、部品もアイコンも出口も収録しない', async () => {
    // The Mana delegation screen is tied to Unson's execution runtime (Mana), so
    // the organization edition owns it; it left the common UI after 0.8.0.
    const manifest = JSON.parse(await readFile(manifestUrl, 'utf8'));
    expect(Object.keys(manifest.exports).filter((key) => /outcome-mana|\/ui\/icons/u.test(key))).toEqual([]);
    const shipped = await readdir(new URL('../ui/', import.meta.url));
    expect(shipped.filter((name) => /^outcome-mana\.|^icons$/u.test(name))).toEqual([]);
  });

  it('共通UIへ顧客固有識別子を持ち込まない', async () => {
    const sources = await Promise.all([
      'outcome-knowledge.js',
      'outcome-knowledge.css',
      'judgment-view.js',
      'judgment-view.css',
      'objective-editor.js',
      'objective-editor.css',
      'value-proof-review.js',
      'value-proof-review.css',
      'objective-editor-http-port.js',
      'world-model-view.js',
      'world-model-view.css',
      'area-nav.js',
      'area-nav.css',
      'local-web-shell.js',
      'local-web-shell.css',
      'meeting-minutes.js',
      'meeting-minutes.css',
      'workspace-kit.js',
      'workspace-kit.css',
      'brainbase-tokens.css',
      'graph-view-shared.js',
      'graph-view-shared.css',
      'project-icon.js',
      'graph-own-share.js',
      'graph-projects-view.js',
      'graph-projects-view.css',
      'project-workspace.js',
      'project-workspace.css',
      'project-graph.js',
      'graph-registry-view.js',
      'graph-registry-view.css',
      'graph-ontology-view.js',
      'graph-ontology-view.css',
    ].map((file) => readFile(new URL(`../ui/${file}`, import.meta.url), 'utf8')));

    for (const source of sources) {
      expect(source).not.toMatch(/unson\.jp|\borg_(?!(?:id|alias|unit_of)\b)/i);
    }
  });

  it('新しい部品とホストの外枠は共通トークンと受信箱カード内の寸法定義を使う', async () => {
    const tokens = await readFile(new URL('../ui/brainbase-tokens.css', import.meta.url), 'utf8');
    // Standard navy/mint surfaces and Noto Sans JP; semantic status colors stay stable.
    for (const [name, value] of Object.entries({
      '--bb-color-ink': '#202939', '--bb-color-muted': '#6b7280', '--bb-color-border': '#dce4e7', '--bb-color-panel': '#ffffff',
      '--bb-color-paper': '#ffffff', '--bb-color-canvas': '#f6f8fa', '--bb-color-surface': '#f1f5f4',
      '--bb-color-accent': '#24324b', '--bb-color-accent-soft': '#eaf6f3', '--bb-color-action': '#24324b',
      '--bb-color-success': '#18794e', '--bb-color-success-soft': '#e4f5eb', '--bb-color-warning': '#8a631d',
      '--bb-color-warning-soft': '#fff0c7', '--bb-color-danger': '#d92335', '--bb-color-danger-soft': '#fde9eb',
      '--bb-color-rail': '#ffffff', '--bb-color-rail-active': '#eaf6f3',
      '--bb-font-sans': '"Noto Sans JP", "Hiragino Sans", system-ui, sans-serif',
      '--bb-radius-sm': '7px', '--bb-radius-md': '14px', '--bb-radius-lg': '16px', '--bb-space-1': '4px', '--bb-space-2': '8px', '--bb-space-3': '12px',
      '--bb-space-4': '16px', '--bb-space-5': '24px', '--bb-space-6': '32px',
    })) {
      expect(tokens).toContain(`${name}: ${value};`);
    }
    for (const file of ['world-model-view.css', 'area-nav.css', 'inbox.css', 'local-web-shell.css', 'meeting-minutes.css', 'workspace-kit.css', 'graph-view-shared.css', 'graph-projects-view.css', 'project-workspace.css', 'graph-registry-view.css', 'graph-ontology-view.css']) {
      const css = await readFile(new URL(`../ui/${file}`, import.meta.url), 'utf8');
      // Colors and font families come only from the shared tokens.
      expect(css, file).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i);
      expect(css, file).not.toMatch(/font-family:(?!\s*var\(--bb-font-)/);
    }
    const defined = new Set([...tokens.matchAll(/(--bb-[a-z0-9-]+):/g)].map((match) => match[1]));
    for (const file of ['inbox.css', 'graph-view-shared.css', 'graph-projects-view.css', 'meeting-minutes.css', 'project-workspace.css', 'graph-registry-view.css', 'graph-ontology-view.css']) {
      const css = await readFile(new URL(`../ui/${file}`, import.meta.url), 'utf8');
      const used = [...css.matchAll(/var\((--[a-z0-9-]+)\)/g)].map((match) => match[1]);
      const cardDeclarations = file === 'inbox.css'
        ? css.match(/^\.bb-inbox\.is-cards\s*\{([^{}]*)\}/m)?.[1] ?? ''
        : '';
      const cardDimensions = new Set(
        [...cardDeclarations.matchAll(/^\s*(--inbox-card-[a-z0-9-]+):\s*-?\d+(?:\.\d+)?px;/gm)]
          .map((match) => match[1]),
      );
      expect(used.filter((name) => !defined.has(name) && !cardDimensions.has(name)), file).toEqual([]);
    }
  });

  it('外枠のフォーム部品の文字の指定は、部品や共通の部品のボタンの指定より弱い', async () => {
    const css = await readFile(new URL('../ui/local-web-shell.css', import.meta.url), 'utf8');
    expect(css).not.toMatch(/^\.bb-shell button,/mu);
    expect(css).toMatch(/:where\(\.bb-shell\) :where\(button, select, input, textarea\)\s*\{\s*font: inherit;/u);
  });

  it('「目的と現状」の見出しの枠は目的の編集の一つだけで、World Modelは区画の見出しにする', async () => {
    const css = await readFile(new URL('../ui/world-model-view.css', import.meta.url), 'utf8');
    // No second page-head box: the World Model draws no gradient box of its own.
    expect(css).not.toMatch(/linear-gradient|--bb-radius-lg/u);
    const source = await readFile(new URL('../ui/world-model-view.js', import.meta.url), 'utf8');
    expect(source).toMatch(/workspaceSectionTitle\(doc, \{\s*title: '現状と見通し'/u);
    expect(source).not.toMatch(/workspacePageHeader/u);
  });

  it('画面の型を使う部品は、共通の見た目の定義にある名前だけを読む', async () => {
    const tokens = await readFile(new URL('../ui/brainbase-tokens.css', import.meta.url), 'utf8');
    const defined = new Set([...tokens.matchAll(/(--bb-[a-z0-9-]+):/g)].map((match) => match[1]));
    for (const file of ['value-proof-review.css', 'objective-editor.css', 'world-model-view.css']) {
      const css = await readFile(new URL(`../ui/${file}`, import.meta.url), 'utf8');
      const used = [...css.matchAll(/var\((--bb-[a-z0-9-]+)/g)].map((match) => match[1]);
      expect(used.filter((name) => !defined.has(name)), file).toEqual([]);
    }
  });

  it('既存の部品も、色と文字の変数を共通の見た目の定義から決め、定義が無いホストでは今の見た目を保つ', async () => {
    const tokens = await readFile(new URL('../ui/brainbase-tokens.css', import.meta.url), 'utf8');
    expect(tokens).toMatch(/--bb-color-border-strong: #[0-9a-f]{6};/);
    expect(tokens).toMatch(/--bb-color-accent-strong: #[0-9a-f]{6};/);
    const parts: Record<string, string> = {
      'value-proof-review.css': 'vpr',
      'judgment-view.css': 'judgment',
      'objective-editor.css': 'objective',
      'outcome-knowledge.css': 'knowledge',
    };
    for (const [file, prefix] of Object.entries(parts)) {
      const css = await readFile(new URL(`../ui/${file}`, import.meta.url), 'utf8');
      const definitions = [...css.matchAll(new RegExp(`--${prefix}-([a-z0-9-]+):\\s*([^;]+);`, 'g'))];
      expect(definitions.length, file).toBeGreaterThan(8);
      for (const [, name, value] of definitions) {
        if (name === 'shadow') continue;
        // Shared token first, then the part's previous value so hosts without the tokens keep their look.
        expect(value.trim(), `${file} --${prefix}-${name}`).toMatch(/^var\(--bb-color-[a-z-]+, .*(#[0-9a-f]{3,8}|\))\)$/);
      }
      expect(css, file).not.toMatch(/font-family:(?!\s*var\(--bb-font-)/);
      expect(css, file).not.toMatch(/var\(--bb-font-[a-z]+,\s*var\(--bb-font-/);
    }
  });
});
