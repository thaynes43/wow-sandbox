import { toCoins } from "@wow/auctions/money";

// Copper shown as gold, silver and copper. Units are letters (coloured like the
// coins), so the value reads without relying on colour.
// `pad` keeps silver and copper two digits wide (figure spaces) so a column of
// prices lines up; a single headline value turns it off.
export function Money({ copper, className = "", pad = true }: { copper: number | null; className?: string; pad?: boolean }) {
  if (copper === null) {
    return (
      <span className={`text-fg-3 ${className}`} aria-label="none">
        —
      </span>
    );
  }
  const { gold, silver, copper: c } = toCoins(copper);
  const spoken = [gold ? `${gold} gold` : "", gold || silver ? `${silver} silver` : "", `${c} copper`]
    .filter(Boolean)
    .join(" ");
  return (
    <span className={`num whitespace-nowrap ${className}`} aria-label={spoken} title={`${copper.toLocaleString("en-US")} copper`}>
      {gold > 0 ? (
        <>
          {gold.toLocaleString("en-US")}
          <span className="coin-g" aria-hidden>
            g
          </span>{" "}
        </>
      ) : null}
      {gold > 0 || silver > 0 ? (
        <>
          {gold > 0 && pad ? String(silver).padStart(2, "\u2007") : silver}
          <span className="coin-s" aria-hidden>
            s
          </span>{" "}
        </>
      ) : null}
      {(gold > 0 || silver > 0) && pad ? String(c).padStart(2, "\u2007") : c}
      <span className="coin-c" aria-hidden>
        c
      </span>
    </span>
  );
}
