import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import type { LocalMcpRuntimeTool, LocalMcpToolHandler } from './mcp-runtime.js';
import { MCP_OPTIONAL_TOOL_CATEGORIES, toolInMcpToolProfile, type McpToolProfile } from './tools/mcp-tool-profile.js';

type MeetingToolName = typeof MCP_OPTIONAL_TOOL_CATEGORIES.meetings[number];
type RecordValue = Record<string, unknown>;

export interface VerifiedOrganizationMeetingSession {
  authKind: string;
  principalKind: string;
  personId: string;
  organizationId: string;
  projectCodes: readonly string[];
}

interface MeetingVisibility {
  /** Classification from the canonical organization store for this verified tenant. */
  source: 'organization' | 'project' | 'personal';
  /** Exact current version IDs the canonical ACL allows this person to read while pending. */
  readablePendingVersionIds: ReadonlySet<string>;
}

export interface OrganizationMeetingMinutesFilters {
  list(payload: unknown): RecordValue;
  /** A null result must be returned as meeting_minutes_not_found by the host. */
  detail(payload: unknown): RecordValue | null;
}

export interface OrganizationMeetingMinutesOptions {
  /** Supply only a session returned by the host's verifier. Never use MCP clientInfo or tool arguments. */
  verifiedSession?: VerifiedOrganizationMeetingSession;
  startupProfile: McpToolProfile;
  requestProfile: McpToolProfile;
  definitions: readonly Tool[];
  visibility(session: VerifiedOrganizationMeetingSession, meetingId: string): MeetingVisibility | undefined;
  /**
   * Keep the existing host dispatch, argument validation and MCP response projection.
   * Read the canonical organization API for the same verified person and apply the
   * appropriate filter before response projection. Do not query personal sources.
   */
  bind: (name: MeetingToolName, filters: OrganizationMeetingMinutesFilters) => LocalMcpToolHandler;
}

function record(value: unknown): value is RecordValue {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function records(value: unknown): RecordValue[] {
  return Array.isArray(value) ? value.filter(record) : [];
}

function projectCode(value: string): string {
  return value.trim().toLowerCase();
}

function scopedMinutes(
  entry: RecordValue,
  session: VerifiedOrganizationMeetingSession,
  visibility: MeetingVisibility | undefined,
  requestedProject: string | undefined,
): RecordValue[] {
  const meeting = entry.meeting;
  if (!record(meeting) || meeting.withdrawal || meeting.status === 'withdrawn') return [];
  if (visibility?.source !== 'organization' && visibility?.source !== 'project') return [];
  const codes = meeting.project_codes;
  if (!Array.isArray(codes) || !codes.every((code) => typeof code === 'string' && projectCode(code))) return [];
  const inScope = codes.some((code: string) => session.projectCodes.includes(projectCode(code)));
  if (requestedProject && !codes.some((code: string) => projectCode(code) === requestedProject)) return [];
  if ((codes.length > 0 || visibility.source === 'project') && !inScope) return [];
  return records(entry.minutes).filter((document) =>
    !document.withdrawal && document.status !== 'withdrawn'
    && typeof document.minutes_id === 'string' && Boolean(document.minutes_id)
    && typeof document.current_version_id === 'string' && Boolean(document.current_version_id));
}

function filtersForCall(
  options: OrganizationMeetingMinutesOptions,
  session: VerifiedOrganizationMeetingSession,
  args: RecordValue,
  requestedProject: string | undefined,
): OrganizationMeetingMinutesFilters {
  function visibleDocuments(entry: RecordValue, detail: boolean) {
    const meetingId = record(entry.meeting) ? entry.meeting.meeting_id : undefined;
    if (typeof meetingId !== 'string' || !meetingId || (detail && meetingId !== args.meeting_id)) return [];
    const visibility = options.visibility(session, meetingId);
    const states = records(detail ? entry.versions : entry.current_version_states);
    return scopedMinutes(entry, session, visibility, requestedProject).flatMap((document) => {
      const matching = states.filter((state) => state.minutes_id === document.minutes_id
        && state.version_id === document.current_version_id);
      if (matching.length !== 1) return [];
      const [state] = matching;
      const pendingAllowed = visibility?.readablePendingVersionIds.has(state.version_id as string);
      const confirmed = detail
        ? record(state.confirmation) && state.confirmation.version_id === state.version_id
        : state.status === 'confirmed';
      const pending = detail ? state.confirmation === undefined : state.status === 'pending';
      return confirmed || (pending && pendingAllowed) ? [{ document, state }] : [];
    });
  }

  return {
    list(payload) {
      if (!record(payload) || !Array.isArray(payload.meetings)) throw new TypeError('Invalid meeting minutes list');
      return {
        ...payload,
        meetings: records(payload.meetings).flatMap((entry) => {
          const visible = visibleDocuments(entry, false);
          return visible.length === 0 ? [] : [{
            ...entry,
            minutes: visible.map(({ document }) => document),
            current_version_states: visible.map(({ state }) => state),
          }];
        }),
      };
    },
    detail(payload) {
      if (!record(payload)) return null;
      const visible = visibleDocuments(payload, true);
      if (!visible.length || (args.minutes_id !== undefined
        && !visible.some(({ document }) => document.minutes_id === args.minutes_id))) return null;
      return {
        ...payload,
        minutes: visible.map(({ document }) => document),
        versions: visible.map(({ state }) => state),
      };
    },
  };
}

/** Build request-scoped entries for the existing runtime registry. OAuth and bot entries stay host-owned. */
export function organizationMeetingMinutesRuntimeTools(options: OrganizationMeetingMinutesOptions): LocalMcpRuntimeTool[] {
  const verified = options.verifiedSession;
  if (verified?.authKind !== 'brainbase-jwt' || verified.principalKind !== 'human'
    || !verified.personId.trim() || !verified.organizationId.trim()) return [];
  const session = { ...verified, projectCodes: verified.projectCodes.map(projectCode) };
  return MCP_OPTIONAL_TOOL_CATEGORIES.meetings.flatMap((name) => {
    if (!toolInMcpToolProfile(name, options.startupProfile) || !toolInMcpToolProfile(name, options.requestProfile)) return [];
    const definition = options.definitions.find((tool) => tool.name === name);
    if (!definition) throw new Error(`Missing organization meeting minutes definition: ${name}`);
    return [{
      definition,
      handler(args, extra) {
        const project = args.project_code;
        const requestedProject = typeof project === 'string' ? projectCode(project) : undefined;
        if (project !== undefined && (!requestedProject || !session.projectCodes.includes(requestedProject))) {
          return {
            isError: true,
            content: [{ type: 'text', text: JSON.stringify({ error: { code: 'brainbase_project_not_accessible' } }) }],
          };
        }
        return options.bind(name, filtersForCall(options, session, args, requestedProject))(args, extra);
      },
    }];
  });
}
