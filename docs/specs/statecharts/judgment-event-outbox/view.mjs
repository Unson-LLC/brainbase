const names = {
  LegacyPending: 'Legacy file read',
  Corrupt: 'Unreadable file',
  Pending: 'Waiting to send',
  ReadbackPending: 'Sent, waiting for read-back',
  CleanupPending: 'Confirmed, file not yet removed',
  Confirmed: 'Confirmed',
  Delivered: 'Delivered, file removed',
  DeadLetter: 'Moved to dead-letter',
  Held: 'Held: organization conflict'
};
export const title = 'One queued knowledge event per run';
export const state = (v) => names[v.st];
export const group = (v) =>
  v.st === 'Delivered' || v.st === 'Confirmed' ? 'done'
  : v.st === 'DeadLetter' ? 'dead'
  : v.st === 'Held' ? 'held'
  : 'work';
export const colors = { done: 'teal', dead: 'pink', held: 'yellow', work: 'blue' };
export function step(action, from, to) {
  switch (action) {
    case 'Corrupt': return 'the file cannot be read';
    case 'Upgrade': return 'the legacy file is rewritten in canonical form';
    case 'Conflict': return 'event and port name different organizations';
    case 'ReceiptReuse': return 'own ACK and same-destination receipt [canonical record]';
    case 'BudgetDead': return 'no ACK and the POST budget is spent';
    case 'PostOk': return 'POST is acknowledged';
    case 'PostFail': return 'POST fails';
    case 'ReadbackOk': return 'GET read-back confirms';
    case 'ReadbackFail': return to.st === 'DeadLetter' ? 'GET fails and the read-back budget is spent' : 'GET fails';
    case 'UnlinkOk': return 'the queue file is removed';
    case 'UnlinkFail': return 'removing the queue file fails';
    case 'Done': return null;
  }
  return action;
}
