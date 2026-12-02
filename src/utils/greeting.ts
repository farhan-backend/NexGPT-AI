export const INDIA_TIME_ZONE = 'Asia/Kolkata';

export type GreetingPeriod = 'morning' | 'afternoon' | 'evening' | 'late_night';

export interface IndiaTimeParts {
  hour: number;
  minute: number;
  second: number;
}

const indiaTimeFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: INDIA_TIME_ZONE,
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

export function getIndiaTimeParts(date: Date = new Date()): IndiaTimeParts {
  const parts = indiaTimeFormatter.formatToParts(date);
  let hour = 0;
  let minute = 0;
  let second = 0;

  for (const part of parts) {
    if (part.type === 'hour') {
      hour = Number.parseInt(part.value, 10);
    } else if (part.type === 'minute') {
      minute = Number.parseInt(part.value, 10);
    } else if (part.type === 'second') {
      second = Number.parseInt(part.value, 10);
    }
  }

  return {
    hour: Number.isFinite(hour) ? ((hour % 24) + 24) % 24 : 0,
    minute: Number.isFinite(minute) ? minute : 0,
    second: Number.isFinite(second) ? second : 0,
  };
}

export function getGreetingPeriod(hour: number): GreetingPeriod {
  const normalizedHour = ((Math.floor(hour) % 24) + 24) % 24;
  if (normalizedHour >= 4 && normalizedHour < 12) {
    return 'morning';
  }
  if (normalizedHour >= 12 && normalizedHour < 18) {
    return 'afternoon';
  }
  if (normalizedHour >= 18 && normalizedHour <= 23) {
    return 'evening';
  }
  return 'late_night';
}

export function sanitizeGreetingName(userName?: string | null): string {
  if (typeof userName !== 'string') return '';
  return userName.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
}

export function isPlaceholderDisplayName(name?: string | null): boolean {
  const cleaned = sanitizeGreetingName(name);
  if (!cleaned) return true;
  return /^(?:NexGPT User|Local User|User \d{4})$/i.test(cleaned);
}

export function formatPersonalizedGreeting(
  userName?: string | null,
  date: Date = new Date()
): string {
  const cleaned = sanitizeGreetingName(userName);
  const displayTarget =
    !cleaned || /^Local User$/i.test(cleaned) ? 'there' : cleaned;

  const { hour } = getIndiaTimeParts(date);
  const period = getGreetingPeriod(hour);

  switch (period) {
    case 'morning':
      return `Good Morning, ${displayTarget}. What are we building today?`;
    case 'afternoon':
      return `Good Afternoon, ${displayTarget}. What are we building today?`;
    case 'evening':
      return `Good Evening, ${displayTarget}. What are we building today?`;
    case 'late_night':
      return `Working late, ${displayTarget}`;
  }
}

export function msUntilNextGreetingBoundary(date: Date = new Date()): number {
  const { hour, minute, second } = getIndiaTimeParts(date);
  let nextBoundaryHour: number;
  if (hour < 4) {
    nextBoundaryHour = 4;
  } else if (hour < 12) {
    nextBoundaryHour = 12;
  } else if (hour < 18) {
    nextBoundaryHour = 18;
  } else {
    nextBoundaryHour = 24;
  }

  const secondsUntilBoundary =
    (nextBoundaryHour - hour) * 3600 - minute * 60 - second;
  const msRemaining = secondsUntilBoundary * 1000 - date.getMilliseconds() + 50;
  return Math.max(250, msRemaining);
}
