import { formatAge, formatDateTime, isStale } from "@/lib/format";

export function SampleBadge() {
  return (
    <span
      className="inline-flex items-center gap-1 rounded border border-note-line bg-note px-1.5 py-0.5 text-xs font-medium text-note-fg"
      title="Made-up prices for trying the site. Real prices arrive with uploads."
    >
      <svg aria-hidden viewBox="0 0 16 16" className="size-3" fill="currentColor">
        <path d="M8 1.5 15 14H1L8 1.5Zm-.75 4.5v4h1.5V6h-1.5Zm0 5.25v1.5h1.5v-1.5h-1.5Z" />
      </svg>
      Sample data
    </span>
  );
}

/** Blizzard's terms ask that its data names Blizzard as the source (ADR-001). */
export function BlizzardSource() {
  return (
    <span className="inline-flex items-center rounded border border-line px-1.5 py-0.5 text-xs font-medium text-fg-2">
      Source: Blizzard
    </span>
  );
}

/** A scan that is missing listings: newest prices, not history (ADR-008). */
export function PartialBadge() {
  return (
    <span className="inline-flex items-center rounded border border-line px-1.5 py-0.5 text-xs font-medium text-fg-2">Partial scan</span>
  );
}

/** "Scanned 2 h ago", with the exact time on hover; flags scans older than a day. */
export function ScanAge({ at, prefix = "Scanned" }: { at: Date; prefix?: string }) {
  const stale = isStale(at);
  return (
    <time dateTime={at.toISOString()} title={formatDateTime(at)} className={stale ? "text-note-fg" : undefined}>
      {prefix ? `${prefix} ` : ""}
      {formatAge(at)}
      {stale ? <span className="sr-only"> (older than a day)</span> : null}
    </time>
  );
}
