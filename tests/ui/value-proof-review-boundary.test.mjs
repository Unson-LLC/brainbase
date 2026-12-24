import { describe, expect, it, vi } from 'vitest';
import { createValueProofReviewUI } from '../../ui/value-proof-review.js';
import { collectText, FakeDocument, findAll } from './graph-ui-harness.mjs';
import { sourceBearingHome, sourceBearingProof, UX06_SOURCE } from './ux06-source-fixture.mjs';

async function openProof(proof, sourceReader) {
  const document = new FakeDocument();
  const rail = document.createElement('aside');
  const ui = createValueProofReviewUI({
    document,
    root: document.createElement('main'),
    rail,
    fetcher: async () => ({ ok: true, json: async () => sourceBearingHome(proof) }),
    sourceReader,
    autoLoad: false,
  });
  await ui.load();
  expect(ui.openDecision(proof.decision_attempt_id)).toBe(true);
  return rail;
}

function targets(rail) {
  return findAll(rail, (node) => node.className === 'bb-vpr-source-target');
}

function links(node) {
  return findAll(node, (child) => child.tagName === 'A');
}

describe('value proof basis navigation', () => {
  it('only links the confirmed digest when two basis entries share an entity ID', async () => {
    const proof = sourceBearingProof();
    const [entry] = proof.decision.basis;
    const other = { ...UX06_SOURCE, digest: 'sha256:other-fixture' };
    proof.decision.basis.push({ ...entry, source: other });
    const rail = await openProof(proof, async (source) => ({
      state: source.digest === UX06_SOURCE.digest ? 'available' : 'not_found',
    }));

    await vi.waitFor(() => expect(links(rail)).toHaveLength(1));
    const [confirmed, missing] = targets(rail);
    expect(links(confirmed)).toMatchObject([
      { textContent: '出典を開く', attributes: { href: '#graph?entity_id=project-atlas' } },
    ]);
    expect(collectText(missing)).toBe('project-atlas出典が見つかりません（未確認）');
    expect(links(missing)).toHaveLength(0);
  });

  it('keeps the recorded target as plain text when the source names another entity', async () => {
    const proof = sourceBearingProof();
    proof.decision.basis[0].entity_id = 'project-other';
    const reader = vi.fn(async () => ({ state: 'available' }));
    const rail = await openProof(proof, reader);

    expect(reader).not.toHaveBeenCalled();
    expect(targets(rail).map(collectText)).toEqual(['project-other']);
    expect(links(rail)).toHaveLength(0);
  });

  it('reports a missing reader even when the outcome is verified', async () => {
    const proof = sourceBearingProof({ outcome: { status: 'outcome_verified' } });
    const rail = await openProof(proof);

    expect(collectText(rail)).toContain('成果確認済み');
    expect(targets(rail).map(collectText)).toEqual(['project-atlas出典の読み取り先を確認できません（未確認）']);
    expect(links(rail)).toHaveLength(0);
  });
});
