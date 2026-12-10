const count = (v, k) => Object.values(v.kind).filter((x) => x === k).length;
export const title = 'Records competing for the delivery limit (3 records, limit 2)';
export const state = (v) => {
  const unsent = count(v, 'unsent');
  const confirmed = count(v, 'confirmed');
  if (unsent > 0) return confirmed > 0 ? 'Unsent and confirmed records queued' : 'Unsent records queued';
  return confirmed > 0 ? 'Only confirmed re-checks queued' : 'Only held or nothing queued';
};
export const group = (v) => (count(v, 'unsent') > 0 ? 'sending' : 'settled');
export const colors = { sending: 'blue', settled: 'teal' };
export function step(_action, from, to) {
  const before = count(from, 'unsent');
  const after = count(to, 'unsent');
  if (to.hadUnsent && !to.touchedUnsent) return 'a run spends every slot elsewhere [an unsent record starves]';
  if (after < before) return 'a run delivers or dead-letters an unsent record';
  if (before > 0) {
    return count(to, 'confirmed') < count(from, 'confirmed')
      ? 'a run charges an unsent record and settles a re-check'
      : 'a run charges a budget of an unsent record';
  }
  return 'a run re-checks confirmed records';
}
