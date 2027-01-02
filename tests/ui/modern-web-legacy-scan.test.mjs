import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const packageJson = createRequire(import.meta.url).resolve('modern-web-guidance/package.json');
const cli = join(dirname(packageJson), 'skills', 'modern-web-guidance', 'modern-web.mjs');
// The scanner needs Node 22+. The Node 20 job runs only the integration suite, not this file.
const supported = Number(process.versions.node.split('.')[0]) >= 22;

// The generated Three.js bundle retains upstream behavior. Pin the three
// reviewed findings to their rule, location and source line so new ones fail.
const vendorFindings = [
  'js/error-cause: ui/world/world-vendor.js:5 1eb83b4c5ccb352dc03509f25de0fa6cebeddf44741fc131b94afb4de0345a5a',
  'js/structured-clone: ui/world/world-vendor.js:1 5cd7ec637ac9cd5f69f98ba673d59eae59f35641df7b1f476bf19a71b0b71b1a',
  'js/structured-clone: ui/world/world-vendor.js:5 1eb83b4c5ccb352dc03509f25de0fa6cebeddf44741fc131b94afb4de0345a5a',
];

function scanUi() {
  const directory = mkdtempSync(join(tmpdir(), 'brainbase-modern-web-'));
  const reportPath = join(directory, 'report.json');
  try {
    // The CLI exits immediately after writing stdout. A regular file receives
    // the full JSON synchronously even when a piped write would be truncated.
    const reportFd = openSync(reportPath, 'w');
    try {
      execFileSync(process.execPath, [cli, 'legacy-scan', 'ui', '--json', '--max-files', '0'], {
        cwd: root,
        env: { ...process.env, DISABLE_TELEMETRY: '1' },
        stdio: ['ignore', reportFd, 'inherit'],
      });
    } finally {
      closeSync(reportFd);
    }
    return JSON.parse(readFileSync(reportPath, 'utf8'));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

describe('ui/ legacy web pattern scan', () => {
  // Deterministic rules cover about 20% of the guidance; the rest is applied through the project skill.
  it.skipIf(!supported)('finds no new legacy patterns', () => {
    const report = scanUi();
    expect(report.scannedFileCount).toBeGreaterThan(0);
    expect(report.truncatedByMaxFiles).not.toBe(true);
    const findings = report.guides.flatMap(guide => guide.rules.flatMap(rule =>
      rule.findings.map(finding => {
        const location = `${rule.ruleId}: ui/${finding.file}:${finding.line}`;
        return finding.file === 'world/world-vendor.js'
          ? `${location} ${createHash('sha256').update(finding.lineContent).digest('hex')}`
          : location;
      })));
    expect(findings, 'Run `npx modern-web-guidance retrieve <guide-id>` and apply the guide, or keep a feature-detected fallback.').toEqual(vendorFindings);
    expect(report.totalFindings).toBe(vendorFindings.length);
  }, 360_000);
});
