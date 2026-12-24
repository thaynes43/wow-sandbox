import { containerName, PLACES, type GearCharacter, type GearSpec, type Place } from "@wow/gear";

// How the gear pages word things. A place nobody has looked into is never
// called empty (ADR-015).

export const PLACE_LABELS: Record<Place, string> = { equipped: "Equipped", bags: "Bags", bank: "Bank", account_bank: "Account bank" };

/** "Holy 31, Protection 20": the most points first, without the trees that have none. */
export function talentsText(spec: GearSpec): string {
  if (!spec.trees) return "Talents not recorded yet";
  const spent = spec.trees.filter((t) => t.points > 0).sort((a, b) => b.points - a.points);
  return spent.length > 0 ? spent.map((t) => `${t.name} ${t.points}`).join(", ") : "No talent points";
}

/** "Backpack", "Bag 2", "Bank, tab 1", "Account bank, tab 1, tab 2". */
export function placeText(place: Place, containers: readonly number[]): string {
  const names = containers.flatMap((n) => containerName(place, n) ?? []);
  if (names.length === 0) return PLACE_LABELS[place];
  if (place === "bags") return names.join(", ");
  return `${PLACE_LABELS[place]}, ${names.join(", ").toLowerCase()}`;
}

/** Where to look for a piece that is in no place that was seen. */
export function missingText(c: GearCharacter): string {
  if (!c.places.bank) return "Maybe in the bank";
  if (!c.places.account_bank) return "Maybe in the account bank";
  return "Not in bags or bank";
}

const HOW: Record<Place, string> = {
  equipped: "Log in with it once",
  bags: "Log in with it once",
  bank: "Open the bank once in the game",
  account_bank: "Open the bank once in the game",
};

/** What was never seen, and what to do about it; null when everything was. `place` asks about that one only. */
export function unseenText(c: GearCharacter, place?: Place | null): string | null {
  const unseen = PLACES.filter((p) => !c.places[p] && (!place || p === place));
  if (unseen.length === 0) return null;
  const names = unseen.map((p, i) => (i === 0 ? PLACE_LABELS[p] : PLACE_LABELS[p].toLowerCase()));
  const list = names.length < 2 ? names[0] : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
  return `${list}: not seen yet. ${HOW[unseen.at(-1)!]}, log out, then upload again.`;
}
