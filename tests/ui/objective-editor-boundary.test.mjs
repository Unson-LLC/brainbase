import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { validateFoundationDefinition } from '../../src/ontology-foundation.ts';
import { createObjectiveEditorController } from '../../ui/objective-editor.js';

const original = {
  id: 'objective-review', type: 'objective', revision: '1',
  meaning: '確認の負担を減らす', desiredState: '確認が一度で済む',
  adoptionState: 'draft', authorizedUses: ['draft'],
  acl: { ownerId: 'owner-1', visibility: 'private', readerIds: [], writerIds: ['owner-1'] },
  storage: 'ontology', provenance: [],
  scope: { subjectIds: ['owner-1'], validFrom: '2026-01-01T00:00:00.000Z' },
};

async function editObjective() {
  let definition = structuredClone(original);
  const readObjective = vi.fn(async () => ({ definition }));
  const controller = createObjectiveEditorController({
    canEdit: true, autoLoad: false,
    port: {
      readObjective,
      async updateObjective(id, expectedRevision, draft) {
        // The host validates the draft. The editor keeps rejected input for correction.
        const result = validateFoundationDefinition(draft, { use: 'draft' });
        if (!result.valid) throw Object.assign(new Error('入力を確認してください'), { issues: result.issues });
        definition = { ...draft, revision: String(Number(expectedRevision) + 1) };
        return { id, type: 'objective', revision: definition.revision };
      },
    },
  });
  await controller.selectObjective({ id: original.id });
  controller.beginEdit();
  return { controller, readObjective };
}

describe('objective edit boundaries', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-02-01T00:00:00Z'));
  });
  afterEach(() => { vi.useRealTimers(); });

  it.each(['', '   ', '\t\n', '　'])('keeps rejected meaning %j until cancel restores both fields', async (meaning) => {
    const { controller, readObjective } = await editObjective();
    const { state } = controller;
    const draft = { ...state.editor.draft, meaning, desiredState: '未保存の変更' };

    const result = await controller.saveObjective(draft);
    expect(result).toMatchObject({
      state: 'error_retryable',
      error: { issues: [expect.objectContaining({ path: 'meaning' })] },
    });
    expect(state.editor.draft).toMatchObject({ meaning, desiredState: '未保存の変更' });
    expect(state.selected).toMatchObject({ meaning: original.meaning, revision: '1' });

    controller.cancelEdit();
    expect(state.railMode).toBe('detail');
    expect(state.save).toEqual({ state: 'idle' });
    expect(state.editor.draft).toMatchObject(original);
    expect(readObjective).toHaveBeenCalledTimes(1);
  });

  it('verifies the new revision and uses its Japanese values for the next edit', async () => {
    const { controller, readObjective } = await editObjective();
    const changes = { meaning: '引き継ぎを簡単にする', desiredState: '担当者が迷わず作業を始められる' };
    const result = await controller.saveObjective({ ...controller.state.editor.draft, ...changes });

    expect(readObjective).toHaveBeenLastCalledWith(original.id, {}, '2');
    expect(result).toMatchObject({ state: 'verified', readback: { ...changes, revision: '2' } });
    controller.beginEdit();
    expect(controller.state.editor).toMatchObject({ expectedRevision: '2', draft: changes });
  });
});
