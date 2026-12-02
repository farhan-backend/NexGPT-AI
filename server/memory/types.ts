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

export interface UserMemoryRecord {
  memoryId: string;
  userId: string;
  category: MemoryCategory;
  memoryKey: string;
  memoryContent: string;
  sourceConversationId: string;
  importance: number; // 1..5
  status: MemoryStatus;
  createdAt: number; // epoch ms
  updatedAt: number; // epoch ms
}

export interface MemoryCandidate {
  category: MemoryCategory;
  memoryKey: string;
  memoryContent: string;
  importance: number;
  sourceConversationId?: string;
}

export interface MemorySuggestion {
  category: MemoryCategory;
  memoryKey: string;
  memoryContent: string;
  importance: number;
  reason?: string;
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

export interface MemoryContextResult {
  memoryEnabled: boolean;
  selectedMemories: UserMemoryRecord[];
  promptBlock: string;
  event: MemoryTurnEvent | null;
}
