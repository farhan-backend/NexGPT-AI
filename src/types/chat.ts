export type MessageRole = 'user' | 'assistant';

export type MessageFeedback = 'up' | 'down' | null;

export type AttachmentCategory = 'image' | 'video' | 'document' | 'audio';

export interface MessageAttachmentSummary {
  attachmentId: string;
  messageId?: string;
  fileName: string;
  fileType: string;
  category: AttachmentCategory;
  fileSize: number;
  storageRef: string;
  processingStatus: 'ready' | 'processing' | 'error';
  summaryPreview: string;
  previewUrl?: string;
  videoDurationSec?: number;
  pageCount?: number;
  sheetCount?: number;
  isScannedOrVisualPdf?: boolean;
  createdAt: number;
}

export interface ComposerAttachment {
  localId: string;
  file?: File;
  attachmentId?: string;
  fileName: string;
  fileType: string;
  category: AttachmentCategory;
  fileSize: number;
  storageRef?: string;
  previewUrl?: string;
  videoDurationSec?: number;
  summaryPreview?: string;
  uploadProgress: number;
  stageLabel?: string;
  status: 'uploading' | 'ready' | 'error';
  errorMessage?: string;
  retryable?: boolean;
}

export type MapTravelMode = 'DRIVE' | 'WALK' | 'BICYCLE';

export interface UserLocationPoint {
  lat: number;
  lng: number;
  accuracy?: number;
}

export interface MapPlaceItem {
  placeId: string;
  name: string;
  address: string;
  lat: number;
  lng: number;
  rating?: number;
  userRatingCount?: number;
  openNow?: boolean;
  weekdayDescriptions?: string[];
  phoneNumber?: string;
  websiteUri?: string;
  googleMapsUri?: string;
  primaryType?: string;
  distanceMeters?: number;
  distanceText?: string;
}

export interface MapRouteLegStep {
  instruction: string;
  maneuver?: string;
  distanceMeters: number;
  distanceText: string;
  durationText: string;
}

export interface MapRouteLeg {
  startAddress?: string;
  endAddress?: string;
  distanceMeters: number;
  distanceText: string;
  durationText: string;
  steps: MapRouteLegStep[];
}

export interface MapRouteOption {
  routeIndex: number;
  label: string;
  travelMode: MapTravelMode;
  distanceMeters: number;
  distanceText: string;
  durationSeconds: number;
  durationText: string;
  durationUnavailable?: boolean;
  isEstimatedDuration?: boolean;
  durationSource?: 'google_routes' | 'estimated_from_speed';
  assumedSpeedKmh?: number;
  fallbackFromMode?: 'WALK' | 'DRIVE';
  isBicycleSafeRoute?: boolean;
  notice?: string;
  encodedPolyline: string;
  optimizedWaypointOrder?: number[];
  warnings?: string[];
  legs: MapRouteLeg[];
}

export interface MapStopPoint {
  label: string;
  address?: string;
  lat: number;
  lng: number;
  role: 'origin' | 'waypoint' | 'destination' | 'user';
}

export interface MapDataPayload {
  kind: 'location' | 'places' | 'route';
  title: string;
  subtitle?: string;
  center: { lat: number; lng: number };
  zoom: number;
  userLocation?: UserLocationPoint;
  travelMode?: MapTravelMode;
  isEstimatedDuration?: boolean;
  durationSource?: 'google_routes' | 'estimated_from_speed';
  assumedSpeedKmh?: number;
  fallbackFromMode?: 'WALK' | 'DRIVE';
  isBicycleSafeRoute?: boolean;
  notice?: string;
  places?: MapPlaceItem[];
  stops?: MapStopPoint[];
  routes?: MapRouteOption[];
  selectedRouteIndex?: number;
  openInGoogleMapsUrl: string;
  queryMeta?: {
    originInput?: string;
    destinationInput?: string;
    waypointInputs?: string[];
    optimizeWaypoints?: boolean;
  };
}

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

export interface LocationPermissionPrompt {
  reason: string;
  actionLabel: string;
  pendingQuery: string;
  dismissed?: boolean;
}

export interface ChatMessage {
  id: string;
  role: MessageRole;
  content: string;
  createdAt: number;
  feedback?: MessageFeedback;
  model?: string;
  isStreaming?: boolean;
  isStopped?: boolean;
  attachmentIds?: string[];
  attachments?: MessageAttachmentSummary[];
  statusMessage?: string;
  mapData?: MapDataPayload;
  linkSources?: LinkSourceItem[];
  locationPrompt?: LocationPermissionPrompt;
}

export interface Conversation {
  id: string;
  userId?: string;
  title: string;
  isAutoTitled: boolean;
  isPinned?: boolean;
  searchSnippet?: string;
  messageCount?: number;
  messages: ChatMessage[];
  createdAt: number;
  updatedAt: number;
}

export type DateGroupLabel =
  | 'Pinned'
  | 'Today'
  | 'Yesterday'
  | 'Previous 7 Days'
  | 'Older';

export interface ConversationGroup {
  label: DateGroupLabel;
  items: Conversation[];
}

export type ThemePreference = 'light' | 'dark' | 'system';
export type ResolvedTheme = 'light' | 'dark';

export type TTSVoiceId = 'kore' | 'puck' | 'charon' | 'zephyr' | 'fenrir';

export type TTSModelVoiceMap = Record<string, TTSVoiceId>;

export interface UserSettings {
  enterToSend: boolean;
  displayName: string;
  voiceLanguage?: string;
  memoryEnabled?: boolean;
  ttsEnabled?: boolean;
  ttsAutoDetectLanguage?: boolean;
  ttsDefaultVoice?: TTSVoiceId;
  ttsSpeed?: number;
  ttsPitch?: number;
  ttsModelVoices?: TTSModelVoiceMap;
  preferredModelProfile?: string;
}

export type AuthProviderId = 'google.com' | 'password' | 'phone';

export interface UserProfileRecord {
  uid: string;
  displayName: string;
  email: string;
  phoneNumber: string;
  photoURL: string;
  authProvider: AuthProviderId;
  theme: ThemePreference;
  enterToSend: boolean;
  memoryEnabled?: boolean;
  ttsEnabled?: boolean;
  ttsAutoDetectLanguage?: boolean;
  ttsDefaultVoice?: TTSVoiceId;
  ttsSpeed?: number;
  ttsPitch?: number;
  ttsModelVoices?: TTSModelVoiceMap;
  preferredModelProfile?: string;
  createdAt: number;
  updatedAt: number;
  lastActiveAt: number;
}

export type SettingsTab =
  | 'account'
  | 'memory'
  | 'voice'
  | 'general'
  | 'appearance'
  | 'about'
  | 'privacy';

export type MemoryCategory =
  | 'Personal'
  | 'Education'
  | 'Career'
  | 'Skills'
  | 'Projects'
  | 'Preferences'
  | 'Other';

export const VALID_MEMORY_CATEGORIES: readonly MemoryCategory[] = [
  'Personal',
  'Education',
  'Career',
  'Skills',
  'Projects',
  'Preferences',
  'Other',
] as const;

export type MemoryStatus = 'active' | 'archived';

export interface UserMemory {
  memoryId: string;
  userId: string;
  category: MemoryCategory;
  memoryKey: string;
  memoryContent: string;
  sourceConversationId: string;
  importance: number;
  status: MemoryStatus;
  createdAt: number;
  updatedAt: number;
}

export interface MemorySuggestion {
  category: MemoryCategory;
  memoryKey: string;
  memoryContent: string;
  importance: number;
  reason: string;
}

export interface MemoryTurnEvent {
  saved: Array<{ memoryId: string; category: MemoryCategory; memoryContent: string }>;
  updated: Array<{
    memoryId: string;
    category: MemoryCategory;
    memoryContent: string;
    previousContent?: string;
  }>;
  deleted: Array<{ memoryId: string; category: MemoryCategory; memoryContent: string }>;
  clearedAll: boolean;
  blockedForSafety: string[];
  suggestions: MemorySuggestion[];
  memoryEnabled: boolean;
}

export type AppRoute = '/login' | '/chat' | '/settings' | '/account' | '/admin';

export interface ChatErrorState {
  code: string;
  message: string;
  retryable: boolean;
}

export type UserRole = 'ADMIN' | 'USER';

export interface AdminAuditEvent {
  id: string;
  timestamp: number;
  action: string;
  outcome: 'allowed' | 'denied';
  endpoint: string;
  method: string;
  safeActorId: string;
  maskedEmail: string;
  signInProvider: string;
  reason?: string;
  details?: string;
}

export type FairUsePolicyMode = 'generous' | 'balanced' | 'strict';

export interface AdminQuotaConfig {
  aiGenerationEnabled: boolean;
  model: string;
  maxRequestsPerUserTotal: number;
  requestsPerMinutePerUser: number;
  requestsPerDayPerUser: number;
  requestsPerMinutePerIp: number;
  maxInputTokens: number;
  maxOutputTokens: number;
  maxConcurrentRequestsPerUser: number;
  projectRpmLimit: number;
  projectRpdLimit: number;
  projectTpmLimit: number;
  projectTpdLimit: number;
  maxConcurrentRequestsProject: number;
  projectDailyTokenCeiling: number;
  projectMonthlyTokenCeiling: number;
  fairUsePolicy: FairUsePolicyMode;
  alertsEnabled: boolean;
  alertThresholdPct: number;
  abuseDetectionEnabled: boolean;
}

export interface VerifiedModelCapabilities {
  model: string;
  displayName: string;
  version: string;
  verifiedWithApi: boolean;
  lastVerifiedAt: number | null;
  inputTokenLimit: number;
  outputTokenLimit: number;
  supportedActions: string[];
  verificationNote: string;
}

export interface AdminAlert {
  id: string;
  category:
    | 'ceiling_warning'
    | 'ceiling_reached'
    | 'quota_saturation'
    | 'upstream_quota_exhausted'
    | 'abuse_detected';
  severity: 'info' | 'warning' | 'critical';
  title: string;
  message: string;
  timestamp: number;
  acknowledged: boolean;
  safeUserId?: string;
}

export interface DailyUsageReportEntry {
  date: string;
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
  month: string;
  requests: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  peakDailyRequests: number;
  errors: number;
}

export interface QuotaLiveSnapshot {
  model: string;
  modelCapabilities: VerifiedModelCapabilities;
  quotaSource: 'gemini_api_verified' | 'env_configured' | 'default_calibrated';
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
  dailyCeilingTokensUsed: number;
  dailyCeilingTokensLimit: number;
  dailyCeilingPct: number;
  monthlyCeilingTokensUsed: number;
  monthlyCeilingTokensLimit: number;
  monthlyCeilingPct: number;
  activeUsersLast5Min: number;
  dynamicPerUserRpmAllocation: number;
  inFlightRequests: number;
  maxConcurrentRequestsProject: number;
  queuedRequests: number;
  totalQueuedRequestsServed: number;
  totalDuplicateRequestsBlocked: number;
  totalAbuseEventsDetected: number;
  upstreamCooldownUntil: number | null;
  alerts: AdminAlert[];
  unacknowledgedAlertCount: number;
  dailyReports: DailyUsageReportEntry[];
  monthlyReports: MonthlyUsageReportEntry[];
}

export interface AdminServerMetrics {
  version: string;
  uptimeSeconds: number;
  provider: {
    id: string;
    displayName: string;
    model?: string;
    configured: boolean;
  };
  firebase: {
    projectId: string | null;
    configured: boolean;
  };
  config: AdminQuotaConfig;
  quota: QuotaLiveSnapshot;
  usage: {
    totalChatRequests: number;
    totalTitleRequests: number;
    totalUploadRequests?: number;
    totalTranscribeRequests?: number;
    totalFailedRequests: number;
    rateLimitedRequests: number;
    geminiFailures?: number;
    backendFailures?: number;
    attachmentFailures?: number;
    attachmentUploadSuccesses?: number;
    attachmentUploadFailures?: number;
    attachmentFailureRatePct?: number;
    avgResponseTimeMs?: number;
    errorCategoryCounts?: Record<string, number>;
    recentErrors: Array<{
      id: string;
      requestId?: string;
      timestamp: number;
      endpoint: string;
      code: string;
      source?: string;
      httpStatus?: number;
      summary: string;
    }>;
    recentRequestLogs?: Array<{
      requestId: string;
      conversationId: string;
      safeUserId: string;
      endpoint: string;
      model: string;
      startedAt: number;
      completedAt: number;
      durationMs: number;
      status: 'success' | 'error' | 'aborted';
      httpStatus: number;
      errorCategory: string | null;
      errorSource: string | null;
      estimatedInputTokens: number;
      estimatedOutputTokens: number;
      retryCount: number;
      queuedWaitMs?: number;
    }>;
  };
  auditLogs?: AdminAuditEvent[];
}
