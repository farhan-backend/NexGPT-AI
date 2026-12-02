import dns from 'dns/promises';
import net from 'net';
import type { ExtraGeminiPart } from '../ai/types.ts';
import {
  chunkDocumentText,
  extractPdfMetadataAndText,
  selectRelevantDocumentChunks,
} from '../multimodal/processor.ts';

export type LinkSourceType =
  | 'webpage'
  | 'pdf'
  | 'youtube'
  | 'instagram'
  | 'facebook'
  | 'video';

export type LinkAnalysisBasis =
  | 'full_page'
  | 'pdf_text'
  | 'pdf_visual_and_text'
  | 'video_audio'
  | 'transcript_only'
  | 'metadata_only'
  | 'restricted'
  | 'error';

export interface LinkSourceItem {
  url: string;
  canonicalUrl: string;
  type: LinkSourceType;
  domain: string;
  title: string;
  authorOrSite?: string;
  status: 'analyzed' | 'partial' | 'restricted' | 'error';
  basis: LinkAnalysisBasis;
  summaryNote: string;
  pageCount?: number;
  limitationReason?: string;
  suggestedAction?: string;
  cached?: boolean;
}

export interface UniversalLinkProcessResult {
  sources: LinkSourceItem[];
  extraSystemContext: string;
  extraUserParts: ExtraGeminiPart[];
  enableUrlContext: boolean;
}

interface CachedLinkContent {
  source: LinkSourceItem;
  extractedContextText: string;
  textChunks: string[];
  extraParts: ExtraGeminiPart[];
  enableUrlContext: boolean;
  cachedAt: number;
}

const CONVERSATION_LINK_CACHE = new Map<string, Map<string, CachedLinkContent>>();
const LINK_CACHE_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours
const MAX_URLS_PER_CONVERSATION = 6;
const MAX_URLS_PER_TURN = 4;
const MAX_REDIRECTS = 5;
const MAX_HTML_BYTES = 2.5 * 1024 * 1024; // 2.5 MB
const MAX_BINARY_BYTES = 24 * 1024 * 1024; // 24 MB
const INLINE_PDF_CAP_BYTES = 12 * 1024 * 1024; // 12 MB
const INLINE_VIDEO_CAP_BYTES = 18 * 1024 * 1024; // 18 MB

// ============================================================================
// SSRF & URL Validation Hardening
// ============================================================================

function ipv4ToUint32(ip: string): number | null {
  const parts = ip.split('.').map((p) => Number.parseInt(p, 10));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return null;
  }
  return ((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0;
}

function isDisallowedIpv4(ip: string): boolean {
  const num = ipv4ToUint32(ip);
  if (num === null) return true;
  const firstOctet = (num >>> 24) & 0xff;
  const secondOctet = (num >>> 16) & 0xff;

  if (firstOctet === 0) return true; // 0.0.0.0/8 ("this" network)
  if (firstOctet === 10) return true; // 10.0.0.0/8 private
  if (firstOctet === 127) return true; // 127.0.0.0/8 loopback
  if (firstOctet === 169 && secondOctet === 254) return true; // 169.254.0.0/16 link-local & cloud metadata
  if (firstOctet === 172 && secondOctet >= 16 && secondOctet <= 31) return true; // 172.16.0.0/12 private
  if (firstOctet === 192 && secondOctet === 168) return true; // 192.168.0.0/16 private
  if (firstOctet === 100 && secondOctet >= 64 && secondOctet <= 127) return true; // 100.64.0.0/10 CGNAT
  if (firstOctet === 192 && secondOctet === 0) return true; // 192.0.0.0/24 IETF protocol assignments
  if (firstOctet === 198 && (secondOctet === 18 || secondOctet === 19)) return true; // benchmarking
  if (firstOctet >= 224) return true; // multicast & reserved (224.0.0.0/4+)
  return false;
}

function isDisallowedIpAddress(rawIp: string): boolean {
  const ip = rawIp.trim().replace(/^\[|\]$/g, '').split('%')[0].toLowerCase();
  const version = net.isIP(ip);
  if (version === 4) {
    return isDisallowedIpv4(ip);
  }
  if (version === 6) {
    if (ip === '::' || ip === '::1') return true;
    // Check IPv4-mapped IPv6 ::ffff:a.b.c.d or ::ffff:xxxx:yyyy
    if (ip.startsWith('::ffff:')) {
      const mapped = ip.slice(7);
      if (net.isIP(mapped) === 4) return isDisallowedIpv4(mapped);
      const hexPair = mapped.match(/^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
      if (hexPair) {
        const hi = Number.parseInt(hexPair[1], 16);
        const lo = Number.parseInt(hexPair[2], 16);
        const v4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
        return isDisallowedIpv4(v4);
      }
      return true;
    }
    // Unique local IPv6 fc00::/7 (fc.. / fd..), link-local fe80::/10, multicast ff00::/8
    if (/^(fc|fd|fe8|fe9|fea|feb|ff)/.test(ip)) return true;
    return false;
  }
  return true;
}

export async function validateAndNormalizeUrl(rawUrl: string): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error('The link format appears invalid.');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Unsupported URL scheme "${parsed.protocol}". Only public HTTP/HTTPS links are allowed.`);
  }

  if (parsed.username || parsed.password) {
    throw new Error('URLs containing embedded credentials are not allowed.');
  }

  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!hostname) {
    throw new Error('URL is missing a hostname.');
  }

  // Block localhost, internal/local domains, and non-standard numeric/single-label hostnames
  if (
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal') ||
    hostname === 'metadata.google.internal' ||
    hostname === 'metadata' ||
    !hostname.includes('.')
  ) {
    throw new Error('Access to local or internal network addresses is blocked for security.');
  }

  if (net.isIP(hostname) !== 0) {
    if (isDisallowedIpAddress(hostname)) {
      throw new Error('Access to private or loopback IP addresses is blocked for security.');
    }
    return parsed;
  }

  // Block obfuscated decimal/hex single/multi-part numeric IP hostnames
  if (/^(?:0x[0-9a-f]+|\d+)(?:\.(?:0x[0-9a-f]+|0\d+|\d+))*$/i.test(hostname)) {
    throw new Error('Obfuscated IP hostnames are not permitted.');
  }

  // Resolve DNS and check ALL returned A/AAAA records
  let records: Array<{ address: string; family: number }>;
  try {
    records = await dns.lookup(hostname, { all: true });
  } catch {
    throw new Error(`Could not resolve domain "${hostname}". Please verify the link is reachable.`);
  }

  if (!Array.isArray(records) || records.length === 0) {
    throw new Error(`No public DNS records found for "${hostname}".`);
  }

  for (const rec of records) {
    if (isDisallowedIpAddress(rec.address)) {
      throw new Error('Access to private, loopback, or internal network targets is blocked.');
    }
  }

  return parsed;
}

async function readResponseWithLimit(
  response: globalThis.Response,
  maxBytes: number
): Promise<Buffer> {
  if (!response.body) {
    return Buffer.alloc(0);
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          throw new Error(
            `Content exceeds the ${(maxBytes / (1024 * 1024)).toFixed(1)} MB limit.`
          );
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }

  return Buffer.concat(chunks, total);
}

async function safeFetchWithSsrfCheck(
  initialUrl: string,
  options: {
    timeoutMs: number;
    maxBytes: number;
    accept?: string;
    signal?: AbortSignal;
  }
): Promise<{
  finalUrl: string;
  status: number;
  contentType: string;
  buffer: Buffer;
}> {
  let currentUrl = (await validateAndNormalizeUrl(initialUrl)).toString();

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error('LINK_FETCH_TIMEOUT')), options.timeoutMs);
    const onExternalAbort = () => controller.abort(options.signal?.reason);
    if (options.signal) {
      if (options.signal.aborted) controller.abort(options.signal.reason);
      else options.signal.addEventListener('abort', onExternalAbort, { once: true });
    }

    try {
      const response = await fetch(currentUrl, {
        method: 'GET',
        redirect: 'manual',
        headers: {
          'User-Agent': 'NexGPT-LinkReader/1.0 (+https://ai.google.dev)',
          Accept:
            options.accept ||
            'text/html,application/xhtml+xml,application/pdf,application/json,text/plain;q=0.9,*/*;q=0.5',
          'Accept-Language': 'en-US,en;q=0.9',
        },
        signal: controller.signal,
      });

      if (response.status >= 300 && response.status < 400) {
        const locationHeader = response.headers.get('location');
        if (!locationHeader) {
          throw new Error(`Redirect response (${response.status}) lacked a target Location.`);
        }
        const resolvedRedirect = new URL(locationHeader, currentUrl).toString();
        currentUrl = (await validateAndNormalizeUrl(resolvedRedirect)).toString();
        continue;
      }

      const contentType = (response.headers.get('content-type') || '').toLowerCase();
      const buffer = await readResponseWithLimit(response, options.maxBytes);

      return {
        finalUrl: currentUrl,
        status: response.status,
        contentType,
        buffer,
      };
    } finally {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onExternalAbort);
    }
  }

  throw new Error('Too many HTTP redirects while following the link.');
}

// ============================================================================
// URL Extraction & Classification
// ============================================================================

export function extractUrlsFromText(text: string): string[] {
  const matches = text.match(/https?:\/\/[^\s<>"'`]+/gi) || [];
  const seen = new Set<string>();
  const cleaned: string[] = [];

  for (const raw of matches) {
    // Trim common trailing sentence punctuation unless balanced
    let candidate = raw.trim();
    while (candidate.length > 8 && /[.,!?;:'"]$/.test(candidate)) {
      candidate = candidate.slice(0, -1);
    }
    if (candidate.endsWith(')') && (candidate.match(/\(/g) || []).length < (candidate.match(/\)/g) || []).length) {
      candidate = candidate.slice(0, -1);
    }
    if (!seen.has(candidate)) {
      seen.add(candidate);
      cleaned.push(candidate);
    }
    if (cleaned.length >= MAX_URLS_PER_TURN) break;
  }

  return cleaned;
}

export function extractYouTubeVideoId(urlStr: string): string | null {
  try {
    const u = new URL(urlStr);
    const host = u.hostname.toLowerCase().replace(/^www\./, '').replace(/^m\./, '');
    if (host === 'youtu.be') {
      const id = u.pathname.split('/').filter(Boolean)[0];
      return id && /^[\w-]{6,20}$/.test(id) ? id : null;
    }
    if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
      if (u.pathname === '/watch') {
        const v = u.searchParams.get('v');
        return v && /^[\w-]{6,20}$/.test(v) ? v : null;
      }
      const pathMatch = u.pathname.match(/^\/(?:shorts|live|embed|v)\/([\w-]{6,20})/);
      if (pathMatch) return pathMatch[1];
    }
    return null;
  } catch {
    return null;
  }
}

export function classifyUrlKind(urlStr: string): LinkSourceType {
  if (extractYouTubeVideoId(urlStr)) return 'youtube';
  try {
    const u = new URL(urlStr);
    const host = u.hostname.toLowerCase().replace(/^www\./, '').replace(/^m\./, '').replace(/^l\./, '');
    const pathLower = u.pathname.toLowerCase();

    if (host === 'instagram.com' || host.endsWith('.instagram.com') || host === 'instagr.am') {
      return 'instagram';
    }
    if (
      host === 'facebook.com' ||
      host.endsWith('.facebook.com') ||
      host === 'fb.watch' ||
      host === 'fb.com'
    ) {
      return 'facebook';
    }
    if (pathLower.endsWith('.pdf') || u.searchParams.get('format')?.toLowerCase() === 'pdf') {
      return 'pdf';
    }
    if (/\.(mp4|webm|mov|m4v)(?:$|\?)/i.test(u.pathname + u.search)) {
      return 'video';
    }
    return 'webpage';
  } catch {
    return 'webpage';
  }
}

// ============================================================================
// HTML & XML Helpers
// ============================================================================

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex: string) =>
      String.fromCodePoint(Number.parseInt(hex, 16) || 32)
    )
    .replace(/&#(\d+);/g, (_m, dec: string) => String.fromCodePoint(Number.parseInt(dec, 10) || 32));
}

function extractMetaTag(html: string, attrName: string, attrValue: string): string | undefined {
  const escaped = attrValue.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const patternA = new RegExp(
    `<meta[^>]*${attrName}=["']${escaped}["'][^>]*content=["']([^"']*)["'][^>]*>`,
    'i'
  );
  const patternB = new RegExp(
    `<meta[^>]*content=["']([^"']*)["'][^>]*${attrName}=["']${escaped}["'][^>]*>`,
    'i'
  );
  const match = html.match(patternA) || html.match(patternB);
  if (!match?.[1]) return undefined;
  return decodeHtmlEntities(match[1]).replace(/\s+/g, ' ').trim();
}

function extractReadableWebpage(html: string): {
  title: string;
  siteName?: string;
  description?: string;
  text: string;
  isPaywallOrBlocked: boolean;
  blockReason?: string;
} {
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const ogTitle = extractMetaTag(html, 'property', 'og:title');
  const siteName = extractMetaTag(html, 'property', 'og:site_name');
  const description =
    extractMetaTag(html, 'name', 'description') || extractMetaTag(html, 'property', 'og:description');
  const title = (ogTitle || (titleMatch ? decodeHtmlEntities(titleMatch[1]) : '') || '')
    .replace(/\s+/g, ' ')
    .trim();

  // Strip executable/style/non-text tags safely
  const cleanedHtml = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<svg[\s\S]*?<\/svg>/gi, ' ')
    .replace(/<template[\s\S]*?<\/template>/gi, ' ')
    .replace(/<(?:br|\/p|\/div|\/li|\/h[1-6]|\/tr|\/section|\/article)[^>]*>/gi, '\n')
    .replace(/<li[^>]*>/gi, '\n• ')
    .replace(/<[^>]+>/g, ' ');

  const decoded = decodeHtmlEntities(cleanedHtml)
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();

  const lower = decoded.toLowerCase();
  const titleLower = title.toLowerCase();
  const looksLikeCaptchaOrWall =
    (decoded.length < 1800 &&
      /(?:cf-challenge|checking your browser|enable javascript and cookies|verify you are human|captcha|attention required! \| cloudflare|subscribe to continue reading|sign in to continue reading|members-only story|create a free account to read)/i.test(
        `${titleLower}\n${lower}\n${html.slice(0, 4000).toLowerCase()}`
      )) ||
    /^(?:just a moment\.\.\.|access denied|403 forbidden|sign in)/i.test(titleLower);

  return {
    title,
    siteName,
    description,
    text: decoded.slice(0, 36_000),
    isPaywallOrBlocked: looksLikeCaptchaOrWall,
    blockReason: looksLikeCaptchaOrWall
      ? 'This page appears to be behind a login wall, paywall, or anti-bot verification challenge.'
      : undefined,
  };
}

// ============================================================================
// Dedicated Content Processors
// ============================================================================

async function processPdfFromResponse(params: {
  rawUrl: string;
  finalUrl: string;
  domain: string;
  buffer: Buffer;
}): Promise<CachedLinkContent> {
  const headerSlice = params.buffer.subarray(0, Math.min(params.buffer.length, 1024)).toString('latin1');
  if (!headerSlice.includes('%PDF-')) {
    throw new Error('The linked file did not contain a valid PDF document header.');
  }

  const pdfInfo = extractPdfMetadataAndText(params.buffer);
  const urlObj = new URL(params.finalUrl);
  const rawFilename = decodeURIComponent(urlObj.pathname.split('/').pop() || 'Linked Document.pdf');
  const fileName = rawFilename.toLowerCase().endsWith('.pdf') ? rawFilename : `${rawFilename}.pdf`;
  const textChunks = pdfInfo.extractedText ? chunkDocumentText(pdfInfo.extractedText) : [];
  const extraParts: ExtraGeminiPart[] = [];

  if (
    params.buffer.length <= INLINE_PDF_CAP_BYTES ||
    (pdfInfo.isScannedOrVisualPdf && params.buffer.length <= 16 * 1024 * 1024)
  ) {
    extraParts.push({
      inlineData: {
        mimeType: 'application/pdf',
        data: params.buffer.toString('base64'),
      },
    });
  } else if (pdfInfo.scannedPageImages.length > 0) {
    for (const pageImg of pdfInfo.scannedPageImages.slice(0, 12)) {
      extraParts.push({
        inlineData: {
          mimeType: pageImg.mimeType || 'image/jpeg',
          data: pageImg.base64Data,
        },
      });
      extraParts.push({
        text: `[Linked PDF Page ${pageImg.pageNumber} of ${pdfInfo.pageCount}]`,
      });
    }
  }

  const sizeMb = (params.buffer.length / (1024 * 1024)).toFixed(2);
  const basis: LinkAnalysisBasis = pdfInfo.isScannedOrVisualPdf
    ? 'pdf_visual_and_text'
    : 'pdf_text';

  return {
    source: {
      url: params.rawUrl,
      canonicalUrl: params.finalUrl,
      type: 'pdf',
      domain: params.domain,
      title: fileName,
      status: 'analyzed',
      basis,
      pageCount: pdfInfo.pageCount,
      summaryNote: `${pdfInfo.pageCount} page${pdfInfo.pageCount === 1 ? '' : 's'} • ${sizeMb} MB${
        pdfInfo.isScannedOrVisualPdf ? ' (Visual OCR)' : ''
      }`,
    },
    extractedContextText: pdfInfo.extractedText || `[Visual/Scanned PDF Document: ${fileName}, ${pdfInfo.pageCount} pages]`,
    textChunks,
    extraParts,
    enableUrlContext: false,
    cachedAt: Date.now(),
  };
}

function formatSecTimestamp(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${String(rem).padStart(2, '0')}`;
}

async function fetchYouTubePublicMetadataAndTranscript(
  canonicalUrl: string,
  videoId: string,
  signal?: AbortSignal
): Promise<{
  title?: string;
  author?: string;
  transcriptText?: string;
}> {
  let title: string | undefined;
  let author: string | undefined;
  let transcriptText: string | undefined;

  // 1. Official YouTube public oEmbed endpoint (no scraping tricks, reliable title & channel)
  try {
    const oembedRes = await safeFetchWithSsrfCheck(
      `https://www.youtube.com/oembed?url=${encodeURIComponent(canonicalUrl)}&format=json`,
      { timeoutMs: 7_000, maxBytes: 128 * 1024, accept: 'application/json', signal }
    );
    if (oembedRes.status === 200) {
      const json = JSON.parse(oembedRes.buffer.toString('utf-8')) as {
        title?: string;
        author_name?: string;
      };
      if (json.title) title = json.title.trim();
      if (json.author_name) author = json.author_name.trim();
    }
  } catch {
    // Ignore oEmbed failure and proceed
  }

  // 2. Public watch page caption tracks if exposed
  try {
    const watchRes = await safeFetchWithSsrfCheck(canonicalUrl, {
      timeoutMs: 10_000,
      maxBytes: MAX_HTML_BYTES,
      accept: 'text/html',
      signal,
    });
    if (watchRes.status === 200) {
      const html = watchRes.buffer.toString('utf-8');
      if (!title) {
        title =
          extractMetaTag(html, 'property', 'og:title') ||
          extractMetaTag(html, 'name', 'title');
      }
      const captionMatch = html.match(/"captionTracks":\s*(\[[\s\S]*?\])/);
      if (captionMatch?.[1]) {
        const tracks = JSON.parse(captionMatch[1]) as Array<{
          baseUrl?: string;
          languageCode?: string;
        }>;
        const preferredTrack =
          tracks.find((t) => t.languageCode?.startsWith('en') && t.baseUrl) ||
          tracks.find((t) => Boolean(t.baseUrl));
        if (preferredTrack?.baseUrl) {
          const capRes = await safeFetchWithSsrfCheck(preferredTrack.baseUrl, {
            timeoutMs: 8_000,
            maxBytes: 1024 * 1024,
            accept: 'application/xml,text/xml',
            signal,
          });
          if (capRes.status === 200) {
            const xml = capRes.buffer.toString('utf-8');
            const lines: string[] = [];
            const regex = /<text\s+start="([\d.]+)"[^>]*>([\s\S]*?)<\/text>/g;
            let m: RegExpExecArray | null;
            while ((m = regex.exec(xml)) !== null) {
              const ts = formatSecTimestamp(Number.parseFloat(m[1]) || 0);
              const txt = decodeHtmlEntities(m[2].replace(/<[^>]+>/g, ' '))
                .replace(/\s+/g, ' ')
                .trim();
              if (txt) lines.push(`[${ts}] ${txt}`);
              if (lines.length >= 600) break;
            }
            if (lines.length > 0) {
              transcriptText = lines.join('\n');
            }
          }
        }
      }
    }
  } catch {
    // Non-fatal: Gemini native YouTube fileData handles public YouTube video/audio directly
  }

  if (!title) {
    title = `YouTube Video (${videoId})`;
  }
  return { title, author, transcriptText };
}

async function processYouTubeUrl(
  rawUrl: string,
  videoId: string,
  signal?: AbortSignal
): Promise<CachedLinkContent> {
  const canonicalUrl = `https://www.youtube.com/watch?v=${videoId}`;
  const meta = await fetchYouTubePublicMetadataAndTranscript(canonicalUrl, videoId, signal);

  // Pass public YouTube URI directly to Gemini multimodal video analyzer via fileData
  const extraParts: ExtraGeminiPart[] = [
    {
      fileData: {
        fileUri: canonicalUrl,
        mimeType: 'video/mp4',
      },
    },
  ];

  const contextLines = [
    `YouTube Title: ${meta.title}`,
    meta.author ? `Channel: ${meta.author}` : '',
    `Canonical URL: ${canonicalUrl}`,
    meta.transcriptText
      ? `Captions / Transcript:\n${meta.transcriptText}`
      : 'Captions unavailable from watch page; rely directly on the attached YouTube video & audio stream (or note clearly if playback/stream is private or unavailable).',
  ].filter(Boolean);

  const combinedText = contextLines.join('\n\n');
  return {
    source: {
      url: rawUrl,
      canonicalUrl,
      type: 'youtube',
      domain: 'youtube.com',
      title: meta.title || `YouTube Video (${videoId})`,
      authorOrSite: meta.author,
      status: 'analyzed',
      basis: 'video_audio',
      summaryNote: meta.transcriptText
        ? 'Analyzed via YouTube Video/Audio + Captions'
        : 'Analyzed via Gemini YouTube Video/Audio understanding',
    },
    extractedContextText: combinedText,
    textChunks: meta.transcriptText ? chunkDocumentText(meta.transcriptText) : [],
    extraParts,
    enableUrlContext: false,
    cachedAt: Date.now(),
  };
}

async function processSocialMediaUrl(
  rawUrl: string,
  kind: 'instagram' | 'facebook',
  signal?: AbortSignal
): Promise<CachedLinkContent> {
  const normalizedUrl = (await validateAndNormalizeUrl(rawUrl)).toString();
  const domain = new URL(normalizedUrl).hostname.replace(/^www\./, '');
  const platformName = kind === 'instagram' ? 'Instagram' : 'Facebook';

  try {
    const res = await safeFetchWithSsrfCheck(normalizedUrl, {
      timeoutMs: 10_000,
      maxBytes: MAX_HTML_BYTES,
      accept: 'text/html',
      signal,
    });

    const redirectedToLogin = /\/accounts\/login|\/login\.php|\/checkpoint\//i.test(res.finalUrl);
    if (res.status === 401 || res.status === 403 || redirectedToLogin) {
      return {
        source: {
          url: rawUrl,
          canonicalUrl: res.finalUrl,
          type: kind,
          domain,
          title: `${platformName} Link (Login Required)`,
          authorOrSite: platformName,
          status: 'restricted',
          basis: 'restricted',
          summaryNote: `${platformName} requires sign-in to view this post or video.`,
          limitationReason: `${platformName} blocked public unauthenticated access with a login wall.`,
          suggestedAction:
            'Upload a downloaded clip/screenshot or paste the post caption directly into the chat.',
        },
        extractedContextText: `[RESTRICTED ${platformName.toUpperCase()} LINK: ${rawUrl}. Public access was blocked by a ${platformName} login wall (HTTP ${res.status}). Do NOT invent post or video contents. Clearly inform the user of this access limitation and invite them to paste the caption or upload the media directly.]`,
        textChunks: [],
        extraParts: [],
        enableUrlContext: false,
        cachedAt: Date.now(),
      };
    }

    const html = res.buffer.toString('utf-8');
    const ogTitle = extractMetaTag(html, 'property', 'og:title') || extractMetaTag(html, 'name', 'title');
    const ogDesc =
      extractMetaTag(html, 'property', 'og:description') ||
      extractMetaTag(html, 'name', 'description');
    const ogVideo = extractMetaTag(html, 'property', 'og:video') || extractMetaTag(html, 'property', 'og:video:secure_url');

    if (!ogTitle && !ogDesc && !ogVideo) {
      return {
        source: {
          url: rawUrl,
          canonicalUrl: res.finalUrl,
          type: kind,
          domain,
          title: `${platformName} Post (Restricted Public Access)`,
          authorOrSite: platformName,
          status: 'restricted',
          basis: 'restricted',
          summaryNote: `Full media/caption could not be accessed publicly from ${platformName}.`,
          limitationReason: `${platformName} did not expose public post metadata or media to unauthenticated requests.`,
          suggestedAction:
            'Download and upload the video/image directly in NexGPT or paste the text/caption here.',
        },
        extractedContextText: `[RESTRICTED ${platformName.toUpperCase()} LINK: ${rawUrl}. Public post content was not exposed without authentication. Do NOT guess what the post shows; state the access limitation clearly and suggest uploading the video/photo or pasting the text.]`,
        textChunks: [],
        extraParts: [],
        enableUrlContext: false,
        cachedAt: Date.now(),
      };
    }

    const summaryLines = [
      ogTitle ? `Title: ${ogTitle}` : '',
      ogDesc ? `Public Caption / Metadata: ${ogDesc}` : '',
      ogVideo
        ? 'Note: A direct video stream tag was present, though social platform media is often access-limited.'
        : 'Note: Only public metadata/caption was accessible; raw video frames & audio require direct file upload.',
    ].filter(Boolean);

    return {
      source: {
        url: rawUrl,
        canonicalUrl: res.finalUrl,
        type: kind,
        domain,
        title: ogTitle || `${platformName} Post`,
        authorOrSite: platformName,
        status: 'partial',
        basis: 'metadata_only',
        summaryNote: 'Public metadata & caption extracted (video stream requires upload if private)',
        limitationReason: `${platformName} provides public metadata only; full video audio/frames are not guaranteed publicly.`,
        suggestedAction: 'For full frame-by-frame & audio analysis, upload the downloaded video file.',
      },
      extractedContextText: summaryLines.join('\n\n'),
      textChunks: [],
      extraParts: [],
      enableUrlContext: false,
      cachedAt: Date.now(),
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : `Could not read ${platformName} link.`;
    return {
      source: {
        url: rawUrl,
        canonicalUrl: normalizedUrl,
        type: kind,
        domain,
        title: `${platformName} Link (Access Restricted)`,
        authorOrSite: platformName,
        status: 'restricted',
        basis: 'restricted',
        summaryNote: msg,
        limitationReason: msg,
        suggestedAction: 'Upload the media clip or paste the caption directly into chat.',
      },
      extractedContextText: `[UNAVAILABLE ${platformName.toUpperCase()} LINK: ${rawUrl}. Reason: ${msg}]`,
      textChunks: [],
      extraParts: [],
      enableUrlContext: false,
      cachedAt: Date.now(),
    };
  }
}

async function processDirectVideoUrl(
  rawUrl: string,
  signal?: AbortSignal
): Promise<CachedLinkContent> {
  const normalizedUrl = (await validateAndNormalizeUrl(rawUrl)).toString();
  const domain = new URL(normalizedUrl).hostname.replace(/^www\./, '');

  const res = await safeFetchWithSsrfCheck(normalizedUrl, {
    timeoutMs: 25_000,
    maxBytes: INLINE_VIDEO_CAP_BYTES,
    accept: 'video/mp4,video/webm,video/quicktime,*/*',
    signal,
  });

  if (res.status >= 400) {
    throw new Error(`Video URL returned HTTP ${res.status}.`);
  }

  const buf = res.buffer;
  const isMp4 = buf.length >= 12 && buf.subarray(4, 8).toString('ascii') === 'ftyp';
  const isWebm =
    buf.length >= 4 &&
    buf[0] === 0x1a &&
    buf[1] === 0x45 &&
    buf[2] === 0xdf &&
    buf[3] === 0xa3;

  if (!isMp4 && !isWebm) {
    // Might be an HTML page wrapping the video or HLS/DRM stream
    if (res.contentType.includes('html')) {
      return processWebpageOrDynamicUrl(rawUrl, res, signal);
    }
    throw new Error('The linked video format could not be verified as a public MP4 or WebM stream (it may use HLS/DRM).');
  }

  const mimeType = isWebm ? 'video/webm' : 'video/mp4';
  const fileName = decodeURIComponent(new URL(res.finalUrl).pathname.split('/').pop() || 'Linked Video');

  return {
    source: {
      url: rawUrl,
      canonicalUrl: res.finalUrl,
      type: 'video',
      domain,
      title: fileName,
      status: 'analyzed',
      basis: 'video_audio',
      summaryNote: `Direct ${mimeType.replace('video/', '').toUpperCase()} stream (${(
        buf.length /
        (1024 * 1024)
      ).toFixed(1)} MB) — Video + Audio`,
    },
    extractedContextText: `Direct public video file "${fileName}" attached for full multimodal visual and audio inspection.`,
    textChunks: [],
    extraParts: [
      {
        inlineData: {
          mimeType,
          data: buf.toString('base64'),
        },
      },
    ],
    enableUrlContext: false,
    cachedAt: Date.now(),
  };
}

function processWebpageOrDynamicUrl(
  rawUrl: string,
  res: { finalUrl: string; status: number; contentType: string; buffer: Buffer },
  _signal?: AbortSignal
): CachedLinkContent {
  const domain = new URL(res.finalUrl).hostname.replace(/^www\./, '');

  if (res.status === 401 || res.status === 403) {
    return {
      source: {
        url: rawUrl,
        canonicalUrl: res.finalUrl,
        type: 'webpage',
        domain,
        title: `${domain} (Access Restricted)`,
        status: 'restricted',
        basis: 'restricted',
        summaryNote: `Website returned HTTP ${res.status} (authentication or bot protection required).`,
        limitationReason: `HTTP ${res.status} returned by server.`,
        suggestedAction: 'Copy and paste the text you want NexGPT to analyze directly into chat.',
      },
      extractedContextText: `[RESTRICTED WEBPAGE: ${rawUrl}. The site returned HTTP ${res.status} and blocked automated reading. Explain honestly that you could not access the page and offer to summarize text if pasted.]`,
      textChunks: [],
      extraParts: [],
      enableUrlContext: false,
      cachedAt: Date.now(),
    };
  }

  if (res.status >= 400) {
    throw new Error(`Webpage returned HTTP ${res.status}.`);
  }

  // Handle JSON / plain text / Markdown endpoints directly
  if (
    res.contentType.includes('application/json') ||
    res.contentType.includes('text/plain') ||
    res.contentType.includes('text/markdown')
  ) {
    const plain = res.buffer.toString('utf-8').trim().slice(0, 36_000);
    return {
      source: {
        url: rawUrl,
        canonicalUrl: res.finalUrl,
        type: 'webpage',
        domain,
        title: new URL(res.finalUrl).pathname.split('/').filter(Boolean).pop() || domain,
        status: 'analyzed',
        basis: 'full_page',
        summaryNote: 'Full public text/JSON content extracted',
      },
      extractedContextText: plain,
      textChunks: chunkDocumentText(plain),
      extraParts: [],
      enableUrlContext: false,
      cachedAt: Date.now(),
    };
  }

  const html = res.buffer.toString('utf-8');
  const parsed = extractReadableWebpage(html);

  if (parsed.isPaywallOrBlocked) {
    return {
      source: {
        url: rawUrl,
        canonicalUrl: res.finalUrl,
        type: 'webpage',
        domain,
        title: parsed.title || domain,
        authorOrSite: parsed.siteName,
        status: 'restricted',
        basis: 'restricted',
        summaryNote: parsed.blockReason || 'Access restricted by website.',
        limitationReason: parsed.blockReason,
        suggestedAction: 'Copy and paste the article excerpt directly into chat.',
      },
      extractedContextText: `[RESTRICTED WEBPAGE: ${rawUrl}. Title: "${parsed.title}". ${parsed.blockReason} ${
        parsed.description ? `Public meta description: ${parsed.description}` : ''
      } Clearly inform the user about the paywall/verification block without fabricating body text.]`,
      textChunks: [],
      extraParts: [],
      enableUrlContext: false,
      cachedAt: Date.now(),
    };
  }

  const textBody = [
    parsed.title ? `Page Title: ${parsed.title}` : '',
    parsed.siteName ? `Site: ${parsed.siteName}` : '',
    parsed.description ? `Meta Description: ${parsed.description}` : '',
    parsed.text ? `Readable Page Content:\n${parsed.text}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');

  const sparseSpaWarning = parsed.text.length < 180;
  return {
    source: {
      url: rawUrl,
      canonicalUrl: res.finalUrl,
      type: 'webpage',
      domain,
      title: parsed.title || domain,
      authorOrSite: parsed.siteName,
      status: sparseSpaWarning ? 'partial' : 'analyzed',
      basis: sparseSpaWarning ? 'metadata_only' : 'full_page',
      summaryNote: sparseSpaWarning
        ? 'Limited static text available (page uses client-side rendering)'
        : 'Full public webpage content extracted',
      limitationReason: sparseSpaWarning
        ? 'This webpage renders most content dynamically with JavaScript; static text extraction returned limited copy.'
        : undefined,
    },
    extractedContextText: textBody,
    textChunks: parsed.text ? chunkDocumentText(parsed.text) : [],
    extraParts: [],
    // Allow Gemini urlContext tool ONLY on verified safe public webpages
    enableUrlContext: true,
    cachedAt: Date.now(),
  };
}

async function fetchAndProcessSingleUrl(
  rawUrl: string,
  onProgress?: (stage: 'webpage' | 'pdf' | 'video', message: string) => void,
  signal?: AbortSignal
): Promise<CachedLinkContent> {
  const kind = classifyUrlKind(rawUrl);

  if (kind === 'youtube') {
    onProgress?.('video', 'Analyzing the video...');
    const videoId = extractYouTubeVideoId(rawUrl)!;
    return processYouTubeUrl(rawUrl, videoId, signal);
  }

  if (kind === 'instagram' || kind === 'facebook') {
    onProgress?.('video', 'Analyzing the video...');
    return processSocialMediaUrl(rawUrl, kind, signal);
  }

  if (kind === 'pdf') {
    onProgress?.('pdf', 'Processing the PDF...');
    const res = await safeFetchWithSsrfCheck(rawUrl, {
      timeoutMs: 22_000,
      maxBytes: MAX_BINARY_BYTES,
      accept: 'application/pdf,*/*',
      signal,
    });
    if (res.status >= 400) {
      throw new Error(`PDF link returned HTTP ${res.status}.`);
    }
    const domain = new URL(res.finalUrl).hostname.replace(/^www\./, '');
    if (res.contentType.includes('html') && !res.buffer.subarray(0, 512).toString('latin1').includes('%PDF-')) {
      return processWebpageOrDynamicUrl(rawUrl, res, signal);
    }
    return processPdfFromResponse({
      rawUrl,
      finalUrl: res.finalUrl,
      domain,
      buffer: res.buffer,
    });
  }

  if (kind === 'video') {
    onProgress?.('video', 'Analyzing the video...');
    return processDirectVideoUrl(rawUrl, signal);
  }

  // Default: webpage (could also return Content-Type: application/pdf or video/* after redirects!)
  onProgress?.('webpage', 'Opening the webpage...');
  const res = await safeFetchWithSsrfCheck(rawUrl, {
    timeoutMs: 15_000,
    maxBytes: MAX_BINARY_BYTES,
    signal,
  });

  const domain = new URL(res.finalUrl).hostname.replace(/^www\./, '');
  if (
    res.contentType.includes('application/pdf') ||
    res.buffer.subarray(0, Math.min(res.buffer.length, 512)).toString('latin1').includes('%PDF-')
  ) {
    onProgress?.('pdf', 'Processing the PDF...');
    return processPdfFromResponse({
      rawUrl,
      finalUrl: res.finalUrl,
      domain,
      buffer: res.buffer,
    });
  }

  if (res.contentType.startsWith('video/')) {
    onProgress?.('video', 'Analyzing the video...');
    return processDirectVideoUrl(rawUrl, signal);
  }

  return processWebpageOrDynamicUrl(rawUrl, res, signal);
}

// ============================================================================
// Conversation-Scoped Link Memory (2h TTL) & Multi-URL Orchestrator
// ============================================================================

function getConversationCacheMap(userId: string, conversationId: string): Map<string, CachedLinkContent> {
  const scopeKey = `${userId}:${conversationId}`;
  let map = CONVERSATION_LINK_CACHE.get(scopeKey);
  if (!map) {
    map = new Map<string, CachedLinkContent>();
    CONVERSATION_LINK_CACHE.set(scopeKey, map);
  }
  const now = Date.now();
  for (const [k, v] of map.entries()) {
    if (now - v.cachedAt > LINK_CACHE_TTL_MS) {
      map.delete(k);
    }
  }
  return map;
}

export async function processConversationUrls(params: {
  userId: string;
  conversationId: string;
  userMessage: string;
  onStatus?: (stage: 'webpage' | 'pdf' | 'video', message: string) => void;
  signal?: AbortSignal;
}): Promise<UniversalLinkProcessResult> {
  const newUrls = extractUrlsFromText(params.userMessage);
  const cacheMap = getConversationCacheMap(params.userId, params.conversationId);

  const activeEntries: CachedLinkContent[] = [];

  for (const url of newUrls) {
    const existing = cacheMap.get(url);
    if (existing && Date.now() - existing.cachedAt < LINK_CACHE_TTL_MS) {
      activeEntries.push({
        ...existing,
        source: { ...existing.source, cached: true },
      });
      continue;
    }

    try {
      const processed = await fetchAndProcessSingleUrl(url, params.onStatus, params.signal);
      cacheMap.set(url, processed);
      if (processed.source.canonicalUrl !== url) {
        cacheMap.set(processed.source.canonicalUrl, processed);
      }
      // Cap cache entries per conversation
      while (cacheMap.size > MAX_URLS_PER_CONVERSATION) {
        const oldestKey = cacheMap.keys().next().value;
        if (oldestKey) cacheMap.delete(oldestKey);
        else break;
      }
      activeEntries.push(processed);
    } catch (err) {
      const reason = err instanceof Error ? err.message : 'Unable to fetch this link.';
      let domain = 'link';
      try {
        domain = new URL(url).hostname.replace(/^www\./, '');
      } catch {
        // fallback domain label
      }
      activeEntries.push({
        source: {
          url,
          canonicalUrl: url,
          type: classifyUrlKind(url),
          domain,
          title: domain,
          status: 'error',
          basis: 'error',
          summaryNote: reason,
          limitationReason: reason,
        },
        extractedContextText: `[LINK ACCESS ERROR for ${url}: ${reason}. State this error transparently to the user without guessing the page contents.]`,
        textChunks: [],
        extraParts: [],
        enableUrlContext: false,
        cachedAt: Date.now(),
      });
    }
  }

  // Follow-up conversation memory: if no new URL was pasted in THIS turn,
  // check if conversation cache holds previously processed links and include relevant chunks!
  const isFollowUpOnCachedLinks = newUrls.length === 0 && cacheMap.size > 0;
  if (isFollowUpOnCachedLinks) {
    const dedup = new Map<string, CachedLinkContent>();
    for (const val of cacheMap.values()) {
      dedup.set(val.source.canonicalUrl, val);
    }
    for (const val of Array.from(dedup.values()).slice(-3)) {
      activeEntries.push({
        ...val,
        source: { ...val.source, cached: true },
      });
    }
  }

  if (activeEntries.length === 0) {
    return {
      sources: [],
      extraSystemContext: '',
      extraUserParts: [],
      enableUrlContext: false,
    };
  }

  const contextBlocks: string[] = ['=== UNIVERSAL LINK & CONTENT CONTEXT ==='];
  const extraUserParts: ExtraGeminiPart[] = [];
  let enableUrlContext = false;

  for (const entry of activeEntries) {
    if (entry.enableUrlContext) {
      enableUrlContext = true;
    }
    for (const part of entry.extraParts) {
      extraUserParts.push(part);
    }
    const relevantText =
      entry.textChunks.length > 0
        ? selectRelevantDocumentChunks(entry.textChunks, params.userMessage, 18_000)
        : entry.extractedContextText.slice(0, 18_000);

    contextBlocks.push(
      `--- SOURCE [${entry.source.type.toUpperCase()}] | ${entry.source.title} | URL: ${
        entry.source.canonicalUrl
      } | Status: ${entry.source.status} | Analysis Basis: ${entry.source.basis} ---\n${relevantText}`
    );
  }
  contextBlocks.push('=== END UNIVERSAL LINK CONTEXT ===');

  return {
    sources: newUrls.length > 0 ? activeEntries.map((e) => e.source) : [],
    extraSystemContext: contextBlocks.join('\n\n'),
    extraUserParts,
    enableUrlContext,
  };
}
