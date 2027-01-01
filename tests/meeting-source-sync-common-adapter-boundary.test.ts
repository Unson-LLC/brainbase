import { describe, expect, it } from 'vitest';

import { createDefaultMeetingSourceSyncCommonAdapter } from '../src/meeting-source-sync-common-adapter.js';
import { stableMeetingSourceHash } from '../src/meeting-source-sync.js';

// Boundary cases for optional fields that a meeting source may omit, and for
// fields a provider sends explicitly as an empty value.  The existing adapter
// test only checks delegation, and the core test only checks that a missing
// updated_at becomes null; everything below is not covered elsewhere.
describe('meeting source sync common adapter: missing and explicitly empty optional fields', () => {
  const adapter = createDefaultMeetingSourceSyncCommonAdapter();

  it('fills documented defaults when every optional field is missing', () => {
    const artifact = adapter.normalizeSourceArtifact({ id: 'only-id' }, 'plaud');

    expect(artifact).toMatchObject({
      provider: 'plaud',
      external_id: 'only-id',
      title: 'Untitled meeting source',
      meeting_mode: 'unknown',
      started_at: null,
      ended_at: null,
      updated_at: null,
      participants: [],
      mcp_resource_uri: 'plaud:only-id',
      transcript_hash: null,
      has_text: false,
      source_text: '',
      source_text_kind: 'empty',
      source_text_length: 0,
      text_preview: '',
    });
    expect(artifact.raw_metadata).toEqual({
      calendar_event_id: null,
      source_url: null,
      slack_permalink: null,
      provider_role: 'offline_or_call_primary',
      source_text_kind: 'empty',
      provider_note_authoritative: false,
      provider_note_preview: null,
    });
    // Without a transcript the dedupe key falls back to the shape of the
    // default title, an empty minute bucket, and no participants.
    expect(artifact.dedupe_key).toBe(`shape:${stableMeetingSourceHash('untitled meeting source||')}`);
  });

  it('derives a stable resource URI and external id when no identifier is given', () => {
    const first = adapter.normalizeSourceArtifact({ title: 'No id' }, 'tactiq');
    const second = adapter.normalizeSourceArtifact({ title: 'No id' }, 'tactiq');

    expect(first.mcp_resource_uri).toMatch(/^tactiq:[0-9a-f]{16}$/);
    expect(first.external_id).toBe(stableMeetingSourceHash(`tactiq:${first.mcp_resource_uri}`).slice(0, 24));
    expect(second.mcp_resource_uri).toBe(first.mcp_resource_uri);
    expect(second.external_id).toBe(first.external_id);
  });

  it('treats explicit null like a missing field and falls through to the next alias or default', () => {
    const artifact = adapter.normalizeSourceArtifact({
      id: null,
      external_id: 'ext-1',
      title: null,
      meeting_title: null,
      name: 'Named by alias',
      text: null,
      transcript: 'from transcript alias',
      started_at: null,
      start_time: '2026-10-18T01:00:00.000Z',
      ended_at: null,
      updated_at: null,
      url: null,
      calendar_event_id: null,
      participants: null,
    }, 'tactiq');

    expect(artifact.external_id).toBe('ext-1');
    expect(artifact.mcp_resource_uri).toBe('tactiq:ext-1');
    expect(artifact.title).toBe('Named by alias');
    expect(artifact.source_text).toBe('from transcript alias');
    expect(artifact.started_at).toBe('2026-10-18T01:00:00.000Z');
    expect(artifact.ended_at).toBeNull();
    // updated_at falls back to the start time when nothing newer is given.
    expect(artifact.updated_at).toBe('2026-10-18T01:00:00.000Z');
    expect(artifact.participants).toEqual([]);
    expect(artifact.raw_metadata.source_url).toBeNull();
    expect(artifact.raw_metadata.calendar_event_id).toBeNull();
  });

  it('keeps an explicit empty string instead of falling back to an alias or default', () => {
    const artifact = adapter.normalizeSourceArtifact({
      id: 'empty-values',
      title: '',
      name: 'ignored alias',
      text: '',
      transcript: 'ignored alias',
      started_at: '',
      ended_at: '',
      meeting_mode: '',
    }, 'tactiq');

    expect(artifact.title).toBe('');
    expect(artifact.source_text).toBe('');
    expect(artifact.has_text).toBe(false);
    expect(artifact.source_text_kind).toBe('empty');
    expect(artifact.started_at).toBe('');
    expect(artifact.ended_at).toBe('');
    // An empty started_at is not a usable timestamp, so updated_at stays null.
    expect(artifact.updated_at).toBeNull();
    expect(artifact.meeting_mode).toBe('unknown');
  });

  it('turns a blank updated_at into null without falling back to created_at', () => {
    const artifact = adapter.normalizeSourceArtifact({
      id: 'blank-updated',
      updated_at: '   ',
      created_at: '2026-10-18T01:00:00.000Z',
    }, 'plaud');

    expect(artifact.updated_at).toBeNull();
    expect(artifact.started_at).toBe('2026-10-18T01:00:00.000Z');
  });

  it('collapses whitespace-only text to an empty transcript and reports a provider note separately', () => {
    const artifact = adapter.normalizeSourceArtifact({
      id: 'note-only',
      text: ' \n\t \r\n ',
      summary: '  Provider   summary  ',
    }, 'plaud');

    expect(artifact.source_text).toBe('');
    expect(artifact.transcript_hash).toBeNull();
    expect(artifact.has_text).toBe(false);
    expect(artifact.source_text_kind).toBe('provider_note_available');
    expect(artifact.raw_metadata.source_text_kind).toBe('provider_note_available');
    expect(artifact.raw_metadata.provider_note_preview).toBe('Provider summary');
    expect(artifact.raw_metadata.provider_note_authoritative).toBe(false);
  });

  it('ignores a participants value that is not an array', () => {
    const artifact = adapter.normalizeSourceArtifact({ id: 'bad-participants', participants: 'Alice, Bob' }, 'tactiq');

    expect(artifact.participants).toEqual([]);
  });

  it('keeps an empty transcript array string as non-transcript text', () => {
    const artifact = adapter.normalizeSourceArtifact({ id: 'empty-segments', text: '[]' }, 'tactiq');

    expect(artifact.source_text).toBe('[]');
    expect(artifact.has_text).toBe(true);
    expect(artifact.source_text_kind).toBe('transcript');
  });

  it('dedupes two artifacts that both lack text, start time, and participants by title shape', () => {
    const tactiq = adapter.normalizeSourceArtifact({ id: 't-1', title: '  Same   Title ' }, 'tactiq');
    const plaud = adapter.normalizeSourceArtifact({ id: 'p-1', title: 'same title' }, 'plaud');

    const clusters = adapter.dedupeSourceArtifacts([plaud, tactiq]);

    expect(clusters).toHaveLength(1);
    expect(clusters[0].dedupe_key).toBe(`shape:${stableMeetingSourceHash('same title||')}`);
    // With unknown meeting mode, Tactiq ranks above Plaud.
    expect(clusters[0].primary_source.external_id).toBe('t-1');
    expect(clusters[0].providers).toEqual(['tactiq', 'plaud']);
    expect(clusters[0].started_at).toBeNull();
    expect(clusters[0].meeting_mode).toBe('unknown');
  });
});
