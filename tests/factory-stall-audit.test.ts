import { createServer } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import fixture from './fixtures/factory-stall-sensor/observation.json';
import { sealStallSensor } from '../src/factory-stall-candidate-dag.js';
import { runCli } from '../src/cli.js';

const servers: ReturnType<typeof createServer>[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map(server => new Promise<void>((resolve, reject) => {
    server.closeAllConnections();
    server.close(error => error ? reject(error) : resolve());
  })));
});

function sensor(age = 0) {
  const body = structuredClone(fixture);
  body.collected_at_epoch = Math.floor(Date.now() / 1000) - age;
  body.stage_metrics.forEach(row => { row.observed_at = body.collected_at_epoch; });
  return sealStallSensor(body);
}

async function endpoint(body: unknown, status = 200) {
  const paths: string[] = [];
  const server = createServer((req, res) => {
    paths.push(req.url!);
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(typeof body === 'string' ? body : JSON.stringify(body));
  });
  servers.push(server);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as { port: number };
  return { url: `http://127.0.0.1:${address.port}/stall.json`, paths };
}

async function cli(url?: string) {
  let stdout = '', stderr = '';
  const code = await runCli(['factory:stall', ...(url ? ['--url', url] : [])], {
    stdout: { write: chunk => { stdout += chunk; } },
    stderr: { write: chunk => { stderr += chunk; } },
  });
  return { code, stderr, stdout, result: stdout ? JSON.parse(stdout) : null };
}

describe('factory:stall HTTP CLI', () => {
  it.each(['stall.json', 'data.json'])('%s URL から全工程を測り、分類して最大の詰まりを返す', async filename => {
    const { url, paths } = await endpoint(sensor());
    const { code, result, stderr } = await cli(url.replace('stall.json', filename));
    expect(paths).toEqual(['/stall.json']);
    expect(code).toBe(0);
    expect(stderr).toBe('');
    expect(result.measurement_scope).toBe('stage_sensor_only');
    expect(result.n1.status).toBe('OK');
    expect(result.n1.stage_metrics).toHaveLength(10);
    expect(result.n2.clusters).toContainEqual({
      blocker_code: 'STAGE_SENSOR_BREACH', stage: 'runner_queue', item_count: 3,
      repeat_ticks: 1, cluster_type: 'STRUCTURAL_GAP',
    });
    expect(result.n3.focus).toEqual({ blocker_code: 'STAGE_SENSOR_BREACH', stage: 'runner_queue', source: 'stage_sensor' });
  });

  it('詰まりのない観測は正常終了して選択を null にする', async () => {
    const body = sensor();
    body.breaches = [];
    const { url } = await endpoint(sealStallSensor(body));
    const { code, result } = await cli(url);
    expect(code).toBe(0);
    expect(result.n2.clusters).toEqual([]);
    expect(result.n3.focus).toBeNull();
  });

  it.each(['stale', 'tampered', 'errors', 'future', 'invalid'])('%s は JSON を残して終了2、N2/N3を停止する', async kind => {
    let body = sensor(kind === 'stale' ? 1000 : kind === 'future' ? -100 : 0);
    if (kind === 'tampered') body.stage_metrics[0]!.count += 1;
    if (kind === 'errors') { body.errors = ['source unavailable']; body = sealStallSensor(body); }
    const { url } = await endpoint(kind === 'invalid' ? {} : body);
    const { code, result } = await cli(url);
    expect(code).toBe(2);
    expect(result.n1.status).toBe('OBSERVATION_BLIND');
    expect(result.n1.blind_reasons.length).toBeGreaterThan(0);
    expect(result.n2.status).toBe('HALTED_OBSERVATION_BLIND');
    expect(result.n3.focus).toBeNull();
    if (kind === 'stale') expect(result.n1.blind_reasons).toContain('stall_sensor_stale');
  });

  it.each([[503, {}], [200, '{bad json']])('HTTP/JSON失敗は終了1で判定を出さない', async (status, body) => {
    const { url } = await endpoint(body, status as number);
    const result = await cli(url);
    expect(result.code).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).not.toBe('');
  });

  it.each([undefined, 'file:///stall.json', 'http://localhost/other.json', 'http://user:pass@localhost/stall.json'])('URL %s を検査する', async url => {
    const result = await cli(url);
    expect(result.code).toBe(1);
    expect(result.stdout).toBe('');
  });
});
