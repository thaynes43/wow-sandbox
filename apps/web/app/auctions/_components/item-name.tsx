// Item names wear the game's quality colours (stepped per theme for contrast).
export function ItemName({
  name,
  quality,
  suffix,
  className = "",
}: {
  name: string;
  quality: number | null;
  suffix?: string | null;
  className?: string;
}) {
  return (
    <span className={`q${quality ?? 1} ${className}`}>
      {name}
      {suffix ? ` ${suffix}` : ""}
    </span>
  );
}
