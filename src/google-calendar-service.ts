import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { GOOGLE_CALENDAR_SOURCE } from './google-calendar-utils.js';

export interface GoogleCalendarCommandPort {
    (command: string, args: string[], options: { timeout: number; maxBuffer: number }):
        Promise<{ stdout: string; stderr?: string }>;
}

export interface GoogleCalendarServiceOptions {
    execFileImpl: GoogleCalendarCommandPort;
    command?: string;
    calendarIds?: readonly string[] | null;
    timeZone?: string;
    timeoutMs?: number;
}

export interface GoogleCalendarListOptions {
    from: string;
    to: string;
    account?: string | null;
    calendarIds?: readonly string[] | null;
    max?: number;
    failOnCalendarError?: boolean;
}

interface CalendarAttendee {
    email?: string;
    displayName?: string;
    responseStatus?: string;
    self?: boolean;
    organizer?: boolean;
    optional?: boolean;
    resource?: boolean;
}

interface SkippedCalendar {
    calendar_id: string;
    reason: string;
    message: string | null;
}

function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

const DEFAULT_TIMEOUT_MS = 8000;
const DEFAULT_TIME_ZONE = 'Asia/Tokyo';

function formatTimeFromRfc3339(value: string | null, timeZone: string) {
    if (!value) return null;

    const date = new Date(value);
    if (Number.isNaN(date.getTime())) {
        return null;
    }

    return new Intl.DateTimeFormat('sv-SE', {
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
        timeZone
    }).format(date);
}

function isDateOnly(value: unknown): value is string {
    return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

function cleanString(value: unknown) {
    return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function normalizeAttendee(rawAttendee: CalendarAttendee | null) {
    if (!rawAttendee || typeof rawAttendee !== 'object') {
        return null;
    }

    const email = cleanString(rawAttendee.email);
    const displayName = cleanString(rawAttendee.displayName);
    if (!email && !displayName) {
        return null;
    }

    const attendee: CalendarAttendee = {};
    if (email) attendee.email = email;
    if (displayName) attendee.displayName = displayName;
    const responseStatus = cleanString(rawAttendee.responseStatus);
    if (responseStatus) attendee.responseStatus = responseStatus;
    if (rawAttendee.self) attendee.self = true;
    if (rawAttendee.organizer) attendee.organizer = true;
    if (rawAttendee.optional) attendee.optional = true;
    if (rawAttendee.resource) attendee.resource = true;
    return attendee;
}

function normalizeOrganizer(rawOrganizer: CalendarAttendee | null) {
    const organizer = normalizeAttendee(rawOrganizer);
    return organizer || null;
}

function stripUrlTrailingPunctuation(value: string) {
    return value.replace(/[),.;\]]+$/g, '');
}

function extractFirstUrl(...values: unknown[]) {
    for (const value of values) {
        if (typeof value !== 'string' || !value.trim()) continue;
        const match = value.match(/https?:\/\/[^\s<>"']+/i);
        if (match) {
            return stripUrlTrailingPunctuation(match[0]);
        }
    }
    return null;
}

function extractConferenceUrl(rawEvent: CalendarPayload, description: string | null, location: string | null) {
    const explicitUrl = cleanString(rawEvent?.hangoutLink)
        || cleanString(rawEvent?.conferenceUrl)
        || cleanString(rawEvent?.conference_url);
    if (explicitUrl) return explicitUrl;

    const entryPoints = Array.isArray(asRecord(rawEvent.conferenceData).entryPoints)
        ? (asRecord(rawEvent.conferenceData).entryPoints as unknown[])
        : [];
    for (const entryPoint of entryPoints) {
        const uri = cleanString(asRecord(entryPoint).uri);
        if (uri) return uri;
    }

    return extractFirstUrl(description, location);
}

function getNextDate(date: string) {
    const next = new Date(`${date}T00:00:00Z`);
    next.setUTCDate(next.getUTCDate() + 1);
    return next.toISOString().slice(0, 10);
}

function dateInTimeZone(value: string | null, timeZone: string) {
    if (!value) return null;
    if (isDateOnly(value)) return value;
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) return null;
    return new Intl.DateTimeFormat('sv-SE', {
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        timeZone
    }).format(parsed);
}

function eventOccursOnDate(event: GoogleCalendarEvent, date: string, timeZone: string) {
    if (event.allDay) {
        const startDate = event.startDate;
        const endDate = event.endDate;
        return Boolean(startDate && endDate && startDate <= date && date < endDate);
    }
    return dateInTimeZone(event.startDateTime, timeZone) === date;
}

type CalendarPayload = Record<string, unknown>;

function asRecord(value: unknown): CalendarPayload {
    return value && typeof value === 'object' && !Array.isArray(value) ? value as CalendarPayload : {};
}

export interface GoogleCalendarEvent {
    id: string;
    calendarEventId: string | null;
    iCalUID: string | null;
    title: string;
    start: string | null;
    end: string | null;
    startDateTime: string | null;
    endDateTime: string | null;
    startDate: string | null;
    endDate: string | null;
    allDay: boolean;
    source: typeof GOOGLE_CALENDAR_SOURCE;
    calendarId: string;
    completed: false;
    account?: string;
    attendees?: CalendarAttendee[];
    organizer?: CalendarAttendee;
    description?: string;
    location?: string;
    htmlLink?: string;
    conferenceUrl?: string;
}

export class GoogleCalendarService {
    private readonly command: string;
    private readonly calendarIds: string[];
    private readonly timeZone: string;
    private readonly timeoutMs: number;
    private readonly execFile: GoogleCalendarCommandPort;
    constructor({
        command = 'gog',
        calendarIds = null,
        timeZone = DEFAULT_TIME_ZONE,
        timeoutMs = DEFAULT_TIMEOUT_MS,
        execFileImpl
    }: GoogleCalendarServiceOptions) {
        this.command = command;
        const selected = calendarIds?.map(value => value.trim()).filter(Boolean);
        this.calendarIds = selected?.length ? selected : ['primary'];
        this.timeZone = timeZone;
        this.timeoutMs = timeoutMs;
        this.execFile = execFileImpl;
    }

    isConfigured() {
        return true;
    }

    async isAuthenticated() {
        const status = await this.getAuthStatus();
        return Boolean(status.connected);
    }

    async getAuthStatus() {
        const version = await this._getVersion();
        const baseStatus = {
            provider: 'gog',
            configured: true,
            installed: Boolean(version),
            connected: false,
            defaultAccount: null,
            version,
            calendarIds: this.calendarIds,
            reason: version ? 'unknown' : 'missing_binary',
            setupCommands: this._getSetupCommands()
        };

        if (!version) {
            return baseStatus;
        }

        try {
            const status = await this._runJsonCommand(['auth', 'status', '--json', '--no-input']);
            const account = asRecord(asRecord(status).account);
            const credentialsExists = Boolean(account.credentials_exists);
            const defaultAccount = cleanString(account.email);

            if (!credentialsExists) {
                return {
                    ...baseStatus,
                    reason: 'no_credentials'
                };
            }

            if (!defaultAccount) {
                return {
                    ...baseStatus,
                    reason: 'no_default_account'
                };
            }

            return {
                ...baseStatus,
                connected: true,
                defaultAccount,
                reason: 'ready'
            };
        } catch (error) {
            return {
                ...baseStatus,
                reason: 'auth_failed',
                error: errorMessage(error)
            };
        }
    }

    async listEventsForDate(date: string) {
        const endDate = getNextDate(date);
        const result = await this.listEventsWithDiagnostics({ from: date, to: endDate });
        if (result.skippedCalendars.length > 0) {
            const details = result.skippedCalendars
                .map(({ calendar_id: calendarId, reason, message }) =>
                    `${calendarId}: ${message || reason || 'calendar unavailable'}`)
                .join('; ');
            throw new Error(`Google Calendar fetch incomplete: ${details}`);
        }
        return result.events.filter(event => eventOccursOnDate(event, date, this.timeZone));
    }

    async listEvents({ from, to, account = null, calendarIds = null, max = 200, failOnCalendarError = false }: GoogleCalendarListOptions) {
        const result = await this.listEventsWithDiagnostics({
            from,
            to,
            account,
            calendarIds,
            max,
            failOnCalendarError
        });
        return result.events;
    }

    async listEventsWithDiagnostics({ from, to, account = null, calendarIds = null, max = 200, failOnCalendarError = false }: GoogleCalendarListOptions) {
        if (!from || !to) {
            throw new Error('from and to are required');
        }

        if (!account) {
            const status = await this.getAuthStatus();
            if (!status.connected) {
                return {
                    events: [],
                    skippedCalendars: this.calendarIds.map((calendarId) => ({
                        calendar_id: calendarId,
                        reason: status.reason || 'calendar_not_connected',
                        message: 'error' in status ? status.error : null
                    }))
                };
            }
        }

        const selectedCalendarIds = Array.isArray(calendarIds) && calendarIds.length > 0
            ? calendarIds.map(value => String(value).trim()).filter(Boolean)
            : this.calendarIds;
        const eventLimit = Number.isFinite(Number(max)) && Number(max) > 0
            ? String(Math.trunc(Number(max)))
            : '200';
        const events: GoogleCalendarEvent[] = [];
        const skippedCalendars: SkippedCalendar[] = [];

        for (const calendarId of selectedCalendarIds) {
            try {
                const payload = await this._runJsonCommand([
                    'calendar',
                    'events',
                    calendarId,
                    '--from',
                    from,
                    '--to',
                    to,
                    '--json',
                    '--no-input',
                    '--max',
                    eventLimit,
                    ...(account ? ['--account', account] : [])
                ]);

                for (const rawEvent of this._extractEvents(payload)) {
                    const normalized = this._normalizeEvent(rawEvent, calendarId, { account });
                    if (normalized) {
                        events.push(normalized);
                    }
                }
            } catch (error) {
                if (failOnCalendarError) {
                    throw error;
                }
                skippedCalendars.push({
                    calendar_id: calendarId,
                    reason: 'calendar_fetch_failed',
                    message: errorMessage(error)
                });
            }
        }

        const sortedEvents = events.sort((a, b) => {
            if (a.allDay && !b.allDay) return -1;
            if (!a.allDay && b.allDay) return 1;
            return (a.start || '').localeCompare(b.start || '');
        });
        return {
            events: sortedEvents,
            skippedCalendars
        };
    }

    async getEventsForDate(date: string) {
        return this.listEventsForDate(date);
    }

    private async _getVersion() {
        try {
            const { stdout } = await this.execFile(this.command, ['--version'], {
                timeout: this.timeoutMs,
                maxBuffer: 1024 * 1024
            });
            return stdout.trim().split('\n')[0] || null;
        } catch {
            return null;
        }
    }

    private async _runJsonCommand(args: string[]): Promise<unknown> {
        const { stdout, stderr } = await this.execFile(this.command, args, {
            timeout: this.timeoutMs,
            maxBuffer: 4 * 1024 * 1024
        });

        const text = stdout?.trim();
        if (!text) {
            if (stderr?.trim()) {
                throw new Error(stderr.trim());
            }
            throw new Error(`Empty response from ${this.command}`);
        }

        try {
            return JSON.parse(text);
        } catch (error) {
            throw new Error(`Invalid JSON from ${this.command}: ${errorMessage(error)}`);
        }
    }

    private _extractEvents(payload: unknown): unknown[] {
        if (Array.isArray(payload)) {
            return payload;
        }
        const record = asRecord(payload);
        if (Array.isArray(record.items)) {
            return record.items;
        }
        if (Array.isArray(record.events)) {
            return record.events;
        }
        return [];
    }

    private _normalizeEvent(value: unknown, calendarId: string, { account }: { account: string | null }): GoogleCalendarEvent | null {
        const rawEvent = asRecord(value);
        if (!Object.keys(rawEvent).length || rawEvent.status === 'cancelled') {
            return null;
        }

        const calendarEventId = cleanString(rawEvent.id) || cleanString(rawEvent.iCalUID);
        const iCalUID = cleanString(rawEvent.iCalUID);
        const title = cleanString(rawEvent.summary) || cleanString(rawEvent.title) || cleanString(rawEvent.task) || '(無題)';
        const startPoint = asRecord(rawEvent.start);
        const startValue = cleanString(startPoint.dateTime) || cleanString(startPoint.date)
            || cleanString(rawEvent.startTime) || cleanString(rawEvent.start);
        const endPoint = asRecord(rawEvent.end);
        const endValue = cleanString(endPoint.dateTime) || cleanString(endPoint.date)
            || cleanString(rawEvent.endTime) || cleanString(rawEvent.end);
        const allDay = Boolean(rawEvent.allDay || isDateOnly(startValue));
        const attendees = Array.isArray(rawEvent.attendees)
            ? rawEvent.attendees.map(value => normalizeAttendee(asRecord(value))).filter(attendee => attendee !== null)
            : [];
        const description = cleanString(rawEvent.description);
        const location = cleanString(rawEvent.location);
        const htmlLink = cleanString(rawEvent.htmlLink) || cleanString(rawEvent.html_link);
        const organizer = normalizeOrganizer(asRecord(rawEvent.organizer));
        const conferenceUrl = extractConferenceUrl(rawEvent, description, location);

        const event: GoogleCalendarEvent = {
            id: `gcal:${calendarId}:${calendarEventId || `${title}:${startValue || 'all-day'}`}`,
            calendarEventId,
            iCalUID,
            title,
            start: allDay ? null : formatTimeFromRfc3339(startValue, this.timeZone),
            end: allDay ? null : formatTimeFromRfc3339(endValue, this.timeZone),
            startDateTime: allDay ? null : startValue,
            endDateTime: allDay ? null : endValue,
            startDate: allDay ? startValue : null,
            endDate: allDay ? endValue : null,
            allDay,
            source: GOOGLE_CALENDAR_SOURCE,
            calendarId,
            completed: false
        };

        if (account) event.account = account;
        if (attendees.length > 0) {
            event.attendees = attendees;
        }
        if (organizer) event.organizer = organizer;
        if (description) event.description = description;
        if (location) event.location = location;
        if (htmlLink) event.htmlLink = htmlLink;
        if (conferenceUrl) event.conferenceUrl = conferenceUrl;

        return event;
    }

    private _getSetupCommands() {
        return [
            'brew install steipete/tap/gogcli',
            'gog auth credentials <path-to-credentials.json>',
            'gog auth add <your-email> --services calendar'
        ];
    }
}

export interface GoogleCalendarHostOptions extends Partial<GoogleCalendarServiceOptions> {
    env?: Readonly<Record<string, string | undefined>>;
}

export function createGoogleCalendarService({
    env = process.env,
    calendarIds,
    timeZone,
    execFileImpl = promisify(execFile),
    ...options
}: GoogleCalendarHostOptions = {}): GoogleCalendarService {
    return new GoogleCalendarService({
        ...options,
        calendarIds: calendarIds?.length ? calendarIds : (env.BRAINBASE_GOOGLE_CALENDAR_IDS || 'primary').split(','),
        timeZone: timeZone ?? (env.BRAINBASE_GOOGLE_CALENDAR_TIMEZONE || DEFAULT_TIME_ZONE),
        execFileImpl,
    });
}
