import { Fragment } from "react";
import { CRATES, findSupplyItem, LIMITS, REWARDS, SOURCES, type SourceId } from "@wow/favor";
import { ItemTip } from "../../auctions/_components/item-tip";
import { Unconfirmed } from "./unconfirmed";

const RANKS = ["Apprentice", "Journeyman", "Expert", "Artisan"];
const BY_RANK = [...CRATES].sort((a, b) => RANKS.indexOf(a.rank) - RANKS.indexOf(b.rank));

const th = "px-3 py-2 text-left text-xs font-medium uppercase tracking-wide text-fg-3";

/** Every crate, what fills it and what it gives: the facts behind the plan. */
export function Crates() {
  return (
    <section aria-labelledby="crates" className="space-y-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h2 id="crates" className="text-base font-medium">
          Waylaid Crates
        </h2>
        <span className="text-xs text-fg-3 sm:ml-auto">
          Fill with one of the bundles. Filled crates bind to you. {LIMITS.cratesPerDay ? `At most ${LIMITS.cratesPerDay} a day.` : "No daily limit is known."}
        </span>
      </div>
      <div className="overflow-hidden rounded-lg border border-line bg-surface">
        <table className="w-full text-sm">
          <thead className="border-b border-line">
            <tr>
              <th className={th}>Crate</th>
              <th className={`${th} hidden sm:table-cell`}>Fill with one of</th>
              <th className={`${th} hidden text-right sm:table-cell`}>Level</th>
              <th className={`${th} text-right`}>Favor</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {BY_RANK.map((crate) => (
              <tr key={crate.itemId} className="align-top">
                <td className="px-3 py-2">
                  <ItemTip id={crate.itemId} name={crate.name.replace("Waylaid Crate: ", "")} quality={crate.quality} className="font-medium" />
                  <span className="mt-0.5 block text-xs text-fg-3 sm:hidden">
                    <Fills crate={crate} /> · level {crate.minLevel}
                  </span>
                </td>
                <td className="hidden px-3 py-2 text-fg-2 sm:table-cell">
                  <Fills crate={crate} />
                </td>
                <td className="num hidden px-3 py-2 text-right text-fg-2 sm:table-cell">{crate.minLevel}</td>
                <td className="px-3 py-2 text-right">
                  {crate.favorStatus === "unconfirmed" ? (
                    <span className="mr-2">
                      <Unconfirmed title="Our sources do not settle this amount yet." />
                    </span>
                  ) : null}
                  <span className="num">{crate.favor}</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Sources />
    </section>
  );
}

function Fills({ crate }: { crate: (typeof CRATES)[number] }) {
  return crate.fills.map((fill, i) => (
    <Fragment key={fill.itemId}>
      {i > 0 ? ", " : ""}
      {fill.quantity} <ItemTip id={fill.itemId} name={findSupplyItem(fill.itemId)!.name} />
    </Fragment>
  ));
}

/** The sites behind the crates and rewards, one link each, and the oldest check. */
function Sources() {
  const ids = [...CRATES.flatMap((c) => [...c.favorSources, ...c.contentsSources]), ...REWARDS.flatMap((r) => r.sources)] as SourceId[];
  const sites = new Map([...new Set(ids)].map((id) => [SOURCES[id].name, SOURCES[id].url]));
  sites.delete(SOURCES["crate-tooltip"].name);
  const checked = [...CRATES, ...REWARDS].map((x) => x.checked).sort()[0]!;
  return (
    <p className="text-xs text-fg-3">
      Crates and rewards checked {checked} against{" "}
      {[...sites].map(([name, url], i) => (
        <span key={name}>
          {i > 0 ? (i === sites.size - 1 ? " and " : ", ") : ""}
          <a href={url} target="_blank" rel="noreferrer">
            {name}
          </a>
        </span>
      ))}
      . Item details from Blizzard.
    </p>
  );
}
