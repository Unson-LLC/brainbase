import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { parseCss } from '../../scripts/css-ratchet/css.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const cli = join(root, 'scripts/css-ratchet/check.mjs');
const postcss = createRequire(cli)('postcss');
const workspaceCss = 'ui/workspace-kit.css';
const tokens = 'ui/brainbase-tokens.css';
const sample = (name) => readFileSync(join(root, 'tests/fixtures/css-ratchet', name), 'utf8');
const git = (repo, ...args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trimEnd();
const approval = 'until=2099-01-01 approval=UNS-123';
const reason = 'reason="Preserve legibility in the OS forced-color mode"';

function run(repo, base, head, scope = 'oss') {
  const result = spawnSync(process.execPath, [cli, '--repo', repo, '--scope', scope, '--base', base, '--head', head], {
    encoding: 'utf8',
    timeout: 15_000,
  });
  assert.ifError(result.error);
  return { status: result.status, output: result.stdout + result.stderr };
}

function fixture(t) {
  const repo = mkdtempSync(join(tmpdir(), 'bb-css-ratchet-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  git(repo, 'init', '-q', '-b', 'fixture');
  git(repo, 'config', 'user.email', 'fixture@example.com');
  git(repo, 'config', 'user.name', 'CSS fixture');
  git(repo, 'config', 'commit.gpgsign', 'false');
  function write(path, text) {
    const dest = join(repo, path);
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, text);
  }
  function commit(files) {
    for (const [path, content] of Object.entries(files ?? {})) write(path, content);
    git(repo, 'add', '-A');
    git(repo, 'commit', '-qm', 'fixture');
    return git(repo, 'rev-parse', 'HEAD');
  }
  return { repo, write, commit };
}

function expect(result, status, ...patterns) {
  assert.equal(result.status, status, result.output);
  for (const pattern of patterns) assert.match(result.output, pattern);
}

test('CSS parsing disables previous source maps', (t) => {
  const parse = t.mock.method(postcss, 'parse');
  const source = '.example { padding: 1px; }';
  const file = 'ui/example.css';

  parseCss(source, file);

  assert.equal(parse.mock.callCount(), 1);
  assert.deepEqual(parse.mock.calls[0].arguments, [source, { from: file, map: false }]);
});

test('only added/modified lines, including other lines of a multiline declaration', (t) => {
  const { repo, commit } = fixture(t);
  const legacy = '.old { background:\n  var(--bb-color-panel, #fff);\n}\n';
  const base = commit({ [workspaceCss]: legacy + '.ok { padding: 1px; }\n' });
  const pass = commit({ [workspaceCss]: legacy + '.ok { padding: 2px; }\n' });
  expect(run(repo, base, pass), 0, /diagnostics=0/);
  const fail = commit({ [workspaceCss]: legacy + '.ok { padding: 2px; color: rgb(12 30 40 / 50%); }\n' });
  const result = run(repo, base, fail);
  expect(result, 1, /workspace-kit\.css":4: color:/, /diagnostics=1/);
  const multiline = commit({ [workspaceCss]: legacy.replace('background:', 'color:') + '.ok { padding: 2px; }\n' });
  expect(run(repo, fail, multiline), 1, /workspace-kit\.css":1: color:/, /diagnostics=1/);
  const deleted = commit({ [workspaceCss]: '.ok { padding: 2px; }\n' });
  expect(run(repo, multiline, deleted), 0, /diagnostics=0/);
});

test('recognizes CSS rules and ignores URL, strings, comments and keyword values', (t) => {
  const { repo, commit } = fixture(t);
  const base = commit({ [workspaceCss]: '.base { gap: 0; }\n' });
  const pass = commit({ [workspaceCss]: `
@media (prefers-reduced-motion: reduce) {
  .ok {
    color: currentColor;
    background-image: linear-gradient(transparent, var(--bb-color-canvas));
    border-color: CanvasText;
    font: var(--bb-font-weight-medium) 14px/20px var(--bb-font-sans, system-ui);
    content: "red #fff";
    mask: url(./red.svg#fff); /* rgb(0 0 0) */
  }
}
` });
  expect(run(repo, base, pass), 0);
  const fail = commit({ [workspaceCss]: `
@import url('https://fonts.googleapis.com/css2?family=Geist');
@font-face { font-family: "Geist"; src: url(./geist.woff2); }
.bad {
  color: rebeccapurple;
  border-color: #fffa;
  box-shadow: 0 1px 2px hsl(10deg 20% 30%);
  background: linear-gradient(var(--bb-color-panel, rgb(0 0 0)), color(display-p3 0 0 0));
  outline: 1px solid oklch(50% .2 37);
  fill: lab(40% 5 8);
  font: 500 14px/20px var(--bb-font-sans, Geist);
  --bb-color-theme: var(--bb-color-ink);
  --sidebar-bg: var(--bb-color-panel);
  display: block !important;
  color: \\72 ed;
}
` });
  const result = run(repo, pass, fail);
  expect(result, 1, /:2: font:/, /:2: page-css:/, /:3: font:/, /:5: color:/, /:6: color:/, /:7: color:/,
    /:8: color:/, /:9: color:/, /:10: color:/, /:11: font:/, /:12: token:/, /:13: token:/, /:14: important:/, /:15: color:/);
});

test('scans HTML, templates, DOM/CSSOM, JSX and static canvas writes with source positions', (t) => {
  const { repo, commit } = fixture(t);
  const base = commit({ 'ui/page.js': 'export const old = 1;\n' });
  const pass = commit({ 'ui/page.js': [
    'root.style.setProperty("--bb-tab-indicator-x", `${x}px`);',
    'root.style.setProperty("--bb-inbox-toolbar-height", `${toolbar.getBoundingClientRect().height}px`);',
    'const tag = `<link rel="stylesheet" href="/oss/workspace-kit.css">`;',
    '// root.style.color = "red";',
  ].join('\n') });
  expect(run(repo, base, pass), 0);
  const fail = commit({
    'ui/page.html': '<!doctype html><link rel="stylesheet" href="https://fonts.googleapis.com/css?family=Geist">\n'
      + '<p\n style="background: &#35;fff">hello</p>\n<style>\np { color: red; }\n</style>\n',
    'ui/page.js': [
      'const tag = `<p title="${a}">hello</p>',
      '<p style="color: #fff">world</p>`;',
      'el.setAttribute("style", "color: rgb(1, 2, 3)");',
      'el["style"]["cssText"] = "border-color: #ccc";',
      'el.style.color = selected;',
      'el.style.setProperty("--bb-color-action", "red");',
      'el.style.setProperty("--bb-tab-indicator-x", "red", "important");',
      'ctx.fillStyle = "#fff";',
      'const sheet = css`p { color: blue; }`;',
    ].join('\n'),
    'ui/page.tsx': "export const node = <p style={{color: 'red'}}>Hi</p>;\n",
  });
  const result = run(repo, pass, fail);
  expect(result, 1, /page\.html":1: font:/, /page\.html":3: color:/, /page\.html":5: inline:/,
    /page\.js":2: color:/, /page\.js":3: inline:/, /page\.js":4: color:/, /page\.js":5: inline:/,
    /page\.js":6: token:/, /page\.js":7: inline:/, /page\.js":7: important:/, /page\.js":8: color:/, /page\.js":9: inline:/,
    /page\.tsx":1: color:/, /page\.tsx":1: inline:/);
});

test('JavaScript escapes preserve the original source lines of legacy markup', (t) => {
  const { repo, commit } = fixture(t);
  const path = 'ui/template.js';
  const legacy = [
    'export const view = `',
    String.raw`<p style=\"color: red\">legacy</p>`,
    '<p>unrelated text</p>',
    '`;',
  ].join('\n');
  const base = commit({ [path]: legacy });
  const safe = commit({ [path]: legacy.replace('unrelated text', 'updated text') });
  expect(run(repo, base, safe), 0);
  const unsafe = commit({ [path]: legacy.replace('color: red', 'color: blue') });
  expect(run(repo, safe, unsafe), 1, /template\.js":2: color:/);
});

test('waivers are adjacent, dated, approval-referenced, and single-use', (t) => {
  const { repo, commit } = fixture(t);
  const base = commit({ [workspaceCss]: '.base { gap: 0; }\n' });
  const pass = commit({
    [workspaceCss]: `.a {
  /* bb-css-allow important ${reason} ${approval} */
  color: var(--bb-color-ink) !important;
}
`,
    'ui/exception.js': `// bb-css-allow inline ${reason} ${approval}
element.style.position = "relative";
`,
    'ui/shared-figure.css': `/* bb-css-allow page-css reason="Shared primitive used by graphite and world views" ${approval} */
.bb-figure { color: var(--bb-color-ink); }
`,
  });
  expect(run(repo, base, pass), 0);
  const fail = commit({
    [workspaceCss]: `.a {
  /* bb-css-allow color ${approval} */
  color: red;
  /* bb-css-allow important ${reason} until=2000-01-01 approval=UNS-123 */
  display: block !important;
  /* bb-css-allow color ${reason} until=2099-01-01 */
  background: blue;
  /* bb-css-allow important ${reason} ${approval} */
  color: white;
  /* bb-css-allow color ${reason} ${approval} */
  color: green;
  background: red;
}
`,
  });
  expect(run(repo, pass, fail), 1, /:2: exception:/, /:3: color:/, /:4: exception:/, /:6: exception:/,
    /:8: exception:/, /:12: color:/);
});

test('copies and scope transitions are checked while a pure page rename can retain legacy CSS', (t) => {
  const { repo, commit } = fixture(t);
  const legacy = '.old { color: #fff; }\n';
  const base = commit({
    'ui/old.css': legacy,
    'docs/stylesheet.css': '.moved { color: blue; }\n',
  });
  renameSync(join(repo, 'ui/old.css'), join(repo, 'ui/旧\n画面.css'));
  const renamed = commit();
  expect(run(repo, base, renamed), 0);
  const copy = commit({ 'ui/brainbase-tokens.css': legacy, 'ui/nested/brainbase-tokens.css': ':root { --bb-color-a: #fff; }\n' });
  expect(run(repo, renamed, copy), 1, /ui\/brainbase-tokens\.css":1: page-css:/, /ui\/brainbase-tokens\.css":1: color:/,
    /nested\/brainbase-tokens\.css":1: token:/);
  renameSync(join(repo, 'docs/stylesheet.css'), join(repo, 'ui/moved.css'));
  const moved = commit();
  expect(run(repo, copy, moved), 1, /ui\/moved\.css":1: page-css:/, /ui\/moved\.css":1: color:/);
  const changedRename = 'ui/改名.css';
  renameSync(join(repo, 'ui/旧\n画面.css'), join(repo, changedRename));
  const changed = commit({ [changedRename]: legacy + '.new { color: #aabbaa; }\n' });
  expect(run(repo, moved, changed), 1, /ui\/改名\.css":2: color:/);
});

test('canonical definitions require the OSS token contract at the merge base, the path and the top-level root block', (t) => {
  const { repo, commit } = fixture(t);
  const path = tokens;
  const contract = '/*\n * Brainbase shared UI-token contract (fixture).\n */\n';
  const unrelated = commit({ [path]: ':root { --bb-color-legacy: red; }\n' });
  const spoof = commit({ [path]: ':root { --bb-color-legacy: blue; }\n' });
  expect(run(repo, unrelated, spoof), 1, /:1: color:/, /:1: token:/);
  // Adding the comment in the same change does not grant the exemption.
  const claimed = commit({ [path]: contract + ':root { --bb-color-legacy: blue; }\n' });
  expect(run(repo, unrelated, claimed), 1, /:4: color:/, /:4: token:/);
  // A comment that is not the opening one is not the contract.
  const buried = commit({ [path]: ':root { --bb-color-legacy: blue; }\n' + contract });
  expect(run(repo, buried, commit({ [path]: ':root { --bb-color-legacy: red; }\n' + contract })), 1, /:1: color:/, /:1: token:/);

  const base = commit({ [path]: contract + ':root { --bb-color-test: #def; }\n' });
  const good = commit({ [path]: contract + ':root { --bb-color-test: #abc; --bb-font-sans: Georgia; }\n' });
  expect(run(repo, base, good), 0);
  const bad = commit({ [path]: contract + ':root { --bb-color-test: #abc; --bb-font-sans: Georgia; }\n.panel { --bb-color-test: #ddd; }\n' });
  expect(run(repo, good, bad), 1, /:5: color:/, /:5: token:/);
  const duplicateBlock = commit({ [path]: contract + ':root { --bb-color-test: #abc; --bb-font-sans: Georgia; }\n:root { --bb-color-test: #ddd; }\n' });
  expect(run(repo, bad, duplicateBlock), 1, /:5: token:/, /:5: color:/);
  const moved = 'ui/nested/brainbase-tokens.css';
  mkdirSync(join(repo, 'ui/nested'));
  renameSync(join(repo, path), join(repo, moved));
  const elsewhere = commit();
  expect(run(repo, duplicateBlock, elsewhere), 1, /nested\/brainbase-tokens\.css":4: color:/);
  // The comment alone does not exempt another path.
  expect(run(repo, elsewhere, commit({ [moved]: contract + ':root { --bb-color-test: #123; }\n' })), 1,
    /nested\/brainbase-tokens\.css":4: color:/, /nested\/brainbase-tokens\.css":4: token:/);
});

test('the shipped token file keeps the contract comment the checker relies on', (t) => {
  const { repo, commit } = fixture(t);
  const current = readFileSync(join(root, tokens), 'utf8');
  const base = commit({ [tokens]: current });
  const head = commit({ [tokens]: current.replace(':root {\n', ':root {\n  --bb-color-fixture: #abc;\n') });
  assert.notEqual(base, head);
  expect(run(repo, base, head), 0, /files=1, diagnostics=0/);
});

test('fails on Git or parser errors and uses merge-base instead of base tip', (t) => {
  const { repo, commit } = fixture(t);
  const base = commit({ [workspaceCss]: '.base { gap: 0; }\n' });
  const tip = commit({ [workspaceCss]: '.base { color: #fff; }\n' });
  git(repo, 'checkout', '-q', '--detach', base);
  const head = commit({ 'ui/safe.js': 'export const safe = true;\n' });
  expect(run(repo, tip, head), 0, new RegExp(`merge-base=${base}`));
  expect(run(repo, '0'.repeat(40), head), 2, /CSS ratchet input:/);
  expect(run(repo, 'HEAD', head), 2, /full commit SHAs/);
  const parse = commit({ [workspaceCss]: '.broken { color: red;\n', 'ui/safe.js': 'const =;\n' });
  expect(run(repo, head, parse), 1, /Unclosed block/, /Script parse error/);
  symlinkSync('safe.js', join(repo, 'ui/linked.js'));
  const symlink = commit();
  expect(run(repo, parse, symlink), 1, /Expected a regular source file/);
  const binary = commit({ 'ui/binary.css': '\0bad\n' });
  expect(run(repo, symlink, binary), 1, /Binary source file/);
  const shallow = mkdtempSync(join(tmpdir(), 'bb-css-shallow-'));
  t.after(() => rmSync(shallow, { recursive: true, force: true }));
  git(shallow, '-c', 'advice.detachedHead=false', 'clone', '-q', '--depth=1', `file://${repo}`, '.');
  expect(run(shallow, base, head), 2, /history is shallow/);
});

test('organization scope shares the rules and scans the exact host source paths', (t) => {
  const { repo, commit } = fixture(t);
  const path = 'apps/web/public/brainbase-tokens.css';
  const base = commit({
    [path]: ':root { --bb-color-legacy: red; }\n',
    'apps/web/public/styles.css': '.base { gap: 0; }\n',
  });
  const head = commit({
    [path]: ':root { --bb-color-legacy: green; }\n',
    'apps/web/public/meeting-triage-basecoat.css': 'generated stylesheet\n',
    'apps/web/server.mjs': 'export const markup = "<b style=\'color: red\'>Hello</b>";\n',
    'docs/notes.css': 'outside scope\n',
  });
  expect(run(repo, base, head, 'organization'), 1, /public\/brainbase-tokens\.css":1: color:/,
    /public\/brainbase-tokens\.css":1: token:/, /apps\/web\/server\.mjs":1: inline:/, /files=2/);
});

test('Unson scope scans public browser assets and host entry points, preserving unchanged lines', (t) => {
  const { repo, commit } = fixture(t);
  const route = 'server/bootstrap/static-routes.js';
  const fallback = 'const page = `\n<style>\np { color: red; }\n</style>\n<p>Legacy</p>\n`;\n';
  const generated = 'docs/architecture/diagrams/generated/current.html';
  const diagram = '<style>body { color: #fff; }</style>\n';
  const base = commit({
    [route]: fallback,
    'public/legacy.css': '.old { color: red; }\n.ok { gap: 0; }\n',
    [generated]: diagram,
  });
  const safe = commit({
    [route]: fallback.replace('Legacy', 'Status'),
    'public/legacy.css': '.old { color: red; }\n.ok { gap: 1px; }\n',
    [generated]: diagram.replace('#fff', '#abc'),
    'vendor/brainbase-organization-auth/SOURCE.json': '{}\n',
    'vendor/brainbase-organization-auth/package.tgz': '\0archive',
    'vendor/brainbase-organization-auth/public/device.css': '.vendored { color: red; }\n',
  });
  expect(run(repo, base, safe, 'unson'), 0, /files=2, diagnostics=0/);
  expect(run(repo, base, safe, 'constructor'), 2, /<oss\|organization\|unson>/);

  const newUi = commit({
    [route]: fallback.replace('color: red', 'color: blue'),
    'server.js': 'export const page = "<p style=\'color: red\'>New</p>";\n',
    'public/tenant.css': '.tenant { color: red; }\n',
    'public/nested/token-only.css': '.tenant { color: var(--bb-color-ink); }\n',
    'public/app.js': 'element.style.color = "red";\n',
    'public/diagram-copy.html': diagram.replace('#fff', '#abc'),
  });
  expect(run(repo, safe, newUi, 'unson'), 1,
    /static-routes\.js":3: color:/, /server\.js":1: inline:/, /public\/tenant\.css":1: color:/,
    /public\/nested\/token-only\.css":1: page-css:/, /public\/app\.js":1: inline:/,
    /public\/diagram-copy\.html":1: inline:/);
  expect(run(repo, safe, newUi, 'oss'), 0, /files=0, diagnostics=0/);
  expect(run(repo, safe, newUi, 'organization'), 0, /files=0, diagnostics=0/);

  renameSync(join(repo, generated), join(repo, 'public', 'diagram.html'));
  const moved = commit();
  assert.match(git(repo, 'diff', '--name-status', newUi, moved), /^R100\s+docs\//);
  expect(run(repo, newUi, moved, 'unson'), 1, /public\/diagram\.html":1: inline:/);
});

// Excerpts of real changes: the #964 repair (workspace-kit.css) and the lines #1128 added.
test('the real #964 repair passes and its reversed CSS fails; the real #1128 recurrence fails', (t) => {
  const { repo, commit } = fixture(t);
  const before = commit({ [workspaceCss]: sample('topbar-before.css') });
  const after = commit({ [workspaceCss]: sample('topbar-after.css') });
  expect(run(repo, before, after), 0, /files=1, diagnostics=0/);
  const reversed = commit({ [workspaceCss]: sample('topbar-before.css') });
  expect(run(repo, after, reversed), 1, /workspace-kit\.css":4: color:/, /workspace-kit\.css":10: color:/, /diagnostics=2/);

  const legacy = '.base { gap: 0; }\n';
  const texture = 'export function draw(ctx, entry, w, h) {\n  ctx.fillStyle = entry.color;\n  ctx.fillRect(0, 0, w, h);\n}\n';
  const files = {
    'ui/world/world-canvas-ui.css': [legacy, legacy + sample('world-canvas-ui-added.css')],
    'ui/world/world-view.css': [legacy, legacy + sample('world-view-added.css')],
    'ui/world/world-view.js': [texture, texture.replace('h);\n}', "h);\n  ctx.fillStyle = '#ffffff';\n}")],
  };
  const at = (index) => Object.fromEntries(Object.entries(files).map(([path, versions]) => [path, versions[index]]));
  const world = run(repo, commit(at(0)), commit(at(1)));
  expect(world, 1, /files=3, diagnostics=25/);
  const found = world.output.split('\n').flatMap((line) => {
    const match = /^"ui\/world\/(.+)":(\d+): color:/.exec(line);
    return match ? [`${match[1]}:${match[2]}`] : [];
  });
  assert.deepEqual(found, [
    ...[14, 16, 17, 22, 23].map((line) => `world-canvas-ui.css:${line}`),
    ...[12, 13, 14, 15, 17, 18, 20, 21, 22, 36, 45, 46, 47, 48, 51, 54, 55, 57, 58].map((line) => `world-view.css:${line}`),
    'world-view.js:4',
  ]);
});
