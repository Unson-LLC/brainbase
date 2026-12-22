import {
  executeFactoryStallCandidateDAG, N1, N2, N3,
  type CandidateN1Output, type CandidateN2Output, type CandidateN3Output,
} from './factory-stall-candidate-dag.js';

/** One read-only sensor tick. data.json selects its sibling stall.json. */
export async function auditFactoryStall(source: string) {
  const url = new URL(source);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('factory:stall requires an HTTP(S) URL without credentials');
  }
  if (!/\/(data|stall)\.json$/.test(url.pathname)) {
    throw new Error('factory:stall requires a data.json or stall.json URL');
  }
  url.pathname = url.pathname.replace(/data\.json$/, 'stall.json');
  url.hash = '';
  const response = await fetch(url, { signal: AbortSignal.timeout(20_000), cache: 'no-store' });
  if (!response.ok) throw new Error(`stall sensor HTTP ${response.status}`);
  const sensor = await response.json();
  // Use the actual audit time, never the sensor's timestamp: stale data must halt.
  const epoch = Math.floor(Date.now() / 1000);
  const observedAt = new Date(epoch * 1000).toISOString();
  const record = await executeFactoryStallCandidateDAG({
    schema_version: 'factory.stall.measure_classify_input.v1',
    factory_snapshot: {
      schema_version: 'factory.stall.raw_snapshot.v1',
      observed_at: observedAt, observed_at_epoch: epoch,
      factory_metrics: {}, entities: [], source_errors: [],
    },
    stall_sensor: sensor, stage_bindings: [], incoming_notification: null,
  });
  const output = (id: string) => {
    const node = record.nodes.find(row => row.node_id === id);
    if (!node?.output) throw new Error(`missing DAG output: ${id}`);
    return node.output;
  };
  return {
    schema_version: 'factory.stall.audit.v1',
    sensor_url: url.href, audited_at: observedAt,
    measurement_scope: 'stage_sensor_only',
    run_id: record.run_id,
    n1: output(N1) as CandidateN1Output,
    n2: output(N2) as CandidateN2Output,
    n3: output(N3) as CandidateN3Output,
  };
}
