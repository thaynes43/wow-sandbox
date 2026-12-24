import type { ReactNode } from "react";
import type { GearItem } from "@wow/gear";
import { ItemTip } from "../../auctions/_components/item-tip";

/** One item: its name, which opens its card, and what a card cannot know. `children` go at the end of the small line. */
export function ItemLine({ item: i, after, children }: { item: GearItem; after?: ReactNode; children?: ReactNode }) {
  // Only for what can be worn does a level say something, or is there an enchant to know about.
  const worn = i.slotCode !== null;
  return (
    <>
      <ItemTip id={i.itemId} name={i.name} quality={i.quality} suffix={i.suffix} bonus={i.bonusIds.length > 0} className={i.nameKnown ? "font-medium" : "text-fg-2"} />
      {after}
      <span className="mt-0.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-fg-3 empty:hidden">
        {worn && i.itemLevel !== null ? <span className="num whitespace-nowrap">Item level {i.itemLevel}</span> : null}
        {i.enchant ? <span className="q2">{i.enchant.name ?? `Enchant ${i.enchant.id}`}</span> : null}
        {i.gems.length > 0 ? <span>{i.gems.map((g) => g.name ?? `Gem ${g.id}`).join(", ")}</span> : null}
        {worn && !i.linkKnown ? <span>Enchant not known</span> : null}
        {children}
      </span>
    </>
  );
}

/** A short fact in a frame: where a piece is, or which spec uses it. */
export const Tag = ({ children }: { children: ReactNode }) => <span className="rounded border border-line px-1.5 py-0.5 text-xs text-fg-2">{children}</span>;
