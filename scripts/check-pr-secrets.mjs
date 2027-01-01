import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const allowedPasswords = [
  // Used only by the ephemeral PostgreSQL container in local CI.
  'local-ci-test-only',
];

const database = /\b(?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|rediss?|amqps?|mssql|sqlserver):\/\/(?:\$\{\{[^}]+\}\}|[^:/@\s]*):([^/@\s]+)@(?=[^/\s])/gi;
const placeholder = /^(?:\$\{.+\}|\$[a-z_]\w*|<[^<>]+>|\[[^\[\]]+\]|password|passwd|pass|change_?me|example|placeholder|dummy|sample|your[_-]password|secret|postgres|root|admin|test|x{3,}|\*{3,})$/i;
const sensitive = /secret|token|password|passwd|apikey|privatekey|accesskey|signingkey|authkey|encryptionkey|masterkey|credential/i;
const signatures = [
  ['private-key-pem', /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY-----/],
  ['aws-access-key-id', /\b(?:AKIA|ASIA|AIDA|AROA|AIPA|ANPA|ANVA)[0-9A-Z]{16}\b/],
  ['github-token', /\b(?:gh[pousr]_[A-Za-z0-9_]{36,}|github_pat_[A-Za-z0-9_]{22,})\b/],
  ['provider-api-key', /sk-(?:proj-|ant-api\d{2}-|live-|test-)?[A-Za-z0-9_-]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|https:\/\/hooks\.slack\.com\/services\/T[A-Z0-9]+\/B[A-Z0-9]+\/[A-Za-z0-9]+|AIza[0-9A-Za-z_-]{35}|(?:sk|rk)_live_[0-9A-Za-z]{24,}|SG\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}|npm_[A-Za-z0-9]{36}|pypi-AgEI[A-Za-z0-9_-]{50,}/],
];

function highEntropy(value) {
  if (value.length < 20 || /\s|\$\{|^process\.env\./.test(value)) return false;
  if (/^(?:(?:YOUR|EXAMPLE|PLACEHOLDER|DUMMY|SAMPLE|REPLACE|TEST)_|CHANGEME)/i.test(value)) return false;
  if (/^(?:[a-z][a-z0-9+.-]*:\/\/|[a-z]:[\\/]|(?:\.{1,2}|~)?[\\/])/i.test(value)) return false;
  // Slashes alone are also common in Base64. Require a path-like relative name.
  if (/^(?:[a-z][a-z0-9_.-]*[\\/])+[a-z][a-z0-9_.-]*$/.test(value)) return false;
  if (/^(?:[\w.-]+[\\/])+[\w.-]+\.[a-z0-9]+$/i.test(value)) return false;
  if ([/[A-Z]/, /[a-z]/, /\d/, /[^a-zA-Z0-9]/].filter(re => re.test(value)).length < 2) return false;

  const counts = new Map();
  for (const char of value) counts.set(char, (counts.get(char) ?? 0) + 1);
  let entropy = 0;
  for (const count of counts.values()) {
    const probability = count / value.length;
    entropy -= probability * Math.log2(probability);
  }
  return entropy >= 3.3;
}

export function detectSecrets(line) {
  const rules = new Set();
  for (const [, password] of line.matchAll(database)) {
    if (!placeholder.test(password) && !allowedPasswords.includes(password)) {
      rules.add('db-connection-string-password');
    }
  }
  const keys = /(?<![\w-])([\w-]+)["']?\s*[:=]\s*/g;
  const literal = /"([^"]*)"|'([^']*)'|`([^`]*)`|([^\s"',;`\]}]+)/y;
  for (const match of line.matchAll(keys)) {
    if (!sensitive.test(match[1].replace(/[-_]/g, ''))) continue;
    literal.lastIndex = match.index + match[0].length;
    const parts = literal.exec(line);
    if (!parts) continue;
    const value = parts.slice(1).find(part => part !== undefined);
    if (/^([a-f\d])\1+$|^(?:0123456789abcdef)+$/i.test(value)) continue;
    if (/^[a-f\d]{32,}$/i.test(value)) rules.add('assigned-hex-secret');
    else if (highEntropy(value)) rules.add('assigned-high-entropy-secret');
  }
  for (const [rule, pattern] of signatures) {
    if (pattern.test(line)) rules.add(rule);
  }
  return [...rules];
}

export function* addedLines(diff) {
  let file;
  let number;
  for (const line of diff.split('\n')) {
    if (line.startsWith('diff --git ')) {
      file = undefined;
      number = undefined;
    } else if (line.startsWith('@@ ')) {
      number = Number(/^@@ -\d+(?:,\d+)? \+(\d+)/.exec(line)[1]);
    } else if (number === undefined && line.startsWith('+++ ')) {
      // Git quotes names containing control characters. Keep those escapes intact.
      file = line.slice(4).replace(/^"?b\//, '').replace(/"?\t?$/, '');
    } else if (number !== undefined && line.startsWith('+')) {
      if (!file) throw new Error('Missing diff header');
      yield { file, number: number++, content: line.slice(1) };
    } else if (line.startsWith(' ') && number !== undefined) {
      number++;
    }
  }
}

export function checkPrSecrets({ repo, base, head }) {
  const git = (...args) => execFileSync('git', args, {
    cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 128 * 1024 * 1024,
  });
  let start = base;
  try {
    start = git('merge-base', base, head).trim() || base;
  } catch {
    // A shallow checkout may lack a common ancestor.
  }
  const diff = git('-c', 'core.quotePath=false', 'diff', '--unified=0', '--no-color',
    '--diff-filter=AM', '--no-ext-diff', '--no-textconv', '--src-prefix=a/', '--dst-prefix=b/',
    `${start}..${head}`, '--');
  const findings = [];
  for (const { file, number, content } of addedLines(diff)) {
    for (const rule of detectSecrets(content)) findings.push({ file, number, rule });
  }
  return findings;
}

function main() {
  try {
    const { values } = parseArgs({ options: {
      base: { type: 'string' }, head: { type: 'string' }, repo: { type: 'string' },
    } });
    const base = values.base ?? process.env.SECRET_BASE_SHA;
    const head = values.head ?? process.env.SECRET_HEAD_SHA;
    const repo = values.repo ?? process.cwd();
    if (!base?.trim() || !head?.trim() || !repo.trim() || base.startsWith('-') || head.startsWith('-')) {
      console.error('Expected non-empty --base, --head and --repo.');
      return 1;
    }
    const findings = checkPrSecrets({ repo, base, head });
    for (const { file, number, rule } of findings) {
      const path = file.replace(/[%:,\r\n]/g, char => encodeURIComponent(char));
      console.error(`::error file=${path},line=${number}::Potential secret detected (rule: ${rule})`);
    }
    if (findings.length) return 1;
    console.log('PR secret check passed.');
    return 0;
  } catch {
    // Git and argument errors can include input data.
    console.error('PR secret check failed. Verify --base, --head and --repo.');
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main();
}
