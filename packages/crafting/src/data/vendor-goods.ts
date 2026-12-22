// Materials that vendors sell without a limit, so their price is fixed. Checked
// by hand on 2026-12-22, one item at a time:
// - that a vendor sells it, and not in a limited supply: vendor stock that
//   players of the ProfessionsForever addon recorded in Forever;
// - the price for one: the game's own item table (the import warns when a new
//   build changes it). A good reputation makes it a little cheaper.
// Left out: goods in limited supply (Strange Dust, blasting powder, raw fish)
// and holiday vendors (Holiday Spices, Snowball).

export interface VendorGood {
  itemId: number;
  name: string;
  /** Copper for one. */
  copper: number;
  /** The one vendor who sells it, where it is not a common trade good. */
  where?: string;
  /** The price is this vendor's own, not the item table's. */
  fixed?: true;
}

export const VENDOR_GOODS_CHECKED = "2026-12-22";

/** The goblin at Powderfuse Port caps the price of rare materials. No purchase limit; the same prices in the beta (buyboost.com, 2026-09-28) and live (recorded 2026-12). */
const MISTER_GRAPHED = "Mister Graphed, Powderfuse Port in Riverglades";

export const VENDOR_GOODS: VendorGood[] = [
  { itemId: 2320, name: "Coarse Thread", copper: 10 },
  { itemId: 2321, name: "Fine Thread", copper: 100 },
  { itemId: 4291, name: "Silken Thread", copper: 500 },
  { itemId: 8343, name: "Heavy Silken Thread", copper: 2000 },
  { itemId: 14341, name: "Rune Thread", copper: 5000 },
  { itemId: 2324, name: "Bleach", copper: 25 },
  { itemId: 2604, name: "Red Dye", copper: 50 },
  { itemId: 6260, name: "Blue Dye", copper: 50 },
  { itemId: 2605, name: "Green Dye", copper: 100 },
  { itemId: 4340, name: "Gray Dye", copper: 350 },
  { itemId: 4341, name: "Yellow Dye", copper: 500 },
  { itemId: 2325, name: "Black Dye", copper: 1000 },
  { itemId: 6261, name: "Orange Dye", copper: 1000 },
  { itemId: 4342, name: "Purple Dye", copper: 2500 },
  { itemId: 10290, name: "Pink Dye", copper: 2500 },
  { itemId: 3371, name: "Empty Vial", copper: 4 },
  { itemId: 3372, name: "Leaded Vial", copper: 40 },
  { itemId: 8925, name: "Crystal Vial", copper: 500 },
  { itemId: 18256, name: "Imbued Vial", copper: 6000 },
  { itemId: 2880, name: "Weak Flux", copper: 100 },
  { itemId: 3466, name: "Strong Flux", copper: 2000 },
  { itemId: 18567, name: "Elemental Flux", copper: 150000 },
  { itemId: 3857, name: "Coal", copper: 500 },
  { itemId: 4470, name: "Simple Wood", copper: 38 },
  { itemId: 11291, name: "Star Wood", copper: 4500 },
  { itemId: 4399, name: "Wooden Stock", copper: 200 },
  { itemId: 4400, name: "Heavy Stock", copper: 2000 },
  { itemId: 6217, name: "Copper Rod", copper: 124 },
  { itemId: 247786, name: "Mote of Magic", copper: 10 },
  { itemId: 10648, name: "Blank Parchment", copper: 500 },
  { itemId: 10647, name: "Engineer's Ink", copper: 2000 },
  { itemId: 6530, name: "Nightcrawlers", copper: 100 },
  { itemId: 4289, name: "Salt", copper: 50 },
  { itemId: 2678, name: "Mild Spices", copper: 2 },
  { itemId: 2692, name: "Hot Spices", copper: 40 },
  { itemId: 3713, name: "Soothing Spices", copper: 160 },
  { itemId: 10284, name: "Simple Flour", copper: 200 },
  { itemId: 159, name: "Refreshing Spring Water", copper: 5 },
  { itemId: 1179, name: "Ice Cold Milk", copper: 25 },
  { itemId: 1205, name: "Melon Juice", copper: 100 },
  { itemId: 1708, name: "Sweet Nectar", copper: 200 },
  { itemId: 1645, name: "Moonberry Juice", copper: 400 },
  { itemId: 8766, name: "Morning Glory Dew", copper: 800 },
  { itemId: 4536, name: "Shiny Red Apple", copper: 5 },
  { itemId: 4605, name: "Red-speckled Mushroom", copper: 25 },
  { itemId: 2594, name: "Flagon of Dwarven Honeymead", copper: 1500 },
  { itemId: 2596, name: "Skin of Dwarven Stout", copper: 120 },
  { itemId: 2686, name: "Thunder Ale", copper: 50 },
  { itemId: 2723, name: "Bottle of Dalaran Noir", copper: 50 },
  { itemId: 2894, name: "Rhapsody Malt", copper: 50 },
  { itemId: 17034, name: "Maple Seed", copper: 200 },
  { itemId: 17035, name: "Stranglethorn Seed", copper: 400 },
  { itemId: 272941, name: "Thick Logs", copper: 200000 },
  { itemId: 12363, name: "Arcane Crystal", copper: 500000, where: MISTER_GRAPHED, fixed: true },
  { itemId: 13468, name: "Black Lotus", copper: 500000, where: MISTER_GRAPHED, fixed: true },
  { itemId: 248819, name: "Fel Crystal", copper: 500000, where: MISTER_GRAPHED, fixed: true },
  { itemId: 248820, name: "Torbernite", copper: 500000, where: MISTER_GRAPHED, fixed: true },
  { itemId: 248822, name: "Death Lotus", copper: 500000, where: MISTER_GRAPHED, fixed: true },
  { itemId: 249274, name: "Stranglevine", copper: 500000, where: MISTER_GRAPHED, fixed: true },
  { itemId: 249426, name: "Pitchblende", copper: 500000, where: MISTER_GRAPHED, fixed: true },
  { itemId: 249429, name: "Pristine Scale", copper: 500000, where: MISTER_GRAPHED, fixed: true },
  { itemId: 249424, name: "Rosecap", copper: 200000, where: MISTER_GRAPHED, fixed: true },
  { itemId: 249425, name: "Bauxite", copper: 200000, where: MISTER_GRAPHED, fixed: true },
  { itemId: 249428, name: "Pristine Hide", copper: 200000, where: MISTER_GRAPHED, fixed: true },
  { itemId: 249391, name: "Pyrite", copper: 50000, where: MISTER_GRAPHED, fixed: true },
  { itemId: 249399, name: "Frilled Lichen", copper: 50000, where: MISTER_GRAPHED, fixed: true },
  { itemId: 249427, name: "Pristine Leather", copper: 50000, where: MISTER_GRAPHED, fixed: true },
];
