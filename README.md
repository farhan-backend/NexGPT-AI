# NexGPT AI — Master Upgrade 1 (v4.1)

**Intelligence, Beyond Limits.**  
Developed by **Mohammed Farhan** (`mohammed.farhan0648@gmail.com`)

NexGPT AI is a full-stack, multimodal conversational AI platform featuring persistent authentication, private cloud conversation history, context-optimized multi-turn Gemini streaming with automatic retry and fallback, direct binary attachment uploads with real 5-stage progress tracking, multi-page PDF `/FlateDecode` & `ToUnicode` CMap extraction + native visual PDF OCR, speech-to-text voice input, WebRTC/native camera capture, photo & video analysis, and multi-format document analysis (`PDF`, `DOCX`, `PPTX`, `XLSX`, `CSV`, `JSON`, `RTF`, `MD`, `TXT`).

---

## What's New in Master Upgrade 1 (Backend Reliability, Gemini API & Attachment Pipeline)

### 1. Eliminated Repeated AI Request Failures After 3–4 Prompts
- **Conversation Context Optimization (`server/ai/contextManager.ts`)**: Automatically estimates token usage, deduplicates orphaned consecutive `user` messages caused by earlier failed turns, condenses bulky `nexgpt-ui` JSON blocks in older turns into compact summaries, and summarizes older conversation history when turns exceed 12 messages or 24,000 tokens—keeping 10–30+ turn conversations fast and well within model limits.
- **Optimized Thinking Budget & Multi-Turn Attachment Reuse (`server/ai/geminiProvider.ts`)**: Configures `ThinkingLevel.LOW` on `gemini-3-flash-preview` for low-latency streaming and avoids re-sending raw 12 MB PDF `inlineData` on every historical turn when extracted text chunks are available.
- **Intelligent Error Classification & Automatic Exponential Backoff + Fallback (`server/ai/geminiProvider.ts`, `src/services/aiService.ts`)**: Classifies HTTP `400`, `401`, `403`, `404`, `408`, `413`, `429` (rate limit vs. quota), `500`, `502`, `503`, `504`, network disconnects, and empty responses into clear, actionable messages. Automatically retries transient errors with exponential backoff + random jitter and falls back to `gemini-3.1-flash-lite-preview` when the primary model is congested.
- **Endpoint-Scoped Rate Limiters (`server.ts`)**: Separates rate-limit buckets across `chat`, `upload`, and `aux` (`/api/title`, `/api/transcribe`) endpoints so uploading files and generating titles never starve chat message requests.
- **Privacy-Safe Structured Request Logging & Admin Diagnostics (`server/diagnostics/logger.ts`, `src/components/AdminPanel.tsx`)**: Tracks `requestId`, `endpoint`, `userId`, `conversationId`, `messageCount`, `estimatedContextTokens`, `attachmentCount`, `attachmentTypes`, `modelUsed`, `responseDurationMs`, `statusCode`, `retryAttempts`, and `errorCategory` without logging private message content.

### 2. Fixed PDF & Attachment Upload Failures (Eliminated the 90% Freeze Problem)
- **Direct Binary Transfer (`POST /api/attachments/upload`, `src/services/aiService.ts`)**: Replaced base64-in-JSON uploads (`33%` size inflation) with raw binary transfer (`Content-Type: application/octet-stream` via `express.raw({ limit: '30mb' })`) and metadata headers (`X-File-Name`, `X-File-Type`, `X-Conversation-Id`), while retaining JSON fallback for video frames.
- **Real 5-Stage Upload & Extraction Progress (`src/components/ChatInput.tsx`)**:
  1. `Uploading file...` (`0% -> 65%` real XHR network transfer)
  2. `Upload complete` (`68%`)
  3. `Extracting document content...` (`70% -> 90%` server processing)
  4. `Preparing AI request...` (`96%`)
  5. `Ready for analysis` (`100%`)
- **Multi-Page PDF `/FlateDecode` Zlib Decompression & `ToUnicode` CMap Extraction (`server/multimodal/processor.ts`)**:
  - Verifies `%PDF-` magic header anywhere within the first 1024 bytes (ISO 32000 standard).
  - Decompresses `/FlateDecode` PDF content streams via Node's built-in `zlib`, parses `ToUnicode` CMap tables (`beginbfchar`/`beginbfrange`), and decodes `BT...ET` text blocks (`Tj`, `TJ` arrays, hex strings, octal escapes) in page order (`[Page 1]`, `[Page 2]`, ...).
  - Automatically detects scanned or visual-heavy PDFs (`isScannedOrVisualPdf`) and passes native PDF `inlineData` (`application/pdf`) to Gemini for OCR, table, and diagram analysis.
- **Per-Attachment Retry & Instant Cancellation (`src/App.tsx`, `src/components/ChatInput.tsx`)**: Failed attachment cards display an inline **Retry** button without clearing the user's prompt or other ready attachments, and clicking **Remove (`X`)** aborts any in-flight upload immediately.

---

## Key Files Modified & Created

- `server/ai/contextManager.ts` — Conversation token estimator, consecutive user-message deduplicator, `nexgpt-ui` JSON condenser, and older-history summarizer.
- `server/diagnostics/logger.ts` — Privacy-safe structured request logger and administrator diagnostics aggregator.
- `server/multimodal/processor.ts` — Direct binary `Buffer` ingestion, ISO 32000 PDF header validation, `/FlateDecode` zlib stream decompression, `ToUnicode` CMap decoding, scanned PDF detection, `DOCX`/`PPTX`/`XLSX`/`CSV` extraction, and query-aware chunk retrieval.
- `server/ai/geminiProvider.ts`, `server/ai/types.ts` — `ThinkingLevel.LOW`, exponential backoff + jitter retry, automatic fallback to `gemini-3.1-flash-lite-preview`, comprehensive HTTP status error classification, and multi-turn attachment optimization.
- `server.ts` — Binary `application/octet-stream` upload middleware, endpoint-scoped rate limiters, SSE heartbeat metadata, and structured diagnostics logging.
- `src/services/aiService.ts`, `src/services/firestoreService.ts`, `src/App.tsx`, `src/components/ChatInput.tsx`, `src/components/AdminPanel.tsx` — Binary XHR upload with 5-stage progress, upload `AbortSignal` cancellation, per-attachment retry, Firestore attachment subscription across turns, and admin reliability console.

---

## Running & Deploying

```bash
# Install dependencies
npm install

# Run full-stack development server on port 3000
npm run dev

# Type-check and build production bundle
npm run lint
npm run build
```

