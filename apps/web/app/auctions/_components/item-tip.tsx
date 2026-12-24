import { ItemName } from "./item-name";

// What marks an item on a page. The section's one <ItemTips /> listens for
// these attributes, so a table of 200 items adds no script and no data.
//
//   data-tip          the item id; hover and keyboard focus show its card
//   data-tip-open     pressing this element opens the card and moves into it
//   data-tip-bonus    a variant with a random bonus the card cannot know

/** For the link or control an item's name belongs to. Pressing it does what it always did. */
export const tip = (id: number, bonus = false) => ({ "data-tip": id, "data-tip-bonus": bonus ? "" : undefined });

/** An item name that belongs to no link or control: the name itself opens the card. Without a quality it takes the colour of the text around it. */
export function ItemTip({ id, name, quality, suffix, bonus, className }: { id: number; name: string; quality?: number | null; suffix?: string | null; bonus?: boolean; className?: string }) {
  return (
    <button type="button" {...tip(id, bonus)} data-tip-open="" aria-haspopup="dialog" className="cursor-help text-left underline-offset-2 hover:underline">
      {quality === undefined ? name : <ItemName name={name} quality={quality} suffix={suffix} className={className} />}
    </button>
  );
}

/**
 * Opens the card where the name belongs to a link or a tick box, so a tap on
 * the name keeps doing its own job. It shows on touch screens only. It is no
 * tab stop, because focusing the link or tick box beside it shows the card.
 */
export function TipButton({ id, name, bonus, className = "" }: { id: number; name: string; bonus?: boolean; className?: string }) {
  return (
    <button type="button" tabIndex={-1} aria-label={`About ${name}`} aria-haspopup="dialog" {...tip(id, bonus)} data-tip-open="" className={`tip-button ${className}`}>
      <svg aria-hidden viewBox="0 0 16 16" className="size-4" fill="none" stroke="currentColor" strokeWidth="1.5">
        <circle cx="8" cy="8" r="6.25" />
        <path d="M8 7.25v4M8 4.75v.01" strokeLinecap="round" />
      </svg>
    </button>
  );
}
