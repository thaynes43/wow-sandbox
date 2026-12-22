import type { ReactNode } from "react";
import Link from "next/link";
import { findItem, findRecipe, isAssumed, paysBackAfter, RAW_QUANTITY, waysToGather, type Batch, type ItemRow, type Mode, type RawSale, type Recommendation } from "@wow/crafting";
import { formatCount } from "@/lib/format";
import { ItemName } from "../../auctions/_components/item-name";
import { ItemTip, tip, TipButton } from "../../auctions/_components/item-tip";
import { Money } from "../../auctions/_components/money";
import { markRecipe } from "../actions";
import { amount, auctionsText, Chevron, COLUMNS, Figure, Item, Materials, ROW, Small } from "./crafts";
import { gatheredFrom, LEARN_FROM, wait } from "./labels";

// Recommendations: one line per craft, the best first, each opening to how the
// numbers come about.

/** Names of crafted items the game's tables do not know. */
export type Names = ReadonlyMap<number, { name: string; quality: number | null }>;

/** The three figures of a row. Farming has its own, because what crafting adds is what matters there. */
export const HEADS: Record<Mode, readonly [string, string, string]> = {
  farm_all: ["You pay", "You gain", "Crafting adds"],
  farm_some: ["You pay", "You gain", "Crafting adds"],
  buy_all: ["You pay", "You get", "You gain"],
};

export function Picks({ picks, mode, market, names, batches }: { picks: Recommendation[]; mode: Mode; market: string; names: Names; batches: (r: Recommendation) => Batch[] }) {
  const heads = HEADS[mode];
  return (
    <div className="overflow-hidden rounded-lg border border-line bg-surface">
      <div aria-hidden className={`hidden border-b border-line px-3 py-2 text-xs font-medium uppercase tracking-wide text-fg-3 sm:grid sm:gap-x-3 ${COLUMNS}`}>
        <span />
        {heads.map((h) => (
          <span key={h} className="text-right">
            {h}
          </span>
        ))}
      </div>
      <ol className="divide-y divide-line">
        {picks.map((pick) => (
          <li key={pick.recipe.id}>
            <details className="group">
              <summary className={`${ROW} ${COLUMNS}`}>
                <Name pick={pick} names={names} />
                <Figure label={heads[0]}>
                  <Money copper={pick.cost} />
                </Figure>
                <Figure label={heads[1]}>
                  <Money copper={mode === "buy_all" ? pick.sale!.net : pick.margin} />
                </Figure>
                <Figure label={heads[2]}>
                  <Plus copper={pick.adds} />
                </Figure>
              </summary>
              <Working pick={pick} mode={mode} market={market} names={names} batches={batches(pick)} />
            </details>
          </li>
        ))}
      </ol>
    </div>
  );
}

const Plus = ({ copper }: { copper: number }) => (
  <span className="font-medium">
    <span aria-hidden>+</span>
    <Money copper={copper} />
  </span>
);

const itemOf = (id: number, names: Names): ItemRow => ({ ...findItem(id)!, ...names.get(id) });

function Name({ pick: { recipe, makes, crafts, sale, learn }, names }: { pick: Recommendation; names: Names }) {
  const item = itemOf(recipe.makes!, names);
  const facts = [`${recipe.profession} ${recipe.skill}`, recipe.cooldown ? `once every ${wait(recipe.cooldown)}` : null, `${auctionsText(sale!.auctions)} now`].filter(Boolean);
  return (
    <div className="col-span-3 flex min-w-0 gap-2 sm:col-span-1">
      <Chevron />
      <span className="min-w-0">
        {crafts > 1 ? <span className="num text-fg-2">{crafts} × </span> : null}
        <span {...tip(item.id)}>
          <ItemName name={recipe.name} quality={item.quality} className="font-medium" />
        </span>
        {item.name !== recipe.name || makes > crafts ? (
          <span className="text-fg-2">
            {" "}
            makes {amount(recipe, makes)}
            {item.name !== recipe.name ? ` ${item.name}` : ""}
          </span>
        ) : null}
        <TipButton id={item.id} name={item.name} />
        <Small>{facts.join(" · ")}</Small>
        {learn ? <span className="block text-xs text-note-fg">Needs the recipe: {howToGet(learn)}</span> : null}
      </span>
    </div>
  );
}

/** Where a recipe comes from, in a few words. The price is the cheapest listing's. */
function howToGet(learn: NonNullable<Recommendation["learn"]>): ReactNode {
  const parts: ReactNode[] = [];
  if (learn.auction) {
    parts.push(
      <span key="auction">
        <Money copper={learn.auction.price} pad={false} /> at the auction house
      </span>,
    );
  }
  if (learn.favor) parts.push(`${learn.favor.favor} favor${learn.favor.standing ? ` at ${learn.favor.standing}` : ""}`);
  for (const way of learn.ways) if (way !== "favor") parts.push(way === "trainer" && learn.spec ? `${learn.spec} trainer` : LEARN_FROM[way]);
  return parts.map((part, i) => (
    <span key={i}>
      {i > 0 ? " or " : ""}
      {part}
    </span>
  ));
}

function Working({ pick, mode, market, names, batches }: { pick: Recommendation; mode: Mode; market: string; names: Names; batches: Batch[] }) {
  const { recipe, learn } = pick;
  const sale = pick.sale!;
  const farms = mode !== "buy_all";
  const needs = [...(recipe.place ? [recipe.place] : []), ...(recipe.tools ?? [])];
  const pays = paysBackAfter(pick);
  const taughtBy = learn?.auction?.itemId ?? recipe.taughtBy[0];
  return (
    <div className="space-y-3 border-t border-line bg-surface-2 px-3 py-3 text-sm sm:pl-8">
      <Materials materials={pick.materials} />
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-fg-2">
        <Fact label="Makes">
          {amount(recipe, pick.makes)} <Item item={itemOf(recipe.makes!, names)} />
        </Fact>
        <Fact label="Sells for">
          <Money copper={sale.gross} pad={false} />, less <Money copper={sale.cut} pad={false} /> auction house cut. {formatCount(sale.quantity)} listed in {auctionsText(sale.auctions)}.
          {sale.askingNow ? (
            <>
              {" "}
              The cheapest asks <Money copper={sale.askingNow} pad={false} /> now, usually <Money copper={sale.unitPrice} pad={false} />, so it counts at that.
            </>
          ) : null}
        </Fact>
        {farms ? (
          <Fact label="Materials alone">
            <Money copper={pick.worth} pad={false} /> for what you gather, sold as it is
          </Fact>
        ) : null}
        {learn ? (
          <Fact label="Recipe">
            {taughtBy !== undefined ? (
              <>
                <Item item={findItem(taughtBy)!} />:{" "}
              </>
            ) : null}
            {howToGet(learn)}
            {pays !== null ? `. Pays for itself after ${formatCount(pays)} ${pays === 1 ? "craft" : "crafts"}` : ""}
          </Fact>
        ) : null}
        {needs.length > 0 ? <Fact label="Needs">{needs.join(", ")}</Fact> : null}
      </dl>
      {batches.length > 1 ? <Batches batches={batches} mode={mode} /> : null}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        {learn ? <Mark id={recipe.id} known label="I have this recipe" /> : isAssumed(findRecipe(recipe.id)!) ? null : <Mark id={recipe.id} known={false} label="I don't have this recipe" />}
        <Link href={`/auctions/items/${recipe.makes}?m=${encodeURIComponent(market)}`}>Price history</Link>
      </div>
    </div>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-fg-3">{label}</dt>
      <dd>{children}</dd>
    </>
  );
}

function Mark({ id, known, label }: { id: number; known: boolean; label: string }) {
  return (
    <form action={markRecipe}>
      <input type="hidden" name="recipe" value={id} />
      <button type="submit" name="known" value={known ? "1" : "0"} className="rounded-md border border-line bg-surface px-2.5 py-1.5 text-sm hover:border-line-strong">
        {label}
      </button>
    </form>
  );
}

/** Buying for 20 walks further up the prices than buying for one, and 20 more may be too many to sell. */
function Batches({ batches, mode }: { batches: Batch[]; mode: Mode }) {
  const cell = "py-1 pl-3 text-right";
  const last = mode === "buy_all" ? "Gain" : "Crafting adds";
  return (
    <table className="w-full max-w-md">
      <thead className="text-xs text-fg-3">
        <tr>
          <th scope="col" className="py-1 text-left font-normal">
            Make
          </th>
          <th scope="col" className={`${cell} font-normal`}>
            Pay
          </th>
          <th scope="col" className={`${cell} font-normal`}>
            Get
          </th>
          <th scope="col" className={`${cell} font-normal`}>
            {last}
          </th>
        </tr>
      </thead>
      <tbody>
        {batches.map(({ craft, deepEnough }) => (
          <tr key={craft.crafts} className="border-t border-line">
            <th scope="row" className="num py-1 text-left font-normal">
              {craft.crafts}
            </th>
            <td className={cell}>
              <Money copper={craft.cost} />
            </td>
            <td className={cell}>
              <Money copper={craft.sale?.net ?? null} />
            </td>
            <td className={cell}>
              <Outcome craft={craft} deepEnough={deepEnough} />
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Outcome({ craft, deepEnough }: Batch) {
  if (craft.cost === null) return <span className="text-fg-3">Too few materials</span>;
  if (!deepEnough) return <span className="text-fg-3">Too many to sell</span>;
  if (craft.adds === null) return <span className="text-fg-3">—</span>;
  if (craft.adds < 0) return <span className="text-danger">Loss</span>;
  return <Money copper={craft.adds} />;
}

/** Materials that bring more as they are than in anything the player can make. */
export function RawSales({ sales, market }: { sales: RawSale[]; market: string }) {
  const columns = "grid grid-cols-[minmax(0,1fr)_auto_auto] items-start gap-x-4 sm:grid-cols-[minmax(0,1fr)_7rem_7.5rem]";
  return (
    <div className="overflow-hidden rounded-lg border border-line bg-surface text-sm">
      <div className={`${columns} border-b border-line px-3 py-2 text-xs font-medium uppercase tracking-wide text-fg-3`}>
        <span aria-hidden />
        <span className="text-right">Each</span>
        <span className="text-right">{RAW_QUANTITY} bring</span>
      </div>
      <ul className="divide-y divide-line">
        {sales.map(({ itemId, sale }) => {
          const item = findItem(itemId)!;
          return (
            <li key={itemId} className={`${columns} px-3 py-2.5`}>
              <span className="min-w-0">
                <ItemTip id={itemId} name={item.name} quality={item.quality ?? undefined} className="font-medium" />
                <Small>
                  {gatheredFrom(waysToGather(itemId).filter((w) => !w.rare && !w.where))} ·{" "}
                  <Link href={`/auctions/items/${itemId}?m=${encodeURIComponent(market)}`} className="text-fg-3">
                    {formatCount(sale.quantity)} listed
                  </Link>
                </Small>
              </span>
              <span className="text-right">
                <Money copper={sale.unitPrice} />
              </span>
              <span className="text-right">
                <Money copper={sale.net} />
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
