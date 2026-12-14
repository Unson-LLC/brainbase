import { createHash } from 'node:crypto';
import { deflateRawSync } from 'node:zlib';

import { describe, expect, it } from 'vitest';

import {
  SLACK_CHANNEL_TRANSCRIPT_FAILURE_REASONS,
  SLACK_CHANNEL_TRANSCRIPT_MAX_BYTES,
  SlackChannelTranscriptIntakeError,
  computeNormalizedTranscriptSha256,
  extractDocxPlainText,
  formatSlackChannelTranscriptReply,
  getSlackChannelTranscriptExtension,
  isSlackChannelTranscriptFile,
  isSlackChannelTranscriptSizeAllowed,
  normalizeSlackChannelTranscriptText,
  parseSlackChannelTranscriptFileName,
  prepareSlackChannelTranscript,
  toJstDateString,
  toSlackChannelTranscriptFailureReason,
  wordprocessingXmlToPlainText,
} from '../src/slack-channel-transcript-intake.js';

// All fixtures are synthetic. No real meeting data is used.
const POSTED_AT = '2026-12-11T03:00:00.000Z'; // 2026-12-11 12:00 JST
const PROJECT = 'demo';

function parse(fileName: string, postedAt: string | number | Date = POSTED_AT) {
  return parseSlackChannelTranscriptFileName({ fileName, postedAt, projectCode: PROJECT });
}

function expectIntakeError(fn: () => unknown, code: string) {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(SlackChannelTranscriptIntakeError);
    expect((error as SlackChannelTranscriptIntakeError).code).toBe(code);
    return error as SlackChannelTranscriptIntakeError;
  }
  throw new Error(`expected SlackChannelTranscriptIntakeError(${code})`);
}

// --- minimal synthetic ZIP builder ---------------------------------------
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();
function crc32(buf: Uint8Array): number {
  let crc = 0xffffffff;
  for (const b of buf) crc = CRC_TABLE[(crc ^ b) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

interface ZipInput {
  name: string;
  data: Buffer;
  method?: 0 | 8;
  flags?: number;
  crcOverride?: number;
  declaredSizeOverride?: number;
}

function buildZip(inputs: ZipInput[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const input of inputs) {
    const method = input.method ?? 8;
    const compressed = method === 8 ? deflateRawSync(input.data) : input.data;
    const name = Buffer.from(input.name, 'utf8');
    const crc = input.crcOverride ?? crc32(input.data);
    const size = input.declaredSizeOverride ?? input.data.length;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(input.flags ?? 0, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(size, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, name, compressed);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(input.flags ?? 0, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(size, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);
    offset += local.length + name.length + compressed.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(inputs.length, 8);
  eocd.writeUInt16LE(inputs.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, eocd]);
}

const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
function documentXml(paragraphs: string[]): string {
  const body = paragraphs.map((p) => `<w:p><w:r><w:t xml:space="preserve">${p}</w:t></w:r></w:p>`).join('');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="${W_NS}"><w:body>${body}</w:body></w:document>`;
}
function buildDocx(xml: string, extra: ZipInput[] = []): Buffer {
  return buildZip([
    { name: '[Content_Types].xml', data: Buffer.from('<Types/>') },
    { name: DOCX_PATH, data: Buffer.from(xml, 'utf8') },
    ...extra,
  ]);
}
const DOCX_PATH = 'word/document.xml';

// --------------------------------------------------------------------------

describe('extension filter', () => {
  it.each(['a.txt', 'a.vtt', 'a.srt', 'a.docx', 'A.TXT', 'b.VtT', 'c.Srt', 'd.DOCX'])('accepts %s', (name) => {
    expect(isSlackChannelTranscriptFile(name)).toBe(true);
  });
  it.each(['a.md', 'a.xlsx', 'a.pdf', 'a.png', 'a.doc', 'a.txt.zip', 'txt', 'noext', ''])('rejects %s', (name) => {
    expect(isSlackChannelTranscriptFile(name)).toBe(false);
  });
  it('returns the lower-case extension', () => {
    expect(getSlackChannelTranscriptExtension('テスト定例.DOCX')).toBe('docx');
    expect(getSlackChannelTranscriptExtension('notes.md')).toBeNull();
  });
  it('checks Slack file.size before download and fails closed on bad values', () => {
    expect(isSlackChannelTranscriptSizeAllowed(SLACK_CHANNEL_TRANSCRIPT_MAX_BYTES)).toBe(true);
    expect(isSlackChannelTranscriptSizeAllowed(SLACK_CHANNEL_TRANSCRIPT_MAX_BYTES + 1)).toBe(false);
    expect(isSlackChannelTranscriptSizeAllowed(undefined)).toBe(false);
    expect(isSlackChannelTranscriptSizeAllowed(-1)).toBe(false);
    expect(isSlackChannelTranscriptSizeAllowed('100')).toBe(false);
  });
});

describe('file name → meeting title / date', () => {
  it('parses the reference example with MMDD', () => {
    const result = parse('テスト定例文字起こし1210.txt');
    expect(result).toMatchObject({ meeting_title: 'テスト定例', meeting_date: '2026-12-10', date_source: 'file_name', title_source: 'file_name' });
  });

  it.each([
    ['週次定例_2026-12-05.vtt', '週次定例', '2026-12-05'],
    ['2026_12_05 週次定例.srt', '週次定例', '2026-12-05'],
    ['週次定例_20261205_transcript.docx', '週次定例', '2026-12-05'],
    ['261205-週次定例-議事録.txt', '週次定例', '2026-12-05'],
    ['週次定例 1205 Transcript.TXT', '週次定例', '2026-12-05'],
    ['【週次定例】文字起こし（1205）.txt', '週次定例', '2026-12-05'],
  ])('parses %s', (fileName, title, date) => {
    const result = parse(fileName);
    expect(result.meeting_title).toBe(title);
    expect(result.meeting_date).toBe(date);
    expect(result.date_source).toBe('file_name');
  });

  it('accepts exactly 14 days before the post date and rejects 15 days before', () => {
    expect(parse('定例1127.txt')).toMatchObject({ meeting_date: '2026-11-27', date_source: 'file_name', meeting_title: '定例' });
    const tooOld = parse('定例1126.txt');
    expect(tooOld).toMatchObject({ meeting_date: '2026-12-11', date_source: 'posted_at' });
    expect(tooOld.meeting_title).toBe('定例1126');
  });

  it('accepts the post date itself and rejects future dates', () => {
    expect(parse('定例1211.txt')).toMatchObject({ meeting_date: '2026-12-11', date_source: 'file_name' });
    expect(parse('定例1212.txt')).toMatchObject({ meeting_date: '2026-12-11', date_source: 'posted_at' });
    expect(parse('定例2026-12-12.txt')).toMatchObject({ meeting_date: '2026-12-11', date_source: 'posted_at' });
  });

  it('uses the JST calendar date of the post', () => {
    // 2026-12-10 15:30 UTC = 2026-12-11 00:30 JST, so 1211 is "today" and allowed.
    expect(parse('定例1211.txt', '2026-12-10T15:30:00.000Z').meeting_date).toBe('2026-12-11');
    // 2026-12-10 14:30 UTC = 2026-12-10 23:30 JST, so 1211 is in the future.
    expect(parse('定例1211.txt', '2026-12-10T14:30:00.000Z')).toMatchObject({ meeting_date: '2026-12-10', date_source: 'posted_at' });
    expect(toJstDateString('1796916600.000100')).toBe('2026-12-11');
  });

  it('rolls MMDD back to the previous year across the year boundary', () => {
    expect(parse('定例1228.txt', '2027-01-05T01:00:00.000Z')).toMatchObject({ meeting_date: '2026-12-28', date_source: 'file_name' });
  });

  it('rejects impossible calendar dates', () => {
    expect(parse('定例0230.txt', '2027-03-05T01:00:00.000Z')).toMatchObject({ meeting_date: '2027-03-05', date_source: 'posted_at' });
    expect(parse('定例1340.txt').date_source).toBe('posted_at');
  });

  it('falls back to the post date when the file name has no date', () => {
    expect(parse('週次定例.txt')).toMatchObject({ meeting_title: '週次定例', meeting_date: '2026-12-11', date_source: 'posted_at' });
  });

  it('falls back to the project default title when nothing remains', () => {
    expect(parse('文字起こし1210.txt')).toMatchObject({ meeting_title: 'demo 会議（2026-12-10）', title_source: 'fallback' });
    expect(parse('transcript.vtt')).toMatchObject({ meeting_title: 'demo 会議（2026-12-11）', title_source: 'fallback' });
    expect(parse('_議事録_.docx').title_source).toBe('fallback');
  });

  it('fails loudly on invalid inputs', () => {
    expect(() => parseSlackChannelTranscriptFileName({ fileName: 'a.txt', postedAt: 'not a date', projectCode: PROJECT })).toThrow(TypeError);
    expect(() => parseSlackChannelTranscriptFileName({ fileName: 'a.txt', postedAt: POSTED_AT, projectCode: ' ' })).toThrow(TypeError);
  });
});

describe('normalization and SHA-256 duplicate key', () => {
  const lf = 'Aさん: こんにちは\nBさん:  進捗を共有します\n';
  it('produces the same hash across CRLF / LF / BOM / blank line / spacing differences', () => {
    const variants = [
      lf,
      lf.replace(/\n/g, '\r\n'),
      `\uFEFF${lf}`,
      `\n\n${lf.replace('\n', '\n\n\n')}  \n`,
      'Aさん:\tこんにちは  \r\nBさん: 進捗を共有します',
    ];
    const hashes = variants.map((v) => computeNormalizedTranscriptSha256(normalizeSlackChannelTranscriptText(v)));
    expect(new Set(hashes).size).toBe(1);
    expect(hashes[0]).toBe(createHash('sha256').update('Aさん: こんにちは\nBさん: 進捗を共有します').digest('hex'));
  });

  it('produces a different hash for different content', () => {
    const a = computeNormalizedTranscriptSha256(normalizeSlackChannelTranscriptText('議題A'));
    const b = computeNormalizedTranscriptSha256(normalizeSlackChannelTranscriptText('議題B'));
    expect(a).not.toBe(b);
  });

  it('removes .vtt header, notes, cue ids, timecodes, and voice tags', () => {
    const vtt = 'WEBVTT\n\nNOTE synthetic\n\ncue-1\n00:00:01.000 --> 00:00:03.000\n<v Aさん>おはようございます</v>\n\n2\n00:00:04.000 --> 00:00:06.500 align:start\nBさん: 始めます\n';
    expect(normalizeSlackChannelTranscriptText(vtt, 'vtt')).toBe('Aさん: おはようございます\nBさん: 始めます');
  });

  it('preserves cues with a WEBVTT-prefixed identifier after the header', () => {
    const vtt = '\uFEFFWEBVTT synthetic\n\nWEBVTT planning\n00:00.000 --> 00:01.000\nDecision\n\n00:02.000 --> 00:03.000\nNext';
    expect(normalizeSlackChannelTranscriptText(vtt, 'vtt')).toBe('Decision\nNext');
  });

  it('decodes WebVTT character references to match the equivalent TXT hash', () => {
    const vtt = 'WEBVTT\n\n00:00.000 --> 00:01.000\nR&amp;D&nbsp;&lt;b&gt; &#65; &#x1F680; e&#x301; &amp;lt;';
    const expected = 'R&D <b> A 🚀 é &lt;';
    const normalized = normalizeSlackChannelTranscriptText(vtt, 'vtt');
    expect(normalized).toBe(expected);
    expect(computeNormalizedTranscriptSha256(normalized))
      .toBe(computeNormalizedTranscriptSha256(normalizeSlackChannelTranscriptText(expected)));
  });

  it.each(['STYLE', 'REGION', 'STYLE planning', 'REGION planning'])('preserves %s as a cue identifier', (identifier) => {
    const vtt = [
      'WEBVTT', '', 'STYLE', '::cue { color: red }', '', 'REGION', 'id:track', '',
      'NOTE example', '00:00.000 --> 00:01.000', 'Comment', '',
      identifier, '00:01.000 --> 00:02.000', 'Decision',
    ].join('\n');
    expect(normalizeSlackChannelTranscriptText(vtt, 'vtt')).toBe('Decision');
  });

  it('matches the TXT deduplication key for other HTML named references', () => {
    const input = { postedAt: POSTED_AT, projectCode: PROJECT };
    const vtt = prepareSlackChannelTranscript({
      ...input, fileName: 'sample.vtt',
      bytes: Buffer.from('WEBVTT\n\n00:00.000 --> 00:01.000\n&copy; &mdash; &Aacute; &frac12; &amp;copy;'),
    });
    const txt = prepareSlackChannelTranscript({
      ...input, fileName: 'sample.txt', bytes: Buffer.from('© — Á ½ &copy;'),
    });
    expect(vtt.normalized_text).toBe(txt.normalized_text);
    expect(vtt.normalized_transcript_sha256).toBe(txt.normalized_transcript_sha256);
  });

  it('removes WebVTT timestamps with three or more hour digits', () => {
    const vtt = 'WEBVTT\n\n100:00:00.000 --> 1000:00:01.000\nDecision <100:00:00.500>made';
    expect(normalizeSlackChannelTranscriptText(vtt, 'vtt')).toBe('Decision made');
  });

  it('removes .srt numbers and timecodes so .srt and .txt of the same lines match', () => {
    const srt = '1\r\n00:00:01,000 --> 00:00:03,000\r\nAさん: おはようございます\r\n\r\n2\r\n00:00:04,000 --> 00:00:06,000\r\nBさん: 始めます\r\n';
    const normalized = normalizeSlackChannelTranscriptText(srt, 'srt');
    expect(normalized).toBe('Aさん: おはようございます\nBさん: 始めます');
    expect(computeNormalizedTranscriptSha256(normalized))
      .toBe(computeNormalizedTranscriptSha256(normalizeSlackChannelTranscriptText('Aさん: おはようございます\r\nBさん: 始めます')));
  });

  it('prepares a text file end to end', () => {
    const prepared = prepareSlackChannelTranscript({
      fileName: 'テスト定例文字起こし1210.txt',
      bytes: Buffer.from(`\uFEFF${lf.replace(/\n/g, '\r\n')}`, 'utf8'),
      postedAt: POSTED_AT,
      projectCode: PROJECT,
    });
    expect(prepared).toMatchObject({
      extension: 'txt',
      meeting_title: 'テスト定例',
      meeting_date: '2026-12-10',
      normalized_title: 'テスト定例',
      normalized_text: 'Aさん: こんにちは\nBさん: 進捗を共有します',
    });
    expect(prepared.normalized_transcript_sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it('decodes UTF-16 with BOM to the same hash as UTF-8', () => {
    const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(lf, 'utf16le')]);
    const a = prepareSlackChannelTranscript({ fileName: 'x.txt', bytes: utf16, postedAt: POSTED_AT, projectCode: PROJECT });
    const b = prepareSlackChannelTranscript({ fileName: 'x.txt', bytes: Buffer.from(lf), postedAt: POSTED_AT, projectCode: PROJECT });
    expect(a.normalized_transcript_sha256).toBe(b.normalized_transcript_sha256);
  });

  it('rejects unsupported, oversized, non-UTF-8, and empty inputs with typed errors', () => {
    const base = { postedAt: POSTED_AT, projectCode: PROJECT };
    expectIntakeError(() => prepareSlackChannelTranscript({ ...base, fileName: 'x.md', bytes: Buffer.from('a') }), 'unsupported_extension');
    const big = expectIntakeError(() => prepareSlackChannelTranscript({ ...base, fileName: 'x.txt', bytes: Buffer.alloc(SLACK_CHANNEL_TRANSCRIPT_MAX_BYTES + 1, 0x61) }), 'input_too_large');
    expect(big.reason).toBe('size_limit_exceeded');
    expectIntakeError(() => prepareSlackChannelTranscript({ ...base, fileName: 'x.txt', bytes: Buffer.from([0x82, 0xa0, 0xff]) }), 'invalid_encoding');
    const empty = expectIntakeError(() => prepareSlackChannelTranscript({ ...base, fileName: 'x.vtt', bytes: Buffer.from('WEBVTT\n\n00:00:01.000 --> 00:00:02.000\n\n') }), 'empty_transcript');
    expect(empty.reason).toBe('transcript_empty');
  });
});

describe('safe .docx extraction', () => {
  it('extracts plain text from word/document.xml', () => {
    const xml = documentXml(['Aさん: 議題を確認します', 'Bさん: 了解 &amp; 賛成 &#x2713;']).replace(
      '</w:body>',
      '<w:p><w:r><w:t>前</w:t><w:tab/><w:t>後</w:t><w:br/><w:t>改行</w:t><w:delText>削除済み</w:delText></w:r></w:p></w:body>',
    );
    expect(extractDocxPlainText(buildDocx(xml))).toBe('Aさん: 議題を確認します\nBさん: 了解 & 賛成 ✓\n前\t後\n改行\n');
  });

  it('prepares .docx and .txt of the same content to the same hash', () => {
    const lines = ['Aさん: 議題を確認します', 'Bさん: 了解しました'];
    const docx = prepareSlackChannelTranscript({ fileName: 'テスト定例_1209.docx', bytes: buildDocx(documentXml(lines)), postedAt: POSTED_AT, projectCode: PROJECT });
    const txt = prepareSlackChannelTranscript({ fileName: 'テスト定例_1209.txt', bytes: Buffer.from(lines.join('\r\n')), postedAt: POSTED_AT, projectCode: PROJECT });
    expect(docx).toMatchObject({ extension: 'docx', meeting_title: 'テスト定例', meeting_date: '2026-12-09' });
    expect(docx.normalized_transcript_sha256).toBe(txt.normalized_transcript_sha256);
  });

  it('rejects DOCX with missing or mismatched XML closing tags during intake', () => {
    const xml = documentXml(['Synthetic fragment']);
    for (const malformed of [
      xml.slice(0, xml.indexOf('</w:t>')),
      xml.replace('</w:document>', ''),
      xml.replace('</w:t>', '</other:t>'),
    ]) {
      expectIntakeError(() => prepareSlackChannelTranscript({
        fileName: 'sample.docx',
        bytes: buildDocx(malformed),
        postedAt: POSTED_AT,
        projectCode: PROJECT,
      }), 'xml_invalid');
    }
  });

  it.each([
    ['multiple roots', '<p><t>First</t></p><p><t>Second</t></p>'],
    ['a self-closing root followed by a second root', '<empty/><p><t>Second</t></p>'],
    ['an unquoted attribute value', '<p flag=unquoted><t>Accepted</t></p>'],
  ])('rejects DOCX with %s during intake', (_description, malformed) => {
    expectIntakeError(() => prepareSlackChannelTranscript({
      fileName: 'sample.docx',
      bytes: buildDocx(malformed),
      postedAt: POSTED_AT,
      projectCode: PROJECT,
    }), 'xml_invalid');
  });

  it('accepts quoted attribute values containing spaces and greater-than signs', () => {
    const xml = "<p first='a > b' second=\"c d\"><t>Decision</t></p>";
    expect(extractDocxPlainText(buildDocx(xml))).toBe('Decision\n');
  });

  it('accepts stored (method 0) entries', () => {
    const bytes = buildZip([{ name: DOCX_PATH, data: Buffer.from(documentXml(['保存形式'])), method: 0 }]);
    expect(extractDocxPlainText(bytes)).toBe('保存形式\n');
  });

  it('rejects non-ZIP and truncated archives', () => {
    expectIntakeError(() => extractDocxPlainText(Buffer.from('this is not a zip archive at all')), 'invalid_zip');
    const good = buildDocx(documentXml(['x']));
    expectIntakeError(() => extractDocxPlainText(good.subarray(0, good.length - 5)), 'invalid_zip');
    const corrupted = Buffer.from(good);
    corrupted.writeUInt32LE(0xdeadbeef, corrupted.length - 22 + 16); // central directory offset
    expectIntakeError(() => extractDocxPlainText(corrupted), 'invalid_zip');
  });

  it('rejects archives without document.xml or with a duplicated document.xml', () => {
    expectIntakeError(() => extractDocxPlainText(buildZip([{ name: 'word/other.xml', data: Buffer.from('<a/>') }])), 'docx_document_missing');
    const doc = { name: DOCX_PATH, data: Buffer.from(documentXml(['x'])) };
    expectIntakeError(() => extractDocxPlainText(buildZip([doc, doc])), 'docx_document_duplicated');
  });

  it('rejects input over the byte limit', () => {
    const error = expectIntakeError(() => extractDocxPlainText(Buffer.alloc(SLACK_CHANNEL_TRANSCRIPT_MAX_BYTES + 1)), 'input_too_large');
    expect(error.reason).toBe('size_limit_exceeded');
  });

  it('rejects expanded document.xml over the byte limit', () => {
    const xml = documentXml(['あ'.repeat(10)]);
    const error = expectIntakeError(() => extractDocxPlainText(buildDocx(xml), { maxExpandedBytes: 100, maxCompressionRatio: 1e9 }), 'expanded_too_large');
    expect(error.reason).toBe('size_limit_exceeded');
  });

  it('rejects a zip bomb by compression ratio', () => {
    const bomb = Buffer.concat([Buffer.from(documentXml([''])), Buffer.alloc(1_500_000, 0x20)]);
    expectIntakeError(() => extractDocxPlainText(buildZip([{ name: DOCX_PATH, data: bomb }])), 'zip_compression_ratio');
  });

  it('stops inflating when the declared size lies', () => {
    const data = Buffer.alloc(5000, 0x41);
    const bytes = buildZip([{ name: DOCX_PATH, data, declaredSizeOverride: 50 }]);
    expectIntakeError(() => extractDocxPlainText(bytes, { maxExpandedBytes: 100, maxCompressionRatio: 1e9 }), 'expanded_too_large');
  });

  it('rejects too many entries', () => {
    const entries = Array.from({ length: 6 }, (_, i) => ({ name: `x/${i}.xml`, data: Buffer.from('<a/>') }));
    expectIntakeError(() => extractDocxPlainText(buildZip(entries), { maxEntries: 5 }), 'zip_entry_limit');
  });

  it('rejects encrypted entries, CRC mismatch, and unsupported methods', () => {
    const xml = Buffer.from(documentXml(['x']));
    expectIntakeError(() => extractDocxPlainText(buildZip([{ name: DOCX_PATH, data: xml, flags: 1 }])), 'zip_encrypted');
    expectIntakeError(() => extractDocxPlainText(buildZip([{ name: DOCX_PATH, data: xml, crcOverride: 1 }])), 'zip_crc_mismatch');
    const bytes = buildZip([{ name: DOCX_PATH, data: xml, method: 0 }]);
    const central = bytes.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    bytes.writeUInt16LE(12, central + 10); // bzip2
    expectIntakeError(() => extractDocxPlainText(bytes), 'zip_unsupported_method');
  });

  it('rejects DTD and entity declarations (XXE)', () => {
    const xxe = `<?xml version="1.0"?><!DOCTYPE w:document [<!ENTITY x SYSTEM "file:///etc/hostname">]><w:document xmlns:w="${W_NS}"><w:body><w:p><w:r><w:t>&x;</w:t></w:r></w:p></w:body></w:document>`;
    const error = expectIntakeError(() => extractDocxPlainText(buildDocx(xxe)), 'xml_dtd_forbidden');
    expect(error.reason).toBe('transcript_unreadable');
    expectIntakeError(() => wordprocessingXmlToPlainText('<!doctype x><x/>'), 'xml_dtd_forbidden');
  });

  it('rejects undefined entities and malformed XML', () => {
    expectIntakeError(() => wordprocessingXmlToPlainText(`<w:t>&nbsp;</w:t>`), 'xml_invalid');
    expectIntakeError(() => wordprocessingXmlToPlainText(`<w:t>a & b</w:t>`), 'xml_invalid');
    expectIntakeError(() => wordprocessingXmlToPlainText(`<w:t>unclosed`.concat('<w:t')), 'xml_invalid');
  });

  it('keeps error messages free of transcript content', () => {
    const secret = '合成の機密っぽい文字列';
    const error = expectIntakeError(() => wordprocessingXmlToPlainText(`<w:t>${secret} &bogus;</w:t>`), 'xml_invalid');
    expect(error.message).not.toContain(secret);
    expect(error.message).toBe('slack_channel_transcript_intake:xml_invalid');
  });
});

describe('thread reply', () => {
  it('formats success, duplicate, and failure lines', () => {
    expect(formatSlackChannelTranscriptReply({ kind: 'registered', meetingTitle: 'テスト定例', meetingDate: '2026-12-10' }))
      .toBe('Brainbase に登録しました：テスト定例（2026-12-10）');
    expect(formatSlackChannelTranscriptReply({ kind: 'duplicate', meetingTitle: 'テスト定例', meetingDate: '2026-12-10' }))
      .toBe('登録済みです：テスト定例（2026-12-10）');
    expect(formatSlackChannelTranscriptReply({ kind: 'failed', reason: 'size_limit_exceeded' }))
      .toBe('登録できませんでした（理由：サイズ上限超過）');
  });

  it('has a fixed label for every failure reason', () => {
    for (const [reason, label] of Object.entries(SLACK_CHANNEL_TRANSCRIPT_FAILURE_REASONS)) {
      expect(formatSlackChannelTranscriptReply({ kind: 'failed', reason: reason as keyof typeof SLACK_CHANNEL_TRANSCRIPT_FAILURE_REASONS }))
        .toBe(`登録できませんでした（理由：${label}）`);
    }
    expect(() => formatSlackChannelTranscriptReply({ kind: 'failed', reason: 'free text' as never })).toThrow(TypeError);
    expect(() => formatSlackChannelTranscriptReply({ kind: 'failed', reason: 'toString' as never })).toThrow(TypeError);
  });

  it('keeps the reply on one line and escapes Slack control syntax', () => {
    expect(formatSlackChannelTranscriptReply({ kind: 'registered', meetingTitle: '定例\n<!channel> & co', meetingDate: '2026-12-10' }))
      .toBe('Brainbase に登録しました：定例 &lt;!channel&gt; &amp; co（2026-12-10）');
    expect(() => formatSlackChannelTranscriptReply({ kind: 'registered', meetingTitle: ' ', meetingDate: '2026-12-10' })).toThrow(TypeError);
    expect(() => formatSlackChannelTranscriptReply({ kind: 'registered', meetingTitle: 'x', meetingDate: '12/10' })).toThrow(TypeError);
  });

  it('maps thrown errors to safe reasons', () => {
    expect(toSlackChannelTranscriptFailureReason(new SlackChannelTranscriptIntakeError('expanded_too_large'))).toBe('size_limit_exceeded');
    expect(toSlackChannelTranscriptFailureReason(new Error('anything'))).toBe('transcript_unreadable');
    expect(toSlackChannelTranscriptFailureReason(new Error('db'), 'storage_failed')).toBe('storage_failed');
  });
});
