import { describe, expect, it, vi } from 'vitest';
import { nativeMeetingMinutesVersionReference } from '../src/meeting-minutes-lineage-adapters.js';
import {
  createMeetingMinutesLineageCorrectionHook,
  type MeetingMinutesLineageCorrectionHookOptions,
  type MeetingMinutesLineageVersionSavedEvent,
} from '../src/meeting-minutes-lineage-lifecycle.js';
import type { MinutesVersionReference } from '../src/meeting-minutes-lineage.js';

const previousVersion = { meeting_id: 'meeting', minutes_id: 'minutes', version_id: 'v1' };
const replacementVersion = { ...previousVersion, version_id: 'v2', predecessor_version_id: 'v1' };
const event: MeetingMinutesLineageVersionSavedEvent = {
  previousVersion,
  replacementVersion,
  access: { principal: 'editor', scope: 'synthetic' },
  actor: { type: 'person', id: 'editor' },
  reason: 'Correct the date',
};

async function rejectBeforeWrite(
  input: Partial<MeetingMinutesLineageVersionSavedEvent>,
  code: string,
  referenceFor?: MeetingMinutesLineageCorrectionHookOptions['referenceFor'],
) {
  const markCorrection = vi.fn();
  const hook = createMeetingMinutesLineageCorrectionHook({ store: { markCorrection }, referenceFor });
  // Incomplete host payloads can arrive at runtime.
  const result = await hook.onVersionSaved(input as MeetingMinutesLineageVersionSavedEvent);
  expect(result).toMatchObject({ status: 'failed', error: { code } });
  expect(markCorrection).not.toHaveBeenCalled();
  return result;
}

describe('saved minutes correction boundaries', () => {
  for (const side of ['previousVersion', 'replacementVersion'] as const) {
    it(`rejects a missing ${side}`, async () => {
      await rejectBeforeWrite({ ...event, [side]: undefined }, 'invalid_input');
    });

    it.each(['meeting_id', 'minutes_id', 'version_id'])('rejects blank ' + side + '.%s', async (field) => {
      const result = await rejectBeforeWrite({
        ...event,
        [side]: { ...event[side], [field]: ' \t ' },
      }, 'invalid_input');
      // A mismatched pair could otherwise mask a missing field check.
      expect(result).toMatchObject({ error: { message: `${side}.${field} is required` } });
    });

    it(`isolates a referenceFor exception for ${side}`, async () => {
      const other = side === 'previousVersion' ? 'replacementVersion' : 'previousVersion';
      const result = await rejectBeforeWrite(event, 'integrity_mismatch', (record) => {
        if (record.version_id === event[side].version_id) throw new Error('private adapter detail');
        return nativeMeetingMinutesVersionReference(record);
      });
      expect(result.retry[side].versionId).toBe(side === 'previousVersion' ? 'invalid-previous' : 'invalid-replacement');
      expect(result.retry[other]).toEqual(nativeMeetingMinutesVersionReference(event[other]));
      expect(JSON.stringify(result)).not.toContain('private adapter detail');
    });

    it.each([
      ['meetingId', { meetingId: ' ' }],
      ['minutesId', { minutesId: ' ' }],
      ['versionId', { versionId: ' ' }],
      ['contentDigest', { contentDigest: 42 }],
      ['provenance', { provenance: null }],
      ['providerKind', { provenance: { providerId: 'test' } }],
      ['providerId', { provenance: { providerKind: 'test' } }],
    ] as const)(`rejects invalid ${side} reference field %s`, async (_, patch) => {
      await rejectBeforeWrite(event, 'integrity_mismatch', (record) => {
        const ref = nativeMeetingMinutesVersionReference(record);
        return record.version_id === event[side].version_id
          ? { ...ref, ...patch } as MinutesVersionReference
          : ref;
      });
    });
  }

  it.each([
    ['another minutes document', { minutes_id: 'other' }],
    ['the same version', { version_id: 'v1' }],
    ['a missing predecessor', { predecessor_version_id: undefined }],
    ['a different predecessor', { predecessor_version_id: 'v0' }],
  ] as const)('rejects %s', async (_, patch) => {
    await rejectBeforeWrite({ ...event, replacementVersion: { ...replacementVersion, ...patch } }, 'invalid_input');
  });

  it('requires a nonblank access principal', async () => {
    await rejectBeforeWrite({ ...event, access: { ...event.access, principal: ' \t' } }, 'authorization_denied');
  });

  it('requires a nonblank actor ID', async () => {
    await rejectBeforeWrite({ ...event, actor: { ...event.actor, id: ' \t' } }, 'invalid_input');
  });

  it('requires a nonblank reason', async () => {
    await rejectBeforeWrite({ ...event, reason: ' \n' }, 'invalid_input');
  });

  it('returns a public retryable failure without exposing an unexpected store error', async () => {
    const markCorrection = vi.fn().mockRejectedValue(new Error('private store detail'));
    const hook = createMeetingMinutesLineageCorrectionHook({ store: { markCorrection } });
    const result = await hook.onVersionSaved(event);
    expect(markCorrection).toHaveBeenCalledOnce();
    expect(result).toMatchObject({
      status: 'failed',
      error: { code: 'provider_unavailable', message: expect.stringContaining('Retry') },
    });
    expect(JSON.stringify(result)).not.toContain('private store detail');
    expect(result.retry).not.toHaveProperty('access');
    expect(result.retry).not.toHaveProperty('actor');
  });

  it('derives retry identity from both exact references regardless of nested key order', async () => {
    const store = { markCorrection: vi.fn().mockRejectedValue(new Error('offline')) };
    const hook = createMeetingMinutesLineageCorrectionHook({ store });
    const reordered = createMeetingMinutesLineageCorrectionHook({
      store,
      referenceFor(record) {
        const { provenance, ...ref } = nativeMeetingMinutesVersionReference(record);
        const { revision, providerId, providerKind } = provenance;
        return { provenance: { revision, providerId, providerKind }, ...ref };
      },
    });
    const first = await hook.onVersionSaved(event);
    const second = await reordered.onVersionSaved(event);
    expect(first.retry.id).toMatch(/^meeting-minutes:correction:sha256:[a-f0-9]{64}$/);
    expect(first.retry.idempotencyKey).toBe(first.retry.id);
    expect(second.retry).toEqual(first.retry);
    for (const side of ['previousVersion', 'replacementVersion'] as const) {
      const changed = await hook.onVersionSaved({
        ...event,
        [side]: { ...event[side], body_digest: 'sha256:changed' },
      });
      expect(changed.retry.id).not.toBe(first.retry.id);
      expect(changed.retry.idempotencyKey).not.toBe(first.retry.idempotencyKey);
    }
    expect(store.markCorrection).toHaveBeenCalledTimes(4);
  });
});
