import { PLACES, type GearCharacter, type OwnedPlace, type OwnedRow } from "@wow/gear";
import { formatCount } from "@/lib/format";
import { placeText } from "../_lib/words";
import { ItemLine, Tag } from "./item-line";

// What a character owns, one row per item. On a phone the count joins the name
// and the spec joins the small line under it.

const th = "px-3 py-2 text-left text-xs font-medium uppercase tracking-wide text-fg-3";
const td = "px-3 py-2 align-top";

/** Places listed for one item; hardly anything is in more. */
const PLACES_SHOWN = 6;

export function ItemsTable({ character, rows }: { character: GearCharacter; rows: OwnedRow[] }) {
  return (
    <div className="overflow-hidden rounded-lg border border-line bg-surface">
      <table className="w-full table-fixed text-sm">
        <thead className="border-b border-line">
          <tr>
            <th scope="col" className={th}>
              Item
            </th>
            <th scope="col" className={`${th} hidden w-20 text-right sm:table-cell`}>
              Count
            </th>
            <th scope="col" className={`${th} w-[38%] sm:w-60`}>
              Where
            </th>
            <th scope="col" className={`${th} hidden w-32 sm:table-cell`}>
              Used by
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {rows.map((row) => {
            const used = usedBy(character, row);
            return (
              <tr key={[row.item.itemId, row.item.enchant?.id, ...row.item.gems.map((g) => g.id), "b", ...row.item.bonusIds].join(":")}>
                <td className={`${td} [overflow-wrap:anywhere]`}>
                  <ItemLine item={row.item} after={row.count > 1 ? <span className="num text-fg-2 sm:hidden"> × {formatCount(row.count)}</span> : null}>
                    {used ? (
                      <span className="sm:hidden">
                        <Tag>{used}</Tag>
                      </span>
                    ) : null}
                  </ItemLine>
                </td>
                <td className={`${td} num hidden text-right text-fg-2 sm:table-cell`}>{formatCount(row.count)}</td>
                <td className={td}>
                  <Where places={row.places} />
                </td>
                <td className={`${td} hidden sm:table-cell`}>{used ? <Tag>{used}</Tag> : null}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function usedBy({ specs }: GearCharacter, { usedBy: used }: OwnedRow): string | null {
  if (used.length === 0) return null;
  if (specs.length < 2) return "Your spec";
  if (used.length > 1) return "Both specs";
  return used[0]!.role === "main" ? "Main spec" : "Off spec";
}

function Where({ places }: { places: OwnedPlace[] }) {
  const more = places.length - PLACES_SHOWN;
  const inOrder = [...places].sort((a, b) => PLACES.indexOf(a.place) - PLACES.indexOf(b.place));
  return (
    <ul className="space-y-0.5">
      {inOrder.slice(0, PLACES_SHOWN).map((p, i) => (
        <li key={i}>
          {places.length > 1 ? <span className="num text-fg-2">{formatCount(p.count)} × </span> : null}
          {p.asBag ? "In use as a bag" : placeText(p.place, p.containers)}
          {p.bound ? <span className="text-xs text-fg-3"> bound</span> : null}
        </li>
      ))}
      {more > 0 ? <li className="text-fg-3">and {more} more</li> : null}
    </ul>
  );
}
