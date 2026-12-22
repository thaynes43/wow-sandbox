import type { ReactNode } from "react";
import type { ItemDetails, ItemDetailsResult, KnownItem, NamedBy } from "@wow/auctions";
import { ItemName } from "./item-name";
import { Money } from "./money";

// An item's card, in the order and colours of the game's own tooltip. The
// floating card and the item page both show this one. The text is Blizzard's,
// rendered as text; where Blizzard has no record, the card says what other
// sources know (ADR-011) and that the rest is unknown.

const wowhead = (id: number) => `https://www.wowhead.com/forever/item=${id}`;

export function ItemCard({ id, result, bonus = false }: { id: number; result: ItemDetailsResult; bonus?: boolean }) {
  if (result.status !== "found") {
    const { known, status } = result;
    if (known) return <KnownCard known={known} status={status} />;
    return (
      <p className="text-fg-2">
        {status === "no_record" ? "Nobody has a record of this item." : "No details yet."} <Wowhead id={id} />
      </p>
    );
  }
  const { details } = result;
  const { recipe } = details;
  return (
    <div className="space-y-2.5 leading-snug">
      <Tooltip item={details} />
      {recipe ? (
        <div className="border-t border-line pt-2.5">
          <Tooltip item={recipe.item} />
        </div>
      ) : null}
      {recipe && recipe.materials.length > 0 ? (
        <div className="border-t border-line pt-2.5">
          <p className="text-xs text-fg-3">Materials</p>
          <ul>
            {recipe.materials.map((m) => (
              <li key={m.id}>
                <span className="num">{m.quantity}</span> {m.name}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <p className="text-xs text-fg-3">
        {bonus ? "Its random bonus is not shown. " : ""}
        Source: Blizzard
      </p>
    </div>
  );
}

const Wowhead = ({ id }: { id: number }) => (
  <a href={wowhead(id)} target="_blank" rel="noreferrer" className="whitespace-nowrap">
    See it on Wowhead
  </a>
);

const KNOWN_FROM: Record<NamedBy, string> = {
  upload: "uploads and the game's files",
  blizzard: "Blizzard",
  game: "the game's files",
  allthethings: "AllTheThings and the game's files",
};

/** What is known without Blizzard's record: what it is, not what it does. */
function KnownCard({ known: k, status }: { known: KnownItem; status: "no_record" | "not_yet" }) {
  return (
    <div className="space-y-2.5 leading-snug">
      <div>
        <p className="text-base font-semibold">
          <ItemName name={k.name ?? `Item ${k.id}`} quality={k.quality} />
        </p>
        <Pair left={k.slot} right={k.type === k.slot ? undefined : k.type} />
        <Line>{k.category}</Line>
        {k.itemLevel ? <Line>Item level {k.itemLevel}</Line> : null}
        {k.requiredLevel ? <Line>Requires Level {k.requiredLevel}</Line> : null}
      </div>
      <p className="text-fg-2">
        {status === "no_record" ? "The rest is not known." : "The rest is not here yet."} <Wowhead id={k.id} />
      </p>
      <p className="text-xs text-fg-3">Source: {k.namedBy ? KNOWN_FROM[k.namedBy] : "the game's files"}</p>
    </div>
  );
}

function Pair({ left, right }: { left?: string; right?: string }) {
  if (!left && !right) return null;
  return (
    <p className="flex justify-between gap-6">
      <span>{left ?? right}</span>
      {left && right ? <span>{right}</span> : null}
    </p>
  );
}

const Line = ({ children, className }: { children?: ReactNode; className?: string }) => (children ? <p className={className}>{children}</p> : null);
const Lines = ({ of = [], className }: { of?: string[]; className?: string }) => of.map((text, i) => <p key={i} className={className}>{text}</p>);

function Tooltip({ item: i }: { item: ItemDetails }) {
  return (
    <div>
      <p className="text-base font-semibold">
        <ItemName name={i.name} quality={i.quality ?? null} />
        {i.label ? <span className="q2 ml-2 text-sm font-normal">{i.label}</span> : null}
      </p>
      <Line>{i.bind}</Line>
      <Line>{i.unique}</Line>
      {i.bag ? <Line>{i.bag}</Line> : <Pair left={i.slot} right={i.type === i.slot ? undefined : i.type} />}
      <Pair left={i.damage} right={i.speed} />
      <Line>{i.dps}</Line>
      <Line>{i.armor}</Line>
      <Line>{i.block}</Line>
      <Lines of={i.stats} />
      <Lines of={i.bonuses} className="q2" />
      <Lines of={i.effects} className="q2 whitespace-pre-line" />
      <Line>{i.charges}</Line>
      <Line>{i.durability}</Line>
      <Lines of={i.needs} />
      <Lines of={i.notes} className="text-fg-2" />
      {i.flavor ? <p className="coin-g whitespace-pre-line">{i.flavor}</p> : null}
      {i.sell && !i.recipe ? (
        <p className="text-fg-2">
          Sells to vendors for <Money copper={i.sell} pad={false} />
        </p>
      ) : null}
    </div>
  );
}
