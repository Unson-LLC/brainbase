import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { detectSecrets } from './check-pr-secrets.mjs';

const script = fileURLToPath(new URL('./check-pr-secrets.mjs', import.meta.url));
const hex = ['9f4c2a8e', '7b1d6035', 'd1f8279c', 'b630ae54'].join('');
const password = ['a7D9', 'uP3q', 'mV82'].join('');
const mixed = [password, 'zS4h', 'Lt05', 'FkiX'].join('');

function scan(path, after, before = '', { envOnly, diverge, renameFrom, typeChange, unrelated } = {}) {
  const repo = mkdtempSync(join(tmpdir(), 'pr-check-'));
  try {
    const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
    git('init', '-q');
    const commit = (message, content, file = path, symlink = false) => {
      if (content) {
        mkdirSync(dirname(join(repo, file)), { recursive: true });
        if (symlink) symlinkSync(content, join(repo, file));
        else writeFileSync(join(repo, file), content);
        git('add', '--', file);
      }
      git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid',
        'commit', '-qm', message, '--allow-empty', '--no-gpg-sign');
      return git('rev-parse', 'HEAD');
    };
    let base = commit('Base', before, renameFrom, typeChange);
    if (renameFrom) git('mv', renameFrom, path);
    if (typeChange) rmSync(join(repo, path));
    if (unrelated) git('checkout', '-q', '--orphan', 'independent');
    const head = commit('Change', after);
    if (diverge) {
      git('checkout', '-q', '--detach', base);
      base = commit('Update base', 'unrelated change');
    }
    const args = envOnly ? [] : ['--base', base, '--head', head];
    return spawnSync(process.execPath, [script, '--repo', repo, ...args], {
      encoding: 'utf8', env: { ...process.env, SECRET_BASE_SHA: base, SECRET_HEAD_SHA: head },
    });
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
}

function rejected(result, path, findings, values) {
  assert.equal(result.status, 1);
  for (const value of values) {
    for (let i = 0; i <= value.length - 6; i++) {
      assert.ok(!result.stdout.includes(value.slice(i, i + 6)));
      assert.ok(!result.stderr.includes(value.slice(i, i + 6)));
    }
  }
  assert.equal(result.stderr, '');
  assert.equal(result.stdout, findings.map(([line, rule]) =>
    `::error file=${path},line=${line}::Potential secret detected (rule: ${rule})\n`).join(''));
}

function passed(result) {
  assert.equal(result.status, 0);
  assert.equal(result.stderr, '');
  assert.equal(result.stdout, 'PR secret check passed.\n');
}

test('reports the new line number across separate hunks without printing hex material', () => {
  const value = [hex, [...hex].reverse().join('')].join('');
  const result = scan('tests/config.js', `first\nsecond\nthird\nconst signingSecret = "${value}"`, 'second\nthird\n');
  rejected(result, 'tests/config.js', [[4, 'assigned-hex-secret']], [value]);
});

test('reports database passwords even on local hosts', () => {
  const path = 'db config.txt';
  rejected(scan(path, `header\npostgresql://user:${password}@localhost:5432/app\n`, '', { envOnly: true }),
    path, [[2, 'db-connection-string-password']], [password]);
});

test('redacts service credentials, private key headers and mixed API keys', () => {
  const aws = ['AKIA', hex.slice(0, 16).toUpperCase()].join('');
  const github = ['ghp', '_', mixed, password].join('');
  const pem = ['-----BEGIN', 'RSA', 'PRIVATE KEY-----'].join(' ');
  const encoded = mixed + password;
  const content = [aws, github, pem, `API_KEY=${encoded}`].join('\n');
  rejected(scan('config', content), 'config', [
    [1, 'aws-access-key-id'], [2, 'github-token'], [3, 'private-key-pem'], [4, 'assigned-base64-secret'],
  ], [aws, github, pem, encoded]);
});

for (const path of ['docs/guide.md', 'README.md']) {
  test(`checks changes limited to ${path}`, () => {
    rejected(scan(path, `# Guide\n++ token: ${hex}\n`, '# Guide\n'), path, [[2, 'assigned-hex-secret']], [hex]);
  });
}

test('required workflow checks all paths and both workflows check the PR endpoints', () => {
  for (const name of ['pr-brainbase-line', 'test']) {
    const yaml = readFileSync(new URL(`../.github/workflows/${name}.yml`, import.meta.url), 'utf8');
    if (name === 'pr-brainbase-line') {
      assert.doesNotMatch(yaml, /paths-ignore/);
      assert.match(yaml, /run: node --test scripts\/check-pr-secrets\.node-test\.mjs/);
    }
    assert.match(yaml, /fetch-depth: 0/);
    for (const ref of ['base', 'head']) {
      const endpoint = `SECRET_${ref.toUpperCase()}_SHA: \${{ github.event.pull_request.${ref}.sha`;
      assert.ok(yaml.includes(`${endpoint} }}`) || yaml.includes(`${endpoint} || github.event.merge_group.${ref}_sha }}`));
    }
    assert.ok(yaml.includes('run: node scripts/check-pr-secrets.mjs --base "$SECRET_BASE_SHA" --head "$SECRET_HEAD_SHA"'));
  }
});

test('allows placeholders, paths, examples and the temporary CI database', () => {
  passed(scan('examples', [
    'API_KEY=YOUR_API_KEY', 'token: example-placeholder', 'POSTGRES_PASSWORD=local-ci-test-only',
    'postgresql://user:password@localhost:5432/example', 'postgresql://user:<password>@db.example.com:5432/app',
    'postgresql://postgres:local-ci-test-only@127.0.0.1:5432/postgres',
    'token: ${{ secrets.SIGNING_SECRET }}', 'secret: process.env.SIGNING_SECRET',
    'token: "a natural language description"', 'token: /examples/long-file-path.json',
    `token: ${'a'.repeat(32)}`, `token: ${'0123456789abcdef'.repeat(4)}`, `token: SAMPLE_${mixed}`,
    ...['$VAR', '${PASSWORD}', '${{ secrets.PASSWORD }}', '[password]', '***'].map(p => `mysql://user:${p}@db`),
  ].join('\n')));
});

test('ignores unchanged and deleted lines', () => {
  passed(scan('config', `token=${hex}\nnew\n`, `token=${hex}\nAPI_KEY=${mixed}\n`));
});

test('covers database schemes and sensitive key styles', () => {
  for (const scheme of ['postgres', 'postgresql', 'mysql', 'mariadb', 'mongodb', 'mongodb+srv',
    'redis', 'rediss', 'amqp', 'amqps', 'mssql', 'sqlserver']) {
    assert.ok(detectSecrets(`${scheme}://user:${password}@example.com`).has('db-connection-string-password'));
  }
  for (const key of ['fooSecret', 'app-token', 'PASSWORD', 'passwd', 'apiKey', 'private_key', 'access-key',
    'signingKey', 'auth_key', 'client-secret', 'webhookSecret', 'encryptionKey', 'master_key', 'credential']) {
    assert.ok(detectSecrets(`"${key}": "${hex}"`).has('assigned-hex-secret'));
  }
});

test('recognizes provider key formats', () => {
  for (const parts of [
    ['sk-', 'proj-', mixed], ['sk-', 'ant-api03-', mixed], ['xoxb-', password],
    ['https://hooks.slack.com/', 'services/T123/B456/', mixed], ['AIza', mixed, password],
    ['rk_', 'live_', mixed], ['SG.', mixed.slice(0, 22), '.', hex, password],
    ['npm_', mixed, password], ['pypi-', 'AgEI', hex, mixed],
  ]) assert.ok(detectSecrets(parts.join('')).has('provider-api-key'));
});

test('fails closed for empty or unavailable revisions', () => {
  for (const base of ['', mixed]) {
    const result = spawnSync(process.execPath, [script, '--base', base, '--head', 'HEAD'], { encoding: 'utf8' });
    assert.equal(result.status, 1);
    assert.ok(result.stderr.length > 0 && !result.stderr.includes(mixed));
    assert.equal(result.stdout, '');
  }
});

test('uses the common ancestor when the base branch advances', () => {
  passed(scan('config', `token=${hex}\nnew\n`, `token=${hex}\n`, { diverge: true }));
});

test('checks nested assignments and multiple database URLs on one line', () => {
  const line = `const cfg = {key:1,token:"${hex}"}; mysql://u:pass@db,redis://u:${password}@db`;
  rejected(scan('settings', line), 'settings',
    [[1, 'db-connection-string-password'], [1, 'assigned-hex-secret']], [hex, password]);
});

test('redacts Base64 access keys containing slashes, plus signs or padding', () => {
  const value = [mixed, '/', 't9Ak7', '/', 'uGb1nX5vQ'].join('');
  assert.equal(value.length, 40);
  const padded = [value.slice(0, 37), '+', 'A', '='].join('');
  for (const key of [value, padded]) {
    rejected(scan('config', `AWS_SECRET_ACCESS_KEY=${key}`), 'config',
      [[1, 'assigned-base64-secret']], [key]);
  }
});

test('allows absolute and relative paths in secret settings', () => {
  const paths = [
    '/examples/long-file-path.json', 'config/keys/service-account.json', 'config/keys/service-account',
    'Config/Keys/ServiceAccount.json', './config/ServiceAccount', '../config/ServiceAccount',
    '~/config/ServiceAccount', 'C:\\config\\ServiceAccount', 'https://example.com/config/ServiceAccount',
  ];
  passed(scan('config', paths.map(path => `PRIVATE_KEY=${path}`).join('\n')));
});

test('checks signing secrets added while renaming or replacing a symlink', () => {
  const before = 'unchanged line\n'.repeat(20);
  const line = `signingSecret = "${hex}"\n`;
  rejected(scan('new.js', before + line, before, { renameFrom: 'old.js' }),
    'new.js', [[21, 'assigned-hex-secret']], [hex]);
  rejected(scan('config', line, 'target', { typeChange: true }),
    'config', [[1, 'assigned-hex-secret']], [hex]);
});

test('allows task names, hyphenated words, references and interpolated labels', () => {
  passed(scan('config', [
    "'brainbase-task-completion-repair-v1'", "trustedToken: 'verified-person-token'",
    'refresh_token: tokens.refresh_token', 'trustedToken: session.trustedToken!',
    'credentials: this.withCredentials?"include":"same-origin"',
    'credentials: this.withCredentials||this.useCookies',
    'token: `reference-${session.person.id}`',
  ].join('\n')));
  assert.equal(detectSecrets('token: "tokens.refresh_token"').size, 0);
});

test('requires a reason on the same line for each allowed fixture', () => {
  const line = `signingSecret = "${hex}"`;
  const content = [
    `${line} // allow-secret: synthetic signing fixture`,
    `${line} # allow-secret: synthetic signing fixture`,
    line, `${line} // allow-secret:`, `${line} # allow-secret:   `,
  ].join('\n');
  rejected(scan('tests/fixtures/config', content), 'tests/fixtures/config',
    [3, 4, 5].map(n => [n, 'assigned-hex-secret']), [hex]);
});

test('ignores binary diffs and checks unrelated endpoints', () => {
  passed(scan('binary', `\0token=${hex}`));
  rejected(scan('config', `token=${hex}`, 'before', { unrelated: true }),
    'config', [[1, 'assigned-hex-secret']], [hex]);
});

test('allows TypeScript calls, type annotations, constant references and version labels', () => {
  passed(scan('sample.ts', [
    "export const CREDENTIALS_SCHEMA_VERSION = 'brainbase-credentials-v1';",
    "const token = nonEmptyString(value, 'cursor');",
    'const credentials: BrainbaseCredentials = {',
    'token: validateToken(rawToken!),',
    'credentials: Readonly<BrainbaseCredentials>,',
    'const token = DEFAULT_ACCESS_TOKEN_LABEL;',
    'token: session.getTokenFromCache(input),',
  ].join('\n')));
  rejected(scan('sample.ts', `const token = "${mixed + password}";\nconst credentials: string = "${hex}";`),
    'sample.ts', [[1, 'assigned-base64-secret'], [2, 'assigned-hex-secret']], [mixed, hex]);
});

test('checks Base64url keys in context and ignores unrelated values', () => {
  const key = [mixed, '-', password, '_', 'Az31x'].join('');
  assert.equal(key.length, 43);
  rejected(scan('config', `SIGNING_KEY_BASE64=${key}`), 'config',
    [[1, 'assigned-base64-secret']], [key]);
  passed(scan('config', `schema_version=${key}\ncredential_ref=${key}\ntoken=${mixed}`));
});

test('allows JSON prose and regular expression contracts without comments', () => {
  const json = JSON.stringify({
    tasks: [{ title: 'npm公開ジョブにid-token: writeを戻しprovenanceなしでOIDCガードを通す' }],
    access_token: String.raw`string:/^[\w-]+\.[\w-]+\.[\w-]+$/`,
  }, null, 2);
  passed(scan('tasks.json', json));
  rejected(scan('tasks.json', JSON.stringify({ signing_secret: hex.repeat(2) })),
    'tasks.json', [[1, 'assigned-hex-secret']], [hex]);
});

test('checks the same signing key with and without a rename and database URLs in docs', () => {
  const before = 'unchanged line\n'.repeat(40);
  const value = hex.repeat(2);
  for (const renameFrom of ['old.env', undefined]) {
    rejected(scan('new.env', before + `SIGNING_SECRET=${value}\n`, before, { renameFrom }),
      'new.env', [[41, 'assigned-hex-secret']], [value]);
  }
  rejected(scan('docs/guide.md', `postgresql://user:${password}@localhost/db`),
    'docs/guide.md', [[1, 'db-connection-string-password']], [password]);
});

test('detects hex and Base64 values under secret key names without printing them', () => {
  const signing = hex.repeat(2);
  const encoded = [mixed, '/', password, '+A='].join('');
  for (const name of ['SECRET_KEY', 'secretKey', 'STRIPE_SECRET_KEY', 'DJANGO_SECRET_KEY']) {
    const lines = [`${name}=${signing}`, `${name}: "${encoded}"`];
    rejected(scan('config', lines.join('\n')), 'config',
      [[1, 'assigned-hex-secret'], [2, 'assigned-base64-secret']], [signing, encoded]);
  }
});
