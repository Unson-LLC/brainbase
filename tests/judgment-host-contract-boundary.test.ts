import { describe, expect, it } from 'vitest';
import {
  normalizeJudgmentHostResult,
  runManagedJudgmentTurn,
  type JudgmentHostToolResult,
  type JudgmentManagementResult,
} from '../src/judgment-host-contract.js';

function managedReceipt(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    resolution_id: 'res-1',
    host_binding: { status: 'managed' },
    ...extra,
  };
}

function expectUnmanaged(result: JudgmentManagementResult, reason: string): void {
  expect(result).toEqual({
    management_status: 'unmanaged',
    reason,
    warning: `Judgment Resolver is unmanaged (${reason}); model generation must not begin.`,
    receipt: null,
  });
}

describe('normalizeJudgmentHostResult: structured receipts', () => {
  it('returns managed with the same receipt object for a valid ok result', () => {
    const data = managedReceipt({ active_node_definitions: [] });
    const result = normalizeJudgmentHostResult({ status: 'ok', data });
    expect(result).toEqual({
      management_status: 'managed',
      reason: 'verified_judgment_receipt',
      warning: '',
      receipt: data,
    });
    expect(result.receipt).toBe(data);
  });

  it('ignores an error code when the ok result carries a managed receipt', () => {
    const data = managedReceipt();
    const result = normalizeJudgmentHostResult({ status: 'ok', data, error: { code: 'ignored' } });
    expect(result.management_status).toBe('managed');
    expect(result.reason).toBe('verified_judgment_receipt');
  });

  it('does not trust a managed receipt when status is not ok', () => {
    const data = managedReceipt();
    expectUnmanaged(normalizeJudgmentHostResult({ status: 'error', data }), 'judgment_resolver_unavailable');
    expectUnmanaged(normalizeJudgmentHostResult({ status: 'unavailable', data }), 'judgment_resolver_unavailable');
  });
});

describe('normalizeJudgmentHostResult: string and malformed data fallbacks', () => {
  const malformed: Array<[string, unknown]> = [
    ['undefined data', undefined],
    ['null data', null],
    ['string data', 'res-1'],
    ['JSON string data', JSON.stringify(managedReceipt())],
    ['number data', 42],
    ['boolean data', true],
    ['array data', [managedReceipt()]],
    ['empty object', {}],
    ['missing resolution_id', { host_binding: { status: 'managed' } }],
    ['numeric resolution_id', { resolution_id: 1, host_binding: { status: 'managed' } }],
    ['missing host_binding', { resolution_id: 'res-1' }],
    ['null host_binding', { resolution_id: 'res-1', host_binding: null }],
    ['string host_binding', { resolution_id: 'res-1', host_binding: 'managed' }],
    ['array host_binding', { resolution_id: 'res-1', host_binding: [{ status: 'managed' }] }],
    ['unmanaged host_binding status', { resolution_id: 'res-1', host_binding: { status: 'unmanaged' } }],
    ['upper-case host_binding status', { resolution_id: 'res-1', host_binding: { status: 'MANAGED' } }],
  ];

  for (const [label, data] of malformed) {
    it(`falls back to judgment_receipt_missing for ok with ${label}`, () => {
      expectUnmanaged(normalizeJudgmentHostResult({ status: 'ok', data }), 'judgment_receipt_missing');
    });
  }

  it('prefers the host error code over the default reason', () => {
    expectUnmanaged(
      normalizeJudgmentHostResult({ status: 'ok', data: null, error: { code: 'receipt_expired' } }),
      'receipt_expired',
    );
    expectUnmanaged(
      normalizeJudgmentHostResult({ status: 'error', error: { code: 'resolver_timeout' } }),
      'resolver_timeout',
    );
  });

  it('keeps an empty error code instead of replacing it with a default', () => {
    expectUnmanaged(normalizeJudgmentHostResult({ status: 'unavailable', error: { code: '' } }), '');
  });

  it('uses judgment_resolver_unavailable for non-ok results without an error code', () => {
    expectUnmanaged(normalizeJudgmentHostResult({ status: 'error' }), 'judgment_resolver_unavailable');
    expectUnmanaged(normalizeJudgmentHostResult({ status: 'unavailable' }), 'judgment_resolver_unavailable');
  });

  it('treats an unknown status value as unavailable', () => {
    const result = normalizeJudgmentHostResult({
      status: 'pending',
      data: managedReceipt(),
    } as unknown as JudgmentHostToolResult);
    expectUnmanaged(result, 'judgment_resolver_unavailable');
  });
});

describe('runManagedJudgmentTurn: continue boundary', () => {
  it('continues with the receipt and its active node definitions', async () => {
    const nodes = [{ id: 'node-a' }, { id: 'node-b' }];
    const receipt = managedReceipt({ active_node_definitions: nodes });
    const seen: unknown[] = [];
    const result = await runManagedJudgmentTurn({
      resolve: async () => ({
        management_status: 'managed',
        reason: 'verified_judgment_receipt',
        warning: 'stale warning',
        receipt,
      }),
      continueTurn: (context) => {
        seen.push(context);
        return 'model-output';
      },
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toEqual({ receipt, activeNodeDefinitions: nodes });
    expect((seen[0] as { receipt: unknown }).receipt).toBe(receipt);
    expect((seen[0] as { activeNodeDefinitions: unknown }).activeNodeDefinitions).toBe(nodes);
    expect(result).toEqual({
      management_status: 'managed',
      reason: 'verified_judgment_receipt',
      warning: '',
      receipt,
      execution_status: 'continued',
      output: 'model-output',
    });
  });

  it('awaits an async continueTurn and accepts an empty active node list', async () => {
    const receipt = managedReceipt({ active_node_definitions: [] });
    const result = await runManagedJudgmentTurn({
      resolve: async () => normalizeJudgmentHostResult({ status: 'ok', data: receipt }),
      continueTurn: async ({ activeNodeDefinitions }) => ({ count: activeNodeDefinitions.length }),
    });
    expect(result.execution_status).toBe('continued');
    expect(result.output).toEqual({ count: 0 });
  });
});

describe('runManagedJudgmentTurn: stop boundary', () => {
  it('stops without calling continueTurn when resolution is unmanaged', async () => {
    let calls = 0;
    const management = normalizeJudgmentHostResult({ status: 'unavailable' });
    const result = await runManagedJudgmentTurn({
      resolve: async () => management,
      continueTurn: () => {
        calls += 1;
        return 'never';
      },
    });
    expect(calls).toBe(0);
    expect(result).toEqual({ ...management, execution_status: 'stopped', output: null });
  });

  it('stops when the status claims managed but the receipt is null', async () => {
    let calls = 0;
    const result = await runManagedJudgmentTurn({
      resolve: async () => ({ management_status: 'managed', reason: 'r', warning: 'w', receipt: null }),
      continueTurn: () => {
        calls += 1;
      },
    });
    expect(calls).toBe(0);
    expect(result).toEqual({
      management_status: 'managed',
      reason: 'r',
      warning: 'w',
      receipt: null,
      execution_status: 'stopped',
      output: null,
    });
  });

  it('stops when the status is unmanaged even if a receipt is present', async () => {
    let calls = 0;
    const receipt = managedReceipt({ active_node_definitions: [] });
    const result = await runManagedJudgmentTurn({
      resolve: async () => ({ management_status: 'unmanaged', reason: 'r', warning: 'w', receipt }),
      continueTurn: () => {
        calls += 1;
      },
    });
    expect(calls).toBe(0);
    expect(result.execution_status).toBe('stopped');
    expect(result.output).toBeNull();
  });

  const badNodes: Array<[string, unknown]> = [
    ['missing', undefined],
    ['null', null],
    ['object', { id: 'node-a' }],
    ['string', '[]'],
  ];

  for (const [label, value] of badNodes) {
    it(`stops with judgment_active_node_definitions_missing when active nodes are ${label}`, async () => {
      let calls = 0;
      const receipt = managedReceipt(value === undefined ? {} : { active_node_definitions: value });
      const result = await runManagedJudgmentTurn({
        resolve: async () => normalizeJudgmentHostResult({ status: 'ok', data: receipt }),
        continueTurn: () => {
          calls += 1;
        },
      });
      expect(calls).toBe(0);
      expect(result).toEqual({
        management_status: 'unmanaged',
        execution_status: 'stopped',
        reason: 'judgment_active_node_definitions_missing',
        warning: 'Judgment Resolver receipt has no active node definitions; model generation must not begin.',
        receipt: null,
        output: null,
      });
    });
  }
});

describe('runManagedJudgmentTurn: exception boundary', () => {
  it('propagates a rejection from resolve without calling continueTurn', async () => {
    let calls = 0;
    await expect(
      runManagedJudgmentTurn({
        resolve: async () => {
          throw new Error('resolve failed');
        },
        continueTurn: () => {
          calls += 1;
        },
      }),
    ).rejects.toThrow('resolve failed');
    expect(calls).toBe(0);
  });

  it('propagates a synchronous throw from continueTurn', async () => {
    await expect(
      runManagedJudgmentTurn({
        resolve: async () => normalizeJudgmentHostResult({
          status: 'ok',
          data: managedReceipt({ active_node_definitions: [] }),
        }),
        continueTurn: () => {
          throw new Error('sync continue failed');
        },
      }),
    ).rejects.toThrow('sync continue failed');
  });

  it('propagates a rejection from an async continueTurn', async () => {
    await expect(
      runManagedJudgmentTurn({
        resolve: async () => normalizeJudgmentHostResult({
          status: 'ok',
          data: managedReceipt({ active_node_definitions: [] }),
        }),
        continueTurn: async () => {
          throw new Error('async continue failed');
        },
      }),
    ).rejects.toThrow('async continue failed');
  });
});
