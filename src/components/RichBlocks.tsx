import React, { useEffect, useMemo, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  ArrowRight,
  Check,
  CheckCircle2,
  HelpCircle,
  RotateCcw,
} from 'lucide-react';
import { useTheme } from '../context/ThemeProvider';
import type {
  BadgeBlockData,
  BadgeColor,
  CardBlockData,
  ChartBlockData,
  ChecklistBlockData,
  ChecklistItemData,
  FollowUpBlockData,
  ProgressBlockData,
  TimelineBlockData,
} from '../types/richResponse';

// Semantic theme-aware badge styling (Light + Dark modes)
const BADGE_COLOR_CLASSES: Record<BadgeColor, string> = {
  green:
    'bg-emerald-500/12 text-emerald-700 dark:bg-emerald-500/18 dark:text-emerald-300 border-emerald-500/25',
  blue:
    'bg-sky-500/12 text-sky-700 dark:bg-sky-500/18 dark:text-sky-300 border-sky-500/25',
  purple:
    'bg-purple-500/12 text-purple-700 dark:bg-purple-500/18 dark:text-purple-300 border-purple-500/25',
  orange:
    'bg-amber-500/12 text-amber-700 dark:bg-amber-500/18 dark:text-amber-300 border-amber-500/25',
  red:
    'bg-rose-500/12 text-rose-700 dark:bg-rose-500/18 dark:text-rose-300 border-rose-500/25',
  grey:
    'bg-neutral-500/12 text-neutral-700 dark:bg-neutral-400/16 dark:text-neutral-300 border-neutral-500/25',
};

const BAR_FILL_COLORS: Record<BadgeColor, string> = {
  blue: '#0284c7',
  purple: '#9333ea',
  green: '#0d9488',
  orange: '#d97706',
  red: '#e11d48',
  grey: '#71717a',
};

const CHART_PALETTE = ['#0d9488', '#0284c7', '#8b5cf6', '#d97706', '#e11d48', '#64748b'];

export function ColouredBadge({
  label,
  color = 'blue',
  className = '',
}: {
  label: string;
  color?: BadgeColor;
  className?: string;
}) {
  return (
    <span
      className={`inline-flex items-center rounded-md border px-2 py-0.5 text-xs font-medium leading-tight whitespace-nowrap shrink-0 ${BADGE_COLOR_CLASSES[color]} ${className}`}
    >
      {label}
    </span>
  );
}

export function BadgeListBlock({ block }: { block: BadgeBlockData }) {
  return (
    <div className="my-3 flex flex-wrap items-center gap-2" role="list" aria-label="Highlights">
      {block.items.map((item, idx) => (
        <ColouredBadge key={`${item.label}-${idx}`} label={item.label} color={item.color} />
      ))}
    </div>
  );
}

export function InfoCardBlock({ block }: { block: CardBlockData }) {
  return (
    <section
      aria-label={block.title}
      className="my-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-sidebar)] p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h4 className="m-0 text-[0.95rem] font-semibold text-[var(--text-primary)]">
            {block.title}
          </h4>
          {block.subtitle && (
            <p className="m-0 mt-0.5 text-xs text-[var(--text-secondary)]">{block.subtitle}</p>
          )}
        </div>
        {block.badge && (
          <ColouredBadge label={block.badge} color={block.badgeColor || 'blue'} />
        )}
      </div>

      {block.content && (
        <p className="m-0 mt-2.5 text-sm leading-relaxed text-[var(--text-primary)]">
          {block.content}
        </p>
      )}

      {block.items && block.items.length > 0 && (
        <ul className="m-0 mt-2.5 space-y-1.5 pl-4 text-sm text-[var(--text-primary)] list-disc">
          {block.items.map((item, idx) => (
            <li key={idx} className="leading-relaxed">
              {item}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function formatNumber(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(1).replace(/\.0$/, '');
}

export function ProgressBreakdownBlock({ block }: { block: ProgressBlockData }) {
  const total = useMemo(() => {
    const sum = block.items.reduce((acc, it) => acc + it.value, 0);
    return block.total && block.total >= sum && block.total > 0 ? block.total : sum;
  }, [block.items, block.total]);

  const unitSuffix = block.unit ? ` ${block.unit}` : '';

  return (
    <section
      aria-label={block.title}
      className="my-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-sidebar)] p-4 space-y-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h4 className="m-0 text-[0.95rem] font-semibold text-[var(--text-primary)]">
            {block.title}
          </h4>
          {block.subtitle && (
            <p className="m-0 mt-0.5 text-xs text-[var(--text-secondary)]">{block.subtitle}</p>
          )}
        </div>
        {total > 0 && (
          <ColouredBadge
            label={`Total — ${formatNumber(total)}${unitSuffix}`}
            color="blue"
          />
        )}
      </div>

      {/* Stacked multi-segment distribution bar */}
      {total > 0 && block.items.length > 1 && (
        <div
          className="flex h-2.5 w-full overflow-hidden rounded-full bg-[var(--bg-hover)]"
          aria-hidden="true"
        >
          {block.items.map((item, idx) => {
            const pct = Math.min(100, Math.max(0, (item.value / total) * 100));
            const fill = BAR_FILL_COLORS[item.color || 'blue'];
            return (
              <div
                key={`${item.label}-${idx}`}
                style={{ width: `${pct}%`, backgroundColor: fill }}
                className="h-full transition-all duration-200 first:rounded-l-full last:rounded-r-full"
              />
            );
          })}
        </div>
      )}

      {/* Individual dynamically calculated progress rows */}
      <div className="space-y-3">
        {block.items.map((item, idx) => {
          const pct = total > 0 ? Math.min(100, Math.max(0, Math.round((item.value / total) * 100))) : 0;
          const fill = BAR_FILL_COLORS[item.color || 'blue'];

          return (
            <div key={`${item.label}-${idx}`} className="space-y-1.5">
              <div className="flex items-baseline justify-between gap-2 text-xs">
                <div className="min-w-0">
                  <span className="font-medium text-[var(--text-primary)]">
                    {item.label}
                  </span>
                  {item.description && (
                    <span className="ml-1.5 text-[var(--text-secondary)]">
                      · {item.description}
                    </span>
                  )}
                </div>
                <span className="shrink-0 font-mono text-xs text-[var(--text-secondary)] tabular-nums">
                  {formatNumber(item.value)}
                  {unitSuffix} ({pct}%)
                </span>
              </div>
              <div
                role="progressbar"
                aria-label={item.label}
                aria-valuenow={pct}
                aria-valuemin={0}
                aria-valuemax={100}
                className="h-2 w-full overflow-hidden rounded-full bg-[var(--bg-hover)]"
              >
                <div
                  style={{ width: `${pct}%`, backgroundColor: fill }}
                  className="h-full rounded-full transition-all duration-200"
                />
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}

export function ChartBlock({ block }: { block: ChartBlockData }) {
  const { resolvedTheme } = useTheme();
  const axisColor = resolvedTheme === 'dark' ? '#a1a1aa' : '#6b7280';
  const gridColor = resolvedTheme === 'dark' ? '#383838' : '#e5e7eb';
  const tooltipBg = resolvedTheme === 'dark' ? '#171717' : '#ffffff';
  const tooltipBorder = resolvedTheme === 'dark' ? '#383838' : '#e5e7eb';
  const textColor = resolvedTheme === 'dark' ? '#ececec' : '#202123';
  const unitSuffix = block.unit ? ` ${block.unit}` : '';

  const hasSecondary = block.data.some((d) => typeof d.secondaryValue === 'number');

  return (
    <section
      aria-label={block.title}
      className="my-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-sidebar)] p-4"
    >
      <div className="mb-3">
        <h4 className="m-0 text-[0.95rem] font-semibold text-[var(--text-primary)]">
          {block.title}
        </h4>
        {block.description && (
          <p className="m-0 mt-0.5 text-xs text-[var(--text-secondary)]">
            {block.description}
          </p>
        )}
      </div>

      <div
        className="h-64 w-full min-w-0"
        role="img"
        aria-label={`${block.title} chart with ${block.data.length} data points`}
      >
        <ResponsiveContainer width="100%" height="100%">
          {block.chartType === 'line' ? (
            <LineChart data={block.data} margin={{ top: 10, right: 16, left: -12, bottom: 5 }}>
              <CartesianGrid strokeDasharray="3 3" stroke={gridColor} />
              <XAxis
                dataKey="name"
                tick={{ fill: axisColor, fontSize: 11 }}
                stroke={gridColor}
              />
              <YAxis
                tick={{ fill: axisColor, fontSize: 11 }}
                stroke={gridColor}
              />
              <Tooltip
                contentStyle={{
                  backgroundColor: tooltipBg,
                  borderColor: tooltipBorder,
                  borderRadius: '0.625rem',
                  color: textColor,
                  fontSize: '12px',
                }}
                formatter={(value: unknown) => [`${String(value ?? '')}${unitSuffix}`, block.primaryLabel || 'Value']}
              />
              <Legend wrapperStyle={{ fontSize: '12px' }} />
              <Line
                type="monotone"
                dataKey="value"
                name={block.primaryLabel || 'Value'}
                stroke="#0d9488"
                strokeWidth={2.5}
                dot={{ r: 4, fill: '#0d9488' }}
              />
              {hasSecondary && (
                <Line
                  type="monotone"
                  dataKey="secondaryValue"
                  name={block.secondaryLabel || 'Comparison'}
                  stroke="#0284c7"
                  strokeWidth={2.5}
                  dot={{ r: 4, fill: '#0284c7' }}
                />
              )}
            </LineChart>
          ) : block.chartType === 'pie' ? (
            <PieChart>
              <Pie
                data={block.data}
                dataKey="value"
                nameKey="name"
                cx="50%"
                cy="50%"
                outerRadius={82}
                innerRadius={38}
                paddingAngle={2}
                label={({ name, percent }: { name?: string; percent?: number }) =>
                  `${name ?? ''} (${Math.round((percent || 0) * 100)}%)`
                }
                labelLine={false}
              >
                {block.data.map((_, index) => (
                  <Cell
                    key={`cell-${index}`}
                    fill={CHART_PALETTE[index % CHART_PALETTE.length]}
                  />
                ))}
              </Pie>
              <Tooltip
                contentStyle={{
                  backgroundColor: tooltipBg,
                  borderColor: tooltipBorder,
                  borderRadius: '0.625rem',
                  color: textColor,
                  fontSize: '12px',
                }}
                formatter={(value: unknown) => [`${String(value ?? '')}${unitSuffix}`, block.primaryLabel || 'Value']}
              />
              <Legend wrapperStyle={{ fontSize: '12px' }} />
            </PieChart>
          ) : (
            <BarChart data={block.data} margin={{ top: 10, right: 16, left: -12, bottom: 5 }}>
              <CartesianGrid strokeDasharray="3 3" stroke={gridColor} />
              <XAxis
                dataKey="name"
                tick={{ fill: axisColor, fontSize: 11 }}
                stroke={gridColor}
              />
              <YAxis
                tick={{ fill: axisColor, fontSize: 11 }}
                stroke={gridColor}
              />
              <Tooltip
                contentStyle={{
                  backgroundColor: tooltipBg,
                  borderColor: tooltipBorder,
                  borderRadius: '0.625rem',
                  color: textColor,
                  fontSize: '12px',
                }}
                formatter={(value: unknown) => [`${String(value ?? '')}${unitSuffix}`, block.primaryLabel || 'Value']}
              />
              {hasSecondary && <Legend wrapperStyle={{ fontSize: '12px' }} />}
              <Bar
                dataKey="value"
                name={block.primaryLabel || 'Value'}
                radius={[6, 6, 0, 0]}
              >
                {block.data.map((_, index) => (
                  <Cell
                    key={`bar-cell-${index}`}
                    fill={
                      hasSecondary
                        ? '#0d9488'
                        : CHART_PALETTE[index % CHART_PALETTE.length]
                    }
                  />
                ))}
              </Bar>
              {hasSecondary && (
                <Bar
                  dataKey="secondaryValue"
                  name={block.secondaryLabel || 'Comparison'}
                  fill="#0284c7"
                  radius={[6, 6, 0, 0]}
                />
              )}
            </BarChart>
          )}
        </ResponsiveContainer>
      </div>
    </section>
  );
}

export function TimelineBlock({ block }: { block: TimelineBlockData }) {
  return (
    <section
      aria-label={block.title}
      className="my-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-sidebar)] p-4"
    >
      <div className="mb-4">
        <h4 className="m-0 text-[0.95rem] font-semibold text-[var(--text-primary)]">
          {block.title}
        </h4>
        {block.subtitle && (
          <p className="m-0 mt-0.5 text-xs text-[var(--text-secondary)]">{block.subtitle}</p>
        )}
      </div>

      <ol className="m-0 list-none space-y-0 p-0">
        {block.steps.map((step, idx) => {
          const isLast = idx === block.steps.length - 1;
          return (
            <li key={`${step.title}-${idx}`} className="relative flex gap-3.5">
              {/* Vertical connector line */}
              <div className="flex flex-col items-center">
                <div
                  className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full border text-xs font-semibold tabular-nums ${
                    step.completed
                      ? 'border-[var(--accent)] bg-[var(--accent)] text-white'
                      : 'border-[var(--border-strong)] bg-[var(--bg-main)] text-[var(--text-primary)]'
                  }`}
                >
                  {step.completed ? <Check className="h-3.5 w-3.5" /> : idx + 1}
                </div>
                {!isLast && (
                  <div
                    className="my-1 w-px flex-1 bg-[var(--border-subtle)]"
                    aria-hidden="true"
                  />
                )}
              </div>

              {/* Step Content */}
              <div className={`min-w-0 flex-1 ${isLast ? 'pb-1' : 'pb-5'}`}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h5 className="m-0 text-sm font-semibold text-[var(--text-primary)]">
                    {step.title}
                  </h5>
                  <div className="flex items-center gap-1.5">
                    {step.period && (
                      <span className="text-xs font-medium text-[var(--text-secondary)] tabular-nums">
                        {step.period}
                      </span>
                    )}
                    {step.badge && (
                      <ColouredBadge
                        label={step.badge}
                        color={step.badgeColor || 'purple'}
                      />
                    )}
                  </div>
                </div>
                {step.description && (
                  <p className="m-0 mt-1 text-xs leading-relaxed text-[var(--text-secondary)]">
                    {step.description}
                  </p>
                )}
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

interface InteractiveChecklistBlockProps {
  block: ChecklistBlockData;
  storageKeyPrefix?: string;
  onPersistItems?: (updatedItems: ChecklistItemData[]) => void;
}

export function InteractiveChecklistBlock({
  block,
  storageKeyPrefix,
  onPersistItems,
}: InteractiveChecklistBlockProps) {
  const localCacheKey = storageKeyPrefix
    ? `nexgpt_checklist_${storageKeyPrefix}_${block.id}`
    : null;

  const [items, setItems] = useState<ChecklistItemData[]>(() => {
    if (localCacheKey) {
      try {
        const cached = localStorage.getItem(localCacheKey);
        if (cached) {
          const parsedMap = JSON.parse(cached) as Record<string, boolean>;
          if (parsedMap && typeof parsedMap === 'object') {
            return block.items.map((it) => ({
              ...it,
              checked:
                typeof parsedMap[it.id] === 'boolean' ? parsedMap[it.id] : it.checked,
            }));
          }
        }
      } catch {
        // Ignore storage read errors
      }
    }
    return block.items;
  });

  // Sync with incoming Firestore message changes
  useEffect(() => {
    setItems((current) => {
      if (localCacheKey) {
        try {
          const cached = localStorage.getItem(localCacheKey);
          if (cached) {
            const parsedMap = JSON.parse(cached) as Record<string, boolean>;
            return block.items.map((it) => ({
              ...it,
              checked:
                typeof parsedMap[it.id] === 'boolean' ? parsedMap[it.id] : it.checked,
            }));
          }
        } catch {
          // Ignore
        }
      }
      // Preserve existing item check states if lengths match
      if (current.length === block.items.length) {
        return block.items.map((it, i) => ({
          ...it,
          checked: it.checked || current[i]?.checked || false,
        }));
      }
      return block.items;
    });
  }, [block.items, localCacheKey]);

  const completedCount = useMemo(
    () => items.filter((item) => item.checked).length,
    [items]
  );
  const totalCount = items.length;
  const percentage =
    totalCount > 0 ? Math.round((completedCount / totalCount) * 100) : 0;

  const saveAndNotify = (nextItems: ChecklistItemData[]) => {
    setItems(nextItems);
    if (localCacheKey) {
      try {
        const stateMap: Record<string, boolean> = {};
        nextItems.forEach((it) => {
          stateMap[it.id] = it.checked;
        });
        localStorage.setItem(localCacheKey, JSON.stringify(stateMap));
      } catch {
        // Ignore
      }
    }
    onPersistItems?.(nextItems);
  };

  const handleToggleItem = (id: string) => {
    const next = items.map((it) =>
      it.id === id ? { ...it, checked: !it.checked } : it
    );
    saveAndNotify(next);
  };

  const handleReset = () => {
    const next = items.map((it) => ({ ...it, checked: false }));
    saveAndNotify(next);
  };

  return (
    <section
      aria-label={block.title}
      className="my-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-sidebar)] p-4 space-y-3.5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h4 className="m-0 text-[0.95rem] font-semibold text-[var(--text-primary)]">
            {block.title}
          </h4>
          {block.subtitle && (
            <p className="m-0 mt-0.5 text-xs text-[var(--text-secondary)]">
              {block.subtitle}
            </p>
          )}
        </div>

        <div className="flex items-center gap-2">
          <ColouredBadge
            label={`${completedCount}/${totalCount} completed (${percentage}%)`}
            color={percentage === 100 ? 'green' : 'purple'}
          />
          {completedCount > 0 && (
            <button
              type="button"
              onClick={handleReset}
              aria-label="Reset checklist"
              title="Reset checklist"
              className="inline-flex h-7 items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-main)] px-2 text-[11px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <RotateCcw className="h-3 w-3" />
              <span>Reset</span>
            </button>
          )}
        </div>
      </div>

      {/* Progress Bar */}
      <div
        role="progressbar"
        aria-label={`${block.title} completion progress`}
        aria-valuenow={percentage}
        aria-valuemin={0}
        aria-valuemax={100}
        className="h-2 w-full overflow-hidden rounded-full bg-[var(--bg-hover)]"
      >
        <div
          style={{ width: `${percentage}%` }}
          className="h-full rounded-full bg-[var(--accent)] transition-all duration-200"
        />
      </div>

      {/* Interactive Checklist Items */}
      <div className="space-y-1.5" role="group" aria-label={block.title}>
        {items.map((item) => (
          <button
            key={item.id}
            type="button"
            role="checkbox"
            aria-checked={item.checked}
            onClick={() => handleToggleItem(item.id)}
            className={`flex min-h-[42px] w-full items-center gap-3 rounded-lg border px-3 py-2 text-left text-sm transition-colors ${
              item.checked
                ? 'border-[var(--accent)]/30 bg-[var(--accent-soft)] text-[var(--text-secondary)]'
                : 'border-[var(--border-subtle)] bg-[var(--bg-main)] text-[var(--text-primary)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)]'
            }`}
          >
            <span
              className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-md border transition-colors ${
                item.checked
                  ? 'border-[var(--accent)] bg-[var(--accent)] text-white'
                  : 'border-[var(--border-strong)] bg-transparent'
              }`}
            >
              {item.checked && <Check className="h-3.5 w-3.5 stroke-[2.75]" />}
            </span>
            <span className={`flex-1 leading-snug ${item.checked ? 'line-through' : ''}`}>
              {item.text}
            </span>
            {item.checked && (
              <CheckCircle2 className="h-4 w-4 shrink-0 text-[var(--accent)]" />
            )}
          </button>
        ))}
      </div>
    </section>
  );
}

export function FollowUpBlock({
  block,
  onSelectSuggestion,
}: {
  block: FollowUpBlockData;
  onSelectSuggestion?: (prompt: string) => void;
}) {
  return (
    <section
      aria-label="Follow-up question"
      className="my-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-sidebar)] p-4 space-y-3"
    >
      <div className="flex items-start gap-2.5">
        <HelpCircle className="mt-0.5 h-4.5 w-4.5 shrink-0 text-[var(--accent)]" />
        <p className="m-0 text-sm font-medium leading-relaxed text-[var(--text-primary)]">
          {block.question}
        </p>
      </div>

      {block.suggestions && block.suggestions.length > 0 && onSelectSuggestion && (
        <div className="flex flex-wrap items-center gap-2 pl-7">
          {block.suggestions.map((suggestion, idx) => (
            <button
              key={`${suggestion}-${idx}`}
              type="button"
              onClick={() => onSelectSuggestion(suggestion)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--accent)] hover:bg-[var(--accent-soft)]"
            >
              <span>{suggestion}</span>
              <ArrowRight className="h-3 w-3 text-[var(--accent)]" />
            </button>
          ))}
        </div>
      )}
    </section>
  );
}
