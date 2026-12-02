import crypto from 'crypto';
import type { DecodedIdToken } from 'firebase-admin/auth';
import fs from 'fs';
import path from 'path';

/**
 * Single Exclusive Administrator Identity for NexGPT AI.
 * Owner & Developer: Mohammed Farhan.
 *
 * Security invariants:
 * - Exactly ONE administrator exists in the entire system.
 * - Administrator access requires a cryptographically verified Firebase ID token with:
 *     1) email_verified === true
 *     2) exact normalized email === EXCLUSIVE_ADMIN_EMAIL
 *     3) firebase.sign_in_provider === 'google.com'
 * - Ordinary users (role: 'USER') can never self-promote or override this check.
 */
export const EXCLUSIVE_ADMIN_EMAIL = 'mohammed.farhan0648@gmail.com';

export type ServerUserRole = 'ADMIN' | 'USER';

export interface AdminAuthorizationDecision {
  isAdmin: boolean;
  role: ServerUserRole;
  reason:
    | 'verified_exclusive_google_admin'
    | 'unauthenticated'
    | 'missing_email'
    | 'email_not_verified'
    | 'non_google_provider'
    | 'not_authorized_admin_email';
  signInProvider: string;
}

export type AdminAuditAction =
  | 'ADMIN_SESSION_VERIFIED'
  | 'ADMIN_METRICS_VIEWED'
  | 'ADMIN_CONFIG_UPDATED'
  | 'ADMIN_CONFIG_RESET'
  | 'ADMIN_AI_GENERATION_TOGGLED'
  | 'ADMIN_QUOTA_PROBED'
  | 'ADMIN_IMAGE_MODELS_PROBED'
  | 'ADMIN_ALERT_ACKNOWLEDGED'
  | 'ADMIN_ALERTS_CLEARED'
  | 'ADMIN_REPORTS_EXPORTED'
  | 'UNAUTHORIZED_ADMIN_ATTEMPT';

export interface AdminAuditEvent {
  id: string;
  timestamp: number;
  action: AdminAuditAction;
  outcome: 'allowed' | 'denied';
  endpoint: string;
  method: string;
  safeActorId: string;
  maskedEmail: string;
  signInProvider: string;
  reason?: string;
  details?: string;
}

const AUDIT_DATA_DIR = path.resolve(process.cwd(), '.nexgpt-data');
const AUDIT_LOG_FILE = path.join(AUDIT_DATA_DIR, 'admin-audit.json');
const MAX_AUDIT_ENTRIES = 250;

let auditLogs: AdminAuditEvent[] = [];
let auditLoaded = false;

function ensureAuditLoaded(): void {
  if (auditLoaded) return;
  auditLoaded = true;
  try {
    if (!fs.existsSync(AUDIT_LOG_FILE)) return;
    const raw = JSON.parse(fs.readFileSync(AUDIT_LOG_FILE, 'utf-8')) as unknown;
    if (Array.isArray(raw)) {
      auditLogs = raw.slice(0, MAX_AUDIT_ENTRIES) as AdminAuditEvent[];
    }
  } catch {
    auditLogs = [];
  }
}

function persistAuditLogs(): void {
  try {
    if (!fs.existsSync(AUDIT_DATA_DIR)) {
      fs.mkdirSync(AUDIT_DATA_DIR, { recursive: true });
    }
    fs.writeFileSync(AUDIT_LOG_FILE, JSON.stringify(auditLogs, null, 2), 'utf-8');
  } catch {
    // Non-fatal in ephemeral/read-only container environments
  }
}

export function maskEmailForLog(email?: string): string {
  if (!email || typeof email !== 'string') return 'none';
  const trimmed = email.trim().toLowerCase();
  const atIndex = trimmed.indexOf('@');
  if (atIndex <= 1) return '***';
  const local = trimmed.slice(0, atIndex);
  const domain = trimmed.slice(atIndex + 1);
  return `${local.slice(0, 2)}***@${domain}`;
}

export function extractSignInProvider(decoded?: DecodedIdToken): string {
  if (!decoded) return 'unknown';
  const firebaseClaim = decoded.firebase as
    | { sign_in_provider?: unknown; identities?: Record<string, unknown> }
    | undefined;
  return typeof firebaseClaim?.sign_in_provider === 'string'
    ? firebaseClaim.sign_in_provider
    : 'unknown';
}

/**
 * Cryptographically verifies whether a decoded Firebase Auth ID token belongs
 * strictly to the single exclusive verified Google administrator.
 */
export function evaluateExclusiveAdmin(
  decoded?: DecodedIdToken
): AdminAuthorizationDecision {
  if (!decoded || typeof decoded.uid !== 'string' || !decoded.uid.trim()) {
    return {
      isAdmin: false,
      role: 'USER',
      reason: 'unauthenticated',
      signInProvider: 'none',
    };
  }

  const signInProvider = extractSignInProvider(decoded);
  const email =
    typeof decoded.email === 'string' ? decoded.email.trim().toLowerCase() : '';

  if (!email) {
    return {
      isAdmin: false,
      role: 'USER',
      reason: 'missing_email',
      signInProvider,
    };
  }

  if (decoded.email_verified !== true) {
    return {
      isAdmin: false,
      role: 'USER',
      reason: 'email_not_verified',
      signInProvider,
    };
  }

  // Require authentic Google OAuth sign-in so an email/password or phone account
  // can never spoof or change its email to obtain administrator privileges.
  if (signInProvider !== 'google.com') {
    return {
      isAdmin: false,
      role: 'USER',
      reason: 'non_google_provider',
      signInProvider,
    };
  }

  const firebaseClaim = decoded.firebase as
    | { identities?: Record<string, unknown> }
    | undefined;
  if (firebaseClaim?.identities && 'google.com' in firebaseClaim.identities) {
    const googleIds = firebaseClaim.identities['google.com'];
    if (!Array.isArray(googleIds) || googleIds.length === 0) {
      return {
        isAdmin: false,
        role: 'USER',
        reason: 'non_google_provider',
        signInProvider,
      };
    }
  }

  if (email !== EXCLUSIVE_ADMIN_EMAIL) {
    return {
      isAdmin: false,
      role: 'USER',
      reason: 'not_authorized_admin_email',
      signInProvider,
    };
  }

  return {
    isAdmin: true,
    role: 'ADMIN',
    reason: 'verified_exclusive_google_admin',
    signInProvider,
  };
}

export function isExclusiveAdminToken(decoded?: DecodedIdToken): boolean {
  return evaluateExclusiveAdmin(decoded).isAdmin;
}

export function recordAdminAuditEvent(params: {
  action: AdminAuditAction;
  outcome: 'allowed' | 'denied';
  endpoint: string;
  method: string;
  uid?: string;
  email?: string;
  signInProvider?: string;
  reason?: string;
  details?: string;
}): AdminAuditEvent {
  ensureAuditLoaded();
  const safeActorId = params.uid
    ? `usr_${crypto.createHash('sha256').update(params.uid).digest('hex').slice(0, 10)}`
    : 'anonymous';

  const entry: AdminAuditEvent = {
    id: `aud_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`,
    timestamp: Date.now(),
    action: params.action,
    outcome: params.outcome,
    endpoint: params.endpoint.slice(0, 120),
    method: params.method.toUpperCase().slice(0, 10),
    safeActorId,
    maskedEmail: maskEmailForLog(params.email),
    signInProvider: (params.signInProvider || 'unknown').slice(0, 32),
    reason: params.reason ? params.reason.slice(0, 80) : undefined,
    details: params.details ? params.details.slice(0, 240) : undefined,
  };

  auditLogs.unshift(entry);
  if (auditLogs.length > MAX_AUDIT_ENTRIES) {
    auditLogs.length = MAX_AUDIT_ENTRIES;
  }
  persistAuditLogs();
  return entry;
}

export function getAdminAuditLogs(limit = 50): AdminAuditEvent[] {
  ensureAuditLoaded();
  const bounded = Math.min(MAX_AUDIT_ENTRIES, Math.max(1, Math.floor(limit)));
  return auditLogs.slice(0, bounded).map((entry) => ({ ...entry }));
}
