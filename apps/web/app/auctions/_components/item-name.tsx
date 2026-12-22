// Item names wear the game's quality colours (stepped per theme for contrast).
export function ItemName({
  name,
  quality,
  suffix,
  tip,
  className = "",
}: {
  name: string;
  quality: number | null;
  suffix?: string | null;
  /** Item id: pointing at the name shows what the item does. */
  tip?: number;
  className?: string;
}) {
  return (
    <span className={`q${quality ?? 1} ${className}`} data-tip={tip}>
      {name}
      {suffix ? ` ${suffix}` : ""}
    </span>
  );
}
