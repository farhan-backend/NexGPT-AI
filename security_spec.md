# NexGPT AI Version 2 — Firestore Security Specification (Phase 0 TDD)

## 1. Data Invariants & Relationship Mapping

1. **Global Default-Deny Safety Net**: Any path not explicitly matched is unconditionally denied (`allow read, write: if false`).
2. **Verified Identity Gate**:
   - Standard write operations require an authenticated and verified user (`request.auth != null` and either `request.auth.token.email_verified == true` or a verified phone sign-in `request.auth.token.firebase.sign_in_provider == 'phone'`).
   - Administrator checks (`isAdmin()`) strictly verify `request.auth.token.email_verified == true && request.auth.token.email == 'mohammed.farhan0648@gmail.com'` or membership in `/admins/$(request.auth.uid)`.
3. **PII Isolation (`/users/{userId}`)**:
   - Contains personal fields (`email`, `phoneNumber`, `displayName`, `photoURL`).
   - Blanket reads (`allow read: if isSignedIn()`) are strictly prohibited.
   - `get` is restricted to `isOwner(userId) || isAdmin()`; `list` is restricted strictly to `isAdmin()` for aggregate user count/activity metrics.
   - `uid` and `createdAt` are immutable after creation; `createdAt` and `updatedAt` must equal `request.time`.
4. **Conversation Ownership (`/conversations/{conversationId}`)**:
   - `userId` must match `request.auth.uid` on creation and is immutable on update.
   - The parent `/users/$(request.auth.uid)` profile must exist (`exists(...)`) before creating a conversation.
   - `allow list` enforces `resource.data.userId == request.auth.uid || isAdmin()` (never delegates filtering to the client).
5. **Relational Master Gate (`/conversations/{conversationId}/messages/{messageId}`)**:
   - Every operation on a message subcollection document fetches the parent `/conversations/$(conversationId)` document via `get()` to verify that the parent exists and `get(...).data.userId == request.auth.uid`.
   - `conversationId` in the message payload must equal the `{conversationId}` path parameter, and `userId` must equal `request.auth.uid`.
   - All strings have explicit `.size()` boundaries (`content.size() >= 1 && content.size() <= 32000`) and all document IDs pass `isValidId()` (`^[a-zA-Z0-9_\-]+$`, max 128 chars).

---

## 2. The "Dirty Dozen" Adversarial Payloads

1. **Payload 1 — Shadow Field Injection on User Profile (`users/{uid}`)**:
   - `{ uid: "user_1", displayName: "Alice", ..., isAdmin: true }` -> Rejected by `data.keys().hasOnly(...)`.
2. **Payload 2 — Cross-User PII Read (`users/user_2` read by `user_1`)**:
   - `get(/users/user_2)` as `user_1` -> Rejected by `isOwner(userId) || isAdmin()`.
3. **Payload 3 — Unverified Admin Email Spoof**:
   - `email: "mohammed.farhan0648@gmail.com"`, `email_verified: false` -> Rejected because `isAdmin()` requires `request.auth.token.email_verified == true`.
4. **Payload 4 — Identity Spoofing on Conversation Create**:
   - `{ userId: "victim_uid", title: "Spoofed", ... }` created by `attacker_uid` -> Rejected by `data.userId == request.auth.uid`.
5. **Payload 5 — Orphaned Conversation Create Without User Profile**:
   - Creating `/conversations/conv_1` when `/users/$(request.auth.uid)` does not exist -> Rejected by `exists(/databases/$(database)/documents/users/$(request.auth.uid))`.
6. **Payload 6 — Blanket Conversation Scraping (`list /conversations`)**:
   - Querying `/conversations` without `where('userId', '==', request.auth.uid)` -> Rejected by `resource.data.userId == request.auth.uid`.
7. **Payload 7 — Immutable Field Tampering (`createdAt` / `userId` mutation on Conversation update)**:
   - Updating `userId` or `createdAt` on `/conversations/conv_1` -> Rejected by `incoming().userId == existing().userId && incoming().createdAt == existing().createdAt` and `affectedKeys().hasOnly(...)`.
8. **Payload 8 — Value Poisoning on Conversation Rename**:
   - Updating `title` to a 50,000-character string or a boolean -> Rejected because `isValidConversation(incoming())` wraps the `allow update` block and enforces `title is string && title.size() <= 120`.
9. **Payload 9 — Cross-User Subcollection Message Injection**:
   - `attacker_uid` creating `/conversations/victim_conv/messages/msg_1` -> Rejected by Master Gate `get(/databases/$(database)/documents/conversations/$(conversationId)).data.userId == request.auth.uid`.
10. **Payload 10 — Forged Client Timestamp (`createdAt` in the past)**:
    - Creating a message with `createdAt: Timestamp(2020-01-01)` -> Rejected by `incoming().createdAt == request.time`.
11. **Payload 11 — Path ID Poisoning**:
    - Creating a conversation with a 500-character ID or special characters -> Rejected by `isValidId(conversationId)`.
12. **Payload 12 — Unauthorized Self-Promotion to `/admins/{uid}`**:
    - Standard user writing `/admins/user_1` -> Rejected by `allow write: if isAdmin() && ...`.

---

## 3. Phase 5 Red Team Audit Conflict Report

- **Collection `/users/{userId}`**:
  - Identity Spoofing: Blocked (`data.uid == request.auth.uid && userId == request.auth.uid`).
  - Shadow Update: Blocked (`hasOnly` in `isValidUserProfile` and `affectedKeys().hasOnly(...)` in action branches).
  - PII Blanket Test: Passed (`get` requires `isOwner(userId) || isAdmin()`, `list` requires `isAdmin()`).
  - Value Poisoning: Blocked (`isValidUserProfile(incoming())` wraps `allow update`).
- **Collection `/conversations/{conversationId}`**:
  - Identity Spoofing: Blocked (`data.userId == request.auth.uid`).
  - Query Trust Test: Passed (`allow list` checks `resource.data.userId == request.auth.uid || isAdmin()`).
  - Resource Poisoning: Blocked (`isValidId(conversationId)` and `title.size() <= 120`).
  - Value Poisoning: Blocked (`isValidConversation(incoming())` wraps `allow update`).
- **Collection `/conversations/{conversationId}/messages/{messageId}`**:
  - Master Gate Sync: Enforced (`get()` on parent conversation for `get`, `create`, `update`, `delete`; `resource.data.userId == request.auth.uid` on `list`).
  - Value Poisoning: Blocked (`isValidChatMessage(incoming(), conversationId)` wraps `allow update`).
- **Collection `/conversations/{conversationId}/attachments/{attachmentId}`**:
  - Master Gate Sync: Enforced (`get()` on parent conversation for `get`, `create`, `update`, `delete`; `resource.data.userId == request.auth.uid` on `list`).
  - Value Poisoning & Size Boundaries: Enforced via `isValidAttachmentMetadata(incoming(), conversationId)` (`fileSize <= 26214400`, strict string `.size()` bounds, no raw binary data stored in Firestore).
- **Collection `/admins/{adminId}`**:
  - Privilege Escalation & Multi-Admin Prevention: All client writes (`create`, `update`, `delete`) are unconditionally denied (`if false`); reads are restricted exclusively to `isAdmin()`.
- **Exclusive Single-Admin Gate (`isAdmin()`)**:
  - Strictly enforces `isSignedIn() && request.auth.token.email_verified == true && request.auth.token.email is string && request.auth.token.email.lower() == 'mohammed.farhan0648@gmail.com' && request.auth.token.firebase.sign_in_provider == 'google.com'`.
  - Another verified Google account, an unverified account, or an ordinary email/password account can NEVER satisfy `isAdmin()`.
  - `isValidUserProfile` also ensures users cannot spoof someone else's email in `/users/{uid}` (`data.email == '' || data.email.lower() == request.auth.token.email.lower()`).
- **Collection `/adminSettings/{settingId}`**:
  - Unauthorized Access: Blocked (`get`, `list`, `create`, `update`, `delete` strictly require `isAdmin()`).
  - Shadow Fields & Value Poisoning: Blocked via `isValidAdminQuotaPolicy(incoming())` enforcing `hasAll`/`hasOnly`, locked `model == 'gemini-3.5-flash-lite'`, strict integer bounds, `updatedByUid == request.auth.uid`, and `updatedAt == request.time`.
- **Long-Form Message Content (`/conversations/{conversationId}/messages/{messageId}`)**:
  - `content` upper bound raised to `100000` characters while staying well under Firestore's 1MB document limit.
- **Collection `/users/{userId}/generatedImages/{imageId}`**:
  - Strictly Owner-Only Isolation: `get`, `list`, `create`, `delete` require `isOwner(userId)` and matching `userId == request.auth.uid`; client updates are disabled (`if false`) so metadata records remain immutable.
  - Model Lock & No Raw Blobs: Enforces `model == 'gemini-3.1-flash-lite-image'` and `storageRef` pointer (`<= 240` chars), never storing base64 image data inside Firestore documents.
- **Collection `/users/{userId}/imageQuotas/{quotaDate}`**:
  - Anti-Tamper Monotonic Quota Enforcement: `quotaDate` must match `^\d{4}-\d{2}-\d{2}$`; `update` enforces `incoming().imagesGenerated >= existing().imagesGenerated` so an ordinary user cannot decrement or reset their daily IST image counter via client SDK.
  - Client `delete` is strictly restricted to `isAdmin()` so users cannot delete today's quota record to bypass limits.

