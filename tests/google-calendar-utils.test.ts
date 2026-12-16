import { describe, expect, it } from 'vitest';
import {
  GOOGLE_CALENDAR_SOURCE,
  hasSameGoogleCalendarSignature,
  isGoogleCalendarDuplicate,
  isGoogleCalendarEvent,
  type GoogleCalendarEventLike,
} from '../src/google-calendar-utils.js';

function googleEvent(overrides: Partial<GoogleCalendarEventLike> = {}): GoogleCalendarEventLike {
  return {
    source: GOOGLE_CALENDAR_SOURCE,
    calendarId: 'primary',
    title: '定例',
    startDateTime: '2026-12-10T10:00:00+09:00',
    ...overrides,
  };
}

describe('isGoogleCalendarEvent', () => {
  it('returns true only when source is the Google Calendar source', () => {
    expect(GOOGLE_CALENDAR_SOURCE).toBe('google-calendar');
    expect(isGoogleCalendarEvent({ source: GOOGLE_CALENDAR_SOURCE })).toBe(true);
    expect(isGoogleCalendarEvent(googleEvent())).toBe(true);
  });

  it('returns false for another source, an empty object, null and undefined', () => {
    expect(isGoogleCalendarEvent({ source: 'manual' })).toBe(false);
    expect(isGoogleCalendarEvent({ source: 'Google-Calendar' })).toBe(false);
    expect(isGoogleCalendarEvent({})).toBe(false);
    expect(isGoogleCalendarEvent(null)).toBe(false);
    expect(isGoogleCalendarEvent(undefined)).toBe(false);
  });
});

describe('hasSameGoogleCalendarSignature', () => {
  it('matches when calendarId, start and title are all equal', () => {
    expect(hasSameGoogleCalendarSignature(googleEvent(), googleEvent())).toBe(true);
  });

  it('does not match when calendarId, title or start differs', () => {
    expect(hasSameGoogleCalendarSignature(googleEvent(), googleEvent({ calendarId: 'other' }))).toBe(false);
    expect(hasSameGoogleCalendarSignature(googleEvent(), googleEvent({ title: '別の会議' }))).toBe(false);
    expect(
      hasSameGoogleCalendarSignature(googleEvent(), googleEvent({ startDateTime: '2026-12-11T10:00:00+09:00' })),
    ).toBe(false);
  });

  it('does not match when either side is not a Google Calendar event', () => {
    expect(hasSameGoogleCalendarSignature(googleEvent(), googleEvent({ source: 'manual' }))).toBe(false);
    expect(hasSameGoogleCalendarSignature(googleEvent({ source: 'manual' }), googleEvent())).toBe(false);
  });

  it('does not match when either side is null or undefined, including both', () => {
    expect(hasSameGoogleCalendarSignature(googleEvent(), null)).toBe(false);
    expect(hasSameGoogleCalendarSignature(null, googleEvent())).toBe(false);
    expect(hasSameGoogleCalendarSignature(googleEvent(), undefined)).toBe(false);
    expect(hasSameGoogleCalendarSignature(undefined, googleEvent())).toBe(false);
    expect(hasSameGoogleCalendarSignature(null, null)).toBe(false);
    expect(hasSameGoogleCalendarSignature(undefined, undefined)).toBe(false);
  });

  it('prefers startDateTime over startDate and start', () => {
    const first = googleEvent({ startDateTime: '2026-12-10T10:00:00+09:00', startDate: '2026-12-10', start: '10:00' });
    const sameDateTimeOtherFallbacks = googleEvent({
      startDateTime: '2026-12-10T10:00:00+09:00',
      startDate: '2026-12-11',
      start: '11:00',
    });
    const sameFallbacksOtherDateTime = googleEvent({
      startDateTime: '2026-12-11T10:00:00+09:00',
      startDate: '2026-12-10',
      start: '10:00',
    });
    expect(hasSameGoogleCalendarSignature(first, sameDateTimeOtherFallbacks)).toBe(true);
    expect(hasSameGoogleCalendarSignature(first, sameFallbacksOtherDateTime)).toBe(false);
  });

  it('falls back to startDate when startDateTime is null or undefined', () => {
    const first = googleEvent({ startDateTime: undefined, startDate: '2026-12-10', start: '10:00' });
    const second = googleEvent({ startDateTime: null, startDate: '2026-12-10', start: '11:00' });
    expect(hasSameGoogleCalendarSignature(first, second)).toBe(true);
    expect(hasSameGoogleCalendarSignature(first, googleEvent({ startDateTime: null, startDate: '2026-12-11' }))).toBe(
      false,
    );
  });

  it('falls back to start when startDateTime and startDate are both missing', () => {
    const first = googleEvent({ startDateTime: null, startDate: undefined, start: '10:00' });
    expect(hasSameGoogleCalendarSignature(first, googleEvent({ startDateTime: undefined, startDate: null, start: '10:00' }))).toBe(
      true,
    );
    expect(hasSameGoogleCalendarSignature(first, googleEvent({ startDateTime: null, startDate: null, start: '11:00' }))).toBe(
      false,
    );
  });

  it('compares the resolved start value across different fields', () => {
    const viaDateTime = googleEvent({ startDateTime: '2026-12-10', startDate: null, start: null });
    const viaDate = googleEvent({ startDateTime: null, startDate: '2026-12-10', start: null });
    const viaStart = googleEvent({ startDateTime: null, startDate: null, start: '2026-12-10' });
    expect(hasSameGoogleCalendarSignature(viaDateTime, viaDate)).toBe(true);
    expect(hasSameGoogleCalendarSignature(viaDate, viaStart)).toBe(true);
  });

  it('treats missing start, calendarId and title by strict equality of their nullish values', () => {
    const noStartUndefined = googleEvent({ startDateTime: undefined, startDate: undefined, start: undefined });
    const noStartNull = googleEvent({ startDateTime: null, startDate: null, start: null });
    expect(hasSameGoogleCalendarSignature(noStartUndefined, googleEvent({ startDateTime: undefined }))).toBe(true);
    expect(hasSameGoogleCalendarSignature(noStartNull, googleEvent({ startDateTime: null, startDate: null, start: null }))).toBe(
      true,
    );
    expect(hasSameGoogleCalendarSignature(noStartUndefined, noStartNull)).toBe(false);

    expect(hasSameGoogleCalendarSignature(googleEvent({ calendarId: null }), googleEvent({ calendarId: null }))).toBe(true);
    expect(hasSameGoogleCalendarSignature(googleEvent({ calendarId: null }), googleEvent({ calendarId: undefined }))).toBe(
      false,
    );
    expect(hasSameGoogleCalendarSignature(googleEvent({ title: undefined }), googleEvent({ title: undefined }))).toBe(true);
    expect(hasSameGoogleCalendarSignature(googleEvent({ title: null }), googleEvent({ title: undefined }))).toBe(false);
  });
});

describe('isGoogleCalendarDuplicate', () => {
  it('returns true when an existing event has the same signature', () => {
    const existing = [googleEvent({ title: '別の会議' }), googleEvent()];
    expect(isGoogleCalendarDuplicate(existing, googleEvent())).toBe(true);
  });

  it('returns false when no existing event matches', () => {
    const existing = [
      googleEvent({ title: '別の会議' }),
      googleEvent({ calendarId: 'other' }),
      googleEvent({ source: 'manual' }),
    ];
    expect(isGoogleCalendarDuplicate(existing, googleEvent())).toBe(false);
  });

  it('returns false for an empty list', () => {
    expect(isGoogleCalendarDuplicate([], googleEvent())).toBe(false);
  });

  it('returns false when the list is null or undefined', () => {
    expect(isGoogleCalendarDuplicate(null, googleEvent())).toBe(false);
    expect(isGoogleCalendarDuplicate(undefined, googleEvent())).toBe(false);
  });

  it('returns false when the candidate is null or undefined', () => {
    expect(isGoogleCalendarDuplicate([googleEvent()], null)).toBe(false);
    expect(isGoogleCalendarDuplicate([googleEvent()], undefined)).toBe(false);
  });
});
