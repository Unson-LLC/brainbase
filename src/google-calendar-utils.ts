export interface GoogleCalendarEventLike {
  source?: string;
  calendarId?: string | null;
  start?: string | null;
  title?: string | null;
}

export const GOOGLE_CALENDAR_SOURCE = 'google-calendar';

export function isGoogleCalendarEvent(
  event: GoogleCalendarEventLike | null | undefined,
): event is GoogleCalendarEventLike & { source: typeof GOOGLE_CALENDAR_SOURCE } {
  return event?.source === GOOGLE_CALENDAR_SOURCE;
}

export function hasSameGoogleCalendarSignature(
  first: GoogleCalendarEventLike | null | undefined,
  second: GoogleCalendarEventLike | null | undefined,
): boolean {
  return isGoogleCalendarEvent(first) && isGoogleCalendarEvent(second) &&
    first.calendarId === second.calendarId &&
    first.start === second.start &&
    first.title === second.title;
}

export function isGoogleCalendarDuplicate(
  existingEvents: readonly GoogleCalendarEventLike[] | null | undefined,
  candidate: GoogleCalendarEventLike | null | undefined,
): boolean {
  return existingEvents?.some(event => hasSameGoogleCalendarSignature(event, candidate)) ?? false;
}
