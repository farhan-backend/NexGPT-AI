export type BadgeColor = 'green' | 'blue' | 'purple' | 'orange' | 'red' | 'grey';

export interface BadgeItem {
  label: string;
  color: BadgeColor;
}

export interface BadgeBlockData {
  type: 'badge';
  items: BadgeItem[];
}

export interface CardBlockData {
  type: 'card';
  title: string;
  subtitle?: string;
  badge?: string;
  badgeColor?: BadgeColor;
  content?: string;
  items?: string[];
}

export interface ProgressItemData {
  label: string;
  value: number;
  color?: BadgeColor;
  description?: string;
}

export interface ProgressBlockData {
  type: 'progress';
  title: string;
  subtitle?: string;
  unit?: string;
  total?: number;
  items: ProgressItemData[];
}

export type SupportedChartType = 'bar' | 'line' | 'pie' | 'comparison' | 'progress';

export interface ChartDataPoint {
  name: string;
  value: number;
  secondaryValue?: number;
}

export interface ChartBlockData {
  type: 'chart';
  chartType: SupportedChartType;
  title: string;
  description?: string;
  unit?: string;
  primaryLabel?: string;
  secondaryLabel?: string;
  data: ChartDataPoint[];
}

export interface TimelineStepData {
  title: string;
  period?: string;
  description: string;
  badge?: string;
  badgeColor?: BadgeColor;
  completed?: boolean;
}

export interface TimelineBlockData {
  type: 'timeline';
  title: string;
  subtitle?: string;
  steps: TimelineStepData[];
}

export interface ChecklistItemData {
  id: string;
  text: string;
  checked: boolean;
}

export interface ChecklistBlockData {
  type: 'checklist';
  id: string;
  title: string;
  subtitle?: string;
  items: ChecklistItemData[];
}

export interface FollowUpBlockData {
  type: 'follow_up';
  question: string;
  suggestions?: string[];
}

export interface ParagraphBlockData {
  type: 'paragraph';
  text: string;
}

export interface HeadingBlockData {
  type: 'heading';
  level?: 1 | 2 | 3;
  text: string;
}

export interface ListBlockData {
  type: 'list';
  ordered?: boolean;
  items: string[];
}

export interface TableBlockData {
  type: 'table';
  headers: string[];
  rows: string[][];
}

export interface CodeBlockData {
  type: 'code';
  language?: string;
  code: string;
}

export interface MathBlockData {
  type: 'math';
  expression: string;
}

export interface QuoteBlockData {
  type: 'quote';
  text: string;
}

export type RichUIBlock =
  | BadgeBlockData
  | CardBlockData
  | ProgressBlockData
  | ChartBlockData
  | TimelineBlockData
  | ChecklistBlockData
  | FollowUpBlockData
  | ParagraphBlockData
  | HeadingBlockData
  | ListBlockData
  | TableBlockData
  | CodeBlockData
  | MathBlockData
  | QuoteBlockData;

const VALID_COLORS = new Set<BadgeColor>(['green', 'blue', 'purple', 'orange', 'red', 'grey']);

export function normalizeBadgeColor(raw: unknown, fallback: BadgeColor = 'blue'): BadgeColor {
  if (typeof raw === 'string') {
    const lower = raw.trim().toLowerCase();
    if (VALID_COLORS.has(lower as BadgeColor)) return lower as BadgeColor;
    if (lower === 'gray' || lower === 'neutral') return 'grey';
    if (lower === 'emerald' || lower === 'teal' || lower === 'success') return 'green';
    if (lower === 'amber' || lower === 'yellow' || lower === 'warning') return 'orange';
    if (lower === 'danger' || lower === 'crimson') return 'red';
    if (lower === 'violet' || lower === 'indigo') return 'purple';
  }
  return fallback;
}

export function validateAndParseRichBlock(rawJson: string): RichUIBlock | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return null;
  }

  if (!parsed || typeof parsed !== 'object') return null;
  const obj = parsed as Record<string, unknown>;
  const type = typeof obj.type === 'string' ? obj.type.trim().toLowerCase() : '';

  switch (type) {
    case 'badge':
    case 'badges': {
      if (!Array.isArray(obj.items)) return null;
      const items: BadgeItem[] = obj.items
        .map((it): BadgeItem | null => {
          if (!it || typeof it !== 'object') return null;
          const itemObj = it as Record<string, unknown>;
          const label = typeof itemObj.label === 'string' ? itemObj.label.trim() : '';
          if (!label) return null;
          return {
            label: label.slice(0, 80),
            color: normalizeBadgeColor(itemObj.color, 'blue'),
          };
        })
        .filter((x): x is BadgeItem => x !== null);
      if (items.length === 0) return null;
      return { type: 'badge', items };
    }

    case 'card': {
      const title = typeof obj.title === 'string' ? obj.title.trim() : '';
      const content = typeof obj.content === 'string' ? obj.content.trim() : undefined;
      const items = Array.isArray(obj.items)
        ? obj.items
            .filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
            .map((x) => x.trim())
        : undefined;
      if (!title && !content && (!items || items.length === 0)) return null;
      return {
        type: 'card',
        title: title || 'Key Information',
        subtitle: typeof obj.subtitle === 'string' ? obj.subtitle.trim() : undefined,
        badge: typeof obj.badge === 'string' ? obj.badge.trim() : undefined,
        badgeColor: normalizeBadgeColor(obj.badgeColor, 'blue'),
        content,
        items,
      };
    }

    case 'progress': {
      if (!Array.isArray(obj.items)) return null;
      const items: ProgressItemData[] = obj.items
        .map((it, idx): ProgressItemData | null => {
          if (!it || typeof it !== 'object') return null;
          const itemObj = it as Record<string, unknown>;
          const label = typeof itemObj.label === 'string' ? itemObj.label.trim() : '';
          const value = Number(itemObj.value);
          if (!label || !Number.isFinite(value) || value < 0) return null;
          const defaultPalette: BadgeColor[] = ['blue', 'purple', 'green', 'orange', 'red', 'grey'];
          return {
            label,
            value,
            color: normalizeBadgeColor(
              itemObj.color,
              defaultPalette[idx % defaultPalette.length]
            ),
            description:
              typeof itemObj.description === 'string' ? itemObj.description.trim() : undefined,
          };
        })
        .filter((x): x is ProgressItemData => x !== null);
      if (items.length === 0) return null;

      const computedTotal = items.reduce((acc, item) => acc + item.value, 0);
      const explicitTotal = Number(obj.total);
      const total =
        Number.isFinite(explicitTotal) && explicitTotal >= computedTotal && explicitTotal > 0
          ? explicitTotal
          : computedTotal;

      return {
        type: 'progress',
        title:
          typeof obj.title === 'string' && obj.title.trim()
            ? obj.title.trim()
            : '📊 Breakdown',
        subtitle: typeof obj.subtitle === 'string' ? obj.subtitle.trim() : undefined,
        unit: typeof obj.unit === 'string' ? obj.unit.trim() : '',
        total,
        items,
      };
    }

    case 'chart': {
      if (!Array.isArray(obj.data)) return null;
      const data: ChartDataPoint[] = obj.data
        .map((pt): ChartDataPoint | null => {
          if (!pt || typeof pt !== 'object') return null;
          const ptObj = pt as Record<string, unknown>;
          const name =
            typeof ptObj.name === 'string'
              ? ptObj.name.trim()
              : typeof ptObj.label === 'string'
              ? ptObj.label.trim()
              : '';
          const value = Number(ptObj.value);
          if (!name || !Number.isFinite(value)) return null;
          const secondary = Number(ptObj.secondaryValue);
          return {
            name: name.slice(0, 48),
            value,
            secondaryValue: Number.isFinite(secondary) ? secondary : undefined,
          };
        })
        .filter((x): x is ChartDataPoint => x !== null);

      if (data.length === 0) return null;

      const rawChartType =
        typeof obj.chartType === 'string' ? obj.chartType.trim().toLowerCase() : 'bar';
      const chartType: SupportedChartType =
        rawChartType === 'line' ||
        rawChartType === 'pie' ||
        rawChartType === 'comparison' ||
        rawChartType === 'progress'
          ? rawChartType
          : 'bar';

      return {
        type: 'chart',
        chartType,
        title:
          typeof obj.title === 'string' && obj.title.trim()
            ? obj.title.trim()
            : '📊 Data Overview',
        description:
          typeof obj.description === 'string' ? obj.description.trim() : undefined,
        unit: typeof obj.unit === 'string' ? obj.unit.trim() : '',
        primaryLabel:
          typeof obj.primaryLabel === 'string' ? obj.primaryLabel.trim() : 'Value',
        secondaryLabel:
          typeof obj.secondaryLabel === 'string'
            ? obj.secondaryLabel.trim()
            : 'Comparison',
        data,
      };
    }

    case 'timeline': {
      if (!Array.isArray(obj.steps)) return null;
      const steps: TimelineStepData[] = obj.steps
        .map((st): TimelineStepData | null => {
          if (!st || typeof st !== 'object') return null;
          const stObj = st as Record<string, unknown>;
          const title = typeof stObj.title === 'string' ? stObj.title.trim() : '';
          const description =
            typeof stObj.description === 'string' ? stObj.description.trim() : '';
          if (!title && !description) return null;
          return {
            title: title || 'Step',
            period:
              typeof stObj.period === 'string'
                ? stObj.period.trim()
                : typeof stObj.date === 'string'
                ? stObj.date.trim()
                : undefined,
            description,
            badge: typeof stObj.badge === 'string' ? stObj.badge.trim() : undefined,
            badgeColor: normalizeBadgeColor(stObj.badgeColor, 'purple'),
            completed: Boolean(stObj.completed),
          };
        })
        .filter((x): x is TimelineStepData => x !== null);
      if (steps.length === 0) return null;

      return {
        type: 'timeline',
        title:
          typeof obj.title === 'string' && obj.title.trim()
            ? obj.title.trim()
            : '🗓️ Step-by-Step Plan',
        subtitle: typeof obj.subtitle === 'string' ? obj.subtitle.trim() : undefined,
        steps,
      };
    }

    case 'checklist': {
      if (!Array.isArray(obj.items)) return null;
      const items: ChecklistItemData[] = obj.items
        .map((it, idx): ChecklistItemData | null => {
          if (typeof it === 'string' && it.trim()) {
            return {
              id: `item-${idx + 1}`,
              text: it.trim(),
              checked: false,
            };
          }
          if (!it || typeof it !== 'object') return null;
          const itObj = it as Record<string, unknown>;
          const text =
            typeof itObj.text === 'string'
              ? itObj.text.trim()
              : typeof itObj.label === 'string'
              ? itObj.label.trim()
              : '';
          if (!text) return null;
          const id =
            typeof itObj.id === 'string' && itObj.id.trim()
              ? itObj.id.trim()
              : `item-${idx + 1}`;
          return {
            id,
            text,
            checked: Boolean(itObj.checked),
          };
        })
        .filter((x): x is ChecklistItemData => x !== null);
      if (items.length === 0) return null;

      return {
        type: 'checklist',
        id:
          typeof obj.id === 'string' && obj.id.trim()
            ? obj.id.trim()
            : 'checklist-default',
        title:
          typeof obj.title === 'string' && obj.title.trim()
            ? obj.title.trim()
            : '📋 Action Checklist',
        subtitle: typeof obj.subtitle === 'string' ? obj.subtitle.trim() : undefined,
        items,
      };
    }

    case 'follow_up':
    case 'followup': {
      const rawSuggestions = Array.isArray(obj.suggestions)
        ? obj.suggestions
        : Array.isArray(obj.questions)
        ? obj.questions
        : undefined;
      const suggestions = rawSuggestions
        ? rawSuggestions
            .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
            .map((s) => s.trim().slice(0, 120))
            .slice(0, 4)
        : undefined;
      const question =
        typeof obj.question === 'string' && obj.question.trim()
          ? obj.question.trim()
          : typeof obj.text === 'string' && obj.text.trim()
          ? obj.text.trim()
          : typeof obj.title === 'string' && obj.title.trim()
          ? obj.title.trim()
          : suggestions && suggestions[0]
          ? 'Would you like to explore one of these next steps?'
          : '';
      if (!question) return null;
      return {
        type: 'follow_up',
        question,
        suggestions,
      };
    }

    case 'paragraph': {
      const text = typeof obj.text === 'string' ? obj.text.trim() : '';
      if (!text) return null;
      return { type: 'paragraph', text };
    }

    case 'heading': {
      const text = typeof obj.text === 'string' ? obj.text.trim() : '';
      if (!text) return null;
      const lvl = Number(obj.level);
      const level: 1 | 2 | 3 = lvl === 1 || lvl === 3 ? lvl : 2;
      return { type: 'heading', level, text };
    }

    case 'list': {
      if (!Array.isArray(obj.items)) return null;
      const items = obj.items
        .filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
        .map((x) => x.trim());
      if (items.length === 0) return null;
      return { type: 'list', ordered: Boolean(obj.ordered), items };
    }

    case 'table': {
      if (!Array.isArray(obj.headers) || !Array.isArray(obj.rows)) return null;
      const headers = obj.headers.map((h) => String(h ?? '').trim());
      const rows = obj.rows
        .filter((r): r is unknown[] => Array.isArray(r))
        .map((r) => r.map((cell) => String(cell ?? '').trim()));
      if (headers.length === 0) return null;
      return { type: 'table', headers, rows };
    }

    case 'code': {
      const code = typeof obj.code === 'string' ? obj.code : '';
      if (!code.trim()) return null;
      return {
        type: 'code',
        language: typeof obj.language === 'string' ? obj.language.trim() : 'text',
        code,
      };
    }

    case 'math': {
      const expression =
        typeof obj.expression === 'string'
          ? obj.expression.trim()
          : typeof obj.latex === 'string'
          ? obj.latex.trim()
          : '';
      if (!expression) return null;
      return { type: 'math', expression };
    }

    case 'quote': {
      const text = typeof obj.text === 'string' ? obj.text.trim() : '';
      if (!text) return null;
      return { type: 'quote', text };
    }

    default:
      return null;
  }
}
