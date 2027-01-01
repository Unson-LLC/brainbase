import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';

const databaseExceptions = [
  { value: 'local-ci-test-only', reason: 'Temporary PostgreSQL container in local CI tests' },
];
const database = /\b(?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|rediss?|amqps?|mssql|sqlserver):\/\/(?:\$\{\{[^}]+\}\}|[^:/@\s]*):([^/@\r\n]+)@(?=[^/\s])/gi;
const example = /^(?:password|passwd|pass|change[_-]?me|example|placeholder|dummy|sample|your[_-]password|secret|postgres|root|admin|test|x{3,}|\*{3,})$/i;
const reference = /^(?:\$\{.+\}|\$[\w]+|<[\w.-]+>|\[[\w.-]+\])$/;
const assignment = /(?<![\w$-])([\w$-]+)["'`]?\s*(?::\s*string\s*=|[:=])\s*/g;
const literal = /(?:"([^"]*)"|'([^']*)'|`([^`]*)`|([^\s"',;`)}\]]+))/y;
const sensitive = /secret|token|password|passwd|(?:api|private|access|signing|auth|encryption|master)[_-]?key|credential/i;

const signatures = [
  ['private-key-pem', /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY-----/],
  ['aws-access-key-id', /\b(?:AKIA|ASIA|AIDA|AROA|AIPA|ANPA|ANVA)[0-9A-Z]{16}\b/],
  ['github-token', /\b(?:gh[pousr]_[A-Za-z0-9_]{36,}|github_pat_[A-Za-z0-9_]{22,})\b/],
  ['provider-api-key', /\bsk-(?:proj-|ant-api\d{2}-|live-|test-)?[A-Za-z0-9_-]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|https:\/\/hooks\.slack\.com\/services\/T[A-Z0-9]+\/B[A-Z0-9]+\/[A-Za-z0-9]+|AIza[0-9A-Za-z_-]{35}|(?:sk|rk)_live_[0-9A-Za-z]{24,}|SG\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}|npm_[A-Za-z0-9]{36}|pypi-AgEI[A-Za-z0-9_-]{50,}/],
];

function isPath(value) {
  if (/^(?:[a-z][a-z\d+.-]*:\/\/|[a-z]:[\\/]|(?:\.{1,2}|~)?\/)/i.test(value)) return true;
  // Mixed-case Base64 can contain multiple slashes without being a relative path.
  return /^(?:[\w.-]+[\\/])+[\w.-]+\.\w+$/.test(value)
    || /^(?:[a-z][a-z\d_.-]*[\\/])+[a-z][a-z\d_.-]*$/.test(value);
}

function isCodeReference(value, prefix) {
  // Calls, generic types and indexed lookups can be truncated at a comma or space.
  if (/^[\w$.?!]+[([<]/.test(value)) return true;
  if (/^[a-zA-Z_$][\w$]*(?:!?\??\.[a-zA-Z_$][\w$]*)+!?(?:$|\?|\|\|)/.test(value)) return true;
  if (/^[A-Z]+(?:_[A-Z]+)+$/.test(value)) return true;
  // Bare PascalCase types after a colon. Keep quoted strings and raw keys in scope.
  return prefix.trimEnd().endsWith(':') && /^(?:[A-Z][a-z]+){2,}$/.test(value);
}

function highEntropy(value) {
  if (value.length < 20 || /\s/.test(value) || reference.test(value)) return false;
  if (/^(?:(?:your|example|placeholder|dummy|sample|replace|test)_|changeme|process\.env\.)/i.test(value)) return false;
  if (/^[a-z]+(?:-[a-z]+)+(?:-v?\d+)?$/.test(value)) return false;
  if (isPath(value)) return false;
  if (/[a-z]/.test(value) + /[A-Z]/.test(value) + /\d/.test(value) + /[^a-zA-Z0-9]/.test(value) < 2) return false;
  const counts = new Map();
  for (const char of value) counts.set(char, (counts.get(char) ?? 0) + 1);
  let entropy = 0;
  for (const count of counts.values()) {
    const p = count / value.length;
    entropy -= p * Math.log2(p);
  }
  return entropy >= 3.3;
}

export function detectSecrets(line) {
  // Test fixtures may opt out on this line only with a trailing comment and reason.
  if (/\s(?:\/\/|#)\s*allow-secret:\s*[\p{L}\p{N}].*$/u.test(line)) return new Set();
  const rules = new Set();
  for (const [, password] of line.matchAll(database)) {
    if (!example.test(password) && !reference.test(password)
      && !databaseExceptions.some(entry => entry.value === password)) {
      rules.add('db-connection-string-password');
    }
  }
  for (const match of line.matchAll(assignment)) {
    if (!sensitive.test(match[1])) continue;
    literal.lastIndex = match.index + match[0].length;
    const parts = literal.exec(line);
    if (!parts) continue;
    const [, double, single, template, bare] = parts;
    if (template && /^[a-z_-]*:?\$\{[\w$.]+\}$/.test(template)) continue;
    const value = double ?? single ?? template ?? bare;
    if (/^[a-f\d]{32,}$/i.test(value)) {
      if (!/^(?:([a-f\d])\1+|(?:0123456789abcdef)+)$/i.test(value)) rules.add('assigned-hex-secret');
    } else if (!(bare && isCodeReference(bare, match[0])) && highEntropy(value)) {
      rules.add('assigned-high-entropy-secret');
    }
  }
  for (const [name, pattern] of signatures) {
    if (pattern.test(line)) rules.add(name);
  }
  return rules;
}

function fileName(header) {
  const path = header.slice(4).replace(/\t$/, '');
  // Git C-quotes paths containing control characters, quotes or backslashes.
  if (!path.startsWith('"')) return path.slice(2);
  return path.slice(3, -1).replace(/\\([abtnvfr"\\]|[0-7]{3})/g, (_, code) =>
    code.length === 3 ? String.fromCharCode(parseInt(code, 8))
      : '\x07\b\t\n\v\f\r"\\'['abtnvfr"\\'.indexOf(code)]);
}

export async function checkDiff({ base, head, repo }, report) {
  let start = base;
  try {
    start = execFileSync('git', ['merge-base', '--', base, head], {
      cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    // A shallow checkout may only have the two endpoints.
  }
  const git = spawn('git', ['-c', 'core.quotePath=false', 'diff', '--unified=0', '--no-color',
    '--no-ext-diff', '--no-textconv', '--no-renames', '--diff-filter=AMT', '--default-prefix', `${start}..${head}`, '--'],
    { cwd: repo, stdio: ['ignore', 'pipe', 'ignore'] });
  const closed = once(git, 'close');
  const lines = createInterface({ input: git.stdout, crlfDelay: Infinity });
  let file, number;
  let count = 0;
  lines.on('line', line => {
    if (line.startsWith('diff --git ')) {
      file = number = undefined;
    } else if (number === undefined && line.startsWith('+++ ')) {
      file = fileName(line);
    } else if (line.startsWith('@@ ')) {
      number = Number(/^@@ -\d+(?:,\d+)? \+(\d+)/.exec(line)?.[1]);
    } else if (file && number && line.startsWith('+')) {
      for (const rule of detectSecrets(line.slice(1))) {
        report({ file, number, rule });
        count++;
      }
      number++;
    }
  });
  const [status] = await closed;
  if (status !== 0) throw new Error('Git diff failed');
  return count;
}

async function main() {
  const { values } = parseArgs({ options: {
    base: { type: 'string' }, head: { type: 'string' }, repo: { type: 'string' },
  } });
  const base = values.base ?? process.env.SECRET_BASE_SHA;
  const head = values.head ?? process.env.SECRET_HEAD_SHA;
  const repo = values.repo ?? process.cwd();
  if (![base, head, repo].every(value => value?.trim()) || [base, head].some(ref => ref.startsWith('-'))) {
    console.error('Provide non-empty --base (SECRET_BASE_SHA), --head (SECRET_HEAD_SHA) and repository path.');
    return 1;
  }
  const count = await checkDiff({ base, head, repo }, ({ file, number, rule }) => {
    const escaped = file.replace(/[%\r\n:,]/g, encodeURIComponent);
    console.log(`::error file=${escaped},line=${number}::Potential secret detected (rule: ${rule})`);
  });
  if (!count) console.log('PR secret check passed.');
  return count ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.exitCode = await main();
  } catch {
    console.error('PR secret check failed. Check arguments, repository and Git revisions.');
    process.exitCode = 1;
  }
}
