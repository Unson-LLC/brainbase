import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createServer } from 'node:http';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { AuthInfo } from '@modelcontextprotocol/sdk/server/auth/types.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { createLocalMcpServer } from '../../src/mcp-runtime.js';
import { createStreamableHttpHandler } from '../../src/streamable-http.js';
import { createQueueTaskTools } from '../../src/queue-task-tools.js';
import {
    createQueueReferenceBackend,
    type QueueTaskContractAdapter,
    type QueueTaskContractConnectOptions,
} from '../../src/testing/queue-task-tools-contract.js';
function stdioServerArgs(): string[] {
    const compiledEntry = path.resolve('tests/fixtures/queue-task-stdio-server.mjs');
    const distDeps = [
        path.resolve('dist/testing/queue-task-reference-backend.js'),
        path.resolve('dist/queue-task-tools.js'),
        path.resolve('dist/mcp-runtime.js'),
    ];
    if (existsSync(compiledEntry) && distDeps.every((entry) => existsSync(entry))) {
        return [compiledEntry];
    }
    return ['--import', 'tsx', path.resolve('tests/fixtures/queue-task-stdio-server.ts')];
}
export function createStdioQueueAdapter(): QueueTaskContractAdapter {
    const serverArgs = stdioServerArgs();
    return {
        transport: 'stdio',
        async connect(options) {
            const root = await mkdtemp(path.join(tmpdir(), 'queue-stdio-'));
            const file = path.join(root, 'state.json');
            const client = new Client({ name: 'queue-test', version: '0.0.0' });
            const transport = new StdioClientTransport({
                command: process.execPath,
                args: serverArgs,
                env: {
                    PATH: process.env.PATH!,
                    QUEUE_FIXTURE_SEED: JSON.stringify(options),
                    QUEUE_FIXTURE_STATE: file,
                },
                stderr: 'pipe',
            });
            try {
                await client.connect(transport);
            } catch (e) {
                await rm(root, { recursive: true, force: true });
                throw e;
            }
            return {
                listTools: async () => (await client.listTools()).tools,
                callTool: async (name, args) =>
                    (await client.callTool({ name, arguments: args })) as CallToolResult,
                snapshot: async () => JSON.parse(await readFile(file, 'utf8')),
                close: async () => {
                    await client.close();
                    await rm(root, { recursive: true, force: true });
                },
            };
        },
    };
}
const FETCH_BLOCKED_PORTS = new Set([
    1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79, 87, 95, 101, 102,
    103, 104, 109, 110, 111, 113, 115, 117, 119, 123, 135, 137, 139, 143, 161, 179, 389, 427, 465,
    512, 513, 514, 515, 526, 530, 531, 532, 540, 548, 554, 556, 563, 587, 601, 636, 989, 990, 993,
    995, 1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668,
    6669, 6679, 6697, 10080,
]);

async function listenOnFetchablePort(server: ReturnType<typeof createServer>): Promise<void> {
    for (;;) {
        await new Promise<void>((resolve, reject) => {
            const onError = (error: unknown) => {
                server.off('listening', onListening);
                reject(error);
            };
            const onListening = () => {
                server.off('error', onError);
                resolve();
            };
            server.once('error', onError);
            server.once('listening', onListening);
            server.listen(0, '127.0.0.1');
        });
        const address = server.address();
        if (typeof address !== 'object' || address === null) {
            throw new Error('Queue HTTP fixture did not bind to a TCP port');
        }
        if (!FETCH_BLOCKED_PORTS.has(address.port)) {
            return;
        }
        await new Promise<void>((resolve, reject) => {
            server.close((error) => (error ? reject(error) : resolve()));
        });
    }
}

export async function createQueueHttpFixture(options: QueueTaskContractConnectOptions) {
    const backend = createQueueReferenceBackend(options.state, {
        expectedAgentCredentials: options.agent ? { [options.agent.agentId]: options.agent.credential } : {},
    });
    let created = 0;
    let closed = 0;
    const hostCredentials = { agent: options.agent, sharedServiceToken: options.sharedServiceToken };
    let counter = 0;
    const tokens = new Map<string, AuthInfo>([
        ['synthetic-A', { token: 'synthetic-A', clientId: 'A', scopes: [] }],
        ['synthetic-B', { token: 'synthetic-B', clientId: 'B', scopes: [] }],
    ]);
    if (options.agent)
        tokens.set(`synthetic-${options.agent.agentId}`, {
            token: `synthetic-${options.agent.agentId}`,
            clientId: options.agent.agentId,
            scopes: [],
        });
    const handler = createStreamableHttpHandler<AuthInfo>({
        authenticate: (req) => tokens.get(req.headers.authorization?.replace(/^Bearer /, '') ?? '') ?? null,
        createServer: (scope) => {
            created++;
            const bound = scope.auth?.clientId;
            const server = createLocalMcpServer({
                name: 'queue-fixture',
                version: '0.0.0',
                tools: createQueueTaskTools({
                    backend,
                    resolveAgent: (extra) =>
                        extra.authInfo?.clientId === bound && hostCredentials.agent?.agentId === bound
                            ? { kind: 'agent', ...hostCredentials.agent }
                            : null,
                    generateKey: () => options.generatedKeys?.[counter++] ?? `generated-${counter}`,
                }),
            });
            const close = server.close.bind(server);
            server.close = async () => {
                closed++;
                await close();
            };
            return server;
        },
    });
    const server = createServer((req, res) => {
        void handler.handle(req, res);
    });
    await listenOnFetchablePort(server);
    const address = server.address() as {
        port: number;
    };
    const url = new URL(`http://127.0.0.1:${address.port}/mcp`);
    return {
        url,
        handler,
        backend,
        tokens,
        get created() {
            return created;
        },
        get closed() {
            return closed;
        },
        async close() {
            await handler.close();
            server.closeAllConnections();
            await new Promise<void>((resolve) => server.close(() => resolve()));
        },
    };
}
export function createHttpQueueAdapter(): QueueTaskContractAdapter {
    return {
        transport: 'http',
        async connect(options) {
            const fixture = await createQueueHttpFixture(options);
            const client = new Client({ name: 'queue-test', version: '0.0.0' });
            const transport = new StreamableHTTPClientTransport(fixture.url, {
                requestInit: {
                    headers: { Authorization: `Bearer synthetic-${options.agent?.agentId ?? 'A'}` },
                },
            });
            try {
                await client.connect(transport);
            } catch (e) {
                await fixture.close();
                throw e;
            }
            return {
                listTools: async () => (await client.listTools()).tools,
                callTool: async (name, args) =>
                    (await client.callTool({ name, arguments: args })) as CallToolResult,
                snapshot: async () => fixture.backend.snapshot(),
                close: async () => {
                    try {
                        await transport.terminateSession();
                    } finally {
                        await client.close();
                        await fixture.close();
                    }
                },
            };
        },
    };
}
