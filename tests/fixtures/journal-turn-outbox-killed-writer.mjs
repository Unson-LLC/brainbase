// Child of the #1220 R2 regression (review 7529306867, recovery.mjs): reserve turn t1 of project P1,
// save its payload and index, then die by SIGKILL before the entry turns pending.
import { createJudgmentJournalTurnOutbox } from '../../src/judgment-journal-turn-outbox.ts';

const [, , root, clock, destination] = process.argv;
const outbox = createJudgmentJournalTurnOutbox({
  root, now: () => Number(clock), limits: { maxLedgerEntries: 1 },
  testHook: async point => { if (point === 'enqueue:beforePending') process.kill(process.pid, 'SIGKILL'); },
});
await outbox.enqueue({
  source: 'hosted_stop:claude_code', destination,
  scope: { tenant_id: 'tenant', person_id: 'A', project_code: 'P1' },
  body: { turn_ref: 't1', resolution_id: 't1', episode: {}, final: {}, entrypoint: 'claude_code' },
});
process.exit(2);
