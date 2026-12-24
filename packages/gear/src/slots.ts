// Where things are worn and kept, in the game's numbers. No database here, so
// browser code can import it.

/** Equipment slots by number, in the order the character window lists them. */
export const EQUIPMENT_SLOTS = [
  [1, "Head"],
  [2, "Neck"],
  [3, "Shoulder"],
  [15, "Back"],
  [5, "Chest"],
  [4, "Shirt"],
  [19, "Tabard"],
  [9, "Wrist"],
  [10, "Hands"],
  [6, "Waist"],
  [7, "Legs"],
  [8, "Feet"],
  [11, "Finger 1"],
  [12, "Finger 2"],
  [13, "Trinket 1"],
  [14, "Trinket 2"],
  [16, "Main Hand"],
  [17, "Off Hand"],
  [18, "Ranged"],
  [0, "Ammo"],
] as const satisfies readonly (readonly [number, string])[];

export const LAST_EQUIPMENT_SLOT = 19;
const SLOT_NAMES = new Map<number, string>(EQUIPMENT_SLOTS);
export const slotName = (slot: number): string => SLOT_NAMES.get(slot) ?? `Slot ${slot}`;

/** What fits an equipment slot, by the codes items have (ADR-005). A one-hand weapon fits both hands. */
export const FITS = {
  head: ["HEAD"],
  neck: ["NECK"],
  shoulder: ["SHOULDER"],
  back: ["CLOAK"],
  chest: ["CHEST", "ROBE"],
  shirt: ["BODY"],
  tabard: ["TABARD"],
  wrist: ["WRIST"],
  hands: ["HAND"],
  waist: ["WAIST"],
  legs: ["LEGS"],
  feet: ["FEET"],
  finger: ["FINGER"],
  trinket: ["TRINKET"],
  main_hand: ["WEAPON", "WEAPONMAINHAND", "TWOHWEAPON"],
  off_hand: ["WEAPON", "WEAPONOFFHAND", "SHIELD", "HOLDABLE"],
  ranged: ["RANGED", "RANGEDRIGHT", "THROWN", "RELIC"],
  ammo: ["AMMO"],
  bag: ["BAG", "QUIVER"],
} as const satisfies Record<string, readonly string[]>;
export type SlotFilter = keyof typeof FITS;
export const SLOT_FILTERS = Object.keys(FITS) as [SlotFilter, ...SlotFilter[]];

/** Where an owned item is. */
export const PLACES = ["equipped", "bags", "bank", "account_bank"] as const;
export type Place = (typeof PLACES)[number];

/** The game's container numbers (Enum.BagIndex) of each part that has containers. */
export const CONTAINERS: Record<Exclude<Place, "equipped">, readonly [first: number, last: number]> = {
  bags: [-1, 5],
  bank: [6, 14],
  account_bank: [15, 23],
};

/** A bag or bank tab in words, or null for what is worn. */
export function containerName(place: Place, container: number): string | null {
  switch (place) {
    case "equipped":
      return null;
    case "bags":
      return container === -1 ? "Keyring" : container === 0 ? "Backpack" : container === 5 ? "Reagent bag" : `Bag ${container}`;
    default:
      return `Tab ${container - CONTAINERS[place][0] + 1}`;
  }
}
