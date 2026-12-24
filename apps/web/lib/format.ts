const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** "just now", "12 min ago", "3 h ago", "2 d ago". */
export function formatAge(date: Date, now: number = Date.now()): string {
  const ms = Math.max(0, now - date.getTime());
  if (ms < MINUTE) return "just now";
  if (ms < HOUR) return `${Math.floor(ms / MINUTE)} min ago`;
  if (ms < 2 * DAY) return `${Math.floor(ms / HOUR)} h ago`;
  return `${Math.floor(ms / DAY)} d ago`;
}

const some = (n: number, unit: string) => `${n} ${unit}${n === 1 ? "" : "s"} ago`;

/** The same in whole words, for text: "just now", "12 minutes ago", "3 hours ago", "2 days ago". */
export function formatAgeInWords(date: Date, now: number = Date.now()): string {
  const ms = Math.max(0, now - date.getTime());
  if (ms < MINUTE) return "just now";
  if (ms < HOUR) return some(Math.floor(ms / MINUTE), "minute");
  if (ms < DAY) return some(Math.floor(ms / HOUR), "hour");
  return some(Math.floor(ms / DAY), "day");
}

/** Older than a day: worth flagging next to a price. */
export function isStale(date: Date, now: number = Date.now()): boolean {
  return now - date.getTime() > DAY;
}

const DATE_TIME = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
  timeZone: "UTC",
});

/** "Dec 22, 14:05 UTC". Server-rendered, so always UTC. */
export function formatDateTime(date: Date): string {
  return `${DATE_TIME.format(date)} UTC`;
}

const DATE = new Intl.DateTimeFormat("en-US", { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" });

/** "Dec 22, 2026", in UTC. For dates that may be years back. */
export function formatDate(date: Date): string {
  return DATE.format(date);
}

const INTEGER = new Intl.NumberFormat("en-US");
export function formatCount(value: number): string {
  return INTEGER.format(value);
}
