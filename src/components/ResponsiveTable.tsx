import React, { useMemo, useState } from 'react';
import { Clock, LayoutGrid, Table as TableIcon } from 'lucide-react';

export interface ParsedTableData {
  headers: React.ReactNode[];
  headerTexts: string[];
  rows: React.ReactNode[][];
  rowTexts: string[][];
}

export function extractTextFromNode(node: React.ReactNode): string {
  if (node === null || node === undefined || typeof node === 'boolean') {
    return '';
  }
  if (typeof node === 'string' || typeof node === 'number') {
    return String(node);
  }
  if (Array.isArray(node)) {
    return node.map(extractTextFromNode).join('');
  }
  if (React.isValidElement(node)) {
    const props = node.props as { children?: React.ReactNode };
    return extractTextFromNode(props.children);
  }
  return '';
}

function parseReactTableChildren(children: React.ReactNode): ParsedTableData | null {
  const headers: React.ReactNode[] = [];
  const headerTexts: string[] = [];
  const rows: React.ReactNode[][] = [];
  const rowTexts: string[][] = [];

  const processTr = (trNode: React.ReactNode, isHeaderRow: boolean) => {
    if (!React.isValidElement(trNode)) return;
    const trProps = trNode.props as { children?: React.ReactNode };
    const cells: React.ReactNode[] = [];
    const cellStrings: string[] = [];
    let hasTh = isHeaderRow;

    React.Children.forEach(trProps.children, (cellNode) => {
      if (!React.isValidElement(cellNode)) return;
      const cellType = typeof cellNode.type === 'string' ? cellNode.type.toLowerCase() : '';
      if (cellType === 'th') hasTh = true;
      if (cellType === 'th' || cellType === 'td') {
        const cellProps = cellNode.props as { children?: React.ReactNode };
        cells.push(cellProps.children);
        cellStrings.push(extractTextFromNode(cellProps.children).trim());
      }
    });

    if (cells.length === 0) return;

    if (hasTh && headers.length === 0) {
      headers.push(...cells);
      headerTexts.push(...cellStrings);
    } else {
      rows.push(cells);
      rowTexts.push(cellStrings);
    }
  };

  React.Children.forEach(children, (sectionNode) => {
    if (!React.isValidElement(sectionNode)) return;
    const sectionType =
      typeof sectionNode.type === 'string' ? sectionNode.type.toLowerCase() : '';
    const sectionProps = sectionNode.props as { children?: React.ReactNode };

    if (sectionType === 'thead') {
      React.Children.forEach(sectionProps.children, (tr) => processTr(tr, true));
    } else if (sectionType === 'tbody' || sectionType === 'tfoot') {
      React.Children.forEach(sectionProps.children, (tr) => processTr(tr, false));
    } else if (sectionType === 'tr') {
      processTr(sectionNode, headers.length === 0);
    }
  });

  if (headers.length === 0 && rows.length === 0) {
    return null;
  }

  return { headers, headerTexts, rows, rowTexts };
}

export type TableKind = 'timetable' | 'comparison' | 'general';

export function classifyTable(headerTexts: string[]): TableKind {
  const joined = headerTexts.join(' ').toLowerCase();
  if (
    /\b(time|slot|period|schedule|hour|duration|session|day|date)\b/.test(joined) &&
    /\b(activity|task|subject|topic|focus|work|plan|goal|routine|notes|details)\b/.test(joined)
  ) {
    return 'timetable';
  }
  if (/\b(time|schedule|duration|slot)\b/.test(joined)) {
    return 'timetable';
  }
  if (/\b(feature|aspect|criteria|comparison|pros|cons|advantage|option)\b/.test(joined)) {
    return 'comparison';
  }
  return 'general';
}

export interface ResponsiveTableProps {
  children?: React.ReactNode;
  structuredHeaders?: string[];
  structuredRows?: string[][];
}

export function ResponsiveTable({
  children,
  structuredHeaders,
  structuredRows,
}: ResponsiveTableProps) {
  const [mobileViewOverride, setMobileViewOverride] = useState<'cards' | 'table' | null>(
    null
  );

  const parsed = useMemo((): ParsedTableData | null => {
    if (structuredHeaders && structuredRows) {
      return {
        headers: structuredHeaders,
        headerTexts: structuredHeaders.map((h) => h.trim()),
        rows: structuredRows,
        rowTexts: structuredRows.map((r) => r.map((c) => c.trim())),
      };
    }
    return parseReactTableChildren(children);
  }, [children, structuredHeaders, structuredRows]);

  if (!parsed || parsed.rows.length === 0) {
    return (
      <div className="my-4 w-full overflow-x-auto rounded-2xl border border-[var(--border-subtle)]">
        <table className="w-full min-w-[440px] border-collapse text-sm">{children}</table>
      </div>
    );
  }

  const { headers, headerTexts, rows, rowTexts } = parsed;
  const colCount = Math.max(headers.length, rows[0]?.length || 0);
  const tableKind = classifyTable(headerTexts);
  const activeMobileMode = mobileViewOverride ?? 'cards';

  // Identify semantic column indices for timetable / schedule cards
  const timeColIdx = headerTexts.findIndex((h) =>
    /\b(time|slot|period|hours?|when|day|date|phase|step)\b/i.test(h)
  );
  const durationColIdx = headerTexts.findIndex(
    (h, idx) => idx !== timeColIdx && /\b(duration|length|mins?|minutes|hrs?|hours)\b/i.test(h)
  );
  const primaryTitleColIdx = headerTexts.findIndex(
    (h, idx) =>
      idx !== timeColIdx &&
      idx !== durationColIdx &&
      /\b(activity|subject|topic|task|session|focus|title|feature|item|name)\b/i.test(h)
  );

  const resolvedPrimaryIdx = timeColIdx !== -1 ? timeColIdx : 0;
  const resolvedActivityIdx =
    primaryTitleColIdx !== -1
      ? primaryTitleColIdx
      : resolvedPrimaryIdx === 0 && colCount > 1
      ? 1
      : 0;

  const badgeLabel =
    tableKind === 'timetable'
      ? 'Schedule'
      : tableKind === 'comparison'
      ? 'Comparison'
      : `${rows.length} ${rows.length === 1 ? 'Entry' : 'Entries'}`;

  return (
    <div className="my-4 w-full min-w-0">
      {/* Mobile Layout Switcher Header (visible on screens < md) */}
      <div className="mb-2.5 flex items-center justify-between gap-2 md:hidden">
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
          {tableKind === 'timetable' && <Clock className="h-3.5 w-3.5 text-[var(--accent)]" />}
          <span>{badgeLabel}</span>
        </span>
        <div
          className="inline-flex items-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-sidebar)] p-0.5"
          role="group"
          aria-label="Table layout mode"
        >
          <button
            type="button"
            onClick={() => setMobileViewOverride('cards')}
            aria-pressed={activeMobileMode === 'cards'}
            className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-medium transition-colors ${
              activeMobileMode === 'cards'
                ? 'bg-[var(--bg-main)] text-[var(--text-primary)] shadow-2xs'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            <LayoutGrid className="h-3 w-3" />
            <span>Cards</span>
          </button>
          <button
            type="button"
            onClick={() => setMobileViewOverride('table')}
            aria-pressed={activeMobileMode === 'table'}
            className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-medium transition-colors ${
              activeMobileMode === 'table'
                ? 'bg-[var(--bg-main)] text-[var(--text-primary)] shadow-2xs'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            <TableIcon className="h-3 w-3" />
            <span>Table</span>
          </button>
        </div>
      </div>

      {/* MOBILE STACKED CARDS VIEW (Default on < md so words never crush or break into single letters) */}
      {activeMobileMode === 'cards' && (
        <div className="space-y-3 md:hidden" role="list" aria-label={`${badgeLabel} cards`}>
          {rows.map((row, rIdx) => {
            const primaryHeaderNode = row[resolvedPrimaryIdx];
            const primaryHeaderText = rowTexts[rIdx]?.[resolvedPrimaryIdx] || '';
            const activityNode =
              resolvedActivityIdx !== resolvedPrimaryIdx ? row[resolvedActivityIdx] : null;
            const durationNode =
              durationColIdx !== -1 &&
              durationColIdx !== resolvedPrimaryIdx &&
              durationColIdx !== resolvedActivityIdx
                ? row[durationColIdx]
                : null;
            const durationHeader =
              durationColIdx !== -1 ? headerTexts[durationColIdx] || 'Duration' : 'Duration';

            const extraColumns = row
              .map((cell, cIdx) => ({ cell, cIdx, text: rowTexts[rIdx]?.[cIdx] || '' }))
              .filter(
                ({ cIdx, text, cell }) =>
                  cIdx !== resolvedPrimaryIdx &&
                  cIdx !== resolvedActivityIdx &&
                  cIdx !== durationColIdx &&
                  Boolean(text || cell)
              );

            return (
              <div
                key={rIdx}
                role="listitem"
                className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-sidebar)] p-4 shadow-2xs transition-colors"
              >
                {/* 1. Time Slot / Primary Header Badge (e.g. [5:00 – 5:45 PM]) */}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent-soft)] px-2.5 py-1 text-xs font-semibold text-[var(--accent)]">
                    {tableKind === 'timetable' && <Clock className="h-3.5 w-3.5 shrink-0" />}
                    <span className="nexgpt-normal-wrap">
                      {primaryHeaderNode || primaryHeaderText}
                    </span>
                  </div>
                </div>

                {/* 2. Main Activity / Task Description (e.g. Review class notes & formulas) */}
                {activityNode && (
                  <div className="mt-2.5 text-[0.95rem] font-semibold leading-snug text-[var(--text-primary)] nexgpt-normal-wrap">
                    {activityNode}
                  </div>
                )}

                {/* 3. Duration Row (e.g. Duration: 45 minutes) */}
                {durationNode && (
                  <div className="mt-1.5 text-xs font-medium text-[var(--text-secondary)] nexgpt-normal-wrap">
                    <span className="font-semibold text-[var(--text-secondary)]">
                      {durationHeader}:
                    </span>{' '}
                    <span className="text-[var(--text-primary)]">{durationNode}</span>
                  </div>
                )}

                {/* 4. Additional fields */}
                {extraColumns.length > 0 && (
                  <div className="mt-2.5 space-y-1.5 border-t border-[var(--border-subtle)]/70 pt-2.5 text-xs">
                    {extraColumns.map(({ cell, cIdx }) => {
                      const label = headerTexts[cIdx] || `Field ${cIdx + 1}`;
                      return (
                        <div
                          key={cIdx}
                          className="flex flex-col gap-0.5 sm:flex-row sm:items-baseline sm:justify-between sm:gap-3"
                        >
                          <span className="shrink-0 font-semibold text-[var(--text-secondary)]">
                            {label}:
                          </span>
                          <span className="leading-relaxed text-[var(--text-primary)] nexgpt-normal-wrap">
                            {cell}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* STRUCTURED SCROLLABLE TABLE VIEW (Always shown on >= md, or on mobile when 'Table' is toggled) */}
      <div
        className={`${
          activeMobileMode === 'cards' ? 'hidden md:block' : 'block'
        } w-full overflow-x-auto rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-main)]`}
      >
        <table
          className="w-full border-collapse text-sm"
          style={{
            minWidth: colCount >= 4 ? '560px' : colCount === 3 ? '460px' : '320px',
          }}
        >
          {headers.length > 0 && (
            <thead>
              <tr>
                {headers.map((header, hIdx) => (
                  <th
                    key={hIdx}
                    className="border-b border-r last:border-r-0 border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-2.5 text-left text-xs font-semibold tracking-wide text-[var(--text-primary)] nexgpt-normal-wrap"
                    style={{
                      minWidth: hIdx === resolvedActivityIdx ? '180px' : '115px',
                    }}
                  >
                    {header}
                  </th>
                ))}
              </tr>
            </thead>
          )}
          <tbody>
            {rows.map((row, rIdx) => (
              <tr
                key={rIdx}
                className="border-b last:border-b-0 border-[var(--border-subtle)] transition-colors hover:bg-[var(--bg-sidebar)]/60"
              >
                {row.map((cell, cIdx) => {
                  const isShortTimeCell =
                    cIdx === timeColIdx && (rowTexts[rIdx]?.[cIdx]?.length || 0) <= 22;
                  return (
                    <td
                      key={cIdx}
                      className={`border-r last:border-r-0 border-[var(--border-subtle)] px-3.5 py-2.5 align-top leading-relaxed text-[var(--text-primary)] nexgpt-normal-wrap ${
                        isShortTimeCell ? 'whitespace-nowrap font-medium' : ''
                      }`}
                      style={{
                        minWidth: cIdx === resolvedActivityIdx ? '180px' : '115px',
                      }}
                    >
                      {cell}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
