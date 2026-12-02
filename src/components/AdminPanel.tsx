import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  BarChart3,
  Bell,
  Check,
  CheckCircle2,
  Cpu,
  Database,
  Download,
  Gauge,
  Loader2,
  Power,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Sliders,
  Users,
  X,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  acknowledgeAdminAlert,
  fetchAdminServerMetrics,
  fetchAdminUsageReports,
  probeAdminProjectQuota,
  updateAdminServerConfig,
} from '../services/aiService';
import {
  fetchAdminDatabaseMetrics,
  loadAdminQuotaPolicyFromFirestore,
  saveAdminQuotaPolicyToFirestore,
} from '../services/firestoreService';
import type {
  AdminQuotaConfig,
  AdminServerMetrics,
  FairUsePolicyMode,
} from '../types/chat';

interface AdminPanelProps {
  isOpen: boolean;
  onClose: () => void;
  adminUid?: string;
  onUnauthorized?: () => void;
}

type AdminTab = 'overview' | 'limits' | 'reports' | 'diagnostics';

function formatCompactNumber(value: number): string {
  if (!Number.isFinite(value)) return '0';
  if (value >= 1_000_000_000) return `${(value / 1_000_000_000).toFixed(2)}B`;
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(2)}M`;
  if (value >= 10_000) return `${(value / 1_000).toFixed(1)}K`;
  return value.toLocaleString();
}

function QuotaProgressBar({
  label,
  used,
  limit,
  remaining,
  pct,
  unit,
  warnThreshold = 80,
}: {
  label: string;
  used: number;
  limit: number;
  remaining: number;
  pct: number;
  unit: string;
  warnThreshold?: number;
}) {
  const clampedPct = Math.min(100, Math.max(0, pct));
  const barColor =
    clampedPct >= 95
      ? 'bg-[var(--danger)]'
      : clampedPct >= warnThreshold
      ? 'bg-amber-500'
      : 'bg-[var(--accent)]';

  return (
    <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] p-3 space-y-2">
      <div className="flex items-center justify-between gap-2 text-xs">
        <span className="font-medium text-[var(--text-primary)]">{label}</span>
        <span className="font-mono text-[11px] text-[var(--text-secondary)] tabular-nums">
          {clampedPct.toFixed(1)}%
        </span>
      </div>
      <div className="h-2 w-full overflow-hidden rounded-full bg-[var(--bg-hover)]">
        <div
          className={`h-full rounded-full transition-all duration-300 ${barColor}`}
          style={{ width: `${Math.max(clampedPct > 0 ? 2 : 0, clampedPct)}%` }}
        />
      </div>
      <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--text-secondary)] tabular-nums">
        <span>
          Used: <strong className="text-[var(--text-primary)]">{formatCompactNumber(used)}</strong> /{' '}
          {formatCompactNumber(limit)} {unit}
        </span>
        <span>Remaining: {formatCompactNumber(remaining)}</span>
      </div>
    </div>
  );
}

export function AdminPanel({
  isOpen,
  onClose,
  adminUid,
  onUnauthorized,
}: AdminPanelProps) {
  const [activeTab, setActiveTab] = useState<AdminTab>('overview');
  const [serverMetrics, setServerMetrics] = useState<AdminServerMetrics | null>(null);
  const [dbMetrics, setDbMetrics] = useState<{
    totalUsers: number;
    dailyActiveUsers: number;
    totalConversations: number;
  } | null>(null);
  const [formConfig, setFormConfig] = useState<AdminQuotaConfig | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [isProbing, setIsProbing] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const loadMetrics = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      const [srv, dbm] = await Promise.all([
        fetchAdminServerMetrics(),
        fetchAdminDatabaseMetrics(),
      ]);
      setServerMetrics(srv);
      setDbMetrics(dbm);
      setFormConfig(srv.config);
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Failed to load administrator telemetry.';
      if (/access denied|forbidden|administrator privileges/i.test(msg)) {
        onUnauthorized?.();
        return;
      }
      setError(msg);
    } finally {
      setIsLoading(false);
    }
  }, [onUnauthorized]);

  useEffect(() => {
    if (isOpen) {
      setStatusMessage(null);
      void loadMetrics();
    }
  }, [isOpen, loadMetrics]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [isOpen, onClose]);

  const dailyChartData = useMemo(() => {
    const reports = serverMetrics?.quota?.dailyReports ?? [];
    return [...reports]
      .slice(0, 14)
      .reverse()
      .map((entry) => ({
        date: entry.date.slice(5),
        requests: entry.requests,
        tokensK: Math.round(entry.totalTokens / 1000),
        errors: entry.errors,
      }));
  }, [serverMetrics?.quota?.dailyReports]);

  if (!isOpen) return null;

  const syncPolicyToFirestore = async (config: AdminQuotaConfig) => {
    if (!adminUid) return;
    try {
      await saveAdminQuotaPolicyToFirestore(adminUid, config);
    } catch {
      // Server state is authoritative; Firestore backup sync is best-effort
    }
  };

  const handleToggleGeneration = async () => {
    if (!serverMetrics) return;
    setIsSaving(true);
    setError(null);
    setStatusMessage(null);
    try {
      const result = await updateAdminServerConfig({
        aiGenerationEnabled: !serverMetrics.config.aiGenerationEnabled,
      });
      setServerMetrics((prev) =>
        prev ? { ...prev, config: result.config, quota: result.quota } : prev
      );
      setFormConfig(result.config);
      await syncPolicyToFirestore(result.config);
      setStatusMessage(
        result.config.aiGenerationEnabled
          ? 'AI generation resumed for all users.'
          : 'AI generation paused globally.'
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update generation status.');
    } finally {
      setIsSaving(false);
    }
  };

  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!formConfig) return;
    setIsSaving(true);
    setError(null);
    setStatusMessage(null);
    try {
      const result = await updateAdminServerConfig(formConfig);
      setServerMetrics((prev) =>
        prev ? { ...prev, config: result.config, quota: result.quota } : prev
      );
      setFormConfig(result.config);
      await syncPolicyToFirestore(result.config);
      setStatusMessage('Usage limits, fair-use policy, and token ceilings saved.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save quota configuration.');
    } finally {
      setIsSaving(false);
    }
  };

  const handleResetDefaults = async () => {
    setIsSaving(true);
    setError(null);
    setStatusMessage(null);
    try {
      const result = await updateAdminServerConfig({ resetToDefaults: true });
      setServerMetrics((prev) =>
        prev ? { ...prev, config: result.config, quota: result.quota } : prev
      );
      setFormConfig(result.config);
      await syncPolicyToFirestore(result.config);
      setStatusMessage('Restored generous default fair-use configuration.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not reset configuration.');
    } finally {
      setIsSaving(false);
    }
  };

  const handleRestoreCloudPolicy = async () => {
    setIsSaving(true);
    setError(null);
    setStatusMessage(null);
    try {
      const cloudPolicy = await loadAdminQuotaPolicyFromFirestore();
      if (!cloudPolicy) {
        setStatusMessage('No saved cloud policy found yet. Save your settings to create one.');
        return;
      }
      const result = await updateAdminServerConfig(cloudPolicy);
      setServerMetrics((prev) =>
        prev ? { ...prev, config: result.config, quota: result.quota } : prev
      );
      setFormConfig(result.config);
      setStatusMessage('Synced saved administrator quota policy from Firestore.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load cloud quota policy.');
    } finally {
      setIsSaving(false);
    }
  };

  const handleProbeProjectQuotas = async () => {
    setIsProbing(true);
    setError(null);
    setStatusMessage(null);
    try {
      const result = await probeAdminProjectQuota();
      setServerMetrics((prev) =>
        prev ? { ...prev, config: result.config, quota: result.quota } : prev
      );
      setFormConfig(result.config);
      setStatusMessage(
        result.quota.modelCapabilities.verifiedWithApi
          ? `Verified ${result.quota.model} capabilities directly with Gemini API.`
          : result.quota.modelCapabilities.verificationNote
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not verify Gemini API quotas.');
    } finally {
      setIsProbing(false);
    }
  };

  const handleAcknowledgeAlert = async (alertId?: string, clearAcknowledged = false) => {
    setError(null);
    try {
      const result = await acknowledgeAdminAlert({ alertId, clearAcknowledged });
      setServerMetrics((prev) => (prev ? { ...prev, quota: result.quota } : prev));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update alert status.');
    }
  };

  const handleExportReports = async () => {
    setIsExporting(true);
    setError(null);
    try {
      const report = await fetchAdminUsageReports();
      const blob = new Blob([JSON.stringify(report, null, 2)], {
        type: 'application/json',
      });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `nexgpt-usage-report-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
      setStatusMessage('Exported daily and monthly usage report (JSON).');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not export usage reports.');
    } finally {
      setIsExporting(false);
    }
  };

  const updateNumberField = (key: keyof AdminQuotaConfig, rawValue: string) => {
    const parsed = Number(rawValue);
    if (!Number.isFinite(parsed)) return;
    setFormConfig((prev) => (prev ? { ...prev, [key]: parsed } : prev));
  };

  const quota = serverMetrics?.quota;
  const unackCount = quota?.unacknowledgedAlertCount ?? 0;
  const totalRequests =
    (serverMetrics?.usage.totalChatRequests ?? 0) +
    (serverMetrics?.usage.totalTranscribeRequests ?? 0) +
    (serverMetrics?.usage.totalTitleRequests ?? 0);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-5"
      role="dialog"
      aria-modal="true"
      aria-labelledby="admin-console-title"
    >
      <div
        className="fixed inset-0 bg-black/55 backdrop-blur-[1px]"
        onClick={onClose}
        aria-hidden="true"
      />

      <div className="relative z-10 flex max-h-[92dvh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-main)] shadow-2xl">
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--border-subtle)] px-4 py-3.5 sm:px-5">
          <div className="flex min-w-0 items-center gap-2.5">
            <ShieldCheck className="h-5 w-5 shrink-0 text-[var(--accent)]" />
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2
                  id="admin-console-title"
                  className="truncate text-base font-semibold text-[var(--text-primary)]"
                >
                  NexGPT AI Administrator Console
                </h2>
                <span className="rounded-md border border-[var(--accent)]/35 bg-[var(--bg-sidebar)] px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[var(--accent)]">
                  EXCLUSIVE OWNER · ADMIN
                </span>
              </div>
              <p className="truncate text-xs text-[var(--text-secondary)]">
                Quota governance, generous fair-use controls &amp; audit telemetry · Private user chats remain encrypted and hidden
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={() => void loadMetrics()}
              disabled={isLoading}
              aria-label="Refresh administrator metrics"
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] px-2.5 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${isLoading ? 'animate-spin' : ''}`} />
              <span className="hidden sm:inline">Refresh</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close administrator console"
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <X className="h-4.5 w-4.5" />
            </button>
          </div>
        </div>

        {/* Navigation Tabs */}
        <div className="flex shrink-0 items-center gap-1 overflow-x-auto border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)] px-4 py-2 sm:px-5">
          {(
            [
              { id: 'overview', label: 'Overview & Quotas', icon: Gauge },
              { id: 'limits', label: 'Limits & Fair-Use', icon: Sliders },
              { id: 'reports', label: 'Reports & Alerts', icon: BarChart3 },
              { id: 'diagnostics', label: 'Diagnostics & Logs', icon: Activity },
            ] as const
          ).map((tab) => {
            const Icon = tab.icon;
            const isActive = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`inline-flex shrink-0 items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
                  isActive
                    ? 'bg-[var(--bg-main)] text-[var(--text-primary)] shadow-sm ring-1 ring-[var(--border-subtle)]'
                    : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                }`}
              >
                <Icon className={`h-3.5 w-3.5 ${isActive ? 'text-[var(--accent)]' : ''}`} />
                <span>{tab.label}</span>
                {tab.id === 'reports' && unackCount > 0 && (
                  <span className="ml-0.5 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-[var(--danger)] px-1 text-[10px] font-semibold text-white tabular-nums">
                    {unackCount}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-5">
          {error && (
            <div className="flex items-start justify-between gap-3 rounded-xl border border-[var(--danger)]/40 bg-[var(--danger-soft)] p-3 text-xs text-[var(--text-primary)]">
              <div className="flex items-start gap-2">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--danger)]" />
                <span>{error}</span>
              </div>
              <button
                type="button"
                onClick={() => setError(null)}
                className="text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {statusMessage && (
            <div className="flex items-center justify-between gap-3 rounded-xl border border-[var(--accent)]/40 bg-[var(--bg-sidebar)] p-3 text-xs text-[var(--text-primary)]">
              <div className="flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 shrink-0 text-[var(--accent)]" />
                <span>{statusMessage}</span>
              </div>
              <button
                type="button"
                onClick={() => setStatusMessage(null)}
                className="text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {isLoading && !serverMetrics ? (
            <div className="flex items-center justify-center py-16 text-sm text-[var(--text-secondary)]">
              <Loader2 className="mr-2 h-4 w-4 animate-spin text-[var(--accent)]" />
              <span>Loading platform telemetry and quota status...</span>
            </div>
          ) : (
            <>
              {/* TAB 1: OVERVIEW & QUOTAS */}
              {activeTab === 'overview' && (
                <div className="space-y-5">
                  {/* Top Metric Grid */}
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                    <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-sidebar)] p-3.5">
                      <div className="flex items-center gap-1.5 text-xs text-[var(--text-secondary)]">
                        <Users className="h-3.5 w-3.5 text-[var(--accent)]" />
                        <span>Registered Users</span>
                      </div>
                      <p className="mt-1.5 text-xl font-semibold text-[var(--text-primary)] tabular-nums">
                        {dbMetrics?.totalUsers ?? 0}
                      </p>
                    </div>

                    <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-sidebar)] p-3.5">
                      <div className="flex items-center gap-1.5 text-xs text-[var(--text-secondary)]">
                        <Activity className="h-3.5 w-3.5 text-[var(--accent)]" />
                        <span>Daily Active (24h)</span>
                      </div>
                      <p className="mt-1.5 text-xl font-semibold text-[var(--text-primary)] tabular-nums">
                        {dbMetrics?.dailyActiveUsers ?? 0}
                      </p>
                    </div>

                    <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-sidebar)] p-3.5">
                      <div className="flex items-center gap-1.5 text-xs text-[var(--text-secondary)]">
                        <Database className="h-3.5 w-3.5 text-[var(--accent)]" />
                        <span>Saved Chats</span>
                      </div>
                      <p className="mt-1.5 text-xl font-semibold text-[var(--text-primary)] tabular-nums">
                        {dbMetrics?.totalConversations ?? 0}
                      </p>
                    </div>

                    <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-sidebar)] p-3.5">
                      <div className="flex items-center gap-1.5 text-xs text-[var(--text-secondary)]">
                        <Activity className="h-3.5 w-3.5 text-[var(--accent)]" />
                        <span>Total AI Requests</span>
                      </div>
                      <p className="mt-1.5 text-xl font-semibold text-[var(--text-primary)] tabular-nums">
                        {formatCompactNumber(totalRequests)}
                      </p>
                    </div>
                  </div>

                  {/* Locked AI Model & Verification Banner */}
                  {quota && (
                    <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-sidebar)] p-4 space-y-3">
                      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                        <div className="flex items-start gap-2.5">
                          <Cpu className="mt-0.5 h-4.5 w-4.5 shrink-0 text-[var(--accent)]" />
                          <div>
                            <div className="flex flex-wrap items-center gap-2">
                              <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                                Centralized Locked AI Model:{' '}
                                <span className="font-mono text-[var(--accent)]">
                                  {quota.model}
                                </span>
                              </h3>
                              <span className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-main)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-secondary)]">
                                {quota.modelCapabilities.verifiedWithApi
                                  ? 'Verified via Gemini API'
                                  : 'Calibrated Defaults'}
                              </span>
                            </div>
                            <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
                              Strict single-model enforcement active. No silent model switching or costly fallback models.
                            </p>
                          </div>
                        </div>

                        <button
                          type="button"
                          disabled={isProbing}
                          onClick={() => void handleProbeProjectQuotas()}
                          className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] px-3 text-xs font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)] disabled:opacity-50"
                        >
                          {isProbing ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent)]" />
                          ) : (
                            <RefreshCw className="h-3.5 w-3.5 text-[var(--accent)]" />
                          )}
                          <span>Verify Project Quotas</span>
                        </button>
                      </div>

                      <div className="grid grid-cols-1 gap-2 border-t border-[var(--border-subtle)] pt-3 text-xs text-[var(--text-secondary)] sm:grid-cols-3 tabular-nums">
                        <div>
                          <span className="font-medium text-[var(--text-primary)]">
                            Model Input Cap:
                          </span>{' '}
                          {formatCompactNumber(quota.modelCapabilities.inputTokenLimit)} tokens
                        </div>
                        <div>
                          <span className="font-medium text-[var(--text-primary)]">
                            Model Output Cap:
                          </span>{' '}
                          {formatCompactNumber(quota.modelCapabilities.outputTokenLimit)} tokens
                        </div>
                        <div>
                          <span className="font-medium text-[var(--text-primary)]">
                            Quota Calibration:
                          </span>{' '}
                          {quota.quotaSource.replace(/_/g, ' ')}
                        </div>
                      </div>
                      {quota.modelCapabilities.verificationNote && (
                        <p className="text-[11px] text-[var(--text-secondary)]">
                          {quota.modelCapabilities.verificationNote}
                        </p>
                      )}
                    </div>
                  )}

                  {/* Real-Time Project Quotas & Cost Ceilings */}
                  {quota && (
                    <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-sidebar)] p-4 space-y-3.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                            Live Gemini Project Quotas &amp; Token Ceilings
                          </h3>
                          <p className="text-xs text-[var(--text-secondary)]">
                            Real-time rolling minute, daily, and monthly usage across all active users.
                          </p>
                        </div>
                        <span className="text-[11px] font-medium text-[var(--text-secondary)]">
                          Alert threshold: {serverMetrics?.config.alertThresholdPct ?? 80}%
                        </span>
                      </div>

                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <QuotaProgressBar
                          label="Project Requests / Minute (RPM)"
                          used={quota.projectRpmUsed}
                          limit={quota.projectRpmLimit}
                          remaining={quota.projectRpmRemaining}
                          pct={quota.projectRpmPct}
                          unit="req"
                          warnThreshold={serverMetrics?.config.alertThresholdPct ?? 80}
                        />
                        <QuotaProgressBar
                          label="Project Requests / Day (RPD)"
                          used={quota.projectRpdUsed}
                          limit={quota.projectRpdLimit}
                          remaining={quota.projectRpdRemaining}
                          pct={quota.projectRpdPct}
                          unit="req"
                          warnThreshold={serverMetrics?.config.alertThresholdPct ?? 80}
                        />
                        <QuotaProgressBar
                          label="Project Tokens / Minute (TPM)"
                          used={quota.projectTpmUsed}
                          limit={quota.projectTpmLimit}
                          remaining={quota.projectTpmRemaining}
                          pct={quota.projectTpmPct}
                          unit="tok"
                          warnThreshold={serverMetrics?.config.alertThresholdPct ?? 80}
                        />
                        <QuotaProgressBar
                          label="Project Tokens / Day (TPD)"
                          used={quota.projectTpdUsed}
                          limit={quota.projectTpdLimit}
                          remaining={quota.projectTpdRemaining}
                          pct={quota.projectTpdPct}
                          unit="tok"
                          warnThreshold={serverMetrics?.config.alertThresholdPct ?? 80}
                        />
                        <QuotaProgressBar
                          label="Daily Cost-Protection Token Ceiling"
                          used={quota.dailyCeilingTokensUsed}
                          limit={quota.dailyCeilingTokensLimit}
                          remaining={Math.max(
                            0,
                            quota.dailyCeilingTokensLimit - quota.dailyCeilingTokensUsed
                          )}
                          pct={quota.dailyCeilingPct}
                          unit="tok"
                          warnThreshold={serverMetrics?.config.alertThresholdPct ?? 80}
                        />
                        <QuotaProgressBar
                          label="Monthly Cost-Protection Token Ceiling"
                          used={quota.monthlyCeilingTokensUsed}
                          limit={quota.monthlyCeilingTokensLimit}
                          remaining={Math.max(
                            0,
                            quota.monthlyCeilingTokensLimit - quota.monthlyCeilingTokensUsed
                          )}
                          pct={quota.monthlyCeilingPct}
                          unit="tok"
                          warnThreshold={serverMetrics?.config.alertThresholdPct ?? 80}
                        />
                      </div>
                    </div>
                  )}

                  {/* Dynamic Fair-Use Allocation & Queue Status */}
                  {quota && (
                    <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-sidebar)] p-4 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                          Dynamic Fair-Use Allocation &amp; Traffic Shaping
                        </h3>
                        <span className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-main)] px-2 py-0.5 text-[11px] font-medium capitalize text-[var(--accent)]">
                          Policy: {serverMetrics?.config.fairUsePolicy ?? 'generous'}
                        </span>
                      </div>

                      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6 text-xs tabular-nums">
                        <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] p-2.5">
                          <span className="text-[var(--text-secondary)]">Active Users (5m)</span>
                          <p className="mt-1 text-base font-semibold text-[var(--text-primary)]">
                            {quota.activeUsersLast5Min}
                          </p>
                        </div>
                        <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] p-2.5">
                          <span className="text-[var(--text-secondary)]">Dynamic RPM / User</span>
                          <p className="mt-1 text-base font-semibold text-[var(--accent)]">
                            {quota.dynamicPerUserRpmAllocation}
                          </p>
                        </div>
                        <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] p-2.5">
                          <span className="text-[var(--text-secondary)]">In-Flight / Max</span>
                          <p className="mt-1 text-base font-semibold text-[var(--text-primary)]">
                            {quota.inFlightRequests}/{quota.maxConcurrentRequestsProject}
                          </p>
                        </div>
                        <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] p-2.5">
                          <span className="text-[var(--text-secondary)]">Queued (Served)</span>
                          <p className="mt-1 text-base font-semibold text-[var(--text-primary)]">
                            {quota.queuedRequests} ({quota.totalQueuedRequestsServed})
                          </p>
                        </div>
                        <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] p-2.5">
                          <span className="text-[var(--text-secondary)]">Dupes Prevented</span>
                          <p className="mt-1 text-base font-semibold text-[var(--text-primary)]">
                            {quota.totalDuplicateRequestsBlocked}
                          </p>
                        </div>
                        <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] p-2.5">
                          <span className="text-[var(--text-secondary)]">Abuse Blocked</span>
                          <p className="mt-1 text-base font-semibold text-[var(--text-primary)]">
                            {quota.totalAbuseEventsDetected}
                          </p>
                        </div>
                      </div>

                      {quota.upstreamCooldownUntil && quota.upstreamCooldownUntil > Date.now() && (
                        <div className="rounded-lg border border-[var(--danger)]/40 bg-[var(--danger-soft)] px-3 py-2 text-xs text-[var(--text-primary)]">
                          Upstream Gemini Retry-After cooldown active until{' '}
                          {new Date(quota.upstreamCooldownUntil).toLocaleTimeString()}.
                        </div>
                      )}
                    </div>
                  )}

                  {/* Service Health & Outage Switch */}
                  <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-sidebar)] p-4 space-y-4">
                    <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                      <div>
                        <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                          AI Generation Availability
                        </h3>
                        <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
                          Temporarily pause AI generation during maintenance or upstream provider outages.
                        </p>
                      </div>

                      <button
                        type="button"
                        disabled={isSaving || !serverMetrics}
                        onClick={() => void handleToggleGeneration()}
                        className={`inline-flex h-9 items-center gap-2 rounded-xl px-3.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                          serverMetrics?.config.aiGenerationEnabled
                            ? 'bg-[var(--accent)] text-white hover:bg-[var(--accent-hover)]'
                            : 'bg-[var(--danger)] text-white hover:opacity-90'
                        }`}
                      >
                        <Power className="h-3.5 w-3.5" />
                        <span>
                          {serverMetrics?.config.aiGenerationEnabled
                            ? 'AI Generation Active (Click to Pause)'
                            : 'AI Generation Paused (Click to Resume)'}
                        </span>
                      </button>
                    </div>

                    <div className="grid grid-cols-1 gap-2 border-t border-[var(--border-subtle)] pt-3 text-xs text-[var(--text-secondary)] sm:grid-cols-3 tabular-nums">
                      <div>
                        <span className="font-medium text-[var(--text-primary)]">Version:</span>{' '}
                        v{serverMetrics?.version ?? '4.1.0'}
                      </div>
                      <div>
                        <span className="font-medium text-[var(--text-primary)]">AI Provider:</span>{' '}
                        {serverMetrics?.provider.displayName ?? 'Gemini'} (
                        {serverMetrics?.provider.configured ? 'Configured' : 'Missing Key'})
                      </div>
                      <div>
                        <span className="font-medium text-[var(--text-primary)]">Database:</span>{' '}
                        Cloud Firestore ({serverMetrics?.firebase.projectId ?? 'Connected'})
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* TAB 2: LIMITS & FAIR-USE */}
              {activeTab === 'limits' && formConfig && (
                <form onSubmit={handleSaveConfig} className="space-y-5">
                  {/* Fair-use Policy Selector */}
                  <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-sidebar)] p-4 space-y-3">
                    <div>
                      <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                        Dynamic Fair-Use Allocation Policy
                      </h3>
                      <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
                        Controls how available Gemini project capacity is dynamically shared when multiple users are chatting simultaneously.
                      </p>
                    </div>

                    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                      {(
                        [
                          {
                            id: 'generous',
                            title: 'Generous (Recommended)',
                            desc: 'Maximizes user freedom and smoothly queues spikes instead of interrupting normal chats.',
                          },
                          {
                            id: 'balanced',
                            title: 'Balanced',
                            desc: 'Evenly divides project RPM among active users while preserving generous headroom.',
                          },
                          {
                            id: 'strict',
                            title: 'Strict Protection',
                            desc: 'Tightly guards shared project quota during high-traffic events or low remaining daily budget.',
                          },
                        ] as Array<{ id: FairUsePolicyMode; title: string; desc: string }>
                      ).map((opt) => {
                        const selected = formConfig.fairUsePolicy === opt.id;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() =>
                              setFormConfig((prev) =>
                                prev ? { ...prev, fairUsePolicy: opt.id } : prev
                              )
                            }
                            className={`rounded-xl border p-3 text-left transition-colors ${
                              selected
                                ? 'border-[var(--accent)] bg-[var(--bg-main)] ring-1 ring-[var(--accent)]'
                                : 'border-[var(--border-subtle)] bg-[var(--bg-main)]/60 hover:bg-[var(--bg-hover)]'
                            }`}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-xs font-semibold text-[var(--text-primary)]">
                                {opt.title}
                              </span>
                              {selected && <Check className="h-3.5 w-3.5 text-[var(--accent)]" />}
                            </div>
                            <p className="mt-1 text-[11px] leading-relaxed text-[var(--text-secondary)]">
                              {opt.desc}
                            </p>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Per-User Generous Limits */}
                  <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-sidebar)] p-4 space-y-4">
                    <div>
                      <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                        Generous Per-User Usage Limits
                      </h3>
                      <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
                        Allow natural consecutive messages and extended sessions without interrupting normal users.
                      </p>
                    </div>

                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
                      <div>
                        <label
                          htmlFor="cfg-rpm-user"
                          className="block text-xs font-medium text-[var(--text-primary)]"
                        >
                          Max Requests / Minute (Per User)
                        </label>
                        <input
                          id="cfg-rpm-user"
                          type="number"
                          min={5}
                          max={500}
                          value={formConfig.requestsPerMinutePerUser}
                          onChange={(e) =>
                            updateNumberField('requestsPerMinutePerUser', e.target.value)
                          }
                          className="mt-1.5 h-9 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] px-3 text-sm text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none tabular-nums"
                        />
                      </div>

                      <div>
                        <label
                          htmlFor="cfg-rpd-user"
                          className="block text-xs font-medium text-[var(--text-primary)]"
                        >
                          Max Requests / Day (Per User)
                        </label>
                        <input
                          id="cfg-rpd-user"
                          type="number"
                          min={50}
                          max={100000}
                          value={formConfig.requestsPerDayPerUser}
                          onChange={(e) =>
                            updateNumberField('requestsPerDayPerUser', e.target.value)
                          }
                          className="mt-1.5 h-9 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] px-3 text-sm text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none tabular-nums"
                        />
                      </div>

                      <div>
                        <label
                          htmlFor="cfg-total-user"
                          className="block text-xs font-medium text-[var(--text-primary)]"
                        >
                          Max Requests / User (Rolling Cap)
                        </label>
                        <input
                          id="cfg-total-user"
                          type="number"
                          min={100}
                          max={10000000}
                          value={formConfig.maxRequestsPerUserTotal}
                          onChange={(e) =>
                            updateNumberField('maxRequestsPerUserTotal', e.target.value)
                          }
                          className="mt-1.5 h-9 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] px-3 text-sm text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none tabular-nums"
                        />
                      </div>

                      <div>
                        <label
                          htmlFor="cfg-rpm-ip"
                          className="block text-xs font-medium text-[var(--text-primary)]"
                        >
                          Max Requests / Minute (Per IP)
                        </label>
                        <input
                          id="cfg-rpm-ip"
                          type="number"
                          min={10}
                          max={1000}
                          value={formConfig.requestsPerMinutePerIp}
                          onChange={(e) =>
                            updateNumberField('requestsPerMinutePerIp', e.target.value)
                          }
                          className="mt-1.5 h-9 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] px-3 text-sm text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none tabular-nums"
                        />
                      </div>

                      <div>
                        <label
                          htmlFor="cfg-conc-user"
                          className="block text-xs font-medium text-[var(--text-primary)]"
                        >
                          Max Concurrent Requests / User
                        </label>
                        <input
                          id="cfg-conc-user"
                          type="number"
                          min={1}
                          max={20}
                          value={formConfig.maxConcurrentRequestsPerUser}
                          onChange={(e) =>
                            updateNumberField('maxConcurrentRequestsPerUser', e.target.value)
                          }
                          className="mt-1.5 h-9 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] px-3 text-sm text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none tabular-nums"
                        />
                      </div>
                    </div>
                  </div>

                  {/* Token Budgets */}
                  <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-sidebar)] p-4 space-y-4">
                    <div>
                      <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                        Conversation Context &amp; Output Token Budgets
                      </h3>
                      <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
                        Generous token budgets preserve long multi-turn history, attachments, and detailed long-form replies without unnecessary truncation.
                      </p>
                    </div>

                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                      <div>
                        <label
                          htmlFor="cfg-max-input"
                          className="block text-xs font-medium text-[var(--text-primary)]"
                        >
                          Max Input Tokens (Conversation Context Budget)
                        </label>
                        <input
                          id="cfg-max-input"
                          type="number"
                          min={8000}
                          max={2000000}
                          step={1000}
                          value={formConfig.maxInputTokens}
                          onChange={(e) => updateNumberField('maxInputTokens', e.target.value)}
                          className="mt-1.5 h-9 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] px-3 text-sm text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none tabular-nums"
                        />
                      </div>

                      <div>
                        <label
                          htmlFor="cfg-max-output"
                          className="block text-xs font-medium text-[var(--text-primary)]"
                        >
                          Max Output Tokens (Per AI Response)
                        </label>
                        <input
                          id="cfg-max-output"
                          type="number"
                          min={1024}
                          max={131072}
                          step={512}
                          value={formConfig.maxOutputTokens}
                          onChange={(e) => updateNumberField('maxOutputTokens', e.target.value)}
                          className="mt-1.5 h-9 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] px-3 text-sm text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none tabular-nums"
                        />
                      </div>
                    </div>
                  </div>

                  {/* Project-Wide Quotas & Cost Ceilings */}
                  <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-sidebar)] p-4 space-y-4">
                    <div>
                      <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                        Project-Wide Quota &amp; Cost-Protection Ceilings
                      </h3>
                      <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
                        Match your Gemini API project limits and set daily/monthly token ceilings to prevent runaway usage.
                      </p>
                    </div>

                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
                      <div>
                        <label
                          htmlFor="cfg-proj-rpm"
                          className="block text-xs font-medium text-[var(--text-primary)]"
                        >
                          Project RPM Limit
                        </label>
                        <input
                          id="cfg-proj-rpm"
                          type="number"
                          min={10}
                          max={100000}
                          value={formConfig.projectRpmLimit}
                          onChange={(e) => updateNumberField('projectRpmLimit', e.target.value)}
                          className="mt-1.5 h-9 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] px-3 text-sm text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none tabular-nums"
                        />
                      </div>

                      <div>
                        <label
                          htmlFor="cfg-proj-rpd"
                          className="block text-xs font-medium text-[var(--text-primary)]"
                        >
                          Project RPD Limit
                        </label>
                        <input
                          id="cfg-proj-rpd"
                          type="number"
                          min={200}
                          max={10000000}
                          value={formConfig.projectRpdLimit}
                          onChange={(e) => updateNumberField('projectRpdLimit', e.target.value)}
                          className="mt-1.5 h-9 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] px-3 text-sm text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none tabular-nums"
                        />
                      </div>

                      <div>
                        <label
                          htmlFor="cfg-proj-conc"
                          className="block text-xs font-medium text-[var(--text-primary)]"
                        >
                          Project Max Concurrent Requests
                        </label>
                        <input
                          id="cfg-proj-conc"
                          type="number"
                          min={2}
                          max={250}
                          value={formConfig.maxConcurrentRequestsProject}
                          onChange={(e) =>
                            updateNumberField('maxConcurrentRequestsProject', e.target.value)
                          }
                          className="mt-1.5 h-9 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] px-3 text-sm text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none tabular-nums"
                        />
                      </div>

                      <div>
                        <label
                          htmlFor="cfg-proj-tpm"
                          className="block text-xs font-medium text-[var(--text-primary)]"
                        >
                          Project TPM Limit
                        </label>
                        <input
                          id="cfg-proj-tpm"
                          type="number"
                          min={100000}
                          max={500000000}
                          step={50000}
                          value={formConfig.projectTpmLimit}
                          onChange={(e) => updateNumberField('projectTpmLimit', e.target.value)}
                          className="mt-1.5 h-9 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] px-3 text-sm text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none tabular-nums"
                        />
                      </div>

                      <div>
                        <label
                          htmlFor="cfg-proj-tpd"
                          className="block text-xs font-medium text-[var(--text-primary)]"
                        >
                          Project TPD Limit
                        </label>
                        <input
                          id="cfg-proj-tpd"
                          type="number"
                          min={1000000}
                          max={50000000000}
                          step={1000000}
                          value={formConfig.projectTpdLimit}
                          onChange={(e) => updateNumberField('projectTpdLimit', e.target.value)}
                          className="mt-1.5 h-9 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] px-3 text-sm text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none tabular-nums"
                        />
                      </div>

                      <div>
                        <label
                          htmlFor="cfg-daily-ceiling"
                          className="block text-xs font-medium text-[var(--text-primary)]"
                        >
                          Daily Token Ceiling
                        </label>
                        <input
                          id="cfg-daily-ceiling"
                          type="number"
                          min={500000}
                          max={50000000000}
                          step={1000000}
                          value={formConfig.projectDailyTokenCeiling}
                          onChange={(e) =>
                            updateNumberField('projectDailyTokenCeiling', e.target.value)
                          }
                          className="mt-1.5 h-9 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] px-3 text-sm text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none tabular-nums"
                        />
                      </div>

                      <div className="sm:col-span-2 lg:col-span-3">
                        <label
                          htmlFor="cfg-monthly-ceiling"
                          className="block text-xs font-medium text-[var(--text-primary)]"
                        >
                          Monthly Token Ceiling
                        </label>
                        <input
                          id="cfg-monthly-ceiling"
                          type="number"
                          min={5000000}
                          max={500000000000}
                          step={10000000}
                          value={formConfig.projectMonthlyTokenCeiling}
                          onChange={(e) =>
                            updateNumberField('projectMonthlyTokenCeiling', e.target.value)
                          }
                          className="mt-1.5 h-9 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] px-3 text-sm text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none tabular-nums"
                        />
                      </div>
                    </div>
                  </div>

                  {/* Alerts & Automated Abuse Detection */}
                  <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-sidebar)] p-4 space-y-4">
                    <div>
                      <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                        Usage Alerts &amp; Automated Abuse Protection
                      </h3>
                      <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
                        Abuse detection isolates rapid scripted bursts separately so normal conversational users are never penalized.
                      </p>
                    </div>

                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                      <label className="flex cursor-pointer items-center justify-between rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] px-3 py-2.5 text-xs">
                        <span className="font-medium text-[var(--text-primary)]">
                          Administrator Alerts
                        </span>
                        <input
                          type="checkbox"
                          checked={formConfig.alertsEnabled}
                          onChange={(e) =>
                            setFormConfig((prev) =>
                              prev ? { ...prev, alertsEnabled: e.target.checked } : prev
                            )
                          }
                          className="h-4 w-4 accent-[var(--accent)]"
                        />
                      </label>

                      <label className="flex cursor-pointer items-center justify-between rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] px-3 py-2.5 text-xs">
                        <span className="font-medium text-[var(--text-primary)]">
                          Automated Abuse Guard
                        </span>
                        <input
                          type="checkbox"
                          checked={formConfig.abuseDetectionEnabled}
                          onChange={(e) =>
                            setFormConfig((prev) =>
                              prev ? { ...prev, abuseDetectionEnabled: e.target.checked } : prev
                            )
                          }
                          className="h-4 w-4 accent-[var(--accent)]"
                        />
                      </label>

                      <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] px-3 py-2">
                        <label
                          htmlFor="cfg-alert-threshold"
                          className="block text-[11px] font-medium text-[var(--text-secondary)]"
                        >
                          Alert Threshold (%)
                        </label>
                        <input
                          id="cfg-alert-threshold"
                          type="number"
                          min={50}
                          max={99}
                          value={formConfig.alertThresholdPct}
                          onChange={(e) =>
                            updateNumberField('alertThresholdPct', e.target.value)
                          }
                          className="mt-1 w-full bg-transparent text-sm font-medium text-[var(--text-primary)] focus:outline-none tabular-nums"
                        />
                      </div>
                    </div>
                  </div>

                  {/* Save Bar */}
                  <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-sidebar)] px-4 py-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={isSaving}
                        onClick={() => void handleResetDefaults()}
                        className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] px-3 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-50"
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                        <span>Reset Generous Defaults</span>
                      </button>

                      <button
                        type="button"
                        disabled={isSaving}
                        onClick={() => void handleRestoreCloudPolicy()}
                        className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] px-3 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-50"
                      >
                        <Database className="h-3.5 w-3.5" />
                        <span>Sync Cloud Policy</span>
                      </button>
                    </div>

                    <button
                      type="submit"
                      disabled={isSaving}
                      className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[var(--accent)] px-4 text-xs font-semibold text-white transition-colors hover:bg-[var(--accent-hover)] disabled:opacity-50"
                    >
                      {isSaving ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Check className="h-3.5 w-3.5" />
                      )}
                      <span>Save Configuration</span>
                    </button>
                  </div>
                </form>
              )}

              {/* TAB 3: REPORTS & ALERTS */}
              {activeTab === 'reports' && quota && (
                <div className="space-y-5">
                  {/* Administrator Alerts */}
                  <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-sidebar)] p-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <Bell className="h-4 w-4 text-[var(--accent)]" />
                        <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                          Administrator Quota &amp; Abuse Alerts ({unackCount} active)
                        </h3>
                      </div>
                      {quota.alerts.some((a) => a.acknowledged) && (
                        <button
                          type="button"
                          onClick={() => void handleAcknowledgeAlert(undefined, true)}
                          className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                        >
                          Clear Acknowledged
                        </button>
                      )}
                    </div>

                    {quota.alerts.length === 0 ? (
                      <p className="text-xs text-[var(--text-secondary)]">
                        No active quota warnings, ceiling breaches, or abuse alerts. System is operating within healthy capacity.
                      </p>
                    ) : (
                      <div className="max-h-56 space-y-2 overflow-y-auto">
                        {quota.alerts.map((alert) => (
                          <div
                            key={alert.id}
                            className={`flex items-start justify-between gap-3 rounded-lg border p-3 text-xs ${
                              alert.acknowledged
                                ? 'border-[var(--border-subtle)] bg-[var(--bg-main)]/50 opacity-70'
                                : alert.severity === 'critical'
                                ? 'border-[var(--danger)]/50 bg-[var(--danger-soft)]'
                                : 'border-amber-500/40 bg-[var(--bg-main)]'
                            }`}
                          >
                            <div className="flex items-start gap-2 min-w-0">
                              <ShieldAlert
                                className={`mt-0.5 h-4 w-4 shrink-0 ${
                                  alert.severity === 'critical'
                                    ? 'text-[var(--danger)]'
                                    : 'text-amber-500'
                                }`}
                              />
                              <div className="min-w-0">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="font-semibold text-[var(--text-primary)]">
                                    {alert.title}
                                  </span>
                                  <span className="text-[11px] text-[var(--text-secondary)] tabular-nums">
                                    {new Date(alert.timestamp).toLocaleString()}
                                  </span>
                                </div>
                                <p className="mt-0.5 text-[var(--text-secondary)]">
                                  {alert.message}
                                </p>
                              </div>
                            </div>
                            {!alert.acknowledged && (
                              <button
                                type="button"
                                onClick={() => void handleAcknowledgeAlert(alert.id)}
                                className="shrink-0 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-main)] px-2 py-1 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                              >
                                Acknowledge
                              </button>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Daily Usage Chart & Table */}
                  <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-sidebar)] p-4 space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                          Daily Usage Report (Last 30 Days)
                        </h3>
                        <p className="text-xs text-[var(--text-secondary)]">
                          Aggregate requests, token volume, queuing, and error tracking for {quota.model}.
                        </p>
                      </div>
                      <button
                        type="button"
                        disabled={isExporting}
                        onClick={() => void handleExportReports()}
                        className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] px-3 text-xs font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)] disabled:opacity-50"
                      >
                        {isExporting ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent)]" />
                        ) : (
                          <Download className="h-3.5 w-3.5 text-[var(--accent)]" />
                        )}
                        <span>Export Report (JSON)</span>
                      </button>
                    </div>

                    {dailyChartData.length > 0 && (
                      <div className="h-44 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] p-2">
                        <ResponsiveContainer width="100%" height="100%">
                          <BarChart data={dailyChartData}>
                            <CartesianGrid
                              strokeDasharray="3 3"
                              stroke="var(--border-subtle)"
                              vertical={false}
                            />
                            <XAxis
                              dataKey="date"
                              tick={{ fontSize: 11, fill: 'var(--text-secondary)' }}
                              axisLine={false}
                              tickLine={false}
                            />
                            <YAxis
                              tick={{ fontSize: 11, fill: 'var(--text-secondary)' }}
                              axisLine={false}
                              tickLine={false}
                              width={36}
                            />
                            <Tooltip
                              contentStyle={{
                                backgroundColor: 'var(--bg-sidebar)',
                                borderColor: 'var(--border-subtle)',
                                borderRadius: '0.5rem',
                                fontSize: '12px',
                                color: 'var(--text-primary)',
                              }}
                            />
                            <Bar
                              dataKey="requests"
                              name="AI Requests"
                              fill="var(--accent)"
                              radius={[4, 4, 0, 0]}
                            />
                          </BarChart>
                        </ResponsiveContainer>
                      </div>
                    )}

                    <div className="overflow-x-auto rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)]">
                      <table className="w-full min-w-[600px] text-left text-xs tabular-nums">
                        <thead className="border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)] text-[11px] text-[var(--text-secondary)]">
                          <tr>
                            <th className="px-3 py-2 font-medium">Date (UTC)</th>
                            <th className="px-3 py-2 font-medium">Requests</th>
                            <th className="px-3 py-2 font-medium">Tokens (In / Out)</th>
                            <th className="px-3 py-2 font-medium">Active Users</th>
                            <th className="px-3 py-2 font-medium">Queued</th>
                            <th className="px-3 py-2 font-medium">Rate-Limited</th>
                            <th className="px-3 py-2 font-medium">Errors</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[var(--border-subtle)]">
                          {quota.dailyReports.length === 0 ? (
                            <tr>
                              <td
                                colSpan={7}
                                className="px-3 py-4 text-center text-[var(--text-secondary)]"
                              >
                                No daily usage recorded yet.
                              </td>
                            </tr>
                          ) : (
                            quota.dailyReports.slice(0, 14).map((row) => (
                              <tr key={row.date} className="hover:bg-[var(--bg-hover)]/40">
                                <td className="px-3 py-2 font-mono text-[var(--text-primary)]">
                                  {row.date}
                                </td>
                                <td className="px-3 py-2 font-medium text-[var(--text-primary)]">
                                  {row.requests.toLocaleString()}
                                </td>
                                <td className="px-3 py-2 text-[var(--text-secondary)]">
                                  {formatCompactNumber(row.inputTokens)} /{' '}
                                  {formatCompactNumber(row.outputTokens)}
                                </td>
                                <td className="px-3 py-2 text-[var(--text-primary)]">
                                  {row.uniqueUsers}
                                </td>
                                <td className="px-3 py-2 text-[var(--text-secondary)]">
                                  {row.queuedRequests}
                                </td>
                                <td className="px-3 py-2 text-[var(--text-secondary)]">
                                  {row.rateLimitedRequests}
                                </td>
                                <td className="px-3 py-2 text-[var(--text-secondary)]">
                                  {row.errors}
                                </td>
                              </tr>
                            ))
                          )}
                        </tbody>
                      </table>
                    </div>
                  </div>

                  {/* Monthly Usage Report Table */}
                  <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-sidebar)] p-4 space-y-3">
                    <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                      Monthly Usage Report (Last 12 Months)
                    </h3>
                    <div className="overflow-x-auto rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)]">
                      <table className="w-full min-w-[520px] text-left text-xs tabular-nums">
                        <thead className="border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)] text-[11px] text-[var(--text-secondary)]">
                          <tr>
                            <th className="px-3 py-2 font-medium">Month (UTC)</th>
                            <th className="px-3 py-2 font-medium">Total Requests</th>
                            <th className="px-3 py-2 font-medium">Input Tokens</th>
                            <th className="px-3 py-2 font-medium">Output Tokens</th>
                            <th className="px-3 py-2 font-medium">Total Tokens</th>
                            <th className="px-3 py-2 font-medium">Peak Daily Req</th>
                            <th className="px-3 py-2 font-medium">Errors</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[var(--border-subtle)]">
                          {quota.monthlyReports.length === 0 ? (
                            <tr>
                              <td
                                colSpan={7}
                                className="px-3 py-4 text-center text-[var(--text-secondary)]"
                              >
                                No monthly usage recorded yet.
                              </td>
                            </tr>
                          ) : (
                            quota.monthlyReports.map((row) => (
                              <tr key={row.month} className="hover:bg-[var(--bg-hover)]/40">
                                <td className="px-3 py-2 font-mono text-[var(--text-primary)]">
                                  {row.month}
                                </td>
                                <td className="px-3 py-2 font-medium text-[var(--text-primary)]">
                                  {row.requests.toLocaleString()}
                                </td>
                                <td className="px-3 py-2 text-[var(--text-secondary)]">
                                  {formatCompactNumber(row.inputTokens)}
                                </td>
                                <td className="px-3 py-2 text-[var(--text-secondary)]">
                                  {formatCompactNumber(row.outputTokens)}
                                </td>
                                <td className="px-3 py-2 font-medium text-[var(--text-primary)]">
                                  {formatCompactNumber(row.totalTokens)}
                                </td>
                                <td className="px-3 py-2 text-[var(--text-secondary)]">
                                  {row.peakDailyRequests.toLocaleString()}
                                </td>
                                <td className="px-3 py-2 text-[var(--text-secondary)]">
                                  {row.errors}
                                </td>
                              </tr>
                            ))
                          )}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </div>
              )}

              {/* TAB 4: DIAGNOSTICS & LOGS */}
              {activeTab === 'diagnostics' && (
                <div className="space-y-5">
                  {serverMetrics && (
                    <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-sidebar)] p-4 space-y-3">
                      <div className="flex items-center justify-between">
                        <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                          API &amp; Attachment Reliability Diagnostics
                        </h3>
                        <span className="text-xs text-[var(--text-secondary)] tabular-nums">
                          Avg Latency: {serverMetrics.usage.avgResponseTimeMs ?? 0} ms
                        </span>
                      </div>

                      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 text-xs tabular-nums">
                        <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] p-2.5">
                          <span className="text-[var(--text-secondary)]">Gemini API Errors</span>
                          <p className="mt-1 text-base font-semibold text-[var(--text-primary)]">
                            {serverMetrics.usage.geminiFailures ?? 0}
                          </p>
                        </div>
                        <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] p-2.5">
                          <span className="text-[var(--text-secondary)]">Backend Errors</span>
                          <p className="mt-1 text-base font-semibold text-[var(--text-primary)]">
                            {serverMetrics.usage.backendFailures ?? 0}
                          </p>
                        </div>
                        <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] p-2.5">
                          <span className="text-[var(--text-secondary)]">Attachment Uploads</span>
                          <p className="mt-1 text-base font-semibold text-[var(--text-primary)]">
                            {serverMetrics.usage.totalUploadRequests ?? 0}
                          </p>
                        </div>
                        <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] p-2.5">
                          <span className="text-[var(--text-secondary)]">
                            Attachment Fail Rate
                          </span>
                          <p className="mt-1 text-base font-semibold text-[var(--text-primary)]">
                            {serverMetrics.usage.attachmentFailureRatePct ?? 0}%
                          </p>
                        </div>
                      </div>

                      {serverMetrics.usage.errorCategoryCounts &&
                        Object.keys(serverMetrics.usage.errorCategoryCounts).length > 0 && (
                          <div className="flex flex-wrap gap-1.5 pt-1">
                            {Object.entries(serverMetrics.usage.errorCategoryCounts).map(
                              ([cat, count]) => (
                                <span
                                  key={cat}
                                  className="inline-flex items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-main)] px-2 py-0.5 font-mono text-[11px] text-[var(--text-secondary)]"
                                >
                                  <span>{cat}:</span>
                                  <span className="font-semibold text-[var(--text-primary)]">
                                    {count}
                                  </span>
                                </span>
                              )
                            )}
                          </div>
                        )}
                    </div>
                  )}

                  {/* Backend Errors Log */}
                  <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-sidebar)] p-4 space-y-3">
                    <div className="flex items-center gap-2">
                      <AlertTriangle className="h-4 w-4 text-[var(--text-secondary)]" />
                      <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                        Recent Backend Errors ({serverMetrics?.usage.totalFailedRequests ?? 0}{' '}
                        total)
                      </h3>
                    </div>

                    {!serverMetrics || serverMetrics.usage.recentErrors.length === 0 ? (
                      <p className="text-xs text-[var(--text-secondary)]">
                        No backend errors recorded during this server session.
                      </p>
                    ) : (
                      <div className="max-h-48 overflow-y-auto divide-y divide-[var(--border-subtle)] text-xs">
                        {serverMetrics.usage.recentErrors.map((err) => (
                          <div
                            key={err.id}
                            className="py-2 flex items-start justify-between gap-3"
                          >
                            <div>
                              <span className="font-mono font-medium text-[var(--danger)]">
                                [{err.code}]
                              </span>{' '}
                              <span className="text-[var(--text-primary)]">{err.summary}</span>
                            </div>
                            <span className="shrink-0 text-[11px] text-[var(--text-secondary)] tabular-nums">
                              {new Date(err.timestamp).toLocaleTimeString()}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Privacy-Safe Structured Request Logs */}
                  {serverMetrics?.usage.recentRequestLogs &&
                    serverMetrics.usage.recentRequestLogs.length > 0 && (
                      <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-sidebar)] p-4 space-y-3">
                        <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                          Recent Structured Request Logs (Privacy-Safe)
                        </h3>
                        <div className="max-h-56 overflow-y-auto divide-y divide-[var(--border-subtle)] text-xs font-mono">
                          {serverMetrics.usage.recentRequestLogs.slice(0, 16).map((log) => (
                            <div
                              key={log.requestId}
                              className="py-2 flex flex-wrap items-center justify-between gap-2"
                            >
                              <div className="flex flex-wrap items-center gap-2">
                                <span
                                  className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                                    log.httpStatus >= 400
                                      ? 'bg-[var(--danger-soft)] text-[var(--danger)]'
                                      : 'bg-[var(--bg-main)] text-[var(--accent)]'
                                  }`}
                                >
                                  {log.httpStatus}
                                </span>
                                <span className="text-[var(--text-primary)]">{log.endpoint}</span>
                                <span className="text-[var(--text-secondary)]">
                                  model={log.model}
                                </span>
                                <span className="text-[var(--text-secondary)]">
                                  in={log.estimatedInputTokens}
                                </span>
                                <span className="text-[var(--text-secondary)]">
                                  out={log.estimatedOutputTokens}
                                </span>
                                {log.retryCount > 0 && (
                                  <span className="text-[var(--accent)]">
                                    retries={log.retryCount}
                                  </span>
                                )}
                                {typeof log.queuedWaitMs === 'number' && log.queuedWaitMs > 0 && (
                                  <span className="rounded bg-[var(--bg-main)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)]">
                                    queued={log.queuedWaitMs}ms
                                  </span>
                                )}
                              </div>
                              <span className="text-[11px] text-[var(--text-secondary)] tabular-nums">
                                {log.durationMs}ms
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  {/* Admin Security & Access Audit Log */}
                  <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-sidebar)] p-4 space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <ShieldCheck className="h-4 w-4 text-[var(--accent)]" />
                        <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                          Administrator Security &amp; Access Audit Log
                        </h3>
                      </div>
                      <span className="text-[11px] text-[var(--text-secondary)]">
                        Privileged actions &amp; rejected unauthorized attempts
                      </span>
                    </div>

                    {!serverMetrics?.auditLogs || serverMetrics.auditLogs.length === 0 ? (
                      <p className="text-xs text-[var(--text-secondary)]">
                        No administrative audit events recorded yet.
                      </p>
                    ) : (
                      <div className="max-h-56 overflow-y-auto divide-y divide-[var(--border-subtle)] text-xs font-mono">
                        {serverMetrics.auditLogs.slice(0, 20).map((entry) => (
                          <div
                            key={entry.id}
                            className="py-2 flex flex-wrap items-center justify-between gap-2"
                          >
                            <div className="flex flex-wrap items-center gap-2 min-w-0">
                              <span
                                className={`rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase ${
                                  entry.outcome === 'denied'
                                    ? 'bg-[var(--danger-soft)] text-[var(--danger)]'
                                    : 'bg-[var(--bg-main)] text-[var(--accent)]'
                                }`}
                              >
                                {entry.outcome}
                              </span>
                              <span className="font-semibold text-[var(--text-primary)]">
                                {entry.action}
                              </span>
                              <span className="text-[var(--text-secondary)]">
                                {entry.method} {entry.endpoint}
                              </span>
                              <span className="text-[var(--text-secondary)]">
                                actor={entry.maskedEmail} ({entry.signInProvider})
                              </span>
                              {entry.reason && (
                                <span className="text-[var(--danger)]">
                                  reason={entry.reason}
                                </span>
                              )}
                              {entry.details && (
                                <span className="text-[var(--text-secondary)]">
                                  {entry.details}
                                </span>
                              )}
                            </div>
                            <span className="text-[11px] text-[var(--text-secondary)] tabular-nums">
                              {new Date(entry.timestamp).toLocaleTimeString()}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
