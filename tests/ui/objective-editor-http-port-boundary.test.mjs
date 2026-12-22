import { describe, it, expect } from 'vitest';
import {
  OBJECTIVE_EDITOR_HTTP_PORT_VERSION,
  OBJECTIVE_AUTHORITY_FIELDS,
  ObjectiveEditorHttpError,
  stripObjectiveAuthorityFields,
  createObjectiveEditorHttpPort,
} from '../../ui/objective-editor-http-port.js';

describe('stripObjectiveAuthorityFields', () => {
  it('removes host-owned keys only at the top level without changing the draft', () => {
    const metadata = Object.freeze({ scope: 'chapter', role: 'example' });
    const domain = { id: 'focus', meaning: 'Read daily', metadata };
    const authority = Object.fromEntries(OBJECTIVE_AUTHORITY_FIELDS.map(key => [key, 'host']));
    const draft = Object.freeze({ ...domain, ...authority });

    const stripped = stripObjectiveAuthorityFields(draft);

    expect(stripped).toStrictEqual(domain);
    expect(stripped.metadata).toBe(metadata);
    expect(draft).toStrictEqual({ ...domain, ...authority });
  });

  it('passes non-record inputs through unchanged', () => {
    for (const value of [null, undefined, false, 0, 'draft', [{ acl: 'keep' }]]) {
      expect(stripObjectiveAuthorityFields(value)).toBe(value);
    }
  });
});

describe('Objective editor injected fetcher', () => {
  it('posts domain data with a custom token header and returns the parsed response', async () => {
    const calls = [];
    const saved = { ref: { id: 'focus', revision: '1' } };
    const port = createObjectiveEditorHttpPort({
      basePath: '/local///',
      tokenHeader: 'X-Write-Token',
      token: 'test-token',
      fetcher: async (path, init) => {
        calls.push({ path, init });
        return { ok: true, status: 201, json: async () => saved };
      },
    });
    expect(port.contractVersion).toBe(OBJECTIVE_EDITOR_HTTP_PORT_VERSION);
    const draft = Object.freeze({
      id: 'focus', acl: [], ownerId: 'owner', owner_id: 'owner',
      authorizedUses: [], authorized_uses: [], workspace_id: 'space', permissions: [],
    });
    await expect(port.createObjective(draft)).resolves.toEqual(saved);
    expect(calls).toHaveLength(1);
    const [{ path, init }] = calls;
    expect(path).toBe('/local/objectives');
    expect(init.method).toBe('POST');
    expect(init.headers).toEqual({ 'Content-Type': 'application/json', 'X-Write-Token': 'test-token' });
    expect(JSON.parse(init.body)).toStrictEqual({ id: 'focus' });
  });

  it('preserves HTTP error details and the current revision on conflict', async () => {
    const error = { code: 'revision_conflict', message: 'Stale draft', currentRevision: '2' };
    const port = createObjectiveEditorHttpPort({
      fetcher: async () => ({ ok: false, status: 409, json: async () => ({ error }) }),
    });
    const update = port.updateObjective('focus', '1', { id: 'focus' });
    await expect(update).rejects.toBeInstanceOf(ObjectiveEditorHttpError);
    await expect(update).rejects.toMatchObject({
      code: 'revision_conflict', status: 409, statusCode: 409, currentRevision: '2', detail: 'Stale draft',
    });
  });

  it.each([
    [200, 'invalid_response'],
    [502, 'http_502'],
  ])('maps a non-JSON HTTP %i response to %s', async (status, code) => {
    const port = createObjectiveEditorHttpPort({
      fetcher: async () => ({
        ok: status === 200,
        status,
        json: async () => { throw new SyntaxError('Expected JSON'); },
      }),
    });
    const list = port.listObjectives();
    await expect(list).rejects.toBeInstanceOf(ObjectiveEditorHttpError);
    await expect(list).rejects.toMatchObject({ code, status, statusCode: status, currentRevision: null, detail: null });
  });

  it('distinguishes a rejected fetch from an HTTP response', async () => {
    const port = createObjectiveEditorHttpPort({
      fetcher: async () => { throw new TypeError('offline'); },
    });
    await expect(port.listObjectives()).rejects.toMatchObject({ code: 'network_error', status: 0, statusCode: 0 });
  });
});
