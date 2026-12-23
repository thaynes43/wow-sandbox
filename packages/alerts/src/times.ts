// A person's own clock: quiet hours and calendar days in their time zone. No
// imports, so the form in the browser uses the same numbers.

export interface AlertSettings {
  timeZone: string;
  /** Minutes of the day. Equal means no quiet hours. */
  quietFrom: number;
  quietTo: number;
  /** Messages a day at most. */
  dailyLimit: number;
}

/** A phone that buzzes more often than this for a game gets muted. */
export const DEFAULT_SETTINGS: AlertSettings = { timeZone: "America/New_York", quietFrom: 23 * 60, quietTo: 8 * 60, dailyLimit: 5 };
export const DAILY_LIMIT_MAX = 20;

export function isTimeZone(name: unknown): name is string {
  if (typeof name !== "string" || name.length < 1 || name.length > 64) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: name });
    return true;
  } catch {
    return false;
  }
}

/** The person's date ("2026-12-22") and minute of the day at a moment. */
export function localTime(at: Date, timeZone: string): { day: string; minute: number } {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(at);
  const part = (type: string) => parts.find((p) => p.type === type)!.value;
  return { day: `${part("year")}-${part("month")}-${part("day")}`, minute: Number(part("hour")) * 60 + Number(part("minute")) };
}

/** From `quietFrom` until just before `quietTo`, over midnight where that is the later of the two. */
export function isQuiet(at: Date, { timeZone, quietFrom, quietTo }: AlertSettings): boolean {
  const { minute } = localTime(at, timeZone);
  return quietFrom <= quietTo ? minute >= quietFrom && minute < quietTo : minute >= quietFrom || minute < quietTo;
}

/** "23:00" → 1380, or null. */
export function parseMinute(text: string): number | null {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(text.trim());
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}

export const minuteText = (minute: number): string => `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;

/** "18:16" on the person's clock. */
export const clockText = (at: Date, timeZone: string): string => minuteText(localTime(at, timeZone).minute);
