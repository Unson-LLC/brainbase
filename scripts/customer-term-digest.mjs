// Match customer identifiers without publishing them: the ledger stores digests only.
// To add a term: printf '%s' "$TERM" | node scripts/customer-term-digest.mjs
// Digests hide names from readers and search; they do not resist guessing a known name.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const BASE = 16777619;

function sha256(term) {
  return createHash('sha256').update(`brainbase-customer-term:v1:${term}`).digest('hex');
}

export function termDigest(rawTerm) {
  const term = rawTerm.trim().toLowerCase();
  if (!term) throw new Error('term is empty');
  let fingerprint = 0;
  for (let i = 0; i < term.length; i += 1) {
    fingerprint = (Math.imul(fingerprint, BASE) + term.charCodeAt(i)) >>> 0;
  }
  return { length: term.length, fingerprint, sha256: sha256(term) };
}

// A rolling fingerprint finds candidates in one pass; SHA-256 confirms them.
export function containsTerm(rawText, { length, fingerprint, sha256: expected }) {
  const text = rawText.toLowerCase();
  let leading = 1;
  for (let i = 0; i < length; i += 1) leading = Math.imul(leading, BASE);
  let rolling = 0;
  for (let i = 0; i < text.length; i += 1) {
    rolling = (Math.imul(rolling, BASE) + text.charCodeAt(i)) | 0;
    if (i >= length) rolling = (rolling - Math.imul(leading, text.charCodeAt(i - length))) | 0;
    if (i >= length - 1 && (rolling >>> 0) === fingerprint
      && sha256(text.slice(i - length + 1, i + 1)) === expected) return true;
  }
  return false;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  console.log(JSON.stringify(termDigest(readFileSync(0, 'utf8'))));
}
