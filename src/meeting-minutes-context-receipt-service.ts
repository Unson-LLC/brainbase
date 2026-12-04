export { createMeetingMinutesContextGraphPort, findMentionedGraphRecords, type MeetingMinutesContextGraphDirectory } from './meeting-minutes-context-graph.js';

import {
  createMeetingMinutesContextReceipt,
  readMeetingMinutesContextReceipt,
  type MeetingMinutesContextReceiptPorts,
} from './meeting-minutes-context-receipt.js';

export type ReceiptCore = {
  createMeetingMinutesContextReceipt: typeof createMeetingMinutesContextReceipt;
  readMeetingMinutesContextReceipt: typeof readMeetingMinutesContextReceipt;
};

export function createMeetingMinutesContextReceiptCommonAdapter(core: ReceiptCore = {
  createMeetingMinutesContextReceipt,
  readMeetingMinutesContextReceipt,
}) {
  return Object.freeze({
    create: (input: Record<string, unknown>, ports: MeetingMinutesContextReceiptPorts) =>
      core.createMeetingMinutesContextReceipt(input, ports),
    read: (receiptId: string, input: Record<string, unknown>, ports: MeetingMinutesContextReceiptPorts) =>
      core.readMeetingMinutesContextReceipt(receiptId, input, ports),
  });
}

export function createMeetingMinutesContextReceiptService(
  ports: MeetingMinutesContextReceiptPorts,
  core?: ReceiptCore,
) {
  const adapter = createMeetingMinutesContextReceiptCommonAdapter(core);
  const read = (receiptId: string, input: Record<string, unknown>) => adapter.read(receiptId, input, ports);
  return Object.freeze({
    create: (input: Record<string, unknown>) => adapter.create(input, ports),
    read,
    get: read,
  });
}

export class MeetingMinutesContextReceiptService<Actor> {
  private readonly adapter;

  constructor(
    private readonly resolvePorts: (actor: Actor) =>
      MeetingMinutesContextReceiptPorts | Promise<MeetingMinutesContextReceiptPorts>,
    core?: ReceiptCore,
  ) {
    this.adapter = createMeetingMinutesContextReceiptCommonAdapter(core);
  }

  async create(input: Record<string, unknown>, actor: Actor) {
    return this.adapter.create(input, await this.resolvePorts(actor));
  }

  async get(receiptId: string, input: Record<string, unknown>, actor: Actor) {
    return this.adapter.read(receiptId, input, await this.resolvePorts(actor));
  }
}
