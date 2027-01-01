#!/usr/bin/env node
/**
 * Fails unless the committed consumer-swap evidence belongs to this package.
 *
 *   node scripts/check-swap-evidence.mjs [--base <commit this change starts from>]
 */
import { fileURLToPath } from 'node:url';
import { checkSwapEvidence } from './lib/swap-evidence.mjs';

const index = process.argv.indexOf('--base');
const baseRef = index >= 0 ? process.argv[index + 1] : undefined;
if (index >= 0 && !baseRef) throw new Error('--base needs a commit');
const { contents, reason, problems } = await checkSwapEvidence({ root: fileURLToPath(new URL('..', import.meta.url)), baseRef });
console.log(`[swap-evidence] package contents match: ${contents === 'required' ? 'checked' : 'N/A (not PASS)'} - ${reason}`);
if (problems.length) {
  const shown = problems.slice(0, 30);
  console.error([
    ...shown.map((problem) => `- ${problem}`),
    ...(problems.length > shown.length ? [`- and ${problems.length - shown.length} more`] : []),
    'Run the swap again on the committed tree; do not edit the evidence:',
    '  node scripts/consumer-contract/adr003-d1-runtime-harness-swap.mjs --consumer <checkout> --record',
  ].join('\n'));
  process.exitCode = 1;
} else console.log('[swap-evidence] OK');
