import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';

import { frameApplicationMetadata, frameReadMetadata } from '../src/judgment-frame-evidence.js';

const digest = (value: string) => `sha256:${createHash('sha256').update(value).digest('hex')}`;
const catalog_digest = digest('catalog');
const cost = { kind: 'objective', ref: 'obj_cost', why: '費用を抑える' };
const time = { kind: 'objective', ref: 'obj_time', why: '納期を守る' };
const selections = [cost, time];
const records = selections.map(({ kind, ref, why }) => ({
  kind, ref, body: why, body_digest: digest(why), version: '1', version_source: 'graph',
  applicability_scope: '計画', applicability_scope_source: 'graph',
}));
const read = { schema_version: 'brainbase-judgment-frame-read-v1', catalog_digest, records };

describe('複数の出典を選んだ判断の根拠', () => {
  it('要求した2件を順不同で受け付け、片方の本文が二度返ったら拒否する', () => {
    const request = { catalog_digest, selections };
    expect(frameReadMetadata({ ...read, records: [records[1], records[0]] }, request)).toEqual({
      catalog_digest,
      records: [time, cost].map(({ kind, ref, why }) => ({
        kind, ref, body_digest: digest(why), version: '1', version_source: 'graph',
        applicability_scope_source: 'graph',
      })),
    });
    expect(frameReadMetadata({ ...read, records: [records[0], { ...records[0] }] }, request)).toBeNull();
  });

  const frame = { selections, chosen_option: 'A' };
  const costUse = { ref: cost.ref, role: 'criterion', note: '予算内' };
  const timeUse = { ref: time.ref, role: 'criterion', note: '期限内' };
  const apply = (uses: unknown) => frameApplicationMetadata(frame, {
    ...frame, none: { philosophy: '対象外', model: '対象外' },
    options: [{ label: 'A', uses }],
  });

  it('両方の根拠があれば各適用文のダイジェストを残す', () => {
    expect(apply([costUse, timeUse])).toMatchObject({
      application_complete: true,
      applications: [
        { kind: 'objective', ref: cost.ref, role: 'criterion', note_digest: digest(costUse.note) },
        { kind: 'objective', ref: time.ref, role: 'criterion', note_digest: digest(timeUse.note) },
      ],
    });
  });

  it.each([
    { reason: '根拠が未添付', uses: undefined },
    { reason: '片方の根拠のみ', uses: [costUse] },
    { reason: '同じ出典の根拠が二つ', uses: [costUse, { ...costUse, note: '追加費用なし' }] },
    { reason: '片方の適用文が空白', uses: [costUse, { ...timeUse, note: '  ' }] },
  ])('$reason の場合は未完了とし、部分的な適用も残さない', ({ uses }) => {
    expect(apply(uses)).toMatchObject({ application_complete: false, applications: [] });
  });
});
