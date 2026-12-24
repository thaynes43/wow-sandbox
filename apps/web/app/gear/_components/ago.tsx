import { formatAgeInWords, formatDateTime } from "@/lib/format";

/** "2 days ago", with the exact time on hover. */
export function Ago({ at }: { at: Date }) {
  return (
    <time dateTime={at.toISOString()} title={formatDateTime(at)}>
      {formatAgeInWords(at)}
    </time>
  );
}
