import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const tokensUrl = new URL('../../ui/brainbase-tokens.css', import.meta.url);

export const REQUIRED_TOKENS = Object.freeze({
  color: Object.freeze([
    '--bb-color-ink',
    '--bb-color-muted',
    '--bb-color-muted-on-surface',
    '--bb-color-quiet',
    '--bb-color-border',
    '--bb-color-border-strong',
    '--bb-color-control-border',
    '--bb-color-paper',
    '--bb-color-canvas',
    '--bb-color-panel',
    '--bb-color-surface',
    '--bb-color-accent',
    '--bb-color-accent-soft',
    '--bb-color-accent-strong',
    '--bb-color-action',
    '--bb-color-action-hover',
    '--bb-color-action-text',
    '--bb-color-focus',
    '--bb-color-success',
    '--bb-color-success-soft',
    '--bb-color-warning',
    '--bb-color-warning-soft',
    '--bb-color-danger',
    '--bb-color-danger-soft',
    '--bb-color-rail',
    '--bb-color-rail-border',
    '--bb-color-rail-text',
    '--bb-color-rail-muted',
    '--bb-color-rail-hover',
    '--bb-color-rail-active',
    '--bb-color-rail-strong',
    '--bb-color-mint',
    '--bb-color-mint-strong',
    '--bb-color-interaction-hover',
  ]),
  spacing: Object.freeze([
    '--bb-space-1',
    '--bb-space-2',
    '--bb-space-3',
    '--bb-space-4',
    '--bb-space-5',
    '--bb-space-6',
  ]),
  typography: Object.freeze([
    '--bb-font-sans',
    '--bb-font-mono',
    '--bb-font-weight-body',
    '--bb-font-weight-medium',
    '--bb-page-title-font-size',
    '--bb-page-title-line-height',
    '--bb-page-title-font-weight',
  ]),
});

function stripCssComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

export function definedCustomProperties(css) {
  const defined = new Set();
  for (const match of stripCssComments(css).matchAll(/(?:^|[;{\s])(--bb-[a-z0-9-]+)\s*:\s*([^;{}]*);/gm)) {
    if (match[2].trim() !== '') defined.add(match[1]);
  }
  return defined;
}

export function findMissingRequiredTokens(css) {
  const defined = definedCustomProperties(css);
  return Object.fromEntries(
    Object.entries(REQUIRED_TOKENS).map(([group, names]) => [
      group,
      names.filter((name) => !defined.has(name)),
    ]),
  );
}

async function testDefinesAllRequiredTokens() {
  const css = await readFile(tokensUrl, 'utf8');
  assert.deepEqual(findMissingRequiredTokens(css), {
    color: [],
    spacing: [],
    typography: [],
  });
}

async function testDetectsMissingVariablesInNegativeSample() {
  const css = await readFile(tokensUrl, 'utf8');
  const removed = {
    color: '--bb-color-action',
    spacing: '--bb-space-4',
    typography: '--bb-font-sans',
  };
  const sample = Object.values(removed).reduce((current, name) => {
    const declaration = new RegExp(`^\\s*${name}\\s*:[^;]*;\\s*$`, 'm');
    assert.notEqual(current, current.replace(declaration, ''), `${name} must exist before removal`);
    return current.replace(declaration, '');
  }, css);

  assert.deepEqual(findMissingRequiredTokens(sample), {
    color: [removed.color],
    spacing: [removed.spacing],
    typography: [removed.typography],
  });
}

async function testIgnoresCommentedOutAndEmptyDeclarations() {
  const sample = `
    :root {
      /* --bb-color-ink: #202939; */
      /* --bb-space-1: 4px; */
      --bb-color-muted: ;
    }
  `;
  const missing = findMissingRequiredTokens(sample);
  assert.ok(missing.color.includes('--bb-color-ink'));
  assert.ok(missing.color.includes('--bb-color-muted'));
  assert.ok(missing.spacing.includes('--bb-space-1'));
  assert.ok(missing.typography.includes('--bb-font-sans'));
}

const tests = [
  ['ui/brainbase-tokens.css defines all required color, spacing and typography variables', testDefinesAllRequiredTokens],
  ['missing required variable definitions are detected in an intentional negative sample', testDetectsMissingVariablesInNegativeSample],
  ['commented-out and empty variable declarations do not satisfy the guard', testIgnoresCommentedOutAndEmptyDeclarations],
];

if (process.env.VITEST) {
  const { describe, it } = await import('vitest');
  describe('required brainbase design tokens', () => {
    for (const [name, run] of tests) {
      it(name, run);
    }
  });
} else {
  const { test } = await import('node:test');
  for (const [name, run] of tests) {
    test(name, run);
  }
}
