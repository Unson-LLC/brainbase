import { describe, expect, it } from 'vitest';
import {
    hasSameGoogleCalendarSignature,
    isGoogleCalendarDuplicate,
    isGoogleCalendarEvent,
} from '../src/google-calendar-utils.js';

const event = {
    source: 'google-calendar',
    calendarId: 'primary',
    title: 'Planning',
    start: '09:00',
};
const local = { ...event, source: 'local' };

describe('isGoogleCalendarEvent', () => {
    it('requires the exact source even when other fields are missing', () => {
        expect(isGoogleCalendarEvent({ source: 'google-calendar' })).toBe(true);
        expect(isGoogleCalendarEvent({ source: 'Google-Calendar' })).toBe(false);
        expect(isGoogleCalendarEvent({})).toBe(false);
        expect(isGoogleCalendarEvent(null)).toBe(false);
        expect(isGoogleCalendarEvent(undefined)).toBe(false);
    });
});

describe('hasSameGoogleCalendarSignature', () => {
    it('requires Google Calendar on both sides and the same calendar and title', () => {
        expect(hasSameGoogleCalendarSignature(event, { ...event })).toBe(true);
        expect(hasSameGoogleCalendarSignature(local, event)).toBe(false);
        expect(hasSameGoogleCalendarSignature(event, local)).toBe(false);
        expect(hasSameGoogleCalendarSignature(local, local)).toBe(false);
        expect(hasSameGoogleCalendarSignature({ ...event, calendarId: 'work' }, event)).toBe(false);
        expect(hasSameGoogleCalendarSignature(event, { ...event, title: 'Review' })).toBe(false);
    });

    it('prefers date-time over date and falls back to display time only for nullish values', () => {
        const timed = { ...event, startDateTime: '2026-12-03T09:00:00Z', startDate: '2026-12-03' };
        const allDay = { ...timed, startDateTime: null };
        expect(hasSameGoogleCalendarSignature(timed, { ...timed, startDate: null, start: '10:00' })).toBe(true);
        expect(hasSameGoogleCalendarSignature(allDay, { ...allDay, start: '10:00' })).toBe(true);
        expect(hasSameGoogleCalendarSignature({ ...allDay, startDate: null }, event)).toBe(true);
        expect(hasSameGoogleCalendarSignature({ ...event, startDateTime: '' }, event)).toBe(false);
        expect(hasSameGoogleCalendarSignature(event, { ...event, start: '10:00' })).toBe(false);
    });

    it.each(['start', 'title'] as const)('compares missing %s values by strict equality', field => {
        const absent = { ...event, [field]: undefined };
        const empty = { ...event, [field]: null };
        expect(hasSameGoogleCalendarSignature(absent, event)).toBe(false);
        expect(hasSameGoogleCalendarSignature(absent, { ...absent })).toBe(true);
        expect(hasSameGoogleCalendarSignature(empty, { ...empty })).toBe(true);
        expect(hasSameGoogleCalendarSignature(absent, empty)).toBe(false);
    });
});

describe('isGoogleCalendarDuplicate', () => {
    it('returns false without an existing event or candidate', () => {
        expect(isGoogleCalendarDuplicate(undefined, event)).toBe(false);
        expect(isGoogleCalendarDuplicate(null, event)).toBe(false);
        expect(isGoogleCalendarDuplicate([], event)).toBe(false);
        expect(isGoogleCalendarDuplicate([event], null)).toBe(false);
        expect(isGoogleCalendarDuplicate([event], undefined)).toBe(false);
    });

    it('finds a matching signature among unrelated events', () => {
        const other = { ...event, calendarId: 'work' };
        expect(isGoogleCalendarDuplicate([local, other], event)).toBe(false);
        expect(isGoogleCalendarDuplicate([local, { ...event }, other], event)).toBe(true);
    });
});
