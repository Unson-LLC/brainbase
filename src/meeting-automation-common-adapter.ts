import { runMeetingAutomationRuntime } from './meeting-automation-runtime.js';

export interface MeetingAutomationCommonCore {
    runMeetingAutomationRuntime: typeof runMeetingAutomationRuntime;
}

export function createMeetingAutomationCommonAdapter(
    core: MeetingAutomationCommonCore = { runMeetingAutomationRuntime },
) {
    if (!core || typeof core.runMeetingAutomationRuntime !== 'function') {
        throw new TypeError('meeting automation common core is required');
    }
    return Object.freeze({
        run: (...args: Parameters<typeof runMeetingAutomationRuntime>) => core.runMeetingAutomationRuntime(...args),
    });
}
