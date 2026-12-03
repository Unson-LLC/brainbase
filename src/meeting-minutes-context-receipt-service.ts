import {
  createMeetingMinutesContextReceipt,
  readMeetingMinutesContextReceipt,
  type MeetingMinutesContextReceiptPorts,
} from './meeting-minutes-context-receipt.js';

type ReceiptCore = {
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

export function createMeetingMinutesContextReceiptService(ports: MeetingMinutesContextReceiptPorts) {
  const adapter = createMeetingMinutesContextReceiptCommonAdapter();
  return Object.freeze({
    create: (input: Record<string, unknown>) => adapter.create(input, ports),
    read: (receiptId: string, input: Record<string, unknown>) => adapter.read(receiptId, input, ports),
  });
}
