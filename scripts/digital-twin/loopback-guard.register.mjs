// @ts-check
// Install the loopback guard before the entry module runs:
//   node --import ./scripts/digital-twin/loopback-guard.register.mjs <script>
// The process fails if anything was refused, even when the script itself caught the error.
import { installLoopbackGuard, takeRefused } from './loopback-guard.mjs';

installLoopbackGuard();
process.on('exit', () => {
  const refused = takeRefused();
  if (refused.length) {
    console.error(`loopback guard refused ${refused.length} connection(s): ${refused.join(' ')}`);
    process.exitCode = 1;
  } else {
    console.error('loopback guard: 0 connections outside loopback');
  }
});
