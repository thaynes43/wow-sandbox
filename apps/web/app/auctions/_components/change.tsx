// A price change in percent, with the sign as an arrow so it reads without colour.
export function Change({ percent, className = "" }: { percent: number | null; className?: string }) {
  if (percent === null) {
    return (
      <span className={`text-fg-3 ${className}`} aria-label="unknown">
        —
      </span>
    );
  }
  if (percent === 0) return <span className={`num text-fg-3 ${className}`}>0%</span>;
  const down = percent < 0;
  return (
    <span className={`num whitespace-nowrap ${down ? "text-(--fall)" : "text-(--rise)"} ${className}`}>
      <span aria-hidden>{down ? "▼" : "▲"} </span>
      <span className="sr-only">{down ? "down " : "up "}</span>
      {formatPercent(Math.abs(percent))}
    </span>
  );
}

/** One decimal below 10%, whole numbers above: 3.4%, 27%, 1,250%. */
export function formatPercent(value: number): string {
  return `${value < 10 ? value.toFixed(1).replace(/\.0$/, "") : Math.round(value).toLocaleString("en-US")}%`;
}
