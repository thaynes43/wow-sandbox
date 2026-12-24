import Link from "next/link";
import { PLACES, type GearCharacter, type Place, type SeenPart } from "@wow/gear";
import { formatCount } from "@/lib/format";
import { PLACE_LABELS, unseenText } from "../_lib/words";
import { Ago } from "./ago";

/** How old what is known of each place is, and what to do about one nobody has looked into. */
export function PlaceAges({ character: c }: { character: GearCharacter }) {
  return (
    <div className="space-y-1 text-sm">
      <ul aria-label="How old this is" className="flex flex-wrap gap-x-5 gap-y-1 text-fg-2">
        {PLACES.map((place) => {
          const seen = c.places[place];
          return seen ? (
            <li key={place}>
              {PLACE_LABELS[place]}: <Ago at={seen.seenAt} />
            </li>
          ) : null;
        })}
      </ul>
      <Unseen character={c} />
    </div>
  );
}

export function Unseen({ character }: { character: GearCharacter }) {
  const text = unseenText(character);
  return text ? <p className="text-sm text-note-fg">{text}</p> : null;
}

/** "38 of 96 slots"; what is worn, and a bag whose size is not known, only has a count. */
const fullness = ({ items, slots }: SeenPart): string =>
  slots !== null && slots >= items ? `${formatCount(items)} of ${formatCount(slots)} slots` : `${formatCount(items)} ${items === 1 ? "item" : "items"}`;

/** The places as the list's first filter, each with how full and how old it is. */
export function PlaceFilter({ character: c, current, href }: { character: GearCharacter; current: Place | null; href: (place: Place | null) => string }) {
  const tile = (place: Place | null) => {
    const active = place === current;
    const seen = place && c.places[place];
    return (
      <li key={place ?? "all"} className={place ? "" : "col-span-2 sm:col-span-1"}>
        <Link
          href={href(place)}
          scroll={false}
          aria-current={active ? "true" : undefined}
          className={`flex h-full flex-col justify-center gap-0.5 rounded-lg border bg-surface px-3 py-2 text-sm no-underline ${active ? "border-(--button) ring-1 ring-(--button)" : "border-line hover:border-line-strong"}`}
        >
          <span className={active ? "font-medium text-fg" : "text-fg"}>{place ? PLACE_LABELS[place] : "Everything"}</span>
          {place ? (
            seen ? (
              <span className="text-xs text-fg-3">
                <span className="num">{fullness(seen)}</span>
                <span className="block">
                  <Ago at={seen.seenAt} />
                </span>
              </span>
            ) : (
              <span className="text-xs text-note-fg">Not seen yet</span>
            )
          ) : null}
        </Link>
      </li>
    );
  };
  return (
    <nav aria-label="Place">
      <ul className="grid grid-cols-2 gap-2 sm:grid-cols-5">{[null, ...PLACES].map(tile)}</ul>
    </nav>
  );
}
