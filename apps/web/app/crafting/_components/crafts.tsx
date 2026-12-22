import type { ReactNode } from "react";
import Link from "next/link";
import { findItem, waysToGather, type ItemRow, type Material, type PricedCraft, type RecipeRow } from "@wow/crafting";
import { formatCount } from "@/lib/format";
import { ItemName } from "../../auctions/_components/item-name";
import { ItemTip, tip, TipButton } from "../../auctions/_components/item-tip";
import { Money } from "../../auctions/_components/money";
import { gatheredFrom, learnedFrom, NO_SALE, wait } from "./labels";

// One line per recipe; it opens to where each material comes from. The columns
// line up through one grid template, and on a phone the numbers go under the name.

export const COLUMNS = "sm:grid-cols-[minmax(0,1fr)_7rem_7rem_7.5rem]";
export const ROW = "grid cursor-pointer list-none grid-cols-3 items-start gap-x-3 gap-y-1.5 px-3 py-2.5 text-sm hover:bg-surface-2 focus-visible:-outline-offset-2 sm:gap-y-0 [&::-webkit-details-marker]:hidden";

export function Crafts({ crafts, market }: { crafts: PricedCraft[]; market: string }) {
  return (
    <ul className="divide-y divide-line">
      {crafts.map((craft) => (
        <li key={craft.recipe.id}>
          <details className="group">
            <summary className={`${ROW} ${COLUMNS}`}>
              <Name craft={craft} />
              <Figure label="Materials">
                <Money copper={craft.cost} />
                {craft.cost === null ? <Small>{missing(craft.materials)}</Small> : null}
              </Figure>
              <Figure label="Sells for">
                <Selling craft={craft} />
              </Figure>
              <Figure label="Margin">
                <Margin craft={craft} />
              </Figure>
            </summary>
            <Breakdown craft={craft} market={market} />
          </details>
        </li>
      ))}
    </ul>
  );
}

export const Small = ({ children }: { children: ReactNode }) => <span className="block text-xs text-fg-3">{children}</span>;

export function Figure({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0 last:text-right sm:text-right">
      <span className="block text-xs text-fg-3 sm:sr-only">{label}</span>
      {children}
    </div>
  );
}

export const Chevron = () => (
  <svg aria-hidden viewBox="0 0 16 16" className="mt-1 size-3 shrink-0 text-fg-3 group-open:rotate-90" fill="none" stroke="currentColor" strokeWidth="1.75">
    <path d="m6 3.5 4.5 4.5L6 12.5" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

function Name({ craft: { recipe, makes } }: { craft: PricedCraft }) {
  const item = recipe.makes === null ? null : findItem(recipe.makes)!;
  const facts = [
    `Skill ${recipe.skill}${recipe.skillUnsure ? " or less" : ""}`,
    recipe.spec,
    learnedFrom(recipe),
    recipe.cooldown ? `once every ${wait(recipe.cooldown)}` : null,
  ].filter(Boolean);
  return (
    <div className="col-span-3 flex min-w-0 gap-2 sm:col-span-1">
      <Chevron />
      <span className="min-w-0">
        <span {...(item ? tip(item.id) : {})}>
          <ItemName name={recipe.name} quality={item?.quality ?? null} className="font-medium" />
        </span>
        {item && (item.name !== recipe.name || makes > 1) ? (
          <span className="text-fg-2">
            {" "}
            makes {amount(recipe, makes)}
            {item.name !== recipe.name ? ` ${item.name}` : ""}
          </span>
        ) : null}
        {item ? <TipButton id={item.id} name={item.name} /> : null}
        <Small>{facts.join(" · ")}</Small>
        <span className="mt-0.5 hidden text-xs text-fg-2 sm:block">
          {recipe.materials.map(([id, quantity]) => `${formatCount(quantity)} ${findItem(id)!.name}`).join(", ")}
        </span>
      </span>
    </div>
  );
}

export const amount = (recipe: RecipeRow, makes: number) => (recipe.range ? `${recipe.range[0]} to ${recipe.range[1]}` : formatCount(makes));

/** An item name that opens its card. */
export const Item = ({ item }: { item: Pick<ItemRow, "id" | "name" | "quality"> }) => <ItemTip id={item.id} name={item.name} quality={item.quality ?? undefined} />;

function missing(materials: Material[]): string {
  const none = materials.filter((m) => m.how === "missing");
  const [first] = none;
  if (!first) return "";
  if (none.length > 1) return `${none.length} not listed`;
  return first.binds ? `${first.name} can't be bought` : first.listed > 0 ? `Too few ${first.name}` : `No ${first.name}`;
}

export const auctionsText = (n: number) => `${formatCount(n)} ${n === 1 ? "auction" : "auctions"}`;

function Selling({ craft: { sale, noMargin, makes } }: { craft: PricedCraft }) {
  if (!sale) return <span className="text-fg-3">{NO_SALE[noMargin as keyof typeof NO_SALE]}</span>;
  return (
    <>
      <Money copper={sale.gross} className={noMargin === "few_listed" ? "text-fg-3" : ""} />
      <Small>
        {makes > 1 ? `${formatCount(makes)}, ` : ""}
        {auctionsText(sale.auctions)}
      </Small>
    </>
  );
}

function Margin({ craft: { margin, marginPercent, noMargin } }: { craft: PricedCraft }) {
  if (margin === null || marginPercent === null) return <span className="text-fg-3">{noMargin === "few_listed" ? "Too few listed" : "—"}</span>;
  const sign = margin < 0 ? "−" : "+";
  return (
    <>
      <span className={margin < 0 ? "text-danger" : "font-medium"}>
        <span aria-hidden>{sign}</span>
        <span className="sr-only">{margin < 0 ? "loss of" : "gain of"}</span>
        <Money copper={Math.abs(margin)} />
      </span>
      <Small>
        <span className="num">
          {sign}
          {formatCount(Math.abs(Math.round(marginPercent)))}%
        </span>
      </Small>
    </>
  );
}

function Breakdown({ craft, market }: { craft: PricedCraft; market: string }) {
  const { recipe, sale, noMargin } = craft;
  const needs = [...(recipe.place ? [recipe.place] : []), ...(recipe.tools ?? [])];
  const taughtBy = recipe.taughtBy.map((id) => findItem(id)!);
  return (
    <div className="space-y-3 border-t border-line bg-surface-2 px-3 py-3 text-sm sm:pl-8">
      <Materials materials={craft.materials} />
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-fg-2 empty:hidden">
        {recipe.makes !== null ? (
          <>
            <dt className="text-fg-3">Makes</dt>
            <dd>
              {amount(recipe, craft.makes)} <Item item={findItem(recipe.makes)!} />
            </dd>
          </>
        ) : null}
        {sale ? (
          <>
            <dt className="text-fg-3">Sells for</dt>
            <dd>
              <Money copper={sale.gross} pad={false} />, less <Money copper={sale.cut} pad={false} /> auction house cut. {formatCount(sale.quantity)} listed in {auctionsText(sale.auctions)}
              {noMargin === "few_listed" ? ", too few to go by" : ""}.
            </dd>
          </>
        ) : null}
        {taughtBy.length > 0 ? (
          <>
            <dt className="text-fg-3">Taught by</dt>
            <dd>
              {taughtBy.map((item, i) => (
                <span key={item.id}>
                  {i > 0 ? ", " : ""}
                  <Item item={item} />
                </span>
              ))}
            </dd>
          </>
        ) : null}
        {needs.length > 0 ? (
          <>
            <dt className="text-fg-3">Needs</dt>
            <dd>{needs.join(", ")}</dd>
          </>
        ) : null}
      </dl>
      {recipe.makes !== null && noMargin !== "binds" ? (
        <Link href={`/auctions/items/${recipe.makes}?m=${encodeURIComponent(market)}`} className="inline-block">
          Price history
        </Link>
      ) : null}
    </div>
  );
}

export function Materials({ materials }: { materials: Material[] }) {
  return (
    <ul className="space-y-1.5">
      {materials.map((m) => (
        <li key={m.itemId}>
          <div className="flex items-baseline justify-between gap-3">
            <span className="min-w-0">
              <span className="num">{formatCount(m.quantity)}</span> <Item item={{ id: m.itemId, name: m.name, quality: m.quality }} />{" "}
              <span className="text-xs text-fg-3">
                <Origin material={m} />
              </span>
            </span>
            {m.how === "gather" ? (
              <span className="shrink-0 text-right text-fg-3">
                sells for <Money copper={m.worth} pad={false} />
              </span>
            ) : (
              <Money copper={m.cost} className="shrink-0" />
            )}
          </div>
          {m.how === "make" ? (
            <div className="mt-1.5 border-l border-line-strong pl-3">
              <Materials materials={m.materials} />
            </div>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

function Origin({ material: m }: { material: Material }) {
  if (m.how === "gather") return `gather, ${gatheredFrom(waysToGather(m.itemId).filter((w) => !w.rare && !w.where))}`;
  if (m.how === "missing") return m.binds ? "can't be bought" : m.listed > 0 ? `only ${formatCount(m.listed)} listed` : "none listed";
  if (m.how === "make") {
    const { recipe } = m;
    return `make, ${recipe.profession} ${recipe.skill}${recipe.name === m.name ? "" : ` (${recipe.name})`}${m.leftOver > 0 ? `, ${formatCount(m.leftOver)} left over` : ""}`;
  }
  const vendor = m.vendorWhere ?? "vendor";
  if (m.fromVendor === 0) return "auction house";
  if (m.fromAuctions === 0) return vendor;
  return `${formatCount(m.fromAuctions)} auction house, ${formatCount(m.fromVendor)} ${vendor}`;
}
