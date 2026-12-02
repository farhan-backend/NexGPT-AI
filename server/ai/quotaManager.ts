import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { toSafeUserId } from '../diagnostics/logger.ts';
import {
  NEXGPT_AI_MODEL,
  getVerifiedModelCapabilities,
} from './modelConfig.ts';
import type { VerifiedModelCapabilities } from './modelConfig.ts';
import { AIProviderError } from './types.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DATA_DIR = path.resolve(__dirname, '../../.nexgpt-data');
const STATE_FILE_PATH = path.join(DATA_DIR, 'quota-state.json');

export type FairUsePolicyMode = 'generous' | 'balanced' | 'strict';
export type AdminAlertSeverity = 'info' | 'warning' | 'critical';
export type AdminAlertCategory =
  | 'ceiling_warning'
  | 'ceiling_reached'
  | 'quota_saturation'
  | 'upstream_quota_exhausted'
  | 'abuse_detected';

export interface AdminQuotaConfig {
  aiGenerationEnabled: boolean;
  model: typeof NEXGPT_AI_MODEL;
  // Per-user generous controls
  maxRequestsPerUserTotal: number;
  requestsPerMinutePerUser: number;
  requestsPerDayPerUser: number;
  requestsPerMinutePerIp: number;
  maxInputTokens: number;
  maxOutputTokens: number;
  maxConcurrentRequestsPerUser: number;
  // Project-wide verified quota & protection ceilings
  projectRpmLimit: number;
  projectRpdLimit: number;
  projectTpmLimit: number;
  projectTpdLimit: number;
  maxConcurrentRequestsProject: number;
  projectDailyTokenCeiling: number;
  projectMonthlyTokenCeiling: number;
  // Fair-use, alerts & abuse detection
  fairUsePolicy: FairUsePolicyMode;
  alertsEnabled: boolean;
  alertThresholdPct: number;
  abuseDetectionEnabled: boolean;
  configSchemaVersion?: number;
}

export interface AdminAlert {
  id: string;
  category: AdminAlertCategory;
  severity: AdminAlertSeverity;
  title: string;
  message: string;
  timestamp: number;
  acknowledged: boolean;
  safeUserId?: string;
}

export interface DailyUsageReportEntry {
  date: string; // YYYY-MM-DD (UTC)
  requests: number;
  chatRequests: number;
  transcribeRequests: number;
  titleRequests: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  uniqueUsers: number;
  queuedRequests: number;
  rateLimitedRequests: number;
  duplicateBlockedRequests: number;
  abuseBlockedRequests: number;
  errors: number;
}

export interface MonthlyUsageReportEntry {
  month: string; // YYYY-MM (UTC)
  requests: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  peakDailyRequests: number;
  errors: number;
}

export interface QuotaLiveSnapshot {
  model: typeof NEXGPT_AI_MODEL;
  modelCapabilities: VerifiedModelCapabilities;
  quotaSource: 'gemini_api_verified' | 'env_configured' | 'default_calibrated';
  // Real-time minute & day project consumption
  projectRpmUsed: number;
  projectRpmLimit: number;
  projectRpmRemaining: number;
  projectRpmPct: number;
  projectRpdUsed: number;
  projectRpdLimit: number;
  projectRpdRemaining: number;
  projectRpdPct: number;
  projectTpmUsed: number;
  projectTpmLimit: number;
  projectTpmRemaining: number;
  projectTpmPct: number;
  projectTpdUsed: number;
  projectTpdLimit: number;
  projectTpdRemaining: number;
  projectTpdPct: number;
  // Project spending / usage ceilings
  dailyCeilingTokensUsed: number;
  dailyCeilingTokensLimit: number;
  dailyCeilingPct: number;
  monthlyCeilingTokensUsed: number;
  monthlyCeilingTokensLimit: number;
  monthlyCeilingPct: number;
  // Dynamic multi-user allocation & queue state
  activeUsersLast5Min: number;
  dynamicPerUserRpmAllocation: number;
  inFlightRequests: number;
  maxConcurrentRequestsProject: number;
  queuedRequests: number;
  totalQueuedRequestsServed: number;
  totalDuplicateRequestsBlocked: number;
  totalAbuseEventsDetected: number;
  upstreamCooldownUntil: number | null;
  // Alerts & reports
  alerts: AdminAlert[];
  unacknowledgedAlertCount: number;
  dailyReports: DailyUsageReportEntry[];
  monthlyReports: MonthlyUsageReportEntry[];
}

interface PersistedQuotaState {
  config: AdminQuotaConfig;
  dailyBuckets: Record<string, DailyUsageReportEntry & { uniqueUserIds: string[] }>;
  monthlyBuckets: Record<string, MonthlyUsageReportEntry>;
  userTotalRequests: Record<string, number>;
  userDailyRequests: Record<string, { date: string; count: number }>;
  alerts: AdminAlert[];
  counters: {
    totalQueuedRequestsServed: number;
    totalDuplicateRequestsBlocked: number;
    totalAbuseEventsDetected: number;
  };
}

function parseEnvPositiveInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw.trim(), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export const DEFAULT_GENEROUS_QUOTA_CONFIG: AdminQuotaConfig = {
  aiGenerationEnabled: true,
  model: NEXGPT_AI_MODEL,
  // Generous per-user defaults so normal users chat smoothly without artificial barriers
  maxRequestsPerUserTotal: 50_000,
  requestsPerMinutePerUser: 45,
  requestsPerDayPerUser: 1_500,
  requestsPerMinutePerIp: 90,
  maxInputTokens: 128_000,
  maxOutputTokens: 8_192,
  maxConcurrentRequestsPerUser: 4,
  // Project-wide Gemini 3.5 Flash-Lite verified/configured capacity defaults
  projectRpmLimit: parseEnvPositiveInt('GEMINI_PROJECT_RPM', 1_000),
  projectRpdLimit: parseEnvPositiveInt('GEMINI_PROJECT_RPD', 50_000),
  projectTpmLimit: parseEnvPositiveInt('GEMINI_PROJECT_TPM', 4_000_000),
  projectTpdLimit: parseEnvPositiveInt('GEMINI_PROJECT_TPD', 100_000_000),
  maxConcurrentRequestsProject: 25,
  projectDailyTokenCeiling: parseEnvPositiveInt('GEMINI_DAILY_TOKEN_CEILING', 50_000_000),
  projectMonthlyTokenCeiling: parseEnvPositiveInt('GEMINI_MONTHLY_TOKEN_CEILING', 1_000_000_000),
  fairUsePolicy: 'generous',
  alertsEnabled: true,
  alertThresholdPct: 80,
  abuseDetectionEnabled: true,
  configSchemaVersion: 2,
};

interface MinuteTokenEvent {
  timestamp: number;
  tokens: number;
  safeUserId: string;
}

interface UserBehaviorTracker {
  requestTimestamps: number[]; // last 60s
  recentFingerprints: Array<{ hash: string; timestamp: number }>; // last 60s
  cooldownUntil: number;
}

interface QueuedLeaseRequest {
  id: string;
  userId: string;
  safeUserId: string;
  estimatedTokens: number;
  priority: number; // lower = higher priority (normal users ahead of bursty users)
  enqueuedAt: number;
  maxWaitMs: number;
  signal?: AbortSignal;
  resolve: (lease: QuotaLease) => void;
  reject: (err: AIProviderError) => void;
  timer: ReturnType<typeof setTimeout>;
  onAbort?: () => void;
}

export interface QuotaLease {
  leaseId: string;
  userId: string;
  safeUserId: string;
  endpoint: 'chat' | 'transcribe' | 'title';
  queuedWaitMs: number;
  fingerprintHash?: string;
  released: boolean;
  complete: (usage: {
    inputTokens: number;
    outputTokens: number;
    succeeded: boolean;
  }) => void;
}

const FAIR_USE_POLICY_PROFILES: Record<
  FairUsePolicyMode,
  {
    singleUserShareCap: number;
    multiUserShareCap: number;
    queueWaitMs: number;
    saturationThresholdPct: number;
  }
> = {
  generous: {
    singleUserShareCap: 0.85,
    multiUserShareCap: 0.4,
    queueWaitMs: 15_000,
    saturationThresholdPct: 0.72,
  },
  balanced: {
    singleUserShareCap: 0.65,
    multiUserShareCap: 0.28,
    queueWaitMs: 12_000,
    saturationThresholdPct: 0.6,
  },
  strict: {
    singleUserShareCap: 0.45,
    multiUserShareCap: 0.18,
    queueWaitMs: 8_000,
    saturationThresholdPct: 0.5,
  },
};

const MAX_QUEUE_LENGTH = 80;
const MAX_ALERTS_STORED = 50;
const ALERT_DEDUP_COOLDOWN_MS = 10 * 60 * 1000; // 10 min per alert key

function getUtcDateKey(ts = Date.now()): string {
  return new Date(ts).toISOString().slice(0, 10);
}

function getUtcMonthKey(ts = Date.now()): string {
  return new Date(ts).toISOString().slice(0, 7);
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.round(value)));
}

export function sanitizeAdminQuotaConfigPatch(
  current: AdminQuotaConfig,
  patch: Partial<AdminQuotaConfig> | undefined
): AdminQuotaConfig {
  if (!patch || typeof patch !== 'object') return { ...current };

  const capabilities = getVerifiedModelCapabilities();
  const maxAllowedInput = Math.max(128_000, capabilities.inputTokenLimit || 1_048_576);
  const maxAllowedOutput = Math.max(8_192, capabilities.outputTokenLimit || 65_536);

  const nextFairUse: FairUsePolicyMode =
    patch.fairUsePolicy === 'generous' ||
    patch.fairUsePolicy === 'balanced' ||
    patch.fairUsePolicy === 'strict'
      ? patch.fairUsePolicy
      : current.fairUsePolicy;

  return {
    aiGenerationEnabled:
      typeof patch.aiGenerationEnabled === 'boolean'
        ? patch.aiGenerationEnabled
        : current.aiGenerationEnabled,
    // Model is always locked centrally to gemini-3.5-flash-lite
    model: NEXGPT_AI_MODEL,
    maxRequestsPerUserTotal: clampInt(
      patch.maxRequestsPerUserTotal,
      100,
      10_000_000,
      current.maxRequestsPerUserTotal
    ),
    requestsPerMinutePerUser: clampInt(
      patch.requestsPerMinutePerUser,
      5,
      500,
      current.requestsPerMinutePerUser
    ),
    requestsPerDayPerUser: clampInt(
      patch.requestsPerDayPerUser,
      50,
      100_000,
      current.requestsPerDayPerUser
    ),
    requestsPerMinutePerIp: clampInt(
      patch.requestsPerMinutePerIp,
      10,
      1_000,
      current.requestsPerMinutePerIp
    ),
    maxInputTokens: clampInt(
      patch.maxInputTokens,
      8_000,
      maxAllowedInput,
      current.maxInputTokens
    ),
    maxOutputTokens: clampInt(
      patch.maxOutputTokens,
      1_024,
      maxAllowedOutput,
      current.maxOutputTokens
    ),
    maxConcurrentRequestsPerUser: clampInt(
      patch.maxConcurrentRequestsPerUser,
      1,
      20,
      current.maxConcurrentRequestsPerUser
    ),
    projectRpmLimit: clampInt(patch.projectRpmLimit, 10, 100_000, current.projectRpmLimit),
    projectRpdLimit: clampInt(patch.projectRpdLimit, 200, 10_000_000, current.projectRpdLimit),
    projectTpmLimit: clampInt(
      patch.projectTpmLimit,
      100_000,
      500_000_000,
      current.projectTpmLimit
    ),
    projectTpdLimit: clampInt(
      patch.projectTpdLimit,
      1_000_000,
      50_000_000_000,
      current.projectTpdLimit
    ),
    maxConcurrentRequestsProject: clampInt(
      patch.maxConcurrentRequestsProject,
      2,
      250,
      current.maxConcurrentRequestsProject
    ),
    projectDailyTokenCeiling: clampInt(
      patch.projectDailyTokenCeiling,
      500_000,
      50_000_000_000,
      current.projectDailyTokenCeiling
    ),
    projectMonthlyTokenCeiling: clampInt(
      patch.projectMonthlyTokenCeiling,
      5_000_000,
      500_000_000_000,
      current.projectMonthlyTokenCeiling
    ),
    fairUsePolicy: nextFairUse,
    alertsEnabled:
      typeof patch.alertsEnabled === 'boolean' ? patch.alertsEnabled : current.alertsEnabled,
    alertThresholdPct: clampInt(patch.alertThresholdPct, 50, 99, current.alertThresholdPct),
    abuseDetectionEnabled:
      typeof patch.abuseDetectionEnabled === 'boolean'
        ? patch.abuseDetectionEnabled
        : current.abuseDetectionEnabled,
    configSchemaVersion: 2,
  };
}

class IntelligentQuotaManager {
  private config: AdminQuotaConfig = { ...DEFAULT_GENEROUS_QUOTA_CONFIG };
  private minuteRequestEvents: MinuteTokenEvent[] = [];
  private activeUsersMap = new Map<string, number>(); // safeUserId -> lastActiveTs
  private userInFlightCounts = new Map<string, number>();
  private totalInFlight = 0;
  private inFlightFingerprints = new Map<string, { startedAt: number; leaseId: string }>();
  private userBehavior = new Map<string, UserBehaviorTracker>();
  private waitQueue: QueuedLeaseRequest[] = [];
  private queuePumpTimer: ReturnType<typeof setInterval> | null = null;
  private persistTimer: ReturnType<typeof setTimeout> | null = null;
  private alertCooldowns = new Map<string, number>();
  private upstreamCooldownUntil: number | null = null;

  private dailyBuckets: Record<string, DailyUsageReportEntry & { uniqueUserIds: string[] }> = {};
  private monthlyBuckets: Record<string, MonthlyUsageReportEntry> = {};
  private userTotalRequests: Record<string, number> = {};
  private userDailyRequests: Record<string, { date: string; count: number }> = {};
  private alerts: AdminAlert[] = [];
  private totalQueuedRequestsServed = 0;
  private totalDuplicateRequestsBlocked = 0;
  private totalAbuseEventsDetected = 0;

  constructor() {
    this.loadPersistedState();
    this.startQueuePump();
  }

  private loadPersistedState(): void {
    try {
      if (!fs.existsSync(STATE_FILE_PATH)) return;
      const raw = fs.readFileSync(STATE_FILE_PATH, 'utf-8');
      const parsed = JSON.parse(raw) as Partial<PersistedQuotaState>;
      if (parsed.config) {
        const sanitized = sanitizeAdminQuotaConfigPatch(
          DEFAULT_GENEROUS_QUOTA_CONFIG,
          parsed.config
        );
        this.config = sanitized;
      }
      if (parsed.dailyBuckets && typeof parsed.dailyBuckets === 'object') {
        this.dailyBuckets = parsed.dailyBuckets;
      }
      if (parsed.monthlyBuckets && typeof parsed.monthlyBuckets === 'object') {
        this.monthlyBuckets = parsed.monthlyBuckets;
      }
      if (parsed.userTotalRequests && typeof parsed.userTotalRequests === 'object') {
        this.userTotalRequests = parsed.userTotalRequests;
      }
      if (parsed.userDailyRequests && typeof parsed.userDailyRequests === 'object') {
        this.userDailyRequests = parsed.userDailyRequests;
      }
      if (Array.isArray(parsed.alerts)) {
        this.alerts = parsed.alerts.slice(0, MAX_ALERTS_STORED);
      }
      if (parsed.counters) {
        this.totalQueuedRequestsServed = parsed.counters.totalQueuedRequestsServed || 0;
        this.totalDuplicateRequestsBlocked = parsed.counters.totalDuplicateRequestsBlocked || 0;
        this.totalAbuseEventsDetected = parsed.counters.totalAbuseEventsDetected || 0;
      }
    } catch {
      // Fall back safely to generous defaults if state file is unavailable or corrupt
    }
  }

  private schedulePersist(): void {
    if (this.persistTimer) return;
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null;
      this.persistNow();
    }, 1500);
    this.persistTimer.unref?.();
  }

  private persistNow(): void {
    try {
      if (!fs.existsSync(DATA_DIR)) {
        fs.mkdirSync(DATA_DIR, { recursive: true });
      }
      // Retain last 35 days and last 14 months
      const sortedDays = Object.keys(this.dailyBuckets).sort();
      while (sortedDays.length > 35) {
        const oldest = sortedDays.shift();
        if (oldest) delete this.dailyBuckets[oldest];
      }
      const sortedMonths = Object.keys(this.monthlyBuckets).sort();
      while (sortedMonths.length > 14) {
        const oldest = sortedMonths.shift();
        if (oldest) delete this.monthlyBuckets[oldest];
      }

      const payload: PersistedQuotaState = {
        config: this.config,
        dailyBuckets: this.dailyBuckets,
        monthlyBuckets: this.monthlyBuckets,
        userTotalRequests: this.userTotalRequests,
        userDailyRequests: this.userDailyRequests,
        alerts: this.alerts.slice(0, MAX_ALERTS_STORED),
        counters: {
          totalQueuedRequestsServed: this.totalQueuedRequestsServed,
          totalDuplicateRequestsBlocked: this.totalDuplicateRequestsBlocked,
          totalAbuseEventsDetected: this.totalAbuseEventsDetected,
        },
      };

      const tmpPath = `${STATE_FILE_PATH}.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2), 'utf-8');
      fs.renameSync(tmpPath, STATE_FILE_PATH);
    } catch {
      // Persistence errors must never disrupt live chat responses
    }
  }

  private startQueuePump(): void {
    if (this.queuePumpTimer) return;
    this.queuePumpTimer = setInterval(() => {
      this.pruneRollingWindows();
      this.drainQueue();
    }, 300);
    this.queuePumpTimer.unref?.();
  }

  private pruneRollingWindows(now = Date.now()): void {
    const oneMinuteAgo = now - 60_000;
    const fiveMinutesAgo = now - 5 * 60_000;

    if (this.minuteRequestEvents.length > 0) {
      this.minuteRequestEvents = this.minuteRequestEvents.filter(
        (ev) => ev.timestamp > oneMinuteAgo
      );
    }

    for (const [uid, lastSeen] of this.activeUsersMap.entries()) {
      if (lastSeen < fiveMinutesAgo) {
        this.activeUsersMap.delete(uid);
      }
    }

    // Expire stale in-flight fingerprints (> 2.5 minutes safety cleanup)
    for (const [hash, entry] of this.inFlightFingerprints.entries()) {
      if (now - entry.startedAt > 150_000) {
        this.inFlightFingerprints.delete(hash);
      }
    }

    if (this.upstreamCooldownUntil && now >= this.upstreamCooldownUntil) {
      this.upstreamCooldownUntil = null;
    }
  }

  private ensureTodayBucket(now = Date.now()) {
    const dateKey = getUtcDateKey(now);
    if (!this.dailyBuckets[dateKey]) {
      this.dailyBuckets[dateKey] = {
        date: dateKey,
        requests: 0,
        chatRequests: 0,
        transcribeRequests: 0,
        titleRequests: 0,
        inputTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
        uniqueUsers: 0,
        uniqueUserIds: [],
        queuedRequests: 0,
        rateLimitedRequests: 0,
        duplicateBlockedRequests: 0,
        abuseBlockedRequests: 0,
        errors: 0,
      };
    }
    return this.dailyBuckets[dateKey];
  }

  private ensureMonthBucket(now = Date.now()) {
    const monthKey = getUtcMonthKey(now);
    if (!this.monthlyBuckets[monthKey]) {
      this.monthlyBuckets[monthKey] = {
        month: monthKey,
        requests: 0,
        inputTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
        peakDailyRequests: 0,
        errors: 0,
      };
    }
    return this.monthlyBuckets[monthKey];
  }

  public getConfig(): AdminQuotaConfig {
    return { ...this.config };
  }

  public updateConfig(patch: Partial<AdminQuotaConfig>): AdminQuotaConfig {
    this.config = sanitizeAdminQuotaConfigPatch(this.config, patch);
    this.persistNow();
    return this.getConfig();
  }

  public resetToGenerousDefaults(): AdminQuotaConfig {
    this.config = { ...DEFAULT_GENEROUS_QUOTA_CONFIG };
    this.persistNow();
    return this.getConfig();
  }

  public emitAdminAlert(params: {
    dedupKey: string;
    category: AdminAlertCategory;
    severity: AdminAlertSeverity;
    title: string;
    message: string;
    safeUserId?: string;
  }): void {
    if (!this.config.alertsEnabled) return;
    const now = Date.now();
    const lastFired = this.alertCooldowns.get(params.dedupKey) || 0;
    if (now - lastFired < ALERT_DEDUP_COOLDOWN_MS) return;

    this.alertCooldowns.set(params.dedupKey, now);
    this.alerts.unshift({
      id: `alt_${now.toString(36)}_${crypto.randomBytes(3).toString('hex')}`,
      category: params.category,
      severity: params.severity,
      title: params.title,
      message: params.message,
      timestamp: now,
      acknowledged: false,
      safeUserId: params.safeUserId,
    });
    if (this.alerts.length > MAX_ALERTS_STORED) {
      this.alerts.length = MAX_ALERTS_STORED;
    }
    this.schedulePersist();
  }

  public acknowledgeAlert(alertId: string): boolean {
    const found = this.alerts.find((a) => a.id === alertId);
    if (!found) return false;
    found.acknowledged = true;
    this.schedulePersist();
    return true;
  }

  public clearAcknowledgedAlerts(): void {
    this.alerts = this.alerts.filter((a) => !a.acknowledged);
    this.schedulePersist();
  }

  public computeRequestFingerprint(params: {
    userId: string;
    conversationId: string;
    mode: string;
    lastUserMessage: string;
    attachmentIds?: string[];
  }): string {
    const raw = [
      params.userId,
      params.conversationId,
      params.mode,
      params.lastUserMessage.trim().slice(0, 600),
      (params.attachmentIds || []).join(','),
    ].join('|');
    return crypto.createHash('sha256').update(raw).digest('hex').slice(0, 24);
  }

  public recordUpstreamRateLimit(retryAfterSec?: number): void {
    const now = Date.now();
    const waitMs = Math.min(20_000, Math.max(1_500, (retryAfterSec || 4) * 1000));
    this.upstreamCooldownUntil = Math.max(this.upstreamCooldownUntil || 0, now + waitMs);

    const today = this.ensureTodayBucket(now);
    today.rateLimitedRequests += 1;
    this.schedulePersist();

    this.emitAdminAlert({
      dedupKey: `upstream_429_${getUtcDateKey(now)}_${Math.floor(now / (15 * 60_000))}`,
      category: 'quota_saturation',
      severity: 'warning',
      title: 'Gemini API Temporary Rate Limit Observed',
      message: `Upstream ${NEXGPT_AI_MODEL} returned a rate-limit signal (Retry-After: ${
        retryAfterSec ?? Math.ceil(waitMs / 1000)
      }s). Incoming traffic is being paced automatically through the fair-use queue.`,
    });
  }

  public recordUpstreamQuotaExhausted(detail: string): void {
    const now = Date.now();
    this.emitAdminAlert({
      dedupKey: `upstream_quota_exhausted_${getUtcDateKey(now)}`,
      category: 'upstream_quota_exhausted',
      severity: 'critical',
      title: 'Gemini Project Quota Exhausted',
      message: `Upstream ${NEXGPT_AI_MODEL} reported project quota exhaustion: ${detail.slice(
        0,
        180
      )}. Model switching is disabled to protect billing predictability.`,
    });
  }

  /**
   * Returns true if the project has ample headroom for optional auxiliary calls (e.g. AI title generation).
   */
  public hasHeadroomForOptionalCall(): boolean {
    this.pruneRollingWindows();
    if (!this.config.aiGenerationEnabled) return false;
    if (this.upstreamCooldownUntil && Date.now() < this.upstreamCooldownUntil) return false;
    const rpmUsed = this.minuteRequestEvents.length;
    const today = this.ensureTodayBucket();
    const rpmRatio = rpmUsed / Math.max(1, this.config.projectRpmLimit);
    const dailyTokenRatio =
      today.totalTokens / Math.max(1, this.config.projectDailyTokenCeiling);
    return rpmRatio < 0.65 && dailyTokenRatio < 0.75 && this.waitQueue.length === 0;
  }

  private getDynamicPerUserRpmLimit(now = Date.now()): number {
    this.pruneRollingWindows(now);
    const activeCount = Math.max(1, this.activeUsersMap.size);
    const profile = FAIR_USE_POLICY_PROFILES[this.config.fairUsePolicy];
    const configuredUserRpm = this.config.requestsPerMinutePerUser;
    const projectRpm = this.config.projectRpmLimit;
    const projectRpmUsed = this.minuteRequestEvents.length;
    const projectUtilization = projectRpmUsed / Math.max(1, projectRpm);

    // When project traffic is light/normal, NEVER restrict normal users below their generous limit
    if (projectUtilization < profile.saturationThresholdPct) {
      const cap =
        activeCount <= 1
          ? Math.max(configuredUserRpm, Math.floor(projectRpm * profile.singleUserShareCap))
          : Math.max(
              configuredUserRpm,
              Math.floor((projectRpm * profile.multiUserShareCap) / Math.sqrt(activeCount))
            );
      return Math.min(configuredUserRpm, Math.max(10, cap));
    }

    // Under high shared load, dynamically divide remaining project capacity fairly across active users
    // while keeping a comfortable floor for light/normal conversationalists
    const remainingProjectRpm = Math.max(1, projectRpm - projectRpmUsed);
    const fairSlice = Math.ceil(
      (remainingProjectRpm / activeCount) * (1 + profile.multiUserShareCap)
    );
    return Math.min(configuredUserRpm, Math.max(6, fairSlice));
  }

  private checkSuspiciousAbuse(
    safeUserId: string,
    fingerprintHash: string | undefined,
    now: number
  ): { blocked: boolean; retryAfterSec?: number; reason?: string } {
    if (!this.config.abuseDetectionEnabled) {
      return { blocked: false };
    }

    let tracker = this.userBehavior.get(safeUserId);
    if (!tracker) {
      tracker = { requestTimestamps: [], recentFingerprints: [], cooldownUntil: 0 };
      this.userBehavior.set(safeUserId, tracker);
    }

    if (tracker.cooldownUntil > now) {
      const retryAfterSec = Math.max(2, Math.ceil((tracker.cooldownUntil - now) / 1000));
      return {
        blocked: true,
        retryAfterSec,
        reason: 'Temporary automated-traffic cooldown active.',
      };
    }

    const oneMinAgo = now - 60_000;
    const fiveSecAgo = now - 5_000;
    tracker.requestTimestamps = tracker.requestTimestamps.filter((t) => t > oneMinAgo);
    tracker.recentFingerprints = tracker.recentFingerprints.filter((f) => f.timestamp > oneMinAgo);

    // Pattern 1: Automated rapid-fire burst (> 8 chat submissions in 5 seconds)
    const last5SecCount = tracker.requestTimestamps.filter((t) => t > fiveSecAgo).length;
    if (last5SecCount >= 8) {
      tracker.cooldownUntil = now + 20_000;
      this.totalAbuseEventsDetected += 1;
      const today = this.ensureTodayBucket(now);
      today.abuseBlockedRequests += 1;
      this.emitAdminAlert({
        dedupKey: `abuse_burst_${safeUserId}`,
        category: 'abuse_detected',
        severity: 'warning',
        title: 'Automated Burst Traffic Detected',
        message: `Account ${safeUserId} sent ${last5SecCount + 1} AI requests within 5 seconds. Applied an isolated 20s fair-use cooldown without affecting other users.`,
        safeUserId,
      });
      return {
        blocked: true,
        retryAfterSec: 20,
        reason: 'Automated rapid-fire request pattern detected.',
      };
    }

    // Pattern 2: Identical prompt hammering (> 6 identical prompts in 60 seconds)
    if (fingerprintHash) {
      const identicalCount = tracker.recentFingerprints.filter(
        (f) => f.hash === fingerprintHash
      ).length;
      if (identicalCount >= 6) {
        tracker.cooldownUntil = now + 15_000;
        this.totalAbuseEventsDetected += 1;
        const today = this.ensureTodayBucket(now);
        today.abuseBlockedRequests += 1;
        this.emitAdminAlert({
          dedupKey: `abuse_repeat_${safeUserId}`,
          category: 'abuse_detected',
          severity: 'warning',
          title: 'Repeated Identical Request Loop Detected',
          message: `Account ${safeUserId} submitted the exact same prompt ${
            identicalCount + 1
          } times in 60 seconds. Applied an isolated 15s cooldown.`,
          safeUserId,
        });
        return {
          blocked: true,
          retryAfterSec: 15,
          reason: 'Repeated identical automated requests detected.',
        };
      }
      tracker.recentFingerprints.push({ hash: fingerprintHash, timestamp: now });
    }

    tracker.requestTimestamps.push(now);
    return { blocked: false };
  }

  private canAdmitImmediately(
    userId: string,
    safeUserId: string,
    estimatedTokens: number,
    now = Date.now()
  ): { ok: boolean; reason?: 'concurrency_project' | 'concurrency_user' | 'project_rpm' | 'project_tpm' | 'user_rpm' | 'upstream_cooldown'; retryAfterSec?: number } {
    this.pruneRollingWindows(now);

    if (this.upstreamCooldownUntil && now < this.upstreamCooldownUntil) {
      return {
        ok: false,
        reason: 'upstream_cooldown',
        retryAfterSec: Math.max(1, Math.ceil((this.upstreamCooldownUntil - now) / 1000)),
      };
    }

    if (this.totalInFlight >= this.config.maxConcurrentRequestsProject) {
      return { ok: false, reason: 'concurrency_project', retryAfterSec: 3 };
    }

    const userInFlight = this.userInFlightCounts.get(userId) || 0;
    if (userInFlight >= this.config.maxConcurrentRequestsPerUser) {
      return { ok: false, reason: 'concurrency_user', retryAfterSec: 2 };
    }

    const projectRpmUsed = this.minuteRequestEvents.length;
    if (projectRpmUsed >= this.config.projectRpmLimit) {
      const oldest = this.minuteRequestEvents[0]?.timestamp || now;
      return {
        ok: false,
        reason: 'project_rpm',
        retryAfterSec: Math.max(1, Math.ceil((oldest + 60_000 - now) / 1000)),
      };
    }

    const projectTpmUsed = this.minuteRequestEvents.reduce((sum, ev) => sum + ev.tokens, 0);
    if (projectTpmUsed + estimatedTokens > this.config.projectTpmLimit && projectTpmUsed > 0) {
      const oldest = this.minuteRequestEvents[0]?.timestamp || now;
      return {
        ok: false,
        reason: 'project_tpm',
        retryAfterSec: Math.max(2, Math.ceil((oldest + 60_000 - now) / 1000)),
      };
    }

    const userMinuteCount = this.minuteRequestEvents.filter(
      (ev) => ev.safeUserId === safeUserId
    ).length;
    const dynamicUserRpm = this.getDynamicPerUserRpmLimit(now);
    if (userMinuteCount >= dynamicUserRpm) {
      const userOldest =
        this.minuteRequestEvents.find((ev) => ev.safeUserId === safeUserId)?.timestamp || now;
      return {
        ok: false,
        reason: 'user_rpm',
        retryAfterSec: Math.max(1, Math.ceil((userOldest + 60_000 - now) / 1000)),
      };
    }

    return { ok: true };
  }

  private grantLease(params: {
    userId: string;
    safeUserId: string;
    endpoint: 'chat' | 'transcribe' | 'title';
    estimatedTokens: number;
    queuedWaitMs: number;
    fingerprintHash?: string;
  }): QuotaLease {
    const now = Date.now();
    const leaseId = `ls_${now.toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
    const eventRecord: MinuteTokenEvent = {
      timestamp: now,
      tokens: Math.max(100, params.estimatedTokens),
      safeUserId: params.safeUserId,
    };
    this.minuteRequestEvents.push(eventRecord);

    this.totalInFlight += 1;
    this.userInFlightCounts.set(
      params.userId,
      (this.userInFlightCounts.get(params.userId) || 0) + 1
    );
    this.activeUsersMap.set(params.safeUserId, now);

    if (params.fingerprintHash) {
      this.inFlightFingerprints.set(params.fingerprintHash, {
        startedAt: now,
        leaseId,
      });
    }

    // Track per-user & daily/monthly counts
    const today = this.ensureTodayBucket(now);
    const month = this.ensureMonthBucket(now);
    const dateKey = today.date;

    today.requests += 1;
    if (params.endpoint === 'chat') today.chatRequests += 1;
    if (params.endpoint === 'transcribe') today.transcribeRequests += 1;
    if (params.endpoint === 'title') today.titleRequests += 1;
    if (params.queuedWaitMs > 0) {
      today.queuedRequests += 1;
      this.totalQueuedRequestsServed += 1;
    }
    if (!today.uniqueUserIds.includes(params.safeUserId)) {
      today.uniqueUserIds.push(params.safeUserId);
      today.uniqueUsers = today.uniqueUserIds.length;
    }

    month.requests += 1;
    if (today.requests > month.peakDailyRequests) {
      month.peakDailyRequests = today.requests;
    }

    const userDaily = this.userDailyRequests[params.safeUserId];
    if (!userDaily || userDaily.date !== dateKey) {
      this.userDailyRequests[params.safeUserId] = { date: dateKey, count: 1 };
    } else {
      userDaily.count += 1;
    }
    this.userTotalRequests[params.safeUserId] =
      (this.userTotalRequests[params.safeUserId] || 0) + 1;

    this.evaluateThresholdAlerts(now);
    this.schedulePersist();

    const lease: QuotaLease = {
      leaseId,
      userId: params.userId,
      safeUserId: params.safeUserId,
      endpoint: params.endpoint,
      queuedWaitMs: params.queuedWaitMs,
      fingerprintHash: params.fingerprintHash,
      released: false,
      complete: (usage) => {
        if (lease.released) return;
        lease.released = true;

        this.totalInFlight = Math.max(0, this.totalInFlight - 1);
        const curUserInFlight = this.userInFlightCounts.get(params.userId) || 0;
        if (curUserInFlight <= 1) {
          this.userInFlightCounts.delete(params.userId);
        } else {
          this.userInFlightCounts.set(params.userId, curUserInFlight - 1);
        }

        if (params.fingerprintHash) {
          const existingFp = this.inFlightFingerprints.get(params.fingerprintHash);
          if (existingFp && existingFp.leaseId === leaseId) {
            this.inFlightFingerprints.delete(params.fingerprintHash);
          }
        }

        const safeIn = Math.max(0, Math.round(usage.inputTokens));
        const safeOut = Math.max(0, Math.round(usage.outputTokens));
        const actualTotal = safeIn + safeOut;
        eventRecord.tokens = Math.max(100, actualTotal);

        const doneNow = Date.now();
        const doneToday = this.ensureTodayBucket(doneNow);
        const doneMonth = this.ensureMonthBucket(doneNow);
        doneToday.inputTokens += safeIn;
        doneToday.outputTokens += safeOut;
        doneToday.totalTokens += actualTotal;
        if (!usage.succeeded) {
          doneToday.errors += 1;
          doneMonth.errors += 1;
        }
        doneMonth.inputTokens += safeIn;
        doneMonth.outputTokens += safeOut;
        doneMonth.totalTokens += actualTotal;

        this.evaluateThresholdAlerts(doneNow);
        this.schedulePersist();
        this.drainQueue();
      },
    };

    return lease;
  }

  private evaluateThresholdAlerts(now = Date.now()): void {
    const threshold = this.config.alertThresholdPct;
    const today = this.ensureTodayBucket(now);
    const month = this.ensureMonthBucket(now);

    const dailyCeilingPct = (today.totalTokens / Math.max(1, this.config.projectDailyTokenCeiling)) * 100;
    if (dailyCeilingPct >= 100) {
      this.emitAdminAlert({
        dedupKey: `daily_ceiling_reached_${today.date}`,
        category: 'ceiling_reached',
        severity: 'critical',
        title: 'Daily Project Token Ceiling Reached',
        message: `Daily usage reached ${today.totalTokens.toLocaleString()} tokens (100% of configured ${this.config.projectDailyTokenCeiling.toLocaleString()} daily ceiling). Increase the ceiling in Admin Console if needed.`,
      });
    } else if (dailyCeilingPct >= threshold) {
      this.emitAdminAlert({
        dedupKey: `daily_ceiling_warn_${today.date}`,
        category: 'ceiling_warning',
        severity: 'warning',
        title: `Daily Token Usage Above ${threshold}%`,
        message: `Project daily usage is at ${dailyCeilingPct.toFixed(1)}% (${today.totalTokens.toLocaleString()} / ${this.config.projectDailyTokenCeiling.toLocaleString()} tokens).`,
      });
    }

    const monthlyCeilingPct =
      (month.totalTokens / Math.max(1, this.config.projectMonthlyTokenCeiling)) * 100;
    if (monthlyCeilingPct >= 100) {
      this.emitAdminAlert({
        dedupKey: `monthly_ceiling_reached_${month.month}`,
        category: 'ceiling_reached',
        severity: 'critical',
        title: 'Monthly Project Token Ceiling Reached',
        message: `Monthly usage reached ${month.totalTokens.toLocaleString()} tokens (100% of configured ${this.config.projectMonthlyTokenCeiling.toLocaleString()} monthly ceiling).`,
      });
    } else if (monthlyCeilingPct >= threshold) {
      this.emitAdminAlert({
        dedupKey: `monthly_ceiling_warn_${month.month}`,
        category: 'ceiling_warning',
        severity: 'warning',
        title: `Monthly Token Usage Above ${threshold}%`,
        message: `Project monthly usage is at ${monthlyCeilingPct.toFixed(1)}% (${month.totalTokens.toLocaleString()} / ${this.config.projectMonthlyTokenCeiling.toLocaleString()} tokens).`,
      });
    }

    const rpmPct = (this.minuteRequestEvents.length / Math.max(1, this.config.projectRpmLimit)) * 100;
    if (rpmPct >= threshold) {
      this.emitAdminAlert({
        dedupKey: `rpm_saturation_${today.date}_${Math.floor(now / (15 * 60_000))}`,
        category: 'quota_saturation',
        severity: 'warning',
        title: `High Traffic: RPM at ${rpmPct.toFixed(0)}%`,
        message: `Project requests per minute reached ${this.minuteRequestEvents.length}/${this.config.projectRpmLimit}. Fair-use queuing is actively balancing requests across ${Math.max(1, this.activeUsersMap.size)} active user(s).`,
      });
    }
  }

  private drainQueue(): void {
    if (this.waitQueue.length === 0) return;
    const now = Date.now();

    // Sort by priority (lower = lighter user) then FIFO
    this.waitQueue.sort((a, b) => a.priority - b.priority || a.enqueuedAt - b.enqueuedAt);

    for (let i = 0; i < this.waitQueue.length; ) {
      const item = this.waitQueue[i];
      if (item.signal?.aborted) {
        this.waitQueue.splice(i, 1);
        clearTimeout(item.timer);
        if (item.onAbort && item.signal) {
          item.signal.removeEventListener('abort', item.onAbort);
        }
        continue;
      }

      const check = this.canAdmitImmediately(
        item.userId,
        item.safeUserId,
        item.estimatedTokens,
        now
      );
      if (check.ok) {
        this.waitQueue.splice(i, 1);
        clearTimeout(item.timer);
        if (item.onAbort && item.signal) {
          item.signal.removeEventListener('abort', item.onAbort);
        }
        const lease = this.grantLease({
          userId: item.userId,
          safeUserId: item.safeUserId,
          endpoint: 'chat',
          estimatedTokens: item.estimatedTokens,
          queuedWaitMs: Math.max(1, now - item.enqueuedAt),
        });
        item.resolve(lease);
        continue;
      }

      i++;
    }
  }

  /**
   * Acquires a fair-use quota lease for an AI request.
   * Performs:
   *  - Maintenance/kill-switch check
   *  - Duplicate in-flight request prevention
   *  - Project-wide daily & monthly spending/token ceiling checks
   *  - Project-wide daily request quota check
   *  - Generous per-user daily & total limit checks
   *  - Suspicious automated abuse detection (isolated per caller)
   *  - Intelligent request queuing when RPM/TPM/concurrency is momentarily busy
   */
  public async acquireLease(params: {
    userId: string;
    endpoint: 'chat' | 'transcribe' | 'title';
    estimatedTokens: number;
    fingerprintHash?: string;
    signal?: AbortSignal;
  }): Promise<QuotaLease> {
    const now = Date.now();
    this.pruneRollingWindows(now);
    const safeUserId = toSafeUserId(params.userId);
    const today = this.ensureTodayBucket(now);
    const month = this.ensureMonthBucket(now);

    // 1. Check duplicate in-flight request (prevents accidental double-sends from burning quota)
    if (params.fingerprintHash) {
      const activeDup = this.inFlightFingerprints.get(params.fingerprintHash);
      if (activeDup && now - activeDup.startedAt < 15_000) {
        this.totalDuplicateRequestsBlocked += 1;
        today.duplicateBlockedRequests += 1;
        this.schedulePersist();
        throw new AIProviderError(
          'DUPLICATE_REQUEST',
          'That exact message is already being processed. Please wait a moment for the response to finish.',
          409,
          { retryable: false, errorSource: 'backend' }
        );
      }
    }

    // 2. Project-wide configured daily & monthly spending/token ceilings
    if (today.totalTokens >= this.config.projectDailyTokenCeiling) {
      this.evaluateThresholdAlerts(now);
      throw new AIProviderError(
        'SPENDING_CEILING_REACHED',
        `NexGPT AI has reached its configured daily project usage ceiling for ${NEXGPT_AI_MODEL}. Please try again after the daily reset or contact the administrator.`,
        429,
        { retryable: false, retryAfterSec: 300, errorSource: 'backend' }
      );
    }

    if (month.totalTokens >= this.config.projectMonthlyTokenCeiling) {
      this.evaluateThresholdAlerts(now);
      throw new AIProviderError(
        'SPENDING_CEILING_REACHED',
        `NexGPT AI has reached its configured monthly project usage ceiling for ${NEXGPT_AI_MODEL}. Please contact the administrator to raise the monthly ceiling.`,
        429,
        { retryable: false, retryAfterSec: 600, errorSource: 'backend' }
      );
    }

    // 3. Project-wide daily request & daily token quotas
    if (today.requests >= this.config.projectRpdLimit) {
      this.emitAdminAlert({
        dedupKey: `project_rpd_reached_${today.date}`,
        category: 'ceiling_reached',
        severity: 'critical',
        title: 'Project Daily Request Limit Reached',
        message: `Daily requests reached ${today.requests.toLocaleString()} / ${this.config.projectRpdLimit.toLocaleString()} for ${NEXGPT_AI_MODEL}.`,
      });
      throw new AIProviderError(
        'QUOTA_EXCEEDED',
        `NexGPT AI has reached today's shared project request capacity for ${NEXGPT_AI_MODEL}. Capacity resets automatically at UTC midnight.`,
        429,
        { retryable: false, retryAfterSec: 300, errorSource: 'backend' }
      );
    }

    if (today.totalTokens >= this.config.projectTpdLimit) {
      throw new AIProviderError(
        'QUOTA_EXCEEDED',
        `NexGPT AI has reached today's shared project token capacity for ${NEXGPT_AI_MODEL}. Capacity resets automatically at UTC midnight.`,
        429,
        { retryable: false, retryAfterSec: 300, errorSource: 'backend' }
      );
    }

    // 4. Generous per-user daily & total caps (configured in Admin Console)
    const userDailyRec = this.userDailyRequests[safeUserId];
    const userDailyCount = userDailyRec && userDailyRec.date === today.date ? userDailyRec.count : 0;
    if (userDailyCount >= this.config.requestsPerDayPerUser) {
      today.rateLimitedRequests += 1;
      this.schedulePersist();
      throw new AIProviderError(
        'RATE_LIMIT',
        `You have reached the generous daily fair-use allowance (${this.config.requestsPerDayPerUser.toLocaleString()} requests/day). Your allowance resets automatically tomorrow.`,
        429,
        { retryable: false, retryAfterSec: 600, errorSource: 'backend' }
      );
    }

    const userTotalCount = this.userTotalRequests[safeUserId] || 0;
    if (userTotalCount >= this.config.maxRequestsPerUserTotal) {
      today.rateLimitedRequests += 1;
      this.schedulePersist();
      throw new AIProviderError(
        'QUOTA_EXCEEDED',
        `Your account has reached the maximum configured request allowance (${this.config.maxRequestsPerUserTotal.toLocaleString()} requests). Please contact the administrator if you need a higher allowance.`,
        429,
        { retryable: false, errorSource: 'backend' }
      );
    }

    // 5. Suspicious automated request detection (kept strictly separate from normal conversational usage)
    if (params.endpoint === 'chat') {
      const abuseCheck = this.checkSuspiciousAbuse(safeUserId, params.fingerprintHash, now);
      if (abuseCheck.blocked) {
        throw new AIProviderError(
          'ABUSE_DETECTED',
          `Unusually rapid automated request activity was detected. Please pause for ${
            abuseCheck.retryAfterSec ?? 15
          } seconds before sending your next message.`,
          429,
          {
            retryable: true,
            retryAfterSec: abuseCheck.retryAfterSec ?? 15,
            errorSource: 'backend',
          }
        );
      }
    }

    // Mark user active for dynamic fair-use capacity allocation
    this.activeUsersMap.set(safeUserId, now);

    // 6. Immediate admission check
    const admission = this.canAdmitImmediately(
      params.userId,
      safeUserId,
      params.estimatedTokens,
      now
    );

    if (admission.ok) {
      return this.grantLease({
        userId: params.userId,
        safeUserId,
        endpoint: params.endpoint,
        estimatedTokens: params.estimatedTokens,
        queuedWaitMs: 0,
        fingerprintHash: params.fingerprintHash,
      });
    }

    // 7. Smart request queuing instead of immediately rejecting legitimate users under peak traffic
    if (params.endpoint !== 'chat' || this.waitQueue.length >= MAX_QUEUE_LENGTH) {
      today.rateLimitedRequests += 1;
      this.schedulePersist();
      const retrySec = admission.retryAfterSec ?? 5;
      throw new AIProviderError(
        'RATE_LIMIT',
        `NexGPT AI is currently handling high traffic. Please wait ${retrySec} seconds and retry.`,
        429,
        { retryable: true, retryAfterSec: retrySec, errorSource: 'backend' }
      );
    }

    const profile = FAIR_USE_POLICY_PROFILES[this.config.fairUsePolicy];
    const userRecentVolume = this.minuteRequestEvents.filter(
      (ev) => ev.safeUserId === safeUserId
    ).length;

    return new Promise<QuotaLease>((resolve, reject) => {
      const queueId = `q_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
      const maxWaitMs = profile.queueWaitMs;

      const cleanup = () => {
        const idx = this.waitQueue.findIndex((q) => q.id === queueId);
        if (idx !== -1) {
          this.waitQueue.splice(idx, 1);
        }
        clearTimeout(timer);
        if (params.signal && onAbort) {
          params.signal.removeEventListener('abort', onAbort);
        }
      };

      const onAbort = () => {
        cleanup();
        reject(
          new AIProviderError('TIMEOUT', 'Request cancelled while waiting in queue.', 499, {
            retryable: false,
            errorSource: 'backend',
          })
        );
      };

      const timer = setTimeout(() => {
        cleanup();
        today.rateLimitedRequests += 1;
        this.schedulePersist();
        const retrySec = admission.retryAfterSec ?? 5;
        reject(
          new AIProviderError(
            'RATE_LIMIT',
            `NexGPT AI is momentarily busy balancing active users on ${NEXGPT_AI_MODEL}. Please wait ${retrySec} seconds and click Retry.`,
            429,
            { retryable: true, retryAfterSec: retrySec, errorSource: 'backend' }
          )
        );
      }, maxWaitMs);

      if (params.signal) {
        if (params.signal.aborted) {
          onAbort();
          return;
        }
        params.signal.addEventListener('abort', onAbort, { once: true });
      }

      this.waitQueue.push({
        id: queueId,
        userId: params.userId,
        safeUserId,
        estimatedTokens: params.estimatedTokens,
        priority: userRecentVolume, // lighter users get served first
        enqueuedAt: Date.now(),
        maxWaitMs,
        signal: params.signal,
        resolve: (lease) => {
          // Attach fingerprint if provided once admitted
          if (params.fingerprintHash) {
            lease.fingerprintHash = params.fingerprintHash;
            this.inFlightFingerprints.set(params.fingerprintHash, {
              startedAt: Date.now(),
              leaseId: lease.leaseId,
            });
          }
          resolve(lease);
        },
        reject,
        timer,
        onAbort,
      });
    });
  }

  public getLiveSnapshot(): QuotaLiveSnapshot {
    const now = Date.now();
    this.pruneRollingWindows(now);
    const today = this.ensureTodayBucket(now);
    const month = this.ensureMonthBucket(now);
    const modelCapabilities = getVerifiedModelCapabilities();

    const projectRpmUsed = this.minuteRequestEvents.length;
    const projectTpmUsed = this.minuteRequestEvents.reduce((sum, ev) => sum + ev.tokens, 0);
    const projectRpdUsed = today.requests;
    const projectTpdUsed = today.totalTokens;

    const toPct = (used: number, limit: number) =>
      Number(Math.min(100, (used / Math.max(1, limit)) * 100).toFixed(1));

    const hasEnvOverride = Boolean(
      process.env.GEMINI_PROJECT_RPM ||
        process.env.GEMINI_PROJECT_RPD ||
        process.env.GEMINI_PROJECT_TPM ||
        process.env.GEMINI_PROJECT_TPD
    );

    const quotaSource: QuotaLiveSnapshot['quotaSource'] = modelCapabilities.verifiedWithApi
      ? 'gemini_api_verified'
      : hasEnvOverride
      ? 'env_configured'
      : 'default_calibrated';

    const dailyReports: DailyUsageReportEntry[] = Object.values(this.dailyBuckets)
      .map(({ uniqueUserIds: _ids, ...rest }) => rest)
      .sort((a, b) => b.date.localeCompare(a.date))
      .slice(0, 30);

    const monthlyReports: MonthlyUsageReportEntry[] = Object.values(this.monthlyBuckets)
      .sort((a, b) => b.month.localeCompare(a.month))
      .slice(0, 12);

    return {
      model: NEXGPT_AI_MODEL,
      modelCapabilities,
      quotaSource,
      projectRpmUsed,
      projectRpmLimit: this.config.projectRpmLimit,
      projectRpmRemaining: Math.max(0, this.config.projectRpmLimit - projectRpmUsed),
      projectRpmPct: toPct(projectRpmUsed, this.config.projectRpmLimit),
      projectRpdUsed,
      projectRpdLimit: this.config.projectRpdLimit,
      projectRpdRemaining: Math.max(0, this.config.projectRpdLimit - projectRpdUsed),
      projectRpdPct: toPct(projectRpdUsed, this.config.projectRpdLimit),
      projectTpmUsed,
      projectTpmLimit: this.config.projectTpmLimit,
      projectTpmRemaining: Math.max(0, this.config.projectTpmLimit - projectTpmUsed),
      projectTpmPct: toPct(projectTpmUsed, this.config.projectTpmLimit),
      projectTpdUsed,
      projectTpdLimit: this.config.projectTpdLimit,
      projectTpdRemaining: Math.max(0, this.config.projectTpdLimit - projectTpdUsed),
      projectTpdPct: toPct(projectTpdUsed, this.config.projectTpdLimit),
      dailyCeilingTokensUsed: today.totalTokens,
      dailyCeilingTokensLimit: this.config.projectDailyTokenCeiling,
      dailyCeilingPct: toPct(today.totalTokens, this.config.projectDailyTokenCeiling),
      monthlyCeilingTokensUsed: month.totalTokens,
      monthlyCeilingTokensLimit: this.config.projectMonthlyTokenCeiling,
      monthlyCeilingPct: toPct(month.totalTokens, this.config.projectMonthlyTokenCeiling),
      activeUsersLast5Min: this.activeUsersMap.size,
      dynamicPerUserRpmAllocation: this.getDynamicPerUserRpmLimit(now),
      inFlightRequests: this.totalInFlight,
      maxConcurrentRequestsProject: this.config.maxConcurrentRequestsProject,
      queuedRequests: this.waitQueue.length,
      totalQueuedRequestsServed: this.totalQueuedRequestsServed,
      totalDuplicateRequestsBlocked: this.totalDuplicateRequestsBlocked,
      totalAbuseEventsDetected: this.totalAbuseEventsDetected,
      upstreamCooldownUntil: this.upstreamCooldownUntil,
      alerts: this.alerts.slice(0, 25),
      unacknowledgedAlertCount: this.alerts.filter((a) => !a.acknowledged).length,
      dailyReports,
      monthlyReports,
    };
  }
}

export const quotaManager = new IntelligentQuotaManager();
