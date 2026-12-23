import { expect, test, vi } from 'vitest';
import { createMeetingMinutesLineageExtension } from '../../ui/meeting-minutes-lineage-http.js';
import { FakeDocument } from './world-canvas-harness.mjs';

test('shows enabled lineage actions for a selected version and clears them when deselected', async () => {
  const document = new FakeDocument();
  const root = document.createElement('div');
  const host = {
    document,
    root,
    detail: { meeting: { meeting_id: 'meeting-1' } },
    documentRecord: { minutes_id: 'minutes-1' },
  };
  const fetcher = vi.fn(async (_path, init) => ({
    evidence: JSON.parse(init.body).reference,
    candidates: [
      { candidate: { id: 'pending', kind: 'task' }, confirmationStatus: 'unconfirmed' },
      { candidate: { id: 'decision', kind: 'judgment' }, confirmationStatus: 'confirmed' },
      { candidate: { id: 'task', kind: 'task' }, confirmationStatus: 'confirmed' },
    ],
    corrections: [],
  }));
  const extension = createMeetingMinutesLineageExtension({ fetcher });
  const view = extension.mount({ ...host, version: { version_id: 'version-1' } });
  await vi.waitFor(() => expect(view.state.status).toBe('available'));

  const buttons = root.querySelectorAll('button');
  expect(buttons.map(button => button.textContent)).toEqual([
    '候補を作成', '確認する', '判断として採用', 'Taskとして採用',
  ]);
  for (const button of buttons) {
    expect(button.hidden).toBe(false);
    expect(button.disabled).toBe(false);
  }
  expect(root.querySelector('.bb-mml-notice')).toBeNull();
  expect(fetcher).toHaveBeenCalledTimes(1);

  expect(extension.mount(host)).toBeNull();
  expect(root.querySelectorAll('button')).toHaveLength(0);
  expect(root.querySelector('form')).toBeNull();
  expect(root.textContent).toBe('選択した議事録版の根拠を確認できないため、判断・Taskを操作できません。');
  expect(fetcher).toHaveBeenCalledTimes(1);
});
