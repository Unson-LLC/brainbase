import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { detectSecrets } from './check-pr-secrets.mjs';

const script = fileURLToPath(new URL('./check-pr-secrets.mjs', import.meta.url));
const hex = ['9f4c2a8e', '7b1d6035', 'bc9d2354', 'e6ac4037'].join('').repeat(2);
const mixed = ['k4Bq7yZp', 'R8a9!Qhs', 'Xt3FmN5v'].join('');
const databaseUrl = password => `postgresql://user:${password}@localhost:5432/example`;

function scan(file, after, before, envOnly = false, history = 'linear') {
  const repo = mkdtempSync(join(tmpdir(), 'pr-secrets-'));
  try {
    const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
    git('init', '-q');
    function commit(content) {
      const path = join(repo, file);
      if (content !== undefined) {
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, content);
        git('add', '--', file);
      }
      git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid',
        'commit', '--allow-empty', '--quiet', '--no-gpg-sign', '-m', 'Fixture');
      return git('rev-parse', 'HEAD');
    }
    let base = commit(before);
    if (history === 'diverged') {
      const ancestor = base;
      base = commit('base only\n');
      git('checkout', '--quiet', '--detach', ancestor);
    } else if (history === 'unrelated') {
      git('checkout', '--quiet', '--orphan', 'independent');
    }
    const head = commit(after);
    const args = envOnly ? [] : ['--base', base, '--head', head, '--repo', repo];
    return spawnSync(process.execPath, [script, ...args], {
      cwd: envOnly ? repo : process.cwd(), encoding: 'utf8',
      env: { ...process.env, SECRET_BASE_SHA: envOnly ? base : '', SECRET_HEAD_SHA: envOnly ? head : '' },
    });
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
}

function checkFailure(result, file, number, rule, value) {
  assert.equal(result.status, 1);
  for (const stream of [result.stdout, result.stderr]) {
    for (let offset = 0; offset <= value.length - 8; offset++) {
      assert.ok(!stream.includes(value.slice(offset, offset + 8)), 'Output must hide value fragments');
    }
  }
  assert.ok(result.stderr.includes(`file=${file},line=${number}::Potential secret detected (rule: ${rule})`));
}

test('reports the new line number in a later hunk without exposing hex fragments', () => {
  const file = 'tests/config.env';
  const result = scan(file, `new\nkeep\nmore\nSIGNING_SECRET=${hex}\n`, 'old\nkeep\nmore\n');
  checkFailure(result, file, 4, 'assigned-hex-secret', hex);
});

test('detects and redacts Base64 assignments containing multiple slashes', () => {
  const prefix = ['hX3mR9sB', 'vQ5d/K7n', 'a8W/Z4tE', 'uL6pG2fC'].join('');
  const values = [prefix + 'rJ1yD0bz', prefix + 'rJ+yD0g='];
  const result = scan('config', values.map(value => `AWS_SECRET_ACCESS_KEY=${value}`).join('\n'));
  values.forEach((value, index) => {
    assert.equal(value.length, 40);
    checkFailure(result, 'config', index + 1, 'assigned-high-entropy-secret', value);
  });
});

test('allows absolute and relative credential paths', () => {
  const paths = [
    '/var/run/service/credentials.json', 'config/keys/service-account.json',
    'config/keys/service-account', 'Config/Keys/ServiceAccount.json',
    './Config/Keys/ServiceAccount', '../Config/Keys/ServiceAccount',
    '~/Config/Keys/ServiceAccount', 'C:\\Config\\Keys\\ServiceAccount',
    'file:///Config/Keys/ServiceAccount',
  ];
  assert.equal(scan('config', paths.map(path => `PRIVATE_KEY=${path}`).join('\n')).status, 0);
});

test('hides database credentials and URLs even on localhost', () => {
  const result = scan('config', `header\n${databaseUrl(mixed)}`, '', true);
  checkFailure(result, 'config', 2, 'db-connection-string-password', mixed);
  assert.ok(!result.stderr.includes('postgresql://') && !result.stdout.includes('localhost'));
});

test('reports key formats and high entropy assignments without values', () => {
  const values = [
    ['aws-access-key-id', ['AKIA', 'G7Y3', 'ZP58', 'X6DH', '9M7R'].join('')],
    ['github-token', ['ghp_', hex.slice(0, 36)].join('')],
    ['private-key-pem', ['-----BEGIN', 'RSA', 'PRIVATE', 'KEY-----'].join(' ')],
    ['assigned-high-entropy-secret', mixed],
    ['provider-api-key', ['sk-', 'proj-', hex].join('')],
  ];
  const result = scan('keys', values.map(([rule, value]) =>
    rule === 'assigned-high-entropy-secret' ? `API_KEY="${value}"` : value).join('\n'));
  values.forEach(([rule, value], index) => checkFailure(result, 'keys', index + 1, rule, value));
});

for (const file of ['docs/guide.md', 'README.md']) {
  test(`checks changes limited to ${file}`, () => {
    checkFailure(scan(file, `++ token: ${hex}`), file, 1, 'assigned-hex-secret', hex);
  });
}

test('the required workflow runs the scanner without path exclusions', () => {
  const workflow = readFileSync(new URL('../.github/workflows/pr-brainbase-line.yml', import.meta.url), 'utf8');
  assert.doesNotMatch(workflow, /paths-ignore/);
  const job = workflow.split(/^  check-pr-brainbase-line:$/m)[1].split(/^  \S/m)[0];
  assert.match(job, /^        run: node scripts\/check-pr-secrets\.mjs --base "\$SECRET_BASE_SHA" --head "\$SECRET_HEAD_SHA"$/m);
  assert.match(job, /run: node --test scripts\/check-pr-secrets\.node-test\.mjs/);
});

test('allows examples, substitutions, paths and the temporary CI database', () => {
  const local = ['local', 'ci', 'test', 'only'].join('-');
  const result = scan('examples', [
    'API_KEY=YOUR_API_KEY', 'token: example-placeholder', databaseUrl('password'),
    'postgresql://user:<password>@db.example.com:5432/app',
    'secret: ${{ secrets.SIGNING_SECRET }}', 'token=process.env.SERVICE_AUTH_TOKEN',
    'ACCESS_KEY=/var/run/service/credentials.json', 'secret="a sentence with spaces"',
    ...['$VAR', '${DB_PASSWORD}', '${{ secrets.DB_PASSWORD }}', '[password]', '***'].map(databaseUrl),
    `POSTGRES_PASSWORD: ${local}`, `postgresql://postgres:${local}@127.0.0.1:5432/postgres`,
    `token=${'0'.repeat(64)}`, `secret=${['01234567', '89abcdef'].join('').repeat(4)}`,
  ].join('\n'));
  assert.equal(result.status, 0);
  assert.match(result.stdout, /passed/);
});

test('ignores untouched lines, removed lines and binary data', () => {
  const existing = `token=${hex}\n`;
  assert.equal(scan('config', existing + 'new\n', existing + databaseUrl(mixed)).status, 0);
  assert.equal(scan('data', '\0' + existing).status, 0);
});

test('covers database schemes and common assignment styles', () => {
  for (const scheme of ['postgres', 'postgresql', 'mysql', 'mariadb', 'mongodb', 'mongodb+srv',
    'redis', 'rediss', 'amqp', 'amqps', 'mssql', 'sqlserver']) {
    assert.deepEqual(detectSecrets(`${scheme}://user:${mixed}@example.com`), ['db-connection-string-password']);
  }
  for (const key of ['fooSecret', 'client-secret', 'webhook_secret', 'privateKey', 'access-key',
    'signingKey', 'auth_key', 'encryptionKey', 'masterKey', 'credentials', 'passwd', 'password', 'apiKey']) {
    assert.deepEqual(detectSecrets(`"${key}": "${hex.slice(0, 32)}"`), ['assigned-hex-secret']);
    assert.deepEqual(detectSecrets(`const ${key} = '${mixed}'`), ['assigned-high-entropy-secret']);
  }
});

test('fails closed for empty arguments and hides git diagnostics', () => {
  for (const args of [['--repo', ''], ['--head', ''], ['--base', ''], ['--base', mixed]]) {
    const result = spawnSync(process.execPath, [script, ...args], {
      encoding: 'utf8', env: { ...process.env, SECRET_HEAD_SHA: 'HEAD', SECRET_BASE_SHA: 'HEAD' },
    });
    assert.equal(result.status, 1);
    assert.ok(!result.stderr.includes(mixed) && !result.stdout.includes(mixed));
  }
});

test('uses the common ancestor and falls back to the base for unrelated commits', () => {
  const existing = `token=${hex}\n`;
  assert.equal(scan('config', existing + 'new\n', existing, false, 'diverged').status, 0);
  checkFailure(scan('config', existing, undefined, false, 'unrelated'), 'config', 1, 'assigned-hex-secret', hex);
});

test('recognizes provider keys without assignments', () => {
  for (const value of [
    ...['sk-', 'sk-proj-', 'sk-ant-api03-', 'sk-live-', 'sk-test-', 'xoxb-', 'sk_live_', 'rk_live_',
      'AIza', 'npm_', 'pypi-AgEI'].map(prefix => prefix + hex),
    ['SG', hex.slice(0, 22), hex.slice(0, 43)].join('.'),
    ['https://hooks.slack.com/services', 'T123', 'B456', hex].join('/'),
  ]) {
    assert.deepEqual(detectSecrets(value), ['provider-api-key']);
  }
});
