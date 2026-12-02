import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import zlib from 'zlib';
import JSZip from 'jszip';
import mammoth from 'mammoth';
import { AIProviderError } from '../ai/types.ts';

export type AttachmentCategory = 'image' | 'video' | 'document' | 'audio';

export interface ExtractedVideoFrame {
  timestampSec: number;
  mimeType: string;
  base64Data: string;
}

export interface ExtractedScannedPageImage {
  pageNumber: number;
  mimeType: string;
  base64Data: string;
}

export interface StoredAttachmentRecord {
  attachmentId: string;
  userId: string;
  conversationId: string;
  fileName: string;
  fileType: string;
  category: AttachmentCategory;
  fileSize: number;
  storageRef: string;
  processingStatus: 'ready' | 'processing' | 'error';
  summaryPreview: string;
  createdAt: number;
  pageCount?: number;
  sheetCount?: number;
  isScannedOrVisualPdf?: boolean;
  // Multimodal payload fields stored only in private server ephemeral storage
  inlineMimeType?: string;
  inlineBase64?: string;
  extractedText?: string;
  textChunks?: string[];
  extractedFrames?: ExtractedVideoFrame[];
  scannedPageImages?: ExtractedScannedPageImage[];
  videoDurationSec?: number;
  analysisMethodNote?: string;
}

export interface UploadAttachmentInput {
  userId: string;
  conversationId?: string;
  fileName: string;
  mimeType: string;
  fileSize?: number;
  base64Data?: string;
  buffer?: Buffer;
  videoDurationSec?: number;
  extractedFrames?: Array<{
    timestampSec?: number;
    mimeType?: string;
    base64Data?: string;
  }>;
}

const STORAGE_BASE_DIR = path.resolve(os.tmpdir(), 'nexgpt-private-uploads');
const SAFE_ID_REGEX = /^[a-zA-Z0-9_-]{1,128}$/;

export const MAX_IMAGE_BYTES =
  Number(process.env.MAX_IMAGE_BYTES) || 20 * 1024 * 1024; // 20 MB
export const MAX_VIDEO_BYTES =
  Number(process.env.MAX_VIDEO_BYTES) || 35 * 1024 * 1024; // 35 MB
export const MAX_DOCUMENT_BYTES =
  Number(process.env.MAX_DOCUMENT_BYTES) || 60 * 1024 * 1024; // 60 MB
export const MAX_AUDIO_BYTES =
  Number(process.env.MAX_AUDIO_BYTES) || 15 * 1024 * 1024; // 15 MB
export const MAX_VIDEO_DURATION_SEC = 180; // 3 minutes max
const ATTACHMENT_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours ephemeral retention
const CHUNK_SIZE_CHARS = 4500;

function ensureStorageDir(userId: string): string {
  if (typeof userId !== 'string' || userId === 'undefined' || !SAFE_ID_REGEX.test(userId)) {
    throw new AIProviderError('VALIDATION', 'Invalid user identifier for storage.', 400, {
      retryable: false,
      errorSource: 'attachment',
    });
  }
  if (!fs.existsSync(STORAGE_BASE_DIR)) {
    fs.mkdirSync(STORAGE_BASE_DIR, { recursive: true, mode: 0o700 });
  }
  const userDir = path.resolve(STORAGE_BASE_DIR, userId);
  if (!userDir.startsWith(STORAGE_BASE_DIR + path.sep)) {
    throw new AIProviderError('VALIDATION', 'Storage path confinement violation.', 400, {
      retryable: false,
      errorSource: 'attachment',
    });
  }
  if (!fs.existsSync(userDir)) {
    fs.mkdirSync(userDir, { recursive: true, mode: 0o700 });
  }
  return userDir;
}

function resolveAttachmentFilePath(userId: string, attachmentId: string): string {
  if (
    typeof userId !== 'string' ||
    typeof attachmentId !== 'string' ||
    userId === 'undefined' ||
    attachmentId === 'undefined' ||
    !SAFE_ID_REGEX.test(userId) ||
    !SAFE_ID_REGEX.test(attachmentId)
  ) {
    throw new AIProviderError('VALIDATION', 'Invalid attachment identifier.', 400, {
      retryable: false,
      errorSource: 'attachment',
    });
  }
  const userDir = ensureStorageDir(userId);
  const filePath = path.resolve(userDir, `${attachmentId}.json`);
  if (!filePath.startsWith(userDir + path.sep)) {
    throw new AIProviderError('VALIDATION', 'Attachment path confinement violation.', 400, {
      retryable: false,
      errorSource: 'attachment',
    });
  }
  return filePath;
}

export function sanitizeFileName(rawName: string): string {
  const base = path
    .basename(rawName || 'attachment')
    .replace(/[^\w.\- ()[\]]+/g, '_')
    .trim();
  return (base || 'attachment').slice(0, 180);
}

function getExtension(fileName: string): string {
  return path.extname(fileName).toLowerCase().replace(/^\./, '');
}

/**
 * Magic-byte & binary structure verification to prevent spoofed file extensions.
 */
function verifyMagicBytes(
  buffer: Buffer,
  ext: string,
  declaredMime: string
): {
  category: AttachmentCategory;
  verifiedMimeType: string;
} {
  if (buffer.length === 0) {
    throw new AIProviderError(
      'VALIDATION',
      'The selected file is empty (0 bytes). Please choose a valid file.',
      400,
      { retryable: false, errorSource: 'attachment' }
    );
  }

  // 1. Check JPEG: FF D8 FF
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { category: 'image', verifiedMimeType: 'image/jpeg' };
  }

  // 2. Check PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47
  ) {
    return { category: 'image', verifiedMimeType: 'image/png' };
  }

  // 3. Check WEBP: RIFF....WEBP
  if (
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return { category: 'image', verifiedMimeType: 'image/webp' };
  }

  // 4. Check ISO Base Media File Format (ftyp at offset 4: HEIC/HEIF or MP4/MOV)
  if (buffer.length >= 12 && buffer.subarray(4, 8).toString('ascii') === 'ftyp') {
    const brand = buffer.subarray(8, 12).toString('ascii').toLowerCase();
    if (
      brand.startsWith('hei') ||
      brand.startsWith('mif1') ||
      brand.startsWith('msf1') ||
      ext === 'heic' ||
      ext === 'heif'
    ) {
      return { category: 'image', verifiedMimeType: 'image/heic' };
    }
    if (brand === 'qt  ' || ext === 'mov') {
      return { category: 'video', verifiedMimeType: 'video/quicktime' };
    }
    return { category: 'video', verifiedMimeType: 'video/mp4' };
  }

  // 5. Check WebM / Matroska: 1A 45 DF A3
  if (
    buffer.length >= 4 &&
    buffer[0] === 0x1a &&
    buffer[1] === 0x45 &&
    buffer[2] === 0xdf &&
    buffer[3] === 0xa3
  ) {
    if (declaredMime.startsWith('audio/')) {
      return { category: 'audio', verifiedMimeType: 'audio/webm' };
    }
    return { category: 'video', verifiedMimeType: 'video/webm' };
  }

  // 6. Check PDF: ISO 32000 allows %PDF- header anywhere within the first 1024 bytes
  const pdfSearchWindow = buffer.subarray(0, Math.min(buffer.length, 1024)).toString('latin1');
  const pdfHeaderIndex = pdfSearchWindow.indexOf('%PDF-');
  if (pdfHeaderIndex !== -1) {
    return { category: 'document', verifiedMimeType: 'application/pdf' };
  }
  if (ext === 'pdf' || declaredMime === 'application/pdf') {
    throw new AIProviderError(
      'VALIDATION',
      'Unable to read this PDF. The file may be corrupted.',
      400,
      { retryable: false, errorSource: 'attachment' }
    );
  }

  // 7. Check ZIP-based Office formats (DOCX, PPTX, XLSX): PK\x03\x04
  if (
    buffer.length >= 4 &&
    buffer[0] === 0x50 &&
    buffer[1] === 0x4b &&
    buffer[2] === 0x03 &&
    buffer[3] === 0x04
  ) {
    if (ext === 'docx' || declaredMime.includes('wordprocessingml')) {
      return {
        category: 'document',
        verifiedMimeType:
          'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      };
    }
    if (ext === 'pptx' || declaredMime.includes('presentationml')) {
      return {
        category: 'document',
        verifiedMimeType:
          'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      };
    }
    if (ext === 'xlsx' || declaredMime.includes('spreadsheetml')) {
      return {
        category: 'document',
        verifiedMimeType:
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      };
    }
  }

  // 8. Check Legacy Compound File Binary Format (DOC, PPT, XLS): D0 CF 11 E0
  if (
    buffer.length >= 8 &&
    buffer[0] === 0xd0 &&
    buffer[1] === 0xcf &&
    buffer[2] === 0x11 &&
    buffer[3] === 0xe0
  ) {
    if (ext === 'xls') {
      return { category: 'document', verifiedMimeType: 'application/vnd.ms-excel' };
    }
    if (ext === 'doc') {
      return { category: 'document', verifiedMimeType: 'application/msword' };
    }
    if (ext === 'ppt') {
      return { category: 'document', verifiedMimeType: 'application/vnd.ms-powerpoint' };
    }
  }

  // 9. Check RTF: {\rtf
  if (buffer.length >= 5 && buffer.subarray(0, 5).toString('ascii').startsWith('{\\rtf')) {
    return { category: 'document', verifiedMimeType: 'application/rtf' };
  }

  // 10. Check safe UTF-8 text-based formats (TXT, CSV, JSON, MD, RTF)
  const textExtensions = new Set(['txt', 'md', 'markdown', 'csv', 'json', 'rtf']);
  if (
    textExtensions.has(ext) ||
    declaredMime.startsWith('text/') ||
    declaredMime === 'application/json'
  ) {
    const sample = buffer.subarray(0, Math.min(buffer.length, 8192));
    for (let i = 0; i < sample.length; i++) {
      if (sample[i] === 0x00) {
        throw new AIProviderError(
          'VALIDATION',
          'File appears to contain binary data and is not a valid text document.',
          400,
          { retryable: false, errorSource: 'attachment' }
        );
      }
    }
    if (ext === 'csv' || declaredMime === 'text/csv') {
      return { category: 'document', verifiedMimeType: 'text/csv' };
    }
    if (ext === 'json' || declaredMime === 'application/json') {
      return { category: 'document', verifiedMimeType: 'application/json' };
    }
    if (ext === 'md' || ext === 'markdown') {
      return { category: 'document', verifiedMimeType: 'text/markdown' };
    }
    return { category: 'document', verifiedMimeType: 'text/plain' };
  }

  throw new AIProviderError(
    'VALIDATION',
    `Unsupported or unrecognized file format (${ext || declaredMime || 'unknown'}). Supported formats: JPG, PNG, WEBP, HEIC, MP4, MOV, WEBM, PDF, DOCX, PPTX, XLSX, XLS, CSV, TXT, MD, JSON, RTF.`,
    400,
    { retryable: false, errorSource: 'attachment' }
  );
}

/**
 * Splits extracted document text into manageable chunks for large document retrieval.
 */
export function chunkDocumentText(text: string): string[] {
  const cleaned = text.replace(/\r\n/g, '\n').trim();
  if (!cleaned) return [];
  if (cleaned.length <= CHUNK_SIZE_CHARS) return [cleaned];

  const paragraphs = cleaned.split(/\n{2,}/);
  const chunks: string[] = [];
  let current = '';

  for (const para of paragraphs) {
    if ((current + '\n\n' + para).length <= CHUNK_SIZE_CHARS) {
      current = current ? `${current}\n\n${para}` : para;
    } else {
      if (current) chunks.push(current);
      if (para.length <= CHUNK_SIZE_CHARS) {
        current = para;
      } else {
        for (let i = 0; i < para.length; i += CHUNK_SIZE_CHARS) {
          chunks.push(para.slice(i, i + CHUNK_SIZE_CHARS));
        }
        current = '';
      }
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

/**
 * Selects the most relevant chunks from a large document given the user's question.
 */
export function selectRelevantDocumentChunks(
  chunks: string[],
  userQuery: string,
  maxChars = 18000
): string {
  if (!chunks || chunks.length === 0) return '';
  const totalLen = chunks.reduce((acc, c) => acc + c.length, 0);
  if (totalLen <= maxChars) {
    return chunks.join('\n\n');
  }

  const queryTerms = userQuery
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 3);

  const scored = chunks.map((chunk, index) => {
    if (index === 0) return { index, chunk, score: 1000 };
    const lower = chunk.toLowerCase();
    let score = 0;
    for (const term of queryTerms) {
      if (lower.includes(term)) {
        score += 5;
      }
    }
    return { index, chunk, score };
  });

  scored.sort((a, b) => b.score - a.score || a.index - b.index);

  const selected: Array<{ index: number; chunk: string }> = [];
  let usedChars = 0;
  for (const item of scored) {
    if (usedChars + item.chunk.length > maxChars) continue;
    selected.push({ index: item.index, chunk: item.chunk });
    usedChars += item.chunk.length;
  }

  selected.sort((a, b) => a.index - b.index);
  return selected
    .map((s) => `[Section ${s.index + 1}/${chunks.length}]\n${s.chunk}`)
    .join('\n\n');
}

/**
 * Decodes PDF literal string escapes (\n, \r, \t, \(, \), \\, and octal \ddd).
 */
function decodePdfLiteralString(raw: string): string {
  return raw
    .replace(/\\([0-7]{1,3})/g, (_m, oct: string) => String.fromCharCode(parseInt(oct, 8)))
    .replace(/\\n/g, '\n')
    .replace(/\\r/g, '\r')
    .replace(/\\t/g, '\t')
    .replace(/\\\(/g, '(')
    .replace(/\\\)/g, ')')
    .replace(/\\\\/g, '\\');
}

/**
 * Decodes a PDF hex string (<...>) using an optional ToUnicode CMap or UTF-16BE / Latin1 fallback.
 */
function decodePdfHexString(hexRaw: string, cmap: Map<string, string>): string {
  const hex = hexRaw.replace(/[^0-9a-fA-F]/g, '').toUpperCase();
  if (!hex) return '';

  if (cmap.size > 0) {
    // Try 4-hex-digit (2-byte) or 2-hex-digit (1-byte) CMap lookup
    let out = '';
    let i = 0;
    while (i < hex.length) {
      if (i + 4 <= hex.length && cmap.has(hex.slice(i, i + 4))) {
        out += cmap.get(hex.slice(i, i + 4))!;
        i += 4;
      } else if (i + 2 <= hex.length && cmap.has(hex.slice(i, i + 2))) {
        out += cmap.get(hex.slice(i, i + 2))!;
        i += 2;
      } else if (i + 4 <= hex.length) {
        const code = parseInt(hex.slice(i, i + 4), 16);
        if (code >= 0x20 && code <= 0xd7ff) {
          out += String.fromCharCode(code);
        }
        i += 4;
      } else {
        const code = parseInt(hex.slice(i, i + 2), 16);
        if (code >= 0x20 && code <= 0x7e) {
          out += String.fromCharCode(code);
        }
        i += 2;
      }
    }
    if (out.trim()) return out;
  }

  // Check UTF-16BE BOM (FEFF)
  if (hex.startsWith('FEFF') && hex.length >= 8) {
    let out = '';
    for (let i = 4; i + 4 <= hex.length; i += 4) {
      const code = parseInt(hex.slice(i, i + 4), 16);
      if (code >= 0x20 || code === 0x0a || code === 0x09) {
        out += String.fromCharCode(code);
      }
    }
    return out;
  }

  let out = '';
  for (let i = 0; i + 2 <= hex.length; i += 2) {
    const code = parseInt(hex.slice(i, i + 2), 16);
    if (code >= 0x20 && code <= 0x7e) {
      out += String.fromCharCode(code);
    }
  }
  return out;
}

/**
 * Parses PDF ToUnicode CMap blocks (beginbfchar / beginbfrange) from decompressed streams.
 */
function parseToUnicodeCMap(streamText: string, cmap: Map<string, string>): void {
  const bfcharRegex = /beginbfchar([\s\S]*?)endbfchar/g;
  let match: RegExpExecArray | null;
  while ((match = bfcharRegex.exec(streamText)) !== null) {
    const pairRegex = /<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g;
    let pm: RegExpExecArray | null;
    while ((pm = pairRegex.exec(match[1])) !== null) {
      const src = pm[1].toUpperCase();
      const dstHex = pm[2];
      let dst = '';
      for (let i = 0; i + 4 <= dstHex.length; i += 4) {
        dst += String.fromCharCode(parseInt(dstHex.slice(i, i + 4), 16));
      }
      if (dst) cmap.set(src, dst);
    }
  }

  const bfrangeRegex = /beginbfrange([\s\S]*?)endbfrange/g;
  while ((match = bfrangeRegex.exec(streamText)) !== null) {
    const rangeRegex = /<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g;
    let rm: RegExpExecArray | null;
    while ((rm = rangeRegex.exec(match[1])) !== null) {
      const start = parseInt(rm[1], 16);
      const end = parseInt(rm[2], 16);
      const targetStart = parseInt(rm[3], 16);
      const width = rm[1].length;
      if (end >= start && end - start <= 512) {
        for (let c = start; c <= end; c++) {
          const key = c.toString(16).toUpperCase().padStart(width, '0');
          cmap.set(key, String.fromCharCode(targetStart + (c - start)));
        }
      }
    }
  }
}

/**
 * Extracts text tokens from a decompressed PDF content stream (BT ... ET blocks, Tj, TJ, ', ").
 */
function extractTextFromPdfStreamContent(
  content: string,
  cmap: Map<string, string>
): string {
  const lines: string[] = [];
  // Extract inside BT ... ET blocks, or scan entire content if BT/ET are split across streams
  const btBlocks = content.match(/BT[\s\S]*?ET/g) || [content];

  for (const block of btBlocks) {
    const blockParts: string[] = [];
    // Match TJ arrays: [(text) -20 <hex> ...] TJ
    // Match Tj literals: (text) Tj or <hex> Tj
    // Match T* / Td / TD line breaks
    const tokenRegex =
      /\[((?:[^[\]]|\([^()]*\))*)\]\s*TJ|\(([^()\\]*(?:\\.[^()\\]*)*)\)\s*(?:Tj|'|")|<([0-9a-fA-F]+)>\s*Tj|\b(T\*|Td|TD)\b/g;

    let tm: RegExpExecArray | null;
    while ((tm = tokenRegex.exec(block)) !== null) {
      if (tm[1] !== undefined) {
        // TJ array
        const arrayBody = tm[1];
        const subRegex = /\(([^()\\]*(?:\\.[^()\\]*)*)\)|<([0-9a-fA-F]+)>|(-?\d+(?:\.\d+)?)/g;
        let sm: RegExpExecArray | null;
        let wordPiece = '';
        while ((sm = subRegex.exec(arrayBody)) !== null) {
          if (sm[1] !== undefined) {
            wordPiece += decodePdfLiteralString(sm[1]);
          } else if (sm[2] !== undefined) {
            wordPiece += decodePdfHexString(sm[2], cmap);
          } else if (sm[3] !== undefined) {
            const kerning = parseFloat(sm[3]);
            if (kerning < -180 && !wordPiece.endsWith(' ')) {
              wordPiece += ' ';
            }
          }
        }
        if (wordPiece) blockParts.push(wordPiece);
      } else if (tm[2] !== undefined) {
        blockParts.push(decodePdfLiteralString(tm[2]));
      } else if (tm[3] !== undefined) {
        blockParts.push(decodePdfHexString(tm[3], cmap));
      } else if (tm[4] !== undefined) {
        blockParts.push('\n');
      }
    }

    const joined = blockParts
      .join('')
      .replace(/[^\x09\x0A\x0D\x20-\x7E\u00A0-\uFFFF]+/g, ' ')
      .replace(/[ \t]{2,}/g, ' ')
      .trim();
    if (joined.length >= 2) {
      lines.push(joined);
    }
  }

  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * Attempts to decompress a raw PDF stream buffer using zlib (FlateDecode).
 */
function tryDecompressPdfStream(rawStreamBuf: Buffer): Buffer | null {
  // Trim leading CR/LF after 'stream' keyword and trailing CR/LF before 'endstream'
  let start = 0;
  if (rawStreamBuf[start] === 0x0d && rawStreamBuf[start + 1] === 0x0a) {
    start += 2;
  } else if (rawStreamBuf[start] === 0x0a || rawStreamBuf[start] === 0x0d) {
    start += 1;
  }
  let end = rawStreamBuf.length;
  if (end > start && rawStreamBuf[end - 1] === 0x0a) end--;
  if (end > start && rawStreamBuf[end - 1] === 0x0d) end--;

  const slice = rawStreamBuf.subarray(start, end);
  if (slice.length === 0) return null;

  try {
    return zlib.inflateSync(slice);
  } catch {
    try {
      return zlib.inflateRawSync(slice);
    } catch {
      try {
        return zlib.unzipSync(slice);
      } catch {
        return null;
      }
    }
  }
}

/**
 * Full multi-page PDF metadata, FlateDecode stream decompressor, and page-ordered text extractor.
 * Also preserves the raw PDF binary for native Gemini multimodal PDF analysis (OCR, tables, diagrams).
 */
export function extractPdfMetadataAndText(buffer: Buffer): {
  pageCount: number;
  extractedText: string;
  pageTexts: string[];
  scannedPageImages: ExtractedScannedPageImage[];
  isScannedOrVisualPdf: boolean;
} {
  // Fast header & tail slice inspection so we don't allocate a 60 MB string up front
  const headWindow = buffer.subarray(0, Math.min(buffer.length, 65536)).toString('latin1');
  const tailWindow =
    buffer.length > 65536
      ? buffer.subarray(Math.max(0, buffer.length - 65536)).toString('latin1')
      : headWindow;

  if (
    !headWindow.includes('obj') &&
    !tailWindow.includes('%%EOF') &&
    !headWindow.includes('%PDF-') &&
    buffer.length < 32
  ) {
    throw new AIProviderError(
      'VALIDATION',
      'Unsupported PDF format. Unable to read this PDF document.',
      400,
      { retryable: false, errorSource: 'attachment' }
    );
  }

  // Count pages efficiently via Buffer search for '/Count' or '/Type /Page'
  let pageCount = 0;
  const countRegex = /\/Count\s+(\d+)/g;
  let cm: RegExpExecArray | null;
  const combinedMetaWindow = headWindow + '\n' + tailWindow;
  while ((cm = countRegex.exec(combinedMetaWindow)) !== null) {
    const val = parseInt(cm[1], 10);
    if (Number.isFinite(val) && val > pageCount && val <= 5000) {
      pageCount = val;
    }
  }

  if (pageCount === 0) {
    // Scan buffer in chunks for '/Type' + '/Page' without allocating a huge string
    const pageToken = Buffer.from('/Page', 'ascii');
    let pCursor = 0;
    let pMatches = 0;
    while (pCursor < buffer.length && pMatches < 2000) {
      const idx = buffer.indexOf(pageToken, pCursor);
      if (idx === -1) break;
      const nextChar = buffer[idx + 5];
      // Exclude '/Pages' (where nextChar is 's' = 0x73)
      if (nextChar !== 0x73) {
        const before = buffer.subarray(Math.max(0, idx - 24), idx).toString('latin1');
        if (/\/Type\s*$/.test(before)) {
          pMatches++;
        }
      }
      pCursor = idx + 5;
    }
    if (pMatches > 0) {
      pageCount = pMatches;
    }
  }

  // Locate stream ... endstream blocks directly in the Buffer
  const decompressedStreams: string[] = [];
  const rawScannedJpegBuffers: Buffer[] = [];
  const cmap = new Map<string, string>();
  const streamToken = Buffer.from('stream', 'ascii');
  const endstreamToken = Buffer.from('endstream', 'ascii');

  let cursor = 0;
  let streamCount = 0;
  const maxStreamsToScan = 1600;

  while (cursor < buffer.length && streamCount < maxStreamsToScan) {
    const sIdx = buffer.indexOf(streamToken, cursor);
    if (sIdx === -1) break;
    // Ensure 'stream' is not part of 'endstream' and is followed by CR (0x0D) or LF (0x0A)
    const afterStreamByte = buffer[sIdx + 6];
    if (
      (sIdx >= 3 && buffer.subarray(sIdx - 3, sIdx).toString('ascii') === 'end') ||
      (afterStreamByte !== 0x0a && afterStreamByte !== 0x0d)
    ) {
      cursor = sIdx + 6;
      continue;
    }

    const eIdx = buffer.indexOf(endstreamToken, sIdx + 6);
    if (eIdx === -1) {
      cursor = sIdx + 7;
      continue;
    }

    const dictHeaderStart = Math.max(0, sIdx - 420);
    const dictHeader = buffer.subarray(dictHeaderStart, sIdx).toString('latin1');
    const isDctJpeg = /\/DCTDecode\b/.test(dictHeader);
    const isImageSubtype = /\/Subtype\s*\/Image\b/.test(dictHeader);
    const isFontStream = /\/FontFile[23]?\b/.test(dictHeader);
    const isFlate = /\/FlateDecode\b/.test(dictHeader);

    const streamByteLen = eIdx - (sIdx + 6);
    if (streamByteLen > 0) {
      let startOffset = sIdx + 6;
      if (buffer[startOffset] === 0x0d && buffer[startOffset + 1] === 0x0a) {
        startOffset += 2;
      } else if (buffer[startOffset] === 0x0a || buffer[startOffset] === 0x0d) {
        startOffset += 1;
      }
      let endOffset = eIdx;
      if (endOffset > startOffset && buffer[endOffset - 1] === 0x0a) endOffset--;
      if (endOffset > startOffset && buffer[endOffset - 1] === 0x0d) endOffset--;

      const rawSlice = buffer.subarray(startOffset, endOffset);

      // Capture scanned page JPEG streams (DCTDecode or embedded JPEG magic bytes FF D8 FF)
      if (
        (isDctJpeg || isImageSubtype) &&
        rawSlice.length >= 2048 &&
        rawSlice.length <= 16 * 1024 * 1024
      ) {
        if (rawSlice[0] === 0xff && rawSlice[1] === 0xd8 && rawSlice[2] === 0xff) {
          rawScannedJpegBuffers.push(Buffer.from(rawSlice));
        } else if (isFlate && isDctJpeg) {
          const inflatedJpeg = tryDecompressPdfStream(buffer.subarray(sIdx + 6, eIdx));
          if (
            inflatedJpeg &&
            inflatedJpeg.length >= 2048 &&
            inflatedJpeg[0] === 0xff &&
            inflatedJpeg[1] === 0xd8
          ) {
            rawScannedJpegBuffers.push(inflatedJpeg);
          }
        }
      } else if (!isImageSubtype && !isFontStream && streamByteLen < 3 * 1024 * 1024) {
        const decompressed = isFlate
          ? tryDecompressPdfStream(buffer.subarray(sIdx + 6, eIdx))
          : rawSlice;
        if (decompressed) {
          const str = decompressed.toString('latin1');
          if (str.includes('beginbfchar') || str.includes('beginbfrange')) {
            parseToUnicodeCMap(str, cmap);
          }
          if (str.includes('Tj') || str.includes('TJ') || str.includes('BT')) {
            decompressedStreams.push(str);
          }
        }
      }
    }

    cursor = eIdx + 9;
    streamCount++;
  }

  // Fallback scan for raw embedded JPEG streams (FF D8 FF ... FF D9) in scanned PDFs
  if (rawScannedJpegBuffers.length < 2 && decompressedStreams.length === 0) {
    const jpegStart = Buffer.from([0xff, 0xd8, 0xff]);
    const jpegEnd = Buffer.from([0xff, 0xd9]);
    let jCursor = 0;
    rawScannedJpegBuffers.length = 0;
    while (jCursor < buffer.length && rawScannedJpegBuffers.length < 24) {
      const s = buffer.indexOf(jpegStart, jCursor);
      if (s === -1) break;
      const e = buffer.indexOf(jpegEnd, s + 1024);
      if (e === -1) break;
      const len = e + 2 - s;
      if (len >= 2048 && len <= 12 * 1024 * 1024) {
        rawScannedJpegBuffers.push(Buffer.from(buffer.subarray(s, e + 2)));
      }
      jCursor = e + 2;
    }
  }

  // Second pass: decode text from all content streams using collected ToUnicode CMap
  const pageTexts: string[] = [];
  for (let i = 0; i < decompressedStreams.length; i++) {
    const extracted = extractTextFromPdfStreamContent(decompressedStreams[i], cmap);
    if (extracted && extracted.length >= 2) {
      pageTexts.push(`[Page ${pageTexts.length + 1}]\n${extracted}`);
    }
  }

  // Fallback for uncompressed single-stream PDFs without stream/endstream wrappers
  if (pageTexts.length === 0 && buffer.length <= 4 * 1024 * 1024) {
    const fallbackText = extractTextFromPdfStreamContent(buffer.toString('latin1'), cmap);
    if (fallbackText && fallbackText.length >= 2) {
      pageTexts.push(`[Page 1]\n${fallbackText}`);
    }
  }

  const combinedText = pageTexts.join('\n\n').trim();
  const isScannedOrVisualPdf = combinedText.length < 50;
  const resolvedPageCount = Math.max(
    pageCount,
    pageTexts.length,
    rawScannedJpegBuffers.length,
    1
  );

  // Sample up to 16 page-ordered scanned page images (within a 12 MB total image budget) for visual OCR on large scanned PDFs
  const scannedPageImages: ExtractedScannedPageImage[] = [];
  if (isScannedOrVisualPdf && rawScannedJpegBuffers.length > 0) {
    const maxSamplePages = Math.min(rawScannedJpegBuffers.length, 16);
    const maxTotalImageBytes = 12 * 1024 * 1024;
    let accumulatedBytes = 0;

    for (let i = 0; i < maxSamplePages; i++) {
      // Spread evenly across document if there are more than 16 scanned pages, while always keeping first pages in order
      const idx =
        rawScannedJpegBuffers.length <= maxSamplePages
          ? i
          : i < 8
          ? i
          : Math.min(
              rawScannedJpegBuffers.length - 1,
              Math.floor((i / maxSamplePages) * rawScannedJpegBuffers.length)
            );
      const imgBuf = rawScannedJpegBuffers[idx];
      if (accumulatedBytes + imgBuf.length > maxTotalImageBytes && scannedPageImages.length >= 4) {
        break;
      }
      accumulatedBytes += imgBuf.length;
      scannedPageImages.push({
        pageNumber: idx + 1,
        mimeType: 'image/jpeg',
        base64Data: imgBuf.toString('base64'),
      });
    }
  }

  return {
    pageCount: resolvedPageCount,
    extractedText: combinedText,
    pageTexts,
    scannedPageImages,
    isScannedOrVisualPdf,
  };
}

/**
 * Extracts text from a PowerPoint (.pptx) archive preserving slide ordering.
 */
async function extractPptxText(buffer: Buffer): Promise<{
  slideCount: number;
  text: string;
}> {
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(buffer);
  } catch {
    throw new AIProviderError(
      'VALIDATION',
      'Your file was uploaded, but document extraction failed. The PowerPoint (.pptx) file may be corrupted.',
      400,
      { retryable: false, errorSource: 'attachment' }
    );
  }

  const slideFiles = Object.keys(zip.files)
    .filter((name) => /^ppt\/slides\/slide\d+\.xml$/i.test(name))
    .sort((a, b) => {
      const numA = Number((/slide(\d+)\.xml/i.exec(a) || [])[1] || 0);
      const numB = Number((/slide(\d+)\.xml/i.exec(b) || [])[1] || 0);
      return numA - numB;
    });

  if (slideFiles.length === 0) {
    throw new AIProviderError(
      'VALIDATION',
      'No readable slides were found in this PowerPoint file.',
      400,
      { retryable: false, errorSource: 'attachment' }
    );
  }

  const slideOutputs: string[] = [];
  for (let i = 0; i < slideFiles.length; i++) {
    const xml = await zip.files[slideFiles[i]].async('string');
    const runs: string[] = [];
    const tagRegex = /<a:t[^>]*>([\s\S]*?)<\/a:t>/gi;
    let m: RegExpExecArray | null;
    while ((m = tagRegex.exec(xml)) !== null) {
      const decoded = decodeXmlEntities(m[1]).trim();
      if (decoded) runs.push(decoded);
    }
    slideOutputs.push(`--- Slide ${i + 1} ---\n${runs.join(' ') || '(Visual/Image Slide)'}`);
  }

  return {
    slideCount: slideFiles.length,
    text: slideOutputs.join('\n\n'),
  };
}

function decodeXmlEntities(str: string): string {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#39;/g, "'");
}

/**
 * Parses an RFC-4180 CSV line into cell strings without vulnerable regexes.
 */
function parseCsvRows(csvText: string): string[][] {
  const rows: string[][] = [];
  let currentRow: string[] = [];
  let currentCell = '';
  let inQuotes = false;

  for (let i = 0; i < csvText.length; i++) {
    const ch = csvText[i];
    const next = csvText[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        currentCell += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        currentCell += ch;
      }
    } else {
      if (ch === '"') {
        inQuotes = true;
      } else if (ch === ',') {
        currentRow.push(currentCell.trim());
        currentCell = '';
      } else if (ch === '\r' && next === '\n') {
        currentRow.push(currentCell.trim());
        if (currentRow.some((c) => c.length > 0)) {
          rows.push(currentRow);
        }
        currentRow = [];
        currentCell = '';
        i++;
      } else if (ch === '\n' || ch === '\r') {
        currentRow.push(currentCell.trim());
        if (currentRow.some((c) => c.length > 0)) {
          rows.push(currentRow);
        }
        currentRow = [];
        currentCell = '';
      } else {
        currentCell += ch;
      }
    }
  }

  if (currentCell.length > 0 || currentRow.length > 0) {
    currentRow.push(currentCell.trim());
    if (currentRow.some((c) => c.length > 0)) {
      rows.push(currentRow);
    }
  }

  return rows;
}

/**
 * Extracts worksheets and tabular rows from Excel (.xlsx, .xls) or CSV buffers
 * using hardened JSZip OpenXML parsing.
 */
async function extractSpreadsheetText(
  buffer: Buffer,
  fileName: string,
  verifiedMimeType: string
): Promise<{
  sheetNames: string[];
  text: string;
}> {
  if (verifiedMimeType === 'text/csv' || fileName.toLowerCase().endsWith('.csv')) {
    const rawCsv = buffer.toString('utf-8').trim();
    if (!rawCsv) {
      throw new AIProviderError('VALIDATION', `CSV file "${fileName}" is empty.`, 400, {
        retryable: false,
        errorSource: 'attachment',
      });
    }
    const rows = parseCsvRows(rawCsv);
    if (rows.length === 0) {
      throw new AIProviderError('VALIDATION', `CSV file "${fileName}" contains no rows.`, 400, {
        retryable: false,
        errorSource: 'attachment',
      });
    }
    const maxRows = Math.min(rows.length, 250);
    const formattedRows = rows.slice(0, maxRows).map((r) => r.join(' | '));
    const truncationNote =
      rows.length > maxRows
        ? `\n...(Showing first ${maxRows} of ${rows.length} rows in CSV "${fileName}")`
        : '';
    return {
      sheetNames: ['CSV'],
      text: `=== Worksheet: CSV (${rows.length} rows) ===\n${formattedRows.join('\n')}${truncationNote}`,
    };
  }

  if (verifiedMimeType === 'application/vnd.ms-excel' && buffer[0] === 0xd0 && buffer[1] === 0xcf) {
    const printable = buffer
      .toString('latin1')
      .replace(/[^\x20-\x7E\n\r\t]+/g, ' ')
      .replace(/\s{3,}/g, '\n')
      .trim();
    if (printable.length < 10) {
      throw new AIProviderError(
        'VALIDATION',
        `Legacy .xls file "${fileName}" could not be parsed. Please save as .xlsx or .csv.`,
        400,
        { retryable: false, errorSource: 'attachment' }
      );
    }
    return {
      sheetNames: ['Sheet1'],
      text: `=== Worksheet: Sheet1 ===\n${printable}`,
    };
  }

  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(buffer);
  } catch {
    throw new AIProviderError(
      'VALIDATION',
      `Your file was uploaded, but document extraction failed. Could not parse Excel workbook "${fileName}".`,
      400,
      { retryable: false, errorSource: 'attachment' }
    );
  }

  const sharedStrings: string[] = [];
  const sharedStringsFile = zip.file('xl/sharedStrings.xml');
  if (sharedStringsFile) {
    const ssXml = await sharedStringsFile.async('string');
    const siMatches = ssXml.match(/<si[\s>][\s\S]*?<\/si>/g) || [];
    for (const si of siMatches) {
      const tMatches = si.match(/<t(?:\s+[^>]*)?>([\s\S]*?)<\/t>/g) || [];
      const combined = tMatches
        .map((t) => decodeXmlEntities(t.replace(/<\/?t(?:\s+[^>]*)?>/g, '')))
        .join('');
      sharedStrings.push(combined);
    }
  }

  const sheetNames: string[] = [];
  const workbookFile = zip.file('xl/workbook.xml');
  if (workbookFile) {
    const wbXml = await workbookFile.async('string');
    const sheetTags = wbXml.match(/<sheet\s+[^>]*>/g) || [];
    for (const tag of sheetTags) {
      const nameMatch = tag.match(/name="([^"]+)"/);
      if (nameMatch) {
        sheetNames.push(decodeXmlEntities(nameMatch[1]));
      }
    }
  }

  const worksheetFiles = Object.keys(zip.files)
    .filter((f) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(f))
    .sort((a, b) => {
      const numA = parseInt(a.match(/sheet(\d+)\.xml/i)?.[1] || '0', 10);
      const numB = parseInt(b.match(/sheet(\d+)\.xml/i)?.[1] || '0', 10);
      return numA - numB;
    });

  if (worksheetFiles.length === 0) {
    throw new AIProviderError(
      'VALIDATION',
      `Workbook "${fileName}" contains no readable worksheets.`,
      400,
      { retryable: false, errorSource: 'attachment' }
    );
  }

  const sections: string[] = [];
  for (let idx = 0; idx < worksheetFiles.length; idx++) {
    const wsPath = worksheetFiles[idx];
    const sheetLabel = sheetNames[idx] || `Sheet${idx + 1}`;
    const wsXml = await zip.files[wsPath].async('string');
    const rowMatches = wsXml.match(/<row[\s>][\s\S]*?<\/row>/g) || [];
    const parsedRows: string[][] = [];

    for (const rowXml of rowMatches) {
      const cellMatches = rowXml.match(/<c[\s>][\s\S]*?(?:<\/c>|\/>)/g) || [];
      const rowCells: string[] = [];
      for (const cellXml of cellMatches) {
        const typeMatch = cellXml.match(/\bt="([^"]+)"/);
        const cellType = typeMatch ? typeMatch[1] : '';
        if (cellType === 'inlineStr') {
          const tMatches = cellXml.match(/<t(?:\s+[^>]*)?>([\s\S]*?)<\/t>/g) || [];
          const val = tMatches
            .map((t) => decodeXmlEntities(t.replace(/<\/?t(?:\s+[^>]*)?>/g, '')))
            .join('');
          rowCells.push(val.trim());
        } else {
          const vMatch = cellXml.match(/<v>([\s\S]*?)<\/v>/);
          const rawVal = vMatch ? decodeXmlEntities(vMatch[1]).trim() : '';
          if (cellType === 's') {
            const ssIndex = parseInt(rawVal, 10);
            rowCells.push((!Number.isNaN(ssIndex) && sharedStrings[ssIndex]) || rawVal);
          } else {
            rowCells.push(rawVal);
          }
        }
      }
      if (rowCells.some((c) => c.length > 0)) {
        parsedRows.push(rowCells);
      }
    }

    if (parsedRows.length === 0) {
      sections.push(`=== Worksheet: ${sheetLabel} (Empty) ===`);
      continue;
    }

    const maxRows = Math.min(parsedRows.length, 250);
    const formattedRows = parsedRows.slice(0, maxRows).map((r) => r.join(' | '));
    const truncationNote =
      parsedRows.length > maxRows
        ? `\n...(Showing first ${maxRows} of ${parsedRows.length} rows in worksheet "${sheetLabel}")`
        : '';

    sections.push(
      `=== Worksheet: ${sheetLabel} (${parsedRows.length} rows) ===\n${formattedRows.join('\n')}${truncationNote}`
    );
  }

  return {
    sheetNames: sheetNames.length > 0 ? sheetNames : worksheetFiles.map((_, i) => `Sheet${i + 1}`),
    text: sections.join('\n\n'),
  };
}

/**
 * Strips RTF formatting groups to extract plain readable text.
 */
function extractRtfText(rawRtf: string): string {
  return rawRtf
    .replace(/\\par[d]?/g, '\n')
    .replace(/\\tab/g, '\t')
    .replace(/\\'[0-9a-fA-F]{2}/g, '')
    .replace(/\\[a-zA-Z]+-?\d*\s?/g, '')
    .replace(/[{}]/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Validates, processes, and stores an uploaded attachment in private user-confined storage.
 * Supports both raw binary Buffers (application/octet-stream) and base64 payloads.
 */
export async function processAndStoreAttachment(
  input: UploadAttachmentInput
): Promise<StoredAttachmentRecord> {
  const cleanName = sanitizeFileName(input.fileName);
  const ext = getExtension(cleanName);

  let buffer: Buffer;
  if (Buffer.isBuffer(input.buffer)) {
    buffer = input.buffer;
  } else if (typeof input.base64Data === 'string' && input.base64Data.trim()) {
    const cleanedBase64 = input.base64Data.includes(',')
      ? input.base64Data.split(',')[1]
      : input.base64Data;
    try {
      buffer = Buffer.from(cleanedBase64, 'base64');
    } catch {
      throw new AIProviderError('VALIDATION', 'Invalid file encoding.', 400, {
        retryable: false,
        errorSource: 'attachment',
      });
    }
  } else {
    throw new AIProviderError('VALIDATION', 'File content is required.', 400, {
      retryable: false,
      errorSource: 'attachment',
    });
  }

  const { category, verifiedMimeType } = verifyMagicBytes(buffer, ext, input.mimeType || '');

  // Enforce category-specific size limits with clear user-facing error messages and useful alternatives
  if (category === 'image' && buffer.length > MAX_IMAGE_BYTES) {
    throw new AIProviderError(
      'PAYLOAD_TOO_LARGE',
      `Image size (${formatBytes(buffer.length)}) exceeds the ${formatBytes(MAX_IMAGE_BYTES)} limit. Please compress or resize the image before uploading.`,
      413,
      { retryable: false, errorSource: 'attachment' }
    );
  }
  if (category === 'video' && buffer.length > MAX_VIDEO_BYTES) {
    throw new AIProviderError(
      'PAYLOAD_TOO_LARGE',
      `Video size (${formatBytes(buffer.length)}) exceeds the ${formatBytes(MAX_VIDEO_BYTES)} limit. Please trim or compress the video clip.`,
      413,
      { retryable: false, errorSource: 'attachment' }
    );
  }
  if (category === 'document' && buffer.length > MAX_DOCUMENT_BYTES) {
    throw new AIProviderError(
      'PAYLOAD_TOO_LARGE',
      `Document size (${formatBytes(buffer.length)}) exceeds the ${formatBytes(MAX_DOCUMENT_BYTES)} limit. Please split the PDF into smaller page ranges or compress embedded images.`,
      413,
      { retryable: false, errorSource: 'attachment' }
    );
  }

  if (
    category === 'video' &&
    typeof input.videoDurationSec === 'number' &&
    input.videoDurationSec > MAX_VIDEO_DURATION_SEC
  ) {
    throw new AIProviderError(
      'VALIDATION',
      `Video duration (${Math.round(input.videoDurationSec)}s) exceeds the ${MAX_VIDEO_DURATION_SEC}-second limit.`,
      400,
      { retryable: false, errorSource: 'attachment' }
    );
  }

  const attachmentId = `att_${Date.now().toString(36)}_${crypto.randomBytes(5).toString('hex')}`;
  const storageRef = `private://${input.userId}/${attachmentId}`;
  const conversationId =
    input.conversationId && SAFE_ID_REGEX.test(input.conversationId)
      ? input.conversationId
      : 'pending';

  let summaryPreview = '';
  let inlineMimeType: string | undefined;
  let inlineBase64: string | undefined;
  let extractedText: string | undefined;
  let textChunks: string[] | undefined;
  let extractedFrames: ExtractedVideoFrame[] | undefined;
  let scannedPageImages: ExtractedScannedPageImage[] | undefined;
  let analysisMethodNote: string | undefined;
  let pageCount: number | undefined;
  let sheetCount: number | undefined;
  let isScannedOrVisualPdf: boolean | undefined;

  if (category === 'image') {
    inlineMimeType = verifiedMimeType;
    inlineBase64 = buffer.toString('base64');
    summaryPreview = `Image (${verifiedMimeType.replace('image/', '').toUpperCase()}, ${formatBytes(buffer.length)})`;
  } else if (category === 'video') {
    if (Array.isArray(input.extractedFrames) && input.extractedFrames.length > 0) {
      extractedFrames = input.extractedFrames
        .filter(
          (f) =>
            typeof f?.base64Data === 'string' &&
            f.base64Data.length > 0 &&
            typeof f?.timestampSec === 'number'
        )
        .slice(0, 8)
        .map((f) => ({
          timestampSec: Number(f.timestampSec),
          mimeType: f.mimeType === 'image/png' ? 'image/png' : 'image/jpeg',
          base64Data: f.base64Data!.includes(',')
            ? f.base64Data!.split(',')[1]
            : f.base64Data!,
        }));
    }

    if (buffer.length <= 14 * 1024 * 1024) {
      inlineMimeType = verifiedMimeType;
      inlineBase64 = buffer.toString('base64');
      analysisMethodNote =
        'Full video stream (visual + audio track) provided directly to the multimodal model.';
    } else if (extractedFrames && extractedFrames.length > 0) {
      analysisMethodNote = `Video exceeds direct inline stream threshold; analyzed using ${extractedFrames.length} representative timestamped video frames extracted across the clip.`;
    } else {
      inlineMimeType = verifiedMimeType;
      inlineBase64 = buffer.toString('base64');
    }

    const durationLabel =
      typeof input.videoDurationSec === 'number' && input.videoDurationSec > 0
        ? `, ${Math.round(input.videoDurationSec)}s`
        : '';
    summaryPreview = `Video (${verifiedMimeType.replace('video/', '').toUpperCase()}${durationLabel}, ${formatBytes(buffer.length)})`;
  } else if (category === 'document') {
    if (verifiedMimeType === 'application/pdf') {
      const pdfInfo = extractPdfMetadataAndText(buffer);
      pageCount = pdfInfo.pageCount;
      isScannedOrVisualPdf = pdfInfo.isScannedOrVisualPdf;

      if (pdfInfo.extractedText) {
        extractedText = pdfInfo.extractedText;
        textChunks = chunkDocumentText(pdfInfo.extractedText);
      }

      // Keep full inline PDF binary for PDFs <= 8 MB, or scanned PDFs <= 18 MB
      const keepInlinePdfBinary =
        buffer.length <= 8 * 1024 * 1024 ||
        (pdfInfo.isScannedOrVisualPdf && buffer.length <= 18 * 1024 * 1024);

      if (keepInlinePdfBinary) {
        inlineMimeType = 'application/pdf';
        inlineBase64 = buffer.toString('base64');
      } else if (pdfInfo.scannedPageImages.length > 0) {
        // Large scanned PDF (> 18 MB up to 60 MB, e.g., 30.5 MB): use extracted page-ordered scanned page images for Gemini Vision OCR
        scannedPageImages = pdfInfo.scannedPageImages;
        analysisMethodNote = `Large scanned PDF (${formatBytes(buffer.length)}, ${pdfInfo.pageCount} pages) processed via page-ordered visual OCR across ${pdfInfo.scannedPageImages.length} extracted page scans.`;
      } else if (!extractedText) {
        // Fallback for large vector/XObject scanned PDFs > 18 MB without separate DCT JPEG streams
        inlineMimeType = 'application/pdf';
        inlineBase64 =
          buffer.length <= 28 * 1024 * 1024
            ? buffer.toString('base64')
            : buffer.subarray(0, 18 * 1024 * 1024).toString('base64');
        analysisMethodNote = `Large scanned PDF (${formatBytes(buffer.length)}, ${pdfInfo.pageCount} pages) prepared for visual OCR analysis.`;
      }

      const modeTag = pdfInfo.isScannedOrVisualPdf ? ', Scanned/OCR' : '';
      summaryPreview = `PDF (${pdfInfo.pageCount} page${pdfInfo.pageCount === 1 ? '' : 's'}${modeTag}, ${formatBytes(buffer.length)})`;
    } else if (
      verifiedMimeType ===
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    ) {
      let result: { value: string };
      try {
        result = await mammoth.extractRawText({ buffer });
      } catch {
        throw new AIProviderError(
          'VALIDATION',
          `Your file was uploaded, but document extraction failed. Could not read Word document "${cleanName}".`,
          400,
          { retryable: false, errorSource: 'attachment' }
        );
      }
      const docText = (result.value || '').trim();
      if (!docText) {
        throw new AIProviderError(
          'VALIDATION',
          `Word document "${cleanName}" contains no extractable text.`,
          400,
          { retryable: false, errorSource: 'attachment' }
        );
      }
      extractedText = docText;
      textChunks = chunkDocumentText(docText);
      summaryPreview = `Word Document (${docText.split(/\s+/).length} words, ${formatBytes(buffer.length)})`;
    } else if (
      verifiedMimeType ===
      'application/vnd.openxmlformats-officedocument.presentationml.presentation'
    ) {
      const pptx = await extractPptxText(buffer);
      pageCount = pptx.slideCount;
      extractedText = pptx.text;
      textChunks = chunkDocumentText(pptx.text);
      summaryPreview = `PowerPoint Presentation (${pptx.slideCount} slide${pptx.slideCount === 1 ? '' : 's'}, ${formatBytes(buffer.length)})`;
    } else if (
      verifiedMimeType ===
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' ||
      verifiedMimeType === 'application/vnd.ms-excel' ||
      verifiedMimeType === 'text/csv'
    ) {
      const sheetData = await extractSpreadsheetText(buffer, cleanName, verifiedMimeType);
      sheetCount = sheetData.sheetNames.length;
      extractedText = sheetData.text;
      textChunks = chunkDocumentText(sheetData.text);
      summaryPreview = `Spreadsheet (${sheetData.sheetNames.length} sheet${sheetData.sheetNames.length === 1 ? '' : 's'}: ${sheetData.sheetNames.slice(0, 3).join(', ')}, ${formatBytes(buffer.length)})`;
    } else if (verifiedMimeType === 'application/rtf') {
      const rtfText = extractRtfText(buffer.toString('utf-8'));
      if (!rtfText) {
        throw new AIProviderError('VALIDATION', `RTF document "${cleanName}" is empty.`, 400, {
          retryable: false,
          errorSource: 'attachment',
        });
      }
      extractedText = rtfText;
      textChunks = chunkDocumentText(rtfText);
      summaryPreview = `RTF Document (${rtfText.split(/\s+/).length} words, ${formatBytes(buffer.length)})`;
    } else if (
      verifiedMimeType === 'application/msword' ||
      verifiedMimeType === 'application/vnd.ms-powerpoint'
    ) {
      const printable = buffer
        .toString('latin1')
        .replace(/[^\x20-\x7E\n\r\t]+/g, ' ')
        .replace(/\s{3,}/g, '\n')
        .trim();
      if (printable.length < 20) {
        throw new AIProviderError(
          'VALIDATION',
          `Your file was uploaded, but document extraction failed. Please save "${cleanName}" as .docx, .pptx, or .pdf and re-upload.`,
          400,
          { retryable: false, errorSource: 'attachment' }
        );
      }
      extractedText = printable;
      textChunks = chunkDocumentText(printable);
      summaryPreview = `Legacy Office Document (${formatBytes(buffer.length)})`;
    } else {
      const rawText = buffer.toString('utf-8').trim();
      if (!rawText) {
        throw new AIProviderError('VALIDATION', `Text file "${cleanName}" is empty.`, 400, {
          retryable: false,
          errorSource: 'attachment',
        });
      }
      if (verifiedMimeType === 'application/json') {
        try {
          JSON.parse(rawText);
        } catch {
          throw new AIProviderError(
            'VALIDATION',
            `JSON file "${cleanName}" contains invalid JSON syntax.`,
            400,
            { retryable: false, errorSource: 'attachment' }
          );
        }
      }
      extractedText = rawText;
      textChunks = chunkDocumentText(rawText);
      summaryPreview = `Text Document (${rawText.split(/\s+/).length} words, ${formatBytes(buffer.length)})`;
    }
  }

  const record: StoredAttachmentRecord = {
    attachmentId,
    userId: input.userId,
    conversationId,
    fileName: cleanName,
    fileType: verifiedMimeType,
    category,
    fileSize: buffer.length,
    storageRef,
    processingStatus: 'ready',
    summaryPreview: summaryPreview.slice(0, 500),
    createdAt: Date.now(),
    pageCount,
    sheetCount,
    isScannedOrVisualPdf,
    inlineMimeType,
    inlineBase64,
    extractedText,
    textChunks,
    extractedFrames,
    scannedPageImages,
    videoDurationSec: input.videoDurationSec,
    analysisMethodNote,
  };

  const filePath = resolveAttachmentFilePath(input.userId, attachmentId);
  fs.writeFileSync(filePath, JSON.stringify(record), { encoding: 'utf-8', mode: 0o600 });

  return record;
}

export function loadStoredAttachment(
  userId: string,
  attachmentId: string
): StoredAttachmentRecord | null {
  try {
    const filePath = resolveAttachmentFilePath(userId, attachmentId);
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, 'utf-8');
    const parsed = JSON.parse(raw) as StoredAttachmentRecord;
    if (parsed.userId !== userId) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function deleteStoredAttachment(userId: string, attachmentId: string): boolean {
  try {
    const filePath = resolveAttachmentFilePath(userId, attachmentId);
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export function cleanupUserAttachments(userId: string, conversationId?: string): number {
  try {
    const userDir = ensureStorageDir(userId);
    const files = fs.readdirSync(userDir);
    let removed = 0;
    for (const file of files) {
      if (!file.endsWith('.json')) continue;
      const fullPath = path.resolve(userDir, file);
      if (!fullPath.startsWith(userDir + path.sep)) continue;
      if (!conversationId) {
        fs.unlinkSync(fullPath);
        removed += 1;
      } else {
        try {
          const data = JSON.parse(fs.readFileSync(fullPath, 'utf-8')) as StoredAttachmentRecord;
          if (data.conversationId === conversationId) {
            fs.unlinkSync(fullPath);
            removed += 1;
          }
        } catch {
          // Ignore malformed file
        }
      }
    }
    return removed;
  } catch {
    return 0;
  }
}

export function sweepExpiredAttachments(): void {
  try {
    if (!fs.existsSync(STORAGE_BASE_DIR)) return;
    const now = Date.now();
    const userDirs = fs.readdirSync(STORAGE_BASE_DIR);
    for (const uid of userDirs) {
      if (!SAFE_ID_REGEX.test(uid)) continue;
      const userDir = path.resolve(STORAGE_BASE_DIR, uid);
      if (!userDir.startsWith(STORAGE_BASE_DIR + path.sep)) continue;
      const stat = fs.statSync(userDir);
      if (!stat.isDirectory()) continue;

      const files = fs.readdirSync(userDir);
      for (const file of files) {
        const fullPath = path.resolve(userDir, file);
        if (!fullPath.startsWith(userDir + path.sep)) continue;
        const fStat = fs.statSync(fullPath);
        if (now - fStat.mtimeMs > ATTACHMENT_TTL_MS) {
          fs.unlinkSync(fullPath);
        }
      }
    }
  } catch {
    // Ignore sweep errors
  }
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  const mb = kb / 1024;
  return `${mb.toFixed(1)} MB`;
}

export interface ChunkUploadInput {
  userId: string;
  uploadId: string;
  chunkIndex: number;
  totalChunks: number;
  chunkBuffer: Buffer;
  fileName: string;
  mimeType: string;
  conversationId?: string;
  videoDurationSec?: number;
}

/**
 * Appends or writes an individual binary chunk for a resumable upload.
 * When the final chunk (chunkIndex === totalChunks - 1) is received,
 * assembles the complete buffer, removes the temporary staging file,
 * and runs full document/media extraction via processAndStoreAttachment.
 */
export async function appendAttachmentChunkAndFinalize(
  input: ChunkUploadInput
): Promise<{
  completed: boolean;
  receivedChunk: number;
  totalChunks: number;
  record?: StoredAttachmentRecord;
}> {
  if (!SAFE_ID_REGEX.test(input.uploadId)) {
    throw new AIProviderError('VALIDATION', 'Invalid chunk upload session ID.', 400, {
      retryable: false,
      errorSource: 'attachment',
    });
  }
  if (
    !Number.isInteger(input.chunkIndex) ||
    !Number.isInteger(input.totalChunks) ||
    input.chunkIndex < 0 ||
    input.totalChunks < 1 ||
    input.totalChunks > 64 ||
    input.chunkIndex >= input.totalChunks
  ) {
    throw new AIProviderError('VALIDATION', 'Invalid chunk index or total chunk count.', 400, {
      retryable: false,
      errorSource: 'attachment',
    });
  }

  const userDir = ensureStorageDir(input.userId);
  const partPath = path.resolve(
    userDir,
    `chunk_${input.uploadId}_${input.chunkIndex}.part`
  );
  if (!partPath.startsWith(userDir + path.sep)) {
    throw new AIProviderError('VALIDATION', 'Chunk storage confinement violation.', 400, {
      retryable: false,
      errorSource: 'attachment',
    });
  }

  fs.writeFileSync(partPath, input.chunkBuffer, { mode: 0o600 });

  if (input.chunkIndex < input.totalChunks - 1) {
    return {
      completed: false,
      receivedChunk: input.chunkIndex,
      totalChunks: input.totalChunks,
    };
  }

  // Final chunk arrived: assemble all parts in order
  const buffers: Buffer[] = [];
  const partPaths: string[] = [];
  let totalBytes = 0;

  try {
    for (let i = 0; i < input.totalChunks; i++) {
      const p = path.resolve(userDir, `chunk_${input.uploadId}_${i}.part`);
      if (!p.startsWith(userDir + path.sep) || !fs.existsSync(p)) {
        throw new AIProviderError(
          'VALIDATION',
          `Missing upload chunk ${i + 1} of ${input.totalChunks}. Please retry the upload.`,
          400,
          { retryable: true, errorSource: 'attachment' }
        );
      }
      partPaths.push(p);
      const buf = fs.readFileSync(p);
      totalBytes += buf.length;
      if (totalBytes > MAX_DOCUMENT_BYTES) {
        throw new AIProviderError(
          'PAYLOAD_TOO_LARGE',
          `File size (${formatBytes(totalBytes)}) exceeds the ${formatBytes(MAX_DOCUMENT_BYTES)} maximum supported limit.`,
          413,
          { retryable: false, errorSource: 'attachment' }
        );
      }
      buffers.push(buf);
    }

    const fullBuffer = Buffer.concat(buffers, totalBytes);
    const record = await processAndStoreAttachment({
      userId: input.userId,
      conversationId: input.conversationId,
      fileName: input.fileName,
      mimeType: input.mimeType,
      fileSize: fullBuffer.length,
      buffer: fullBuffer,
      videoDurationSec: input.videoDurationSec,
    });

    return {
      completed: true,
      receivedChunk: input.chunkIndex,
      totalChunks: input.totalChunks,
      record,
    };
  } finally {
    for (const p of partPaths) {
      try {
        if (fs.existsSync(p)) fs.unlinkSync(p);
      } catch {
        // Ignore cleanup errors
      }
    }
  }
}

