import type { DigitalTwinSeed, MeetingSeed, MeetingUserSeed } from '../state.js';

/** The one synthetic user each provider has in the hosted Twin. The authorize endpoint signs this user in. */
export const HOSTED_MEETING_USER = 'twin-member';

const DAY = 86_400_000;

function user(kind: 'meetings' | 'files', now: number): MeetingUserSeed {
  // Dates are relative to the start time, so a sync window that ends "now" always finds them.
  const items: MeetingSeed[] = [
    { id: 'twin-meeting-weekly', title: '【Twin】週次定例（合成データ）', startedAt: new Date(now - DAY).toISOString() },
    { id: 'twin-meeting-kickoff', title: '【Twin】新規案件キックオフ（合成データ）', startedAt: new Date(now - 3 * DAY).toISOString() },
  ];
  return {
    id: HOSTED_MEETING_USER,
    [kind]: items,
    transcripts: {
      'twin-meeting-weekly': [
        { speaker: '話者A', text: 'これは Digital Twin の合成データです。先週の進捗を確認します。', startMs: 0, endMs: 6000 },
        { speaker: '話者B', text: '資料の初版は金曜までに共有します。', startMs: 6000, endMs: 11000 },
        { speaker: '話者A', text: '了解です。次回は来週の同じ時間で。', startMs: 11000, endMs: 15000 },
      ],
      'twin-meeting-kickoff': [
        { speaker: '話者A', text: 'これは Digital Twin の合成データです。案件の目的と範囲を決めます。', startMs: 0, endMs: 7000 },
        { speaker: '話者C', text: '担当は話者Cが持ち、初回レビューは来週水曜にします。', startMs: 7000, endMs: 13000 },
      ],
    },
    notes: {
      'twin-meeting-weekly': '合成データ: 進捗確認。資料初版を金曜までに共有。',
      'twin-meeting-kickoff': '合成データ: 目的と範囲の確認。初回レビューは来週水曜。',
    },
  };
}

/** Synthetic Tactiq and Plaud data for the hosted Twin. Nothing in it comes from a real account. */
export function hostedMeetingSeed(now: Date): DigitalTwinSeed {
  const time = now.getTime();
  if (!Number.isFinite(time)) throw new RangeError('Invalid hosted Twin start time');
  return {
    clock: { now: now.toISOString() },
    tactiq: { users: [user('meetings', time)] },
    plaud: { users: [user('files', time)] },
  };
}
