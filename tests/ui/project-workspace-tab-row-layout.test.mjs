import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// In tabbed project detail mode, `.bb-pkw-tabs` uses `workspaceTabStrip(..., { appearance: 'header' })`,
// which applies `.bb-ws-tabs.bb-ws-tabs--header { height: 100%; min-height: 52px; }`.
// When `@media (max-width: 760px)` wraps `.bb-pkw-tab-row` into two lines, keeping
// `height: 100%` on `.bb-pkw-tabs` resolves to the entire wrapped row height (tabs + tools),
// pushing `.bb-pkw-tab-tools` outside `.bb-pkw-tab-row` onto the panel below.
const projectCss = readFileSync(fileURLToPath(new URL('../../ui/project-workspace.css', import.meta.url)), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '');
const kitCss = readFileSync(fileURLToPath(new URL('../../ui/workspace-kit.css', import.meta.url)), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '');

function blocks(source) {
  const found = [];
  const stack = [];
  let start = 0;
  for (let i = 0; i < source.length; i += 1) {
    if (source[i] === '{') {
      stack.push({ prelude: source.slice(start, i).trim(), open: i, parent: stack.at(-1)?.prelude ?? null });
      start = i + 1;
    } else if (source[i] === '}') {
      const block = stack.pop();
      found.push({ prelude: block.prelude, parent: block.parent, body: source.slice(block.open + 1, i) });
      start = i + 1;
    } else if (source[i] === ';' && stack.length === 0) {
      start = i + 1;
    }
  }
  return found;
}

function classSpecificity(selector) {
  return (selector.match(/\.[a-zA-Z_-][\w-]*/g) ?? []).length;
}

const projectBlocks = blocks(projectCss);
const kitBlocks = blocks(kitCss);
const isMobile760 = (parent) => parent !== null && /^@media\s*\(\s*max-width\s*:\s*760px\s*\)$/.test(parent);

describe('project workspace tabbed-detail mobile tab-row wrapping', () => {
  it('resets .bb-pkw-tabs height to auto under @media (max-width: 760px) with higher specificity than .bb-ws-tabs.bb-ws-tabs--header', () => {
    const headerTabRule = kitBlocks.find(
      (block) => block.parent === null && block.prelude.split(',').map((s) => s.trim()).includes('.bb-ws-tabs.bb-ws-tabs--header'),
    );
    expect(headerTabRule?.body).toMatch(/\bheight\s*:\s*100%\s*;/);

    const mobileRowRules = projectBlocks.filter(
      (block) => isMobile760(block.parent) && block.prelude.includes('.bb-pkw-tab-row') && !block.prelude.includes('.bb-pkw-tabs'),
    );
    expect(mobileRowRules.map((b) => b.body).join('')).toMatch(/\bflex-wrap\s*:\s*wrap\b/);

    const mobileTabsRules = projectBlocks.filter(
      (block) => isMobile760(block.parent) && block.prelude.includes('.bb-pkw--tabbed-detail') && block.prelude.includes('.bb-pkw-tabs'),
    );
    expect(mobileTabsRules.length).toBeGreaterThan(0);

    const mobileTabsBody = mobileTabsRules.map((b) => b.body).join('');
    expect(mobileTabsBody).toMatch(/\bflex-basis\s*:\s*100%\s*(?:;|$)/);
    expect(mobileTabsBody).toMatch(/\bheight\s*:\s*auto\b/);
    expect(mobileTabsBody).not.toMatch(/!important/i);

    const kitSpecificity = classSpecificity('.bb-ws-tabs.bb-ws-tabs--header');
    const maxMobileTabsSpecificity = Math.max(
      ...mobileTabsRules.flatMap((b) => b.prelude.split(',').map((s) => classSpecificity(s.trim()))),
    );
    expect(maxMobileTabsSpecificity).toBeGreaterThan(kitSpecificity);
  });

  it('keeps wrapped mobile tab tools constrained within the row without !important', () => {
    const mobileToolsRules = projectBlocks.filter(
      (block) => isMobile760(block.parent) && block.prelude.includes('.bb-pkw-tab-tools'),
    );
    const body = mobileToolsRules.map((b) => b.body).join('');
    expect(body).toMatch(/\bpadding-block\s*:\s*8px\b/);
    expect(body).toMatch(/\bflex-wrap\s*:\s*wrap\b/);
    expect(body).toMatch(/\bmax-width\s*:\s*100%\s*(?:;|$)/);
    expect(body).not.toMatch(/!important/i);
  });

  it('preserves desktop single-row tab-row layout outside mobile media queries', () => {
    const desktopRowRules = projectBlocks.filter(
      (block) => block.parent === null && block.prelude.includes('.bb-pkw--tabbed-detail') && block.prelude.includes('.bb-pkw-tab-row'),
    );
    const desktopRowBody = desktopRowRules.map((b) => b.body).join('');
    expect(desktopRowBody).toMatch(/\bdisplay\s*:\s*flex\b/);
    expect(desktopRowBody).toMatch(/\bmin-height\s*:\s*52px\b/);
    expect(desktopRowBody).not.toMatch(/\bflex-wrap\s*:\s*wrap\b/);

    const desktopTabsRules = projectBlocks.filter(
      (block) => block.parent === null && block.prelude.includes('.bb-pkw--tabbed-detail') && block.prelude.includes('.bb-pkw-tabs'),
    );
    const desktopTabsBody = desktopTabsRules.map((b) => b.body).join('');
    expect(desktopTabsBody).toMatch(/\bflex\s*:\s*1\b/);
    expect(desktopTabsBody).not.toMatch(/\bheight\s*:/);
  });
});
