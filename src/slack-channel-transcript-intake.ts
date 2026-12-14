/**
 * Slack channel transcript intake: deterministic, I/O-free building blocks.
 *
 * This module turns a transcript file that a human posted in a mapped project
 * Slack channel into the values an organization runtime needs to register a
 * meeting: the meeting title and JST date (from the file name), the normalized
 * transcript text, its SHA-256, and the one-line thread reply.
 *
 * It performs no network, file system, database, or Slack API access. Callers
 * (for example the organization webhook worker) download the file, look up the
 * channel mapping, persist the meeting, and post the reply.
 *
 * Safety rules:
 * - Only `.txt`, `.vtt`, `.srt`, and `.docx` are transcript candidates.
 * - Input bytes and expanded `.docx` text are capped at 2,000,000 bytes.
 * - `.docx` is read from `word/document.xml` only, with ZIP bomb limits,
 *   CRC verification, and DTD / entity declarations rejected.
 * - Errors carry a typed code and never include transcript content.
 */
import { createHash } from 'node:crypto';
import { inflateRawSync } from 'node:zlib';
import { decodeHTMLStrict } from 'entities';

export const SLACK_CHANNEL_TRANSCRIPT_INTAKE_VERSION = 'brainbase.slack-channel-transcript-intake.v1' as const;

/** Upper bound for downloaded bytes and for expanded `.docx` document XML. */
export const SLACK_CHANNEL_TRANSCRIPT_MAX_BYTES = 2_000_000;

/** A file-name date is accepted only when it is the post date (JST) or up to this many days before. */
export const SLACK_CHANNEL_TRANSCRIPT_MAX_PAST_DAYS = 14;

export const SLACK_CHANNEL_TRANSCRIPT_EXTENSIONS = Object.freeze(['txt', 'vtt', 'srt', 'docx'] as const);
export type SlackChannelTranscriptExtension = typeof SLACK_CHANNEL_TRANSCRIPT_EXTENSIONS[number];

/**
 * Safe failure categories for the thread reply. The label is the only text
 * that reaches Slack; it never contains transcript content or internals.
 */
export const SLACK_CHANNEL_TRANSCRIPT_FAILURE_REASONS = Object.freeze({
  size_limit_exceeded: 'サイズ上限超過',
  download_failed: 'ファイル取得失敗',
  transcript_unreadable: '文字起こし読取失敗',
  transcript_empty: '文字起こしが空',
  minutes_generation_failed: '議事録生成失敗',
  storage_failed: '保存失敗',
} as const);
export type SlackChannelTranscriptFailureReason = keyof typeof SLACK_CHANNEL_TRANSCRIPT_FAILURE_REASONS;

/** Detailed, content-free error codes. Each maps to exactly one reply reason. */
export const SLACK_CHANNEL_TRANSCRIPT_ERROR_REASON = Object.freeze({
  unsupported_extension: 'transcript_unreadable',
  input_too_large: 'size_limit_exceeded',
  expanded_too_large: 'size_limit_exceeded',
  invalid_encoding: 'transcript_unreadable',
  empty_transcript: 'transcript_empty',
  invalid_zip: 'transcript_unreadable',
  zip_entry_limit: 'transcript_unreadable',
  zip_compression_ratio: 'transcript_unreadable',
  zip_encrypted: 'transcript_unreadable',
  zip_unsupported_method: 'transcript_unreadable',
  zip_crc_mismatch: 'transcript_unreadable',
  docx_document_missing: 'transcript_unreadable',
  docx_document_duplicated: 'transcript_unreadable',
  xml_dtd_forbidden: 'transcript_unreadable',
  xml_invalid: 'transcript_unreadable',
} as const satisfies Record<string, SlackChannelTranscriptFailureReason>);
export type SlackChannelTranscriptErrorCode = keyof typeof SLACK_CHANNEL_TRANSCRIPT_ERROR_REASON;

export class SlackChannelTranscriptIntakeError extends Error {
  readonly code: SlackChannelTranscriptErrorCode;
  readonly reason: SlackChannelTranscriptFailureReason;

  constructor(code: SlackChannelTranscriptErrorCode) {
    // The message is the code only, so logs never receive transcript text.
    super(`slack_channel_transcript_intake:${code}`);
    this.name = 'SlackChannelTranscriptIntakeError';
    this.code = code;
    this.reason = SLACK_CHANNEL_TRANSCRIPT_ERROR_REASON[code];
  }
}

function fail(code: SlackChannelTranscriptErrorCode): never {
  throw new SlackChannelTranscriptIntakeError(code);
}

// ---------------------------------------------------------------------------
// Extension and size filters
// ---------------------------------------------------------------------------

/** Returns the transcript extension (lower case) or `null` when the file is not a transcript candidate. */
export function getSlackChannelTranscriptExtension(fileName: string): SlackChannelTranscriptExtension | null {
  if (typeof fileName !== 'string') return null;
  const match = /\.([A-Za-z0-9]+)$/.exec(fileName.trim());
  if (!match) return null;
  const ext = match[1].toLowerCase();
  return (SLACK_CHANNEL_TRANSCRIPT_EXTENSIONS as readonly string[]).includes(ext)
    ? ext as SlackChannelTranscriptExtension
    : null;
}

export function isSlackChannelTranscriptFile(fileName: string): boolean {
  return getSlackChannelTranscriptExtension(fileName) !== null;
}

/** Pre-download check against Slack `file.size`. Fails closed on a missing or invalid size. */
export function isSlackChannelTranscriptSizeAllowed(sizeBytes: unknown): boolean {
  return typeof sizeBytes === 'number'
    && Number.isSafeInteger(sizeBytes)
    && sizeBytes >= 0
    && sizeBytes <= SLACK_CHANNEL_TRANSCRIPT_MAX_BYTES;
}

// ---------------------------------------------------------------------------
// Dates (JST)
// ---------------------------------------------------------------------------

const JST_OFFSET_MS = 9 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Accepts a `Date`, epoch milliseconds, an ISO-8601 string, or a Slack `ts`
 * string (epoch seconds such as `"1765350000.123456"`).
 */
export type SlackChannelTranscriptInstant = Date | number | string;

function instantToMs(value: SlackChannelTranscriptInstant): number {
  let ms: number;
  if (value instanceof Date) ms = value.getTime();
  else if (typeof value === 'number') ms = value;
  else if (typeof value === 'string' && /^\d{9,11}(\.\d+)?$/.test(value.trim())) ms = Number(value.trim()) * 1000;
  else if (typeof value === 'string') ms = Date.parse(value);
  else ms = Number.NaN;
  if (!Number.isFinite(ms)) throw new TypeError('postedAt must be a valid Date, epoch milliseconds, ISO string, or Slack ts');
  return ms;
}

/** Calendar date (`YYYY-MM-DD`) of an instant in Asia/Tokyo (fixed UTC+9, no DST). */
export function toJstDateString(value: SlackChannelTranscriptInstant): string {
  return new Date(instantToMs(value) + JST_OFFSET_MS).toISOString().slice(0, 10);
}

function ymdToUtcMs(year: number, month: number, day: number): number | null {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return null;
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const ms = Date.UTC(year, month - 1, day);
  const d = new Date(ms);
  if (d.getUTCFullYear() !== year || d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) return null;
  return ms;
}

function utcMsToYmd(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

// ---------------------------------------------------------------------------
// File name → meeting title / date
// ---------------------------------------------------------------------------

export interface SlackChannelTranscriptFileNameInput {
  readonly fileName: string;
  readonly postedAt: SlackChannelTranscriptInstant;
  readonly projectCode: string;
}

export interface SlackChannelTranscriptFileNameResult {
  readonly meeting_title: string;
  readonly meeting_date: string;
  readonly date_source: 'file_name' | 'posted_at';
  readonly title_source: 'file_name' | 'fallback';
  readonly posted_date_jst: string;
}

interface DateCandidate {
  readonly start: number;
  readonly end: number;
  readonly resolve: (postedYear: number) => readonly number[];
}

const SEPARATED_DATE = /(?<!\d)(\d{4})[-_.](\d{1,2})[-_.](\d{1,2})(?!\d)/g;
const DIGIT_RUN = /(?<!\d)\d+(?!\d)/g;

function collectDateCandidates(text: string): DateCandidate[] {
  const candidates: DateCandidate[] = [];
  const taken: Array<[number, number]> = [];
  for (const m of text.matchAll(SEPARATED_DATE)) {
    const start = m.index ?? 0;
    const end = start + m[0].length;
    const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
    candidates.push({ start, end, resolve: () => [ymdToUtcMs(y, mo, d)].filter((v): v is number => v !== null) });
    taken.push([start, end]);
  }
  for (const m of text.matchAll(DIGIT_RUN)) {
    const start = m.index ?? 0;
    const end = start + m[0].length;
    if (taken.some(([s, e]) => start < e && end > s)) continue;
    const digits = m[0];
    if (digits.length === 8) {
      const [y, mo, d] = [Number(digits.slice(0, 4)), Number(digits.slice(4, 6)), Number(digits.slice(6, 8))];
      candidates.push({ start, end, resolve: () => [ymdToUtcMs(y, mo, d)].filter((v): v is number => v !== null) });
    } else if (digits.length === 6) {
      const [y, mo, d] = [2000 + Number(digits.slice(0, 2)), Number(digits.slice(2, 4)), Number(digits.slice(4, 6))];
      candidates.push({ start, end, resolve: () => [ymdToUtcMs(y, mo, d)].filter((v): v is number => v !== null) });
    } else if (digits.length === 4) {
      const [mo, d] = [Number(digits.slice(0, 2)), Number(digits.slice(2, 4))];
      // MMDD has no year: try the post year, then the previous year (year boundary).
      candidates.push({
        start,
        end,
        resolve: (postedYear) => [ymdToUtcMs(postedYear, mo, d), ymdToUtcMs(postedYear - 1, mo, d)]
          .filter((v): v is number => v !== null),
      });
    }
  }
  return candidates.sort((a, b) => a.start - b.start);
}

const TITLE_STOPWORDS = /文字起こし|文字起し|文字おこし|議事録|transcription|transcript/giu;
const SEPARATOR_CLASS = '[\\s_\\-‐－―・.,、。:：|｜/／~〜]';
const LEADING_SEPARATORS = new RegExp(`^${SEPARATOR_CLASS}+`, 'u');
const TRAILING_SEPARATORS = new RegExp(`${SEPARATOR_CLASS}+$`, 'u');
const INNER_SEPARATOR_RUN = /[\s_]+/gu;
const WRAPPING_BRACKETS = /^(?:\((.*)\)|\[(.*)\]|【(.*)】|「(.*)」|『(.*)』)$/u;
const EMPTY_BRACKETS = /\(\s*\)|（\s*）|\[\s*\]|【\s*】|「\s*」|『\s*』|<\s*>/gu;

function cleanTitle(raw: string): string {
  let title = raw.replace(TITLE_STOPWORDS, ' ');
  let previous: string;
  do {
    previous = title;
    title = title
      .replace(EMPTY_BRACKETS, ' ')
      .replace(LEADING_SEPARATORS, '')
      .replace(TRAILING_SEPARATORS, '');
    const wrapped = WRAPPING_BRACKETS.exec(title);
    if (wrapped) title = wrapped.slice(1).find((group) => group !== undefined) ?? '';
  } while (title !== previous);
  return title.replace(INNER_SEPARATOR_RUN, ' ').trim();
}

/** Strips control characters and caps the length so the title is safe as one line. */
function sanitizeTitle(title: string): string {
  // eslint-disable-next-line no-control-regex
  return title.replace(/[\u0000-\u001F\u007F\u2028\u2029]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200);
}

function assertProjectCode(projectCode: unknown): string {
  if (typeof projectCode !== 'string' || projectCode.trim() === '') {
    throw new TypeError('projectCode must be a non-empty string');
  }
  return sanitizeTitle(projectCode);
}

/**
 * Deterministically derives the meeting title and JST meeting date from the
 * posted file name.
 *
 * Date: the first `YYYY-MM-DD` (also `_` / `.` separators), `YYYYMMDD`,
 * `YYMMDD`, or `MMDD` token whose date is valid and falls between 14 days
 * before the post date (JST) and the post date itself. Otherwise the post date.
 *
 * Title: the file name without extension, accepted date token, transcript
 * stopwords (文字起こし / transcript / 議事録), and surrounding separators.
 * Falls back to `<project_code> 会議（<YYYY-MM-DD>）` when nothing remains.
 */
export function parseSlackChannelTranscriptFileName(input: SlackChannelTranscriptFileNameInput): SlackChannelTranscriptFileNameResult {
  const projectCode = assertProjectCode(input.projectCode);
  if (typeof input.fileName !== 'string') throw new TypeError('fileName must be a string');
  const postedDate = toJstDateString(input.postedAt);
  const [py, pm, pd] = postedDate.split('-').map(Number);
  const postedMs = Date.UTC(py, pm - 1, pd);
  const earliestMs = postedMs - SLACK_CHANNEL_TRANSCRIPT_MAX_PAST_DAYS * DAY_MS;

  const base = input.fileName.normalize('NFKC').trim().replace(/\.[A-Za-z0-9]+$/, '');
  let meetingDate = postedDate;
  let dateSource: SlackChannelTranscriptFileNameResult['date_source'] = 'posted_at';
  let titleRaw = base;
  for (const candidate of collectDateCandidates(base)) {
    const accepted = candidate.resolve(py).find((ms) => ms >= earliestMs && ms <= postedMs);
    if (accepted === undefined) continue;
    meetingDate = utcMsToYmd(accepted);
    dateSource = 'file_name';
    titleRaw = `${base.slice(0, candidate.start)} ${base.slice(candidate.end)}`;
    break;
  }

  const cleaned = sanitizeTitle(cleanTitle(titleRaw));
  return Object.freeze({
    meeting_title: cleaned || `${projectCode} 会議（${meetingDate}）`,
    meeting_date: meetingDate,
    date_source: dateSource,
    title_source: cleaned ? 'file_name' : 'fallback',
    posted_date_jst: postedDate,
  });
}

/** Key for "same meeting, revised transcript" lookups: NFKC, lower case, single spaces. */
export function normalizeSlackChannelMeetingTitle(title: string): string {
  return title.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
}

// ---------------------------------------------------------------------------
// Text decoding and normalization
// ---------------------------------------------------------------------------

function assertInputSize(bytes: Uint8Array): void {
  if (!(bytes instanceof Uint8Array)) throw new TypeError('bytes must be a Uint8Array');
  if (bytes.byteLength > SLACK_CHANNEL_TRANSCRIPT_MAX_BYTES) fail('input_too_large');
}

function decodeTextBytes(bytes: Uint8Array): string {
  try {
    if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
      return new TextDecoder('utf-16le', { fatal: true }).decode(bytes.subarray(2));
    }
    if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
      return new TextDecoder('utf-16be', { fatal: true }).decode(bytes.subarray(2));
    }
    // TextDecoder strips a leading UTF-8 BOM by default.
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return fail('invalid_encoding');
  }
}

const CUE_TIMING = /^\s*(?:\d+:)?\d{1,2}:\d{2}[.,]\d{1,3}\s*-->\s*(?:\d+:)?\d{1,2}:\d{2}[.,]\d{1,3}/;
const VTT_HEADER = /^WEBVTT(?:[ \t\n]|$)/;
const VTT_NOTE_BLOCK = /^NOTE(?:[ \t]|$)/;
const VTT_STYLE_OR_REGION_BLOCK = /^(?:STYLE|REGION)(?:[ \t]|$)/;

function decodeVttCharacterReferences(text: string): string {
  return text.replace(/&(?:[A-Za-z][A-Za-z0-9]*|#([0-9]+)|#[xX]([0-9A-Fa-f]+));/g, (reference, decimal, hex) => {
    if (decimal === undefined && hex === undefined) return decodeHTMLStrict(reference);
    const code = hex === undefined ? Number(decimal) : Number.parseInt(hex, 16);
    if (code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return reference;
    return String.fromCodePoint(code);
  });
}

function stripCueText(text: string, extension: 'vtt' | 'srt'): string {
  const blocks = text.split(/\n[ \t]*\n/);
  if (extension === 'vtt' && VTT_HEADER.test(text)) blocks.shift();
  const kept: string[] = [];
  for (const block of blocks) {
    const lines = block.split('\n');
    const firstLineIndex = lines.findIndex((line) => line.trim() !== '');
    const firstLine = lines[firstLineIndex]?.trim() ?? '';
    const timingIndex = lines.findIndex((line) => CUE_TIMING.test(line));
    if (extension === 'vtt') {
      if (VTT_NOTE_BLOCK.test(firstLine)) continue;
      const hasTimingAfterIdentifier = timingIndex === firstLineIndex + 1;
      if (VTT_STYLE_OR_REGION_BLOCK.test(firstLine) && !hasTimingAfterIdentifier) continue;
    }
    const body = timingIndex >= 0 ? lines.slice(timingIndex + 1) : lines;
    let joined = body.join('\n');
    if (extension === 'vtt') {
      joined = joined
        .replace(/<v(?:\.[^\s>]*)?\s+([^>]+)>/g, '$1: ')
        .replace(/<\/?[A-Za-z][^>]*>|<(?:\d+:)?\d{1,2}:\d{2}[.,]\d{1,3}>/g, '');
      joined = decodeVttCharacterReferences(joined);
    }
    if (timingIndex < 0 && extension === 'srt' && /^\s*\d+\s*$/.test(joined)) continue;
    kept.push(joined);
  }
  return kept.join('\n');
}

/**
 * Canonical transcript text used for storage and for the duplicate hash.
 * Removes BOMs, cue numbers and timecodes (`.vtt` / `.srt`), unifies line
 * endings, collapses horizontal whitespace, trims lines, and drops blank lines,
 * so CRLF/LF, BOM, and blank-line differences produce the same text.
 */
export function normalizeSlackChannelTranscriptText(text: string, extension: SlackChannelTranscriptExtension = 'txt'): string {
  if (typeof text !== 'string') throw new TypeError('text must be a string');
  let value = text.replace(/\uFEFF/g, '').replace(/\r\n?|\u2028|\u2029/g, '\n');
  if (extension === 'vtt' || extension === 'srt') value = stripCueText(value, extension);
  if (extension === 'vtt') value = value.replace(/\uFEFF/g, '').replace(/\r\n?|\u2028|\u2029/g, '\n');
  return value
    .normalize('NFC')
    .split('\n')
    .map((line) => line.replace(/[\t  　]+/g, ' ').trim())
    .filter((line) => line !== '')
    .join('\n');
}

/** Lowercase hex SHA-256 of the normalized text (UTF-8). */
export function computeNormalizedTranscriptSha256(normalizedText: string): string {
  if (typeof normalizedText !== 'string') throw new TypeError('normalizedText must be a string');
  return createHash('sha256').update(normalizedText, 'utf8').digest('hex');
}

// ---------------------------------------------------------------------------
// Safe .docx extraction
// ---------------------------------------------------------------------------

export interface DocxExtractionLimits {
  readonly maxInputBytes: number;
  readonly maxExpandedBytes: number;
  readonly maxEntries: number;
  readonly maxCompressionRatio: number;
}

export const DEFAULT_DOCX_EXTRACTION_LIMITS: DocxExtractionLimits = Object.freeze({
  maxInputBytes: SLACK_CHANNEL_TRANSCRIPT_MAX_BYTES,
  maxExpandedBytes: SLACK_CHANNEL_TRANSCRIPT_MAX_BYTES,
  maxEntries: 1000,
  maxCompressionRatio: 100,
});

const SIG_EOCD = 0x06054b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_LOCAL = 0x04034b50;
const DOCX_DOCUMENT_PATH = 'word/document.xml';

let crcTable: Uint32Array | null = null;
function crc32(bytes: Uint8Array): number {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n += 1) {
      let c = n;
      for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) crc = crcTable[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

interface ZipEntry {
  readonly name: string;
  readonly flags: number;
  readonly method: number;
  readonly crc: number;
  readonly compressedSize: number;
  readonly uncompressedSize: number;
  readonly localOffset: number;
}

function readZipEntries(bytes: Uint8Array, limits: DocxExtractionLimits): ZipEntry[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = (o: number) => view.getUint16(o, true);
  const u32 = (o: number) => view.getUint32(o, true);
  if (bytes.length < 22) fail('invalid_zip');

  let eocd = -1;
  const lowest = Math.max(0, bytes.length - 22 - 0xffff);
  for (let i = bytes.length - 22; i >= lowest; i -= 1) {
    if (u32(i) === SIG_EOCD && i + 22 + u16(i + 20) === bytes.length) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) fail('invalid_zip');
  const diskNumber = u16(eocd + 4);
  const cdDisk = u16(eocd + 6);
  const entriesOnDisk = u16(eocd + 8);
  const totalEntries = u16(eocd + 10);
  const cdSize = u32(eocd + 12);
  const cdOffset = u32(eocd + 16);
  // Multi-disk and ZIP64 archives are not valid .docx inputs here.
  if (diskNumber !== 0 || cdDisk !== 0 || entriesOnDisk !== totalEntries) fail('invalid_zip');
  if (totalEntries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) fail('invalid_zip');
  if (totalEntries > limits.maxEntries) fail('zip_entry_limit');
  if (cdOffset + cdSize > eocd) fail('invalid_zip');

  const entries: ZipEntry[] = [];
  let p = cdOffset;
  const cdEnd = cdOffset + cdSize;
  for (let i = 0; i < totalEntries; i += 1) {
    if (p + 46 > cdEnd || u32(p) !== SIG_CENTRAL) fail('invalid_zip');
    const nameLen = u16(p + 28);
    const extraLen = u16(p + 30);
    const commentLen = u16(p + 32);
    const next = p + 46 + nameLen + extraLen + commentLen;
    if (next > cdEnd) fail('invalid_zip');
    const compressedSize = u32(p + 20);
    const uncompressedSize = u32(p + 24);
    const localOffset = u32(p + 42);
    if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff || localOffset === 0xffffffff) fail('invalid_zip');
    let name: string;
    try {
      name = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(p + 46, p + 46 + nameLen));
    } catch {
      return fail('invalid_zip');
    }
    entries.push({
      name,
      flags: u16(p + 8),
      method: u16(p + 10),
      crc: u32(p + 16),
      compressedSize,
      uncompressedSize,
      localOffset,
    });
    p = next;
  }
  if (p !== cdEnd) fail('invalid_zip');
  return entries;
}

function readZipEntryData(bytes: Uint8Array, entry: ZipEntry, limits: DocxExtractionLimits): Uint8Array {
  if (entry.flags & 0x1 || entry.flags & 0x40) fail('zip_encrypted');
  if (entry.method !== 0 && entry.method !== 8) fail('zip_unsupported_method');
  if (entry.uncompressedSize > limits.maxExpandedBytes) fail('expanded_too_large');
  if (entry.uncompressedSize > 0) {
    if (entry.compressedSize === 0) fail('zip_compression_ratio');
    if (entry.uncompressedSize / entry.compressedSize > limits.maxCompressionRatio) fail('zip_compression_ratio');
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const lo = entry.localOffset;
  if (lo + 30 > bytes.length || view.getUint32(lo, true) !== SIG_LOCAL) fail('invalid_zip');
  const localNameLen = view.getUint16(lo + 26, true);
  const localExtraLen = view.getUint16(lo + 28, true);
  const localName = Buffer.from(bytes.subarray(lo + 30, lo + 30 + localNameLen)).toString('utf8');
  if (localName !== entry.name) fail('invalid_zip');
  const dataStart = lo + 30 + localNameLen + localExtraLen;
  const dataEnd = dataStart + entry.compressedSize;
  if (dataEnd > bytes.length) fail('invalid_zip');
  const compressed = bytes.subarray(dataStart, dataEnd);

  let data: Uint8Array;
  if (entry.method === 0) {
    if (entry.compressedSize !== entry.uncompressedSize) fail('invalid_zip');
    data = compressed;
  } else {
    try {
      // maxOutputLength stops inflation as soon as the cap is crossed (bomb defense
      // even when the declared size lies).
      data = inflateRawSync(compressed, { maxOutputLength: limits.maxExpandedBytes + 1 });
    } catch (error) {
      if ((error as { code?: string }).code === 'ERR_BUFFER_TOO_LARGE') fail('expanded_too_large');
      return fail('invalid_zip');
    }
  }
  if (data.byteLength > limits.maxExpandedBytes) fail('expanded_too_large');
  if (data.byteLength !== entry.uncompressedSize) fail('invalid_zip');
  if (crc32(data) !== entry.crc) fail('zip_crc_mismatch');
  return data;
}

const XML_PREDEFINED_ENTITIES: Readonly<Record<string, string>> = Object.freeze({
  lt: '<', gt: '>', amp: '&', quot: '"', apos: "'",
});

function decodeXmlText(text: string): string {
  return text.replace(/&(?:([^;&\s<]{1,32});)?/g, (_whole, name: string | undefined) => {
    if (name === undefined) return fail('xml_invalid');
    if (Object.prototype.hasOwnProperty.call(XML_PREDEFINED_ENTITIES, name)) return XML_PREDEFINED_ENTITIES[name];
    const numeric = /^#(?:x([0-9A-Fa-f]{1,6})|([0-9]{1,7}))$/.exec(name);
    if (numeric) {
      const code = numeric[1] !== undefined ? Number.parseInt(numeric[1], 16) : Number(numeric[2]);
      if (code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff) || code === 0) fail('xml_invalid');
      return String.fromCodePoint(code);
    }
    // Any other entity would need a DTD, which is forbidden.
    return fail('xml_invalid');
  });
}

function localTagName(qualified: string): string {
  const colon = qualified.indexOf(':');
  return colon >= 0 ? qualified.slice(colon + 1) : qualified;
}

/**
 * Converts WordprocessingML `document.xml` into plain text. Only `<w:t>` text
 * is kept; paragraphs and breaks become newlines and tabs become tabs. Deleted
 * revisions (`<w:delText>`) and instruction text are ignored. Any DOCTYPE or
 * ENTITY declaration is rejected before parsing.
 */
export function wordprocessingXmlToPlainText(xml: string): string {
  if (typeof xml !== 'string') throw new TypeError('xml must be a string');
  if (/<!DOCTYPE|<!ENTITY|<!ELEMENT|<!ATTLIST/i.test(xml)) fail('xml_dtd_forbidden');

  const out: string[] = [];
  const openTags: string[] = [];
  const tagToken = /<(?:[^<>"']|"[^"]*"|'[^']*')*>/y;
  let seenRoot = false;
  let textDepth = 0;
  let i = xml.startsWith('\uFEFF') ? 1 : 0;
  while (i < xml.length) {
    const lt = xml.indexOf('<', i);
    const chunkEnd = lt < 0 ? xml.length : lt;
    if (chunkEnd > i) {
      const raw = xml.slice(i, chunkEnd);
      if (openTags.length === 0 && /[^ \t\r\n]/.test(raw)) fail('xml_invalid');
      const decoded = decodeXmlText(raw);
      if (textDepth > 0) out.push(decoded);
    }
    if (lt < 0) break;
    if (xml.startsWith('<?', lt)) {
      const end = xml.indexOf('?>', lt + 2);
      if (end < 0) fail('xml_invalid');
      i = end + 2;
      continue;
    }
    if (xml.startsWith('<!--', lt)) {
      const end = xml.indexOf('-->', lt + 4);
      if (end < 0) fail('xml_invalid');
      i = end + 3;
      continue;
    }
    if (xml.startsWith('<![CDATA[', lt)) {
      const end = xml.indexOf(']]>', lt + 9);
      if (end < 0 || openTags.length === 0) fail('xml_invalid');
      if (textDepth > 0) out.push(xml.slice(lt + 9, end));
      i = end + 3;
      continue;
    }
    if (xml.startsWith('<!', lt)) fail('xml_dtd_forbidden');
    tagToken.lastIndex = lt;
    const token = tagToken.exec(xml);
    if (!token) fail('xml_invalid');
    const tag = token[0].slice(1, -1);
    const match = /^(\/?)([A-Za-z_][\w.:-]*)(?:[ \t\r\n]+[A-Za-z_:][\w.:-]*[ \t\r\n]*=[ \t\r\n]*(?:"[^"<]*"|'[^'<]*'))*[ \t\r\n]*(\/?)$/.exec(tag);
    if (!match) fail('xml_invalid');
    const closing = match[1] === '/';
    const selfClosing = match[3] === '/';
    const qualifiedName = match[2];
    if (closing) {
      if (tag.slice(1).trimEnd() !== qualifiedName || openTags.pop() !== qualifiedName) fail('xml_invalid');
    } else {
      if (openTags.length === 0) {
        if (seenRoot) fail('xml_invalid');
        seenRoot = true;
      }
      if (!selfClosing) openTags.push(qualifiedName);
    }
    const name = localTagName(qualifiedName);
    if (name === 't') {
      if (closing) textDepth -= 1;
      else if (!selfClosing) textDepth += 1;
    } else if (!closing && (name === 'tab' || name === 'ptab')) {
      out.push('\t');
    } else if (!closing && (name === 'br' || name === 'cr')) {
      out.push('\n');
    } else if (closing && name === 'p') {
      out.push('\n');
    }
    i = tagToken.lastIndex;
  }
  if (!seenRoot || openTags.length > 0) fail('xml_invalid');
  return out.join('');
}

/**
 * Reads `word/document.xml` from a `.docx` (ZIP) buffer and returns its plain
 * text. No other entry is decompressed. Rejects oversized input, too many
 * entries, suspicious compression ratios, expanded size over the limit,
 * encryption, unsupported methods, CRC mismatches, malformed archives, and
 * DTD / entity declarations with a typed `SlackChannelTranscriptIntakeError`.
 */
export function extractDocxPlainText(bytes: Uint8Array, limits: Partial<DocxExtractionLimits> = {}): string {
  const effective: DocxExtractionLimits = { ...DEFAULT_DOCX_EXTRACTION_LIMITS, ...limits };
  if (!(bytes instanceof Uint8Array)) throw new TypeError('bytes must be a Uint8Array');
  if (bytes.byteLength > effective.maxInputBytes) fail('input_too_large');
  const entries = readZipEntries(bytes, effective);
  const documents = entries.filter((entry) => entry.name === DOCX_DOCUMENT_PATH);
  if (documents.length === 0) fail('docx_document_missing');
  if (documents.length > 1) fail('docx_document_duplicated');
  const data = readZipEntryData(bytes, documents[0], effective);
  let xml: string;
  try {
    xml = new TextDecoder('utf-8', { fatal: true }).decode(data);
  } catch {
    return fail('invalid_encoding');
  }
  return wordprocessingXmlToPlainText(xml);
}

// ---------------------------------------------------------------------------
// One-call preparation
// ---------------------------------------------------------------------------

export interface SlackChannelTranscriptPrepareInput extends SlackChannelTranscriptFileNameInput {
  readonly bytes: Uint8Array;
}

export interface PreparedSlackChannelTranscript extends SlackChannelTranscriptFileNameResult {
  readonly version: typeof SLACK_CHANNEL_TRANSCRIPT_INTAKE_VERSION;
  readonly extension: SlackChannelTranscriptExtension;
  readonly normalized_title: string;
  readonly normalized_text: string;
  readonly normalized_transcript_sha256: string;
  readonly normalized_text_bytes: number;
}

/** Decodes the file bytes (text or `.docx`) and returns normalized transcript text. */
export function decodeSlackChannelTranscriptBytes(bytes: Uint8Array, extension: SlackChannelTranscriptExtension): string {
  assertInputSize(bytes);
  const text = extension === 'docx' ? extractDocxPlainText(bytes) : decodeTextBytes(bytes);
  const normalized = normalizeSlackChannelTranscriptText(text, extension);
  if (Buffer.byteLength(normalized, 'utf8') > SLACK_CHANNEL_TRANSCRIPT_MAX_BYTES) fail('expanded_too_large');
  if (normalized === '') fail('empty_transcript');
  return normalized;
}

/**
 * Full pure pipeline for one posted file: extension check, size check,
 * decoding / `.docx` extraction, normalization, SHA-256, title and date.
 */
export function prepareSlackChannelTranscript(input: SlackChannelTranscriptPrepareInput): PreparedSlackChannelTranscript {
  const extension = getSlackChannelTranscriptExtension(input.fileName);
  if (!extension) fail('unsupported_extension');
  const parsed = parseSlackChannelTranscriptFileName(input);
  const normalizedText = decodeSlackChannelTranscriptBytes(input.bytes, extension);
  return Object.freeze({
    version: SLACK_CHANNEL_TRANSCRIPT_INTAKE_VERSION,
    extension,
    ...parsed,
    normalized_title: normalizeSlackChannelMeetingTitle(parsed.meeting_title),
    normalized_text: normalizedText,
    normalized_transcript_sha256: computeNormalizedTranscriptSha256(normalizedText),
    normalized_text_bytes: Buffer.byteLength(normalizedText, 'utf8'),
  });
}

// ---------------------------------------------------------------------------
// Thread reply
// ---------------------------------------------------------------------------

export type SlackChannelTranscriptReplyInput =
  | { readonly kind: 'registered'; readonly meetingTitle: string; readonly meetingDate: string }
  | { readonly kind: 'duplicate'; readonly meetingTitle: string; readonly meetingDate: string }
  | { readonly kind: 'failed'; readonly reason: SlackChannelTranscriptFailureReason };

/** Escapes the three characters Slack treats as control syntax (`&`, `<`, `>`), which also blocks `<!channel>`-style mentions. */
export function escapeSlackText(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** Maps any thrown value to a safe reply reason; unknown errors map to `fallback`. */
export function toSlackChannelTranscriptFailureReason(
  error: unknown,
  fallback: SlackChannelTranscriptFailureReason = 'transcript_unreadable',
): SlackChannelTranscriptFailureReason {
  return error instanceof SlackChannelTranscriptIntakeError ? error.reason : fallback;
}

/**
 * The single-line thread reply. Never contains transcript text.
 * - registered: `Brainbase に登録しました：<会議名>（<YYYY-MM-DD>）`
 * - duplicate:  `登録済みです：<会議名>（<YYYY-MM-DD>）`
 * - failed:     `登録できませんでした（理由：<区分>）`
 */
export function formatSlackChannelTranscriptReply(input: SlackChannelTranscriptReplyInput): string {
  if (input.kind === 'failed') {
    const label = Object.prototype.hasOwnProperty.call(SLACK_CHANNEL_TRANSCRIPT_FAILURE_REASONS, input.reason)
      ? SLACK_CHANNEL_TRANSCRIPT_FAILURE_REASONS[input.reason]
      : null;
    if (!label) throw new TypeError('reason must be a SlackChannelTranscriptFailureReason');
    return `登録できませんでした（理由：${label}）`;
  }
  if (input.kind !== 'registered' && input.kind !== 'duplicate') throw new TypeError('kind must be registered, duplicate, or failed');
  if (typeof input.meetingDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(input.meetingDate)) {
    throw new TypeError('meetingDate must be YYYY-MM-DD');
  }
  const title = typeof input.meetingTitle === 'string' ? sanitizeTitle(input.meetingTitle) : '';
  if (!title) throw new TypeError('meetingTitle must be a non-empty string');
  const prefix = input.kind === 'registered' ? 'Brainbase に登録しました：' : '登録済みです：';
  return `${prefix}${escapeSlackText(title)}（${input.meetingDate}）`;
}
