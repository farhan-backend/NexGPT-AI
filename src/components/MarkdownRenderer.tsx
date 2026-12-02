import React, { useMemo, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import { Highlight, themes } from 'prism-react-renderer';
import { Check, Copy, Loader2 } from 'lucide-react';
import { useTheme } from '../context/ThemeProvider';
import {
  normalizeBadgeColor,
  validateAndParseRichBlock,
} from '../types/richResponse';
import type {
  ChecklistItemData,
  RichUIBlock,
} from '../types/richResponse';
import {
  BadgeListBlock,
  ChartBlock,
  ColouredBadge,
  FollowUpBlock,
  InfoCardBlock,
  InteractiveChecklistBlock,
  ProgressBreakdownBlock,
  TimelineBlock,
} from './RichBlocks';
import { ResponsiveTable } from './ResponsiveTable';

interface MarkdownRendererProps {
  content: string;
  messageId?: string;
  isStreaming?: boolean;
  onUpdateMessageContent?: (newContent: string) => void;
  onSelectFollowUp?: (prompt: string) => void;
}

function isSafeUrl(url?: string): boolean {
  if (!url) return false;
  const trimmed = url.trim();
  if (trimmed.startsWith('#') || trimmed.startsWith('/')) {
    return true;
  }
  try {
    const parsed = new URL(trimmed, 'https://example.com');
    return (
      parsed.protocol === 'http:' ||
      parsed.protocol === 'https:' ||
      parsed.protocol === 'mailto:'
    );
  } catch {
    return false;
  }
}

function normalizeLanguage(className?: string): string {
  const match = /language-([a-zA-Z0-9_+-]+)/.exec(className || '');
  if (!match) return 'text';
  const raw = match[1].toLowerCase();
  const aliases: Record<string, string> = {
    js: 'javascript',
    ts: 'typescript',
    py: 'python',
    sh: 'bash',
    shell: 'bash',
    zsh: 'bash',
    yml: 'yaml',
    html: 'markup',
    xml: 'markup',
    'c++': 'cpp',
    'c#': 'csharp',
  };
  return aliases[raw] || raw;
}

export function CodeBlock({ language, code }: { language: string; code: string }) {
  const { resolvedTheme } = useTheme();
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      const textarea = document.createElement('textarea');
      textarea.value = code;
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.select();
      document.execCommand('copy');
      document.body.removeChild(textarea);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    }
  };

  const prismTheme = resolvedTheme === 'dark' ? themes.vsDark : themes.github;

  return (
    <div className="my-4 overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-code)]">
      <div className="flex items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-code-header)] px-3.5 py-2 text-xs text-[var(--text-secondary)]">
        <span className="font-mono font-medium select-none">{language}</span>
        <button
          type="button"
          onClick={handleCopy}
          aria-label={copied ? 'Code copied' : 'Copy code'}
          className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium text-[var(--text-secondary)] transition-colors duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] whitespace-nowrap shrink-0"
        >
          {copied ? (
            <>
              <Check className="h-3.5 w-3.5 text-[var(--accent)]" />
              <span>Copied</span>
            </>
          ) : (
            <>
              <Copy className="h-3.5 w-3.5" />
              <span>Copy code</span>
            </>
          )}
        </button>
      </div>
      <div className="overflow-x-auto">
        <Highlight theme={prismTheme} code={code} language={language}>
          {({ className, tokens, getLineProps, getTokenProps }) => (
            <pre
              className={`${className} m-0 bg-transparent p-4 text-[0.84rem] leading-relaxed`}
              style={{ backgroundColor: 'transparent' }}
            >
              <code>
                {tokens.map((line, i) => {
                  const lineProps = getLineProps({ line });
                  return (
                    <div key={i} {...lineProps} className={`${lineProps.className ?? ''} table-row`}>
                      <span className="table-cell pr-4 text-right text-xs text-[var(--text-muted)] select-none tabular-nums">
                        {i + 1}
                      </span>
                      <span className="table-cell">
                        {line.map((token, key) => (
                          <span key={key} {...getTokenProps({ token })} />
                        ))}
                      </span>
                    </div>
                  );
                })}
              </code>
            </pre>
          )}
        </Highlight>
      </div>
    </div>
  );
}

// Inline badge token transformer: replaces [badge:color|Label] inside text children
const INLINE_BADGE_REGEX = /\[badge:([a-zA-Z]+)\|([^\]]+)\]/g;

function renderWithInlineBadges(children: React.ReactNode): React.ReactNode {
  return React.Children.map(children, (child) => {
    if (typeof child !== 'string') {
      return child;
    }
    if (!child.includes('[badge:')) {
      return child;
    }
    const parts: React.ReactNode[] = [];
    let lastIndex = 0;
    let match: RegExpExecArray | null;
    INLINE_BADGE_REGEX.lastIndex = 0;

    while ((match = INLINE_BADGE_REGEX.exec(child)) !== null) {
      if (match.index > lastIndex) {
        parts.push(child.slice(lastIndex, match.index));
      }
      const color = normalizeBadgeColor(match[1], 'blue');
      const label = match[2].trim();
      parts.push(
        <ColouredBadge
          key={`inline-badge-${match.index}`}
          color={color}
          label={label}
          className="mx-1 align-middle"
        />
      );
      lastIndex = match.index + match[0].length;
    }

    if (lastIndex < child.length) {
      parts.push(child.slice(lastIndex));
    }

    return <>{parts}</>;
  });
}

/**
 * Strips an incomplete trailing ```nexgpt-ui block while streaming so partial JSON is never shown.
 */
function prepareStreamingContent(rawContent: string, isStreaming?: boolean): {
  cleanMarkdown: string;
  hasPendingRichBlock: boolean;
} {
  if (!isStreaming) {
    return { cleanMarkdown: rawContent, hasPendingRichBlock: false };
  }

  const fenceMatch = /```(?:nexgpt-ui|nexgpt-block|json:nexgpt)\b/gi;
  let lastOpenIndex = -1;
  let m: RegExpExecArray | null;
  while ((m = fenceMatch.exec(rawContent)) !== null) {
    lastOpenIndex = m.index;
  }

  if (lastOpenIndex === -1) {
    return { cleanMarkdown: rawContent, hasPendingRichBlock: false };
  }

  const afterOpen = rawContent.slice(lastOpenIndex + 12);
  const closingFenceIndex = afterOpen.indexOf('```');
  if (closingFenceIndex === -1) {
    return {
      cleanMarkdown: rawContent.slice(0, lastOpenIndex),
      hasPendingRichBlock: true,
    };
  }

  return { cleanMarkdown: rawContent, hasPendingRichBlock: false };
}

/**
 * Updates the serialized checklist items inside a ```nexgpt-ui block in the parent message content
 * so checklist progress persists cleanly to Cloud Firestore.
 */
function replaceChecklistInContent(
  fullContent: string,
  checklistId: string,
  updatedItems: ChecklistItemData[]
): string {
  const fenceRegex = /```(nexgpt-ui|nexgpt-block|json:nexgpt)\s*([\s\S]*?)```/g;
  return fullContent.replace(fenceRegex, (fullMatch, fenceTag: string, jsonBody: string) => {
    try {
      const parsed = JSON.parse(jsonBody.trim()) as Record<string, unknown>;
      if (
        parsed &&
        parsed.type === 'checklist' &&
        (parsed.id === checklistId || (!parsed.id && checklistId === 'checklist-default'))
      ) {
        const updatedBlock = {
          ...parsed,
          items: updatedItems,
        };
        return `\`\`\`${fenceTag}\n${JSON.stringify(updatedBlock, null, 2)}\n\`\`\``;
      }
    } catch {
      // Leave untouched if not matching JSON
    }
    return fullMatch;
  });
}

function RichBlockRenderer({
  block,
  messageId,
  fullContent,
  onUpdateMessageContent,
  onSelectFollowUp,
}: {
  block: RichUIBlock;
  messageId?: string;
  fullContent: string;
  onUpdateMessageContent?: (newContent: string) => void;
  onSelectFollowUp?: (prompt: string) => void;
}) {
  switch (block.type) {
    case 'badge':
      return <BadgeListBlock block={block} />;
    case 'card':
      return <InfoCardBlock block={block} />;
    case 'progress':
      return <ProgressBreakdownBlock block={block} />;
    case 'chart':
      return <ChartBlock block={block} />;
    case 'timeline':
      return <TimelineBlock block={block} />;
    case 'checklist':
      return (
        <InteractiveChecklistBlock
          block={block}
          storageKeyPrefix={messageId}
          onPersistItems={(updatedItems) => {
            if (onUpdateMessageContent) {
              const nextContent = replaceChecklistInContent(
                fullContent,
                block.id,
                updatedItems
              );
              if (nextContent !== fullContent) {
                onUpdateMessageContent(nextContent);
              }
            }
          }}
        />
      );
    case 'follow_up':
      return (
        <FollowUpBlock
          block={block}
          onSelectSuggestion={onSelectFollowUp}
        />
      );
    case 'code':
      return <CodeBlock language={block.language || 'text'} code={block.code} />;
    case 'quote':
      return <blockquote>{block.text}</blockquote>;
    case 'paragraph':
      return <p>{renderWithInlineBadges(block.text)}</p>;
    case 'heading': {
      const Tag = block.level === 1 ? 'h1' : block.level === 3 ? 'h3' : 'h2';
      return <Tag>{renderWithInlineBadges(block.text)}</Tag>;
    }
    case 'list': {
      const ListTag = block.ordered ? 'ol' : 'ul';
      return (
        <ListTag>
          {block.items.map((it, i) => (
            <li key={i}>{renderWithInlineBadges(it)}</li>
          ))}
        </ListTag>
      );
    }
    case 'table':
      return (
        <ResponsiveTable
          structuredHeaders={block.headers}
          structuredRows={block.rows}
        />
      );
    case 'math':
      return (
        <ReactMarkdown
          remarkPlugins={[remarkMath]}
          rehypePlugins={[rehypeKatex]}
        >
          {`$$\n${block.expression}\n$$`}
        </ReactMarkdown>
      );
    default:
      return null;
  }
}

export const MarkdownRenderer = React.memo(function MarkdownRenderer({
  content,
  messageId,
  isStreaming = false,
  onUpdateMessageContent,
  onSelectFollowUp,
}: MarkdownRendererProps) {
  const { cleanMarkdown, hasPendingRichBlock } = useMemo(
    () => prepareStreamingContent(content, isStreaming),
    [content, isStreaming]
  );

  // Check if entire response is a pure JSON structured array/object (fallback support)
  const topLevelBlocks = useMemo((): RichUIBlock[] | null => {
    const trimmed = cleanMarkdown.trim();
    if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return null;
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      const rawArray = Array.isArray(parsed)
        ? parsed
        : parsed &&
          typeof parsed === 'object' &&
          Array.isArray((parsed as { blocks?: unknown }).blocks)
        ? (parsed as { blocks: unknown[] }).blocks
        : [parsed];

      const blocks = rawArray
        .map((b) => validateAndParseRichBlock(JSON.stringify(b)))
        .filter((b): b is RichUIBlock => b !== null);
      return blocks.length > 0 ? blocks : null;
    } catch {
      return null;
    }
  }, [cleanMarkdown]);

  if (topLevelBlocks) {
    return (
      <div className="nexgpt-markdown space-y-3">
        {topLevelBlocks.map((block, index) => (
          <RichBlockRenderer
            key={index}
            block={block}
            messageId={messageId}
            fullContent={content}
            onUpdateMessageContent={onUpdateMessageContent}
            onSelectFollowUp={onSelectFollowUp}
          />
        ))}
      </div>
    );
  }

  return (
    <div className="nexgpt-markdown">
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkMath]}
        rehypePlugins={[rehypeKatex]}
        components={{
          pre({ children }) {
            return <>{children}</>;
          },
          p({ children }) {
            return <p>{renderWithInlineBadges(children)}</p>;
          },
          h1({ children }) {
            return <h1>{renderWithInlineBadges(children)}</h1>;
          },
          h2({ children }) {
            return <h2>{renderWithInlineBadges(children)}</h2>;
          },
          h3({ children }) {
            return <h3>{renderWithInlineBadges(children)}</h3>;
          },
          h4({ children }) {
            return <h4>{renderWithInlineBadges(children)}</h4>;
          },
          li({ children }) {
            return <li>{renderWithInlineBadges(children)}</li>;
          },
          input({ type, checked }) {
            if (type === 'checkbox') {
              return (
                <input
                  type="checkbox"
                  checked={Boolean(checked)}
                  onChange={() => {
                    if (!onUpdateMessageContent) return;
                    let toggled = false;
                    const updated = content.replace(
                      /^(\s*[-*+]\s+\[)([ xX])(\]\s+)/gm,
                      (full, prefix: string, mark: string, suffix: string) => {
                        const isItemChecked = mark.toLowerCase() === 'x';
                        if (!toggled && isItemChecked === Boolean(checked)) {
                          toggled = true;
                          return `${prefix}${isItemChecked ? ' ' : 'x'}${suffix}`;
                        }
                        return full;
                      }
                    );
                    if (updated !== content) {
                      onUpdateMessageContent(updated);
                    }
                  }}
                  className="mr-2 h-4 w-4 cursor-pointer rounded border-[var(--border-strong)] accent-[var(--accent)] align-middle"
                />
              );
            }
            return <input type={type} readOnly />;
          },
          code({ className, children, ...props }) {
            const rawText = String(children ?? '');
            const isBlock = Boolean(className?.includes('language-')) || rawText.includes('\n');

            if (isBlock) {
              const code = rawText.replace(/\n$/, '');
              const rawLang = (className || '').replace(/^language-/, '').toLowerCase();

              // Intercept structured rich UI blocks (```nexgpt-ui, ```nexgpt-block, ```json:nexgpt)
              if (
                rawLang === 'nexgpt-ui' ||
                rawLang === 'nexgpt-block' ||
                rawLang === 'json:nexgpt'
              ) {
                const validated = validateAndParseRichBlock(code);
                if (validated) {
                  return (
                    <RichBlockRenderer
                      block={validated}
                      messageId={messageId}
                      fullContent={content}
                      onUpdateMessageContent={onUpdateMessageContent}
                      onSelectFollowUp={onSelectFollowUp}
                    />
                  );
                }
                // Graceful fallback if structured JSON was invalid
                return null;
              }

              const language = normalizeLanguage(className);
              return <CodeBlock language={language} code={code} />;
            }

            return (
              <code
                {...props}
                className="rounded-md bg-[var(--bg-surface)] px-1.5 py-0.5 font-mono text-[0.86em] text-[var(--text-primary)]"
              >
                {children}
              </code>
            );
          },
          table({ children }) {
            return <ResponsiveTable>{children}</ResponsiveTable>;
          },
          a({ href, children }) {
            if (!isSafeUrl(href)) {
              return <span className="text-[var(--text-secondary)]">{children}</span>;
            }
            return (
              <a href={href} target="_blank" rel="noopener noreferrer">
                {children}
              </a>
            );
          },
        }}
      >
        {cleanMarkdown}
      </ReactMarkdown>

      {hasPendingRichBlock && (
        <div
          role="status"
          aria-label="Preparing interactive block"
          className="my-3 flex items-center gap-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-sidebar)] px-4 py-3 text-xs text-[var(--text-secondary)]"
        >
          <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent)]" />
          <span>Rendering interactive component...</span>
        </div>
      )}
    </div>
  );
});
