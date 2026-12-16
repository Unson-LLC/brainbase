// Process entry for the hosted Digital Twin (Cloud Run). Configuration: PORT, TWIN_PUBLIC_ORIGIN; see hosted.ts.
// Run: node dist/testing/digital-twin/hosted-server.js
import { resolveHostedTwinConfig, startHostedTwin } from './hosted.js';

const twin = await startHostedTwin(resolveHostedTwinConfig(process.env));
console.log(JSON.stringify({ event: 'digital_twin_listening', origin: twin.origin, port: twin.port }));
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => {
    void twin.close().then(() => process.exit(0), () => process.exit(1));
  });
}
