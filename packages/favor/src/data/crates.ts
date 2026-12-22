import type { Crate, Material, SourceId } from "./types.js";

// Every Waylaid Crate that gives Merchant's Favor, checked by hand. To correct
// a number, change it here, set `checked` to today and, if it came from
// somewhere new, add the source in sources.ts. See ADR-004.
//
// `favor` is what one filled crate gives. `fills` lists the bundles a crate
// accepts: exactly one of them fills it, and which one makes no difference to
// the favor. The filled crate is a different item (`sealedItemId`) that binds.

const FAVOR_SOURCES: SourceId[] = ["wow-professions", "rankedboost-crates", "wiki-sealed-crate", "wow-pilot"];
// Some sites still call the Artisan amounts unconfirmed for want of a player
// report. WoW Pilot has one, from 2026-11-12, and nobody gives other numbers.
const ARTISAN_FAVOR_SOURCES: SourceId[] = ["wow-pilot", "wow-professions", "bald-gg", "rankedboost-crates", "wiki-sealed-crate"];
const CONTENTS_SOURCES: SourceId[] = ["method-crates", "rankedboost-crates", "crate-tooltip"];

export const CRATES: Crate[] = [
  // Apprentice, white
  {
    itemId: 248682,
    name: "Waylaid Crate: Apprentice Herbs",
    rank: "Apprentice",
    kind: "Herbs",
    quality: 1,
    minLevel: 10,
    favor: 5,
    favorStatus: "confirmed",
    sealedItemId: 248765,
    fills: [
      { itemId: 2447, quantity: 20 }, // Peacebloom
      { itemId: 765, quantity: 20 }, // Silverleaf
      { itemId: 2449, quantity: 10 }, // Earthroot
      { itemId: 785, quantity: 10 }, // Mageroyal
      { itemId: 2450, quantity: 10 }, // Briarthorn
    ],
    contentsStatus: "confirmed",
    favorSources: FAVOR_SOURCES,
    contentsSources: CONTENTS_SOURCES,
    checked: "2026-12-22",
  },
  {
    itemId: 248683,
    name: "Waylaid Crate: Apprentice Ore",
    rank: "Apprentice",
    kind: "Ore",
    quality: 1,
    minLevel: 10,
    favor: 5,
    favorStatus: "confirmed",
    sealedItemId: 248765,
    fills: [
      { itemId: 2770, quantity: 20 }, // Copper Ore
      { itemId: 2771, quantity: 20 }, // Tin Ore
    ],
    contentsStatus: "confirmed",
    favorSources: FAVOR_SOURCES,
    contentsSources: CONTENTS_SOURCES,
    checked: "2026-12-22",
  },
  {
    itemId: 248684,
    name: "Waylaid Crate: Apprentice Textiles",
    rank: "Apprentice",
    kind: "Textiles",
    quality: 1,
    minLevel: 10,
    favor: 5,
    favorStatus: "confirmed",
    sealedItemId: 248765,
    fills: [
      { itemId: 2589, quantity: 40 }, // Linen Cloth
      { itemId: 2318, quantity: 20 }, // Light Leather
    ],
    contentsStatus: "confirmed",
    favorSources: FAVOR_SOURCES,
    contentsSources: CONTENTS_SOURCES,
    checked: "2026-12-22",
  },
  {
    itemId: 248685,
    name: "Waylaid Crate: Apprentice Curiosities",
    rank: "Apprentice",
    kind: "Curiosities",
    quality: 1,
    minLevel: 10,
    favor: 5,
    favorStatus: "confirmed",
    sealedItemId: 248765,
    fills: [
      { itemId: 10940, quantity: 20 }, // Strange Dust
      { itemId: 10939, quantity: 4 }, // Greater Magic Essence
      { itemId: 10978, quantity: 6 }, // Small Glimmering Shard
      { itemId: 11084, quantity: 2 }, // Large Glimmering Shard
    ],
    contentsStatus: "confirmed",
    favorSources: FAVOR_SOURCES,
    contentsSources: CONTENTS_SOURCES,
    checked: "2026-12-22",
  },
  // Journeyman, white
  {
    itemId: 248686,
    name: "Waylaid Crate: Journeyman Herbs",
    rank: "Journeyman",
    kind: "Herbs",
    quality: 1,
    minLevel: 10,
    favor: 10,
    favorStatus: "confirmed",
    sealedItemId: 248766,
    fills: [
      { itemId: 3820, quantity: 10 }, // Stranglekelp
      { itemId: 2453, quantity: 10 }, // Bruiseweed
      { itemId: 3355, quantity: 10 }, // Wild Steelbloom
      { itemId: 3369, quantity: 10 }, // Grave Moss
      { itemId: 3356, quantity: 10 }, // Kingsblood
    ],
    contentsStatus: "confirmed",
    favorSources: FAVOR_SOURCES,
    contentsSources: CONTENTS_SOURCES,
    checked: "2026-12-22",
  },
  {
    itemId: 248687,
    name: "Waylaid Crate: Journeyman Ore",
    rank: "Journeyman",
    kind: "Ore",
    quality: 1,
    minLevel: 10,
    favor: 10,
    favorStatus: "confirmed",
    sealedItemId: 248766,
    fills: [
      { itemId: 2775, quantity: 10 }, // Silver Ore
      { itemId: 2772, quantity: 20 }, // Iron Ore
    ],
    contentsStatus: "confirmed",
    favorSources: FAVOR_SOURCES,
    contentsSources: CONTENTS_SOURCES,
    checked: "2026-12-22",
  },
  {
    itemId: 248688,
    name: "Waylaid Crate: Journeyman Textiles",
    rank: "Journeyman",
    kind: "Textiles",
    quality: 1,
    minLevel: 10,
    favor: 10,
    favorStatus: "confirmed",
    sealedItemId: 248766,
    fills: [
      { itemId: 2592, quantity: 20 }, // Wool Cloth
      { itemId: 4306, quantity: 40 }, // Silk Cloth
      { itemId: 2319, quantity: 20 }, // Medium Leather
    ],
    contentsStatus: "confirmed",
    note: "wow-professions says 40 Wool Cloth; the crate itself says 20.",
    favorSources: FAVOR_SOURCES,
    contentsSources: CONTENTS_SOURCES,
    checked: "2026-12-22",
  },
  {
    itemId: 248689,
    name: "Waylaid Crate: Journeyman Curiosities",
    rank: "Journeyman",
    kind: "Curiosities",
    quality: 1,
    minLevel: 10,
    favor: 10,
    favorStatus: "confirmed",
    sealedItemId: 248766,
    fills: [
      { itemId: 11083, quantity: 20 }, // Soul Dust
      { itemId: 11082, quantity: 4 }, // Greater Astral Essence
      { itemId: 11138, quantity: 6 }, // Small Glowing Shard
      { itemId: 11139, quantity: 2 }, // Large Glowing Shard
    ],
    contentsStatus: "confirmed",
    favorSources: FAVOR_SOURCES,
    contentsSources: CONTENTS_SOURCES,
    checked: "2026-12-22",
  },
  // Expert, white
  {
    itemId: 248690,
    name: "Waylaid Crate: Earthly Expert Herbs",
    rank: "Expert",
    kind: "Herbs",
    quality: 1,
    minLevel: 20,
    favor: 15,
    favorStatus: "confirmed",
    sealedItemId: 248767,
    fills: [
      { itemId: 3357, quantity: 20 }, // Liferoot
      { itemId: 3818, quantity: 10 }, // Fadeleaf
      { itemId: 3821, quantity: 10 }, // Goldthorn
      { itemId: 3358, quantity: 10 }, // Khadgar's Whisker
    ],
    contentsStatus: "confirmed",
    favorSources: FAVOR_SOURCES,
    contentsSources: CONTENTS_SOURCES,
    checked: "2026-12-22",
  },
  {
    itemId: 248691,
    name: "Waylaid Crate: Flowering Expert Herbs",
    rank: "Expert",
    kind: "Herbs",
    quality: 1,
    minLevel: 20,
    favor: 15,
    favorStatus: "confirmed",
    sealedItemId: 248767,
    fills: [
      { itemId: 3819, quantity: 10 }, // Wintersbite
      { itemId: 4625, quantity: 10 }, // Firebloom
      { itemId: 8831, quantity: 20 }, // Purple Lotus
      { itemId: 8836, quantity: 10 }, // Arthas' Tears
    ],
    contentsStatus: "confirmed",
    favorSources: FAVOR_SOURCES,
    contentsSources: CONTENTS_SOURCES,
    checked: "2026-12-22",
  },
  {
    itemId: 248692,
    name: "Waylaid Crate: Expert Ore",
    rank: "Expert",
    kind: "Ore",
    quality: 1,
    minLevel: 20,
    favor: 15,
    favorStatus: "confirmed",
    sealedItemId: 248767,
    fills: [
      { itemId: 2776, quantity: 10 }, // Gold Ore
      { itemId: 3858, quantity: 20 }, // Mithril Ore
    ],
    contentsStatus: "confirmed",
    favorSources: FAVOR_SOURCES,
    contentsSources: CONTENTS_SOURCES,
    checked: "2026-12-22",
  },
  {
    itemId: 248693,
    name: "Waylaid Crate: Expert Textiles",
    rank: "Expert",
    kind: "Textiles",
    quality: 1,
    minLevel: 20,
    favor: 15,
    favorStatus: "confirmed",
    sealedItemId: 248767,
    fills: [
      { itemId: 4338, quantity: 40 }, // Mageweave Cloth
      { itemId: 4234, quantity: 20 }, // Heavy Leather
    ],
    contentsStatus: "confirmed",
    favorSources: FAVOR_SOURCES,
    contentsSources: CONTENTS_SOURCES,
    checked: "2026-12-22",
  },
  {
    itemId: 248694,
    name: "Waylaid Crate: Expert Curiosities",
    rank: "Expert",
    kind: "Curiosities",
    quality: 1,
    minLevel: 20,
    favor: 15,
    favorStatus: "confirmed",
    sealedItemId: 248767,
    fills: [
      { itemId: 11137, quantity: 20 }, // Vision Dust
      { itemId: 11135, quantity: 4 }, // Greater Mystic Essence
      { itemId: 11177, quantity: 6 }, // Small Radiant Shard
      { itemId: 11178, quantity: 2 }, // Large Radiant Shard
    ],
    contentsStatus: "confirmed",
    favorSources: FAVOR_SOURCES,
    contentsSources: CONTENTS_SOURCES,
    checked: "2026-12-22",
  },
  // Artisan, white
  {
    itemId: 248695,
    name: "Waylaid Crate: Earthly Artisan Herbs",
    rank: "Artisan",
    kind: "Herbs",
    quality: 1,
    minLevel: 35,
    favor: 20,
    favorStatus: "confirmed",
    sealedItemId: 248768,
    fills: [
      { itemId: 13464, quantity: 10 }, // Golden Sansam
      { itemId: 8838, quantity: 20 }, // Sungrass
      { itemId: 8839, quantity: 10 }, // Blindweed
      { itemId: 8845, quantity: 10 }, // Ghost Mushroom
      { itemId: 8846, quantity: 10 }, // Gromsblood
    ],
    contentsStatus: "confirmed",
    favorSources: ARTISAN_FAVOR_SOURCES,
    contentsSources: CONTENTS_SOURCES,
    checked: "2026-12-22",
  },
  {
    itemId: 248696,
    name: "Waylaid Crate: Flowering Artisan Herbs",
    rank: "Artisan",
    kind: "Herbs",
    quality: 1,
    minLevel: 35,
    favor: 20,
    favorStatus: "confirmed",
    sealedItemId: 248768,
    fills: [
      { itemId: 13463, quantity: 20 }, // Dreamfoil
      { itemId: 13465, quantity: 20 }, // Mountain Silversage
      { itemId: 13466, quantity: 20 }, // Plaguebloom
      { itemId: 13467, quantity: 20 }, // Icecap
    ],
    contentsStatus: "confirmed",
    favorSources: ARTISAN_FAVOR_SOURCES,
    contentsSources: CONTENTS_SOURCES,
    checked: "2026-12-22",
  },
  {
    itemId: 248697,
    name: "Waylaid Crate: Artisan Ore",
    rank: "Artisan",
    kind: "Ore",
    quality: 1,
    minLevel: 35,
    favor: 20,
    favorStatus: "confirmed",
    sealedItemId: 248768,
    fills: [
      { itemId: 7911, quantity: 10 }, // Truesilver Ore
      { itemId: 10620, quantity: 20 }, // Thorium Ore
      { itemId: 11099, quantity: 20 }, // Dark Iron Ore
    ],
    contentsStatus: "confirmed",
    favorSources: ARTISAN_FAVOR_SOURCES,
    contentsSources: CONTENTS_SOURCES,
    checked: "2026-12-22",
  },
  {
    itemId: 248698,
    name: "Waylaid Crate: Artisan Textiles",
    rank: "Artisan",
    kind: "Textiles",
    quality: 1,
    minLevel: 35,
    favor: 20,
    favorStatus: "confirmed",
    sealedItemId: 248768,
    fills: [
      { itemId: 14047, quantity: 40 }, // Runecloth
      { itemId: 4304, quantity: 20 }, // Thick Leather
      { itemId: 8170, quantity: 20 }, // Rugged Leather
    ],
    contentsStatus: "confirmed",
    favorSources: ARTISAN_FAVOR_SOURCES,
    contentsSources: CONTENTS_SOURCES,
    checked: "2026-12-22",
  },
  {
    itemId: 248699,
    name: "Waylaid Crate: Artisan Curiosities",
    rank: "Artisan",
    kind: "Curiosities",
    quality: 1,
    minLevel: 35,
    favor: 20,
    favorStatus: "confirmed",
    sealedItemId: 248768,
    fills: [
      { itemId: 11176, quantity: 20 }, // Dream Dust
      { itemId: 11175, quantity: 4 }, // Greater Nether Essence
      { itemId: 14343, quantity: 6 }, // Small Brilliant Shard
      { itemId: 14344, quantity: 2 }, // Large Brilliant Shard
    ],
    contentsStatus: "confirmed",
    favorSources: ARTISAN_FAVOR_SOURCES,
    contentsSources: CONTENTS_SOURCES,
    checked: "2026-12-22",
  },
  // Apprentice, green
  {
    itemId: 248702,
    name: "Waylaid Crate: Apprentice Fabrics",
    rank: "Apprentice",
    kind: "Fabrics",
    quality: 2,
    minLevel: 10,
    favor: 10,
    favorStatus: "confirmed",
    sealedItemId: 248770,
    fills: [
      { itemId: 4231, quantity: 2 }, // Cured Light Hide
      { itemId: 2996, quantity: 20 }, // Bolt of Linen Cloth
    ],
    contentsStatus: "confirmed",
    favorSources: FAVOR_SOURCES,
    contentsSources: CONTENTS_SOURCES,
    checked: "2026-12-22",
  },
  {
    itemId: 248703,
    name: "Waylaid Crate: Apprentice Ingots",
    rank: "Apprentice",
    kind: "Ingots",
    quality: 2,
    minLevel: 10,
    favor: 10,
    favorStatus: "confirmed",
    sealedItemId: 248770,
    fills: [
      { itemId: 2840, quantity: 20 }, // Copper Bar
      { itemId: 3576, quantity: 20 }, // Tin Bar
      { itemId: 2841, quantity: 10 }, // Bronze Bar
    ],
    contentsStatus: "confirmed",
    favorSources: FAVOR_SOURCES,
    contentsSources: CONTENTS_SOURCES,
    checked: "2026-12-22",
  },
  {
    itemId: 248704,
    name: "Waylaid Crate: Apprentice Parts",
    rank: "Apprentice",
    kind: "Parts",
    quality: 2,
    minLevel: 10,
    favor: 10,
    favorStatus: "confirmed",
    sealedItemId: 248770,
    fills: [
      { itemId: 4359, quantity: 16 }, // Handful of Copper Bolts
      { itemId: 4361, quantity: 16 }, // Copper Tube
      { itemId: 4363, quantity: 4 }, // Copper Modulator
    ],
    contentsStatus: "confirmed",
    favorSources: FAVOR_SOURCES,
    contentsSources: CONTENTS_SOURCES,
    checked: "2026-12-22",
  },
  // Journeyman, green
  {
    itemId: 248705,
    name: "Waylaid Crate: Journeyman Fabrics",
    rank: "Journeyman",
    kind: "Fabrics",
    quality: 2,
    minLevel: 10,
    favor: 20,
    favorStatus: "confirmed",
    sealedItemId: 248771,
    fills: [
      { itemId: 2997, quantity: 6 }, // Bolt of Woolen Cloth
      { itemId: 4305, quantity: 10 }, // Bolt of Silk Cloth
      { itemId: 4233, quantity: 2 }, // Cured Medium Hide
    ],
    contentsStatus: "confirmed",
    favorSources: FAVOR_SOURCES,
    contentsSources: CONTENTS_SOURCES,
    checked: "2026-12-22",
  },
  {
    itemId: 248706,
    name: "Waylaid Crate: Journeyman Ingots",
    rank: "Journeyman",
    kind: "Ingots",
    quality: 2,
    minLevel: 10,
    favor: 20,
    favorStatus: "confirmed",
    sealedItemId: 248771,
    fills: [
      { itemId: 2842, quantity: 10 }, // Silver Bar
      { itemId: 3575, quantity: 20 }, // Iron Bar
    ],
    contentsStatus: "confirmed",
    favorSources: FAVOR_SOURCES,
    contentsSources: CONTENTS_SOURCES,
    checked: "2026-12-22",
  },
  {
    itemId: 248707,
    name: "Waylaid Crate: Journeyman Parts",
    rank: "Journeyman",
    kind: "Parts",
    quality: 2,
    minLevel: 10,
    favor: 20,
    favorStatus: "confirmed",
    sealedItemId: 248771,
    fills: [
      { itemId: 4371, quantity: 8 }, // Bronze Tube
      { itemId: 4375, quantity: 7 }, // Whirring Bronze Gizmo
      { itemId: 4382, quantity: 4 }, // Bronze Framework
      { itemId: 10558, quantity: 45 }, // Gold Power Core
    ],
    contentsStatus: "confirmed",
    favorSources: FAVOR_SOURCES,
    contentsSources: CONTENTS_SOURCES,
    checked: "2026-12-22",
  },
  // Expert, green
  {
    itemId: 248708,
    name: "Waylaid Crate: Expert Fabrics",
    rank: "Expert",
    kind: "Fabrics",
    quality: 2,
    minLevel: 20,
    favor: 30,
    favorStatus: "confirmed",
    sealedItemId: 248772,
    fills: [
      { itemId: 4339, quantity: 8 }, // Bolt of Mageweave
      { itemId: 4236, quantity: 2 }, // Cured Heavy Hide
    ],
    contentsStatus: "confirmed",
    favorSources: FAVOR_SOURCES,
    contentsSources: CONTENTS_SOURCES,
    checked: "2026-12-22",
  },
  {
    itemId: 248709,
    name: "Waylaid Crate: Expert Ingots",
    rank: "Expert",
    kind: "Ingots",
    quality: 2,
    minLevel: 20,
    favor: 30,
    favorStatus: "confirmed",
    sealedItemId: 248772,
    fills: [
      { itemId: 3860, quantity: 20 }, // Mithril Bar
      { itemId: 3859, quantity: 15 }, // Steel Bar
      { itemId: 3577, quantity: 10 }, // Gold Bar
    ],
    contentsStatus: "confirmed",
    favorSources: FAVOR_SOURCES,
    contentsSources: CONTENTS_SOURCES,
    checked: "2026-12-22",
  },
  {
    itemId: 248710,
    name: "Waylaid Crate: Expert Parts",
    rank: "Expert",
    kind: "Parts",
    quality: 2,
    minLevel: 20,
    favor: 30,
    favorStatus: "confirmed",
    sealedItemId: 248772,
    fills: [
      { itemId: 4387, quantity: 8 }, // Iron Strut
      { itemId: 10559, quantity: 5 }, // Mithril Tube
      { itemId: 10560, quantity: 12 }, // Unstable Trigger
      { itemId: 10561, quantity: 5 }, // Mithril Casing
    ],
    contentsStatus: "confirmed",
    favorSources: FAVOR_SOURCES,
    contentsSources: CONTENTS_SOURCES,
    checked: "2026-12-22",
  },
  // Artisan, green
  {
    itemId: 248711,
    name: "Waylaid Crate: Artisan Fabrics",
    rank: "Artisan",
    kind: "Fabrics",
    quality: 2,
    minLevel: 35,
    favor: 40,
    favorStatus: "confirmed",
    sealedItemId: 248773,
    fills: [
      { itemId: 14048, quantity: 8 }, // Bolt of Runecloth
      { itemId: 8172, quantity: 2 }, // Cured Thick Hide
    ],
    contentsStatus: "confirmed",
    favorSources: ARTISAN_FAVOR_SOURCES,
    contentsSources: CONTENTS_SOURCES,
    checked: "2026-12-22",
  },
  {
    itemId: 248712,
    name: "Waylaid Crate: Artisan Ingots",
    rank: "Artisan",
    kind: "Ingots",
    quality: 2,
    minLevel: 35,
    favor: 40,
    favorStatus: "confirmed",
    sealedItemId: 248773,
    fills: [
      { itemId: 11371, quantity: 2 }, // Dark Iron Bar
      { itemId: 6037, quantity: 10 }, // Truesilver Bar
      { itemId: 12359, quantity: 20 }, // Thorium Bar
    ],
    contentsStatus: "confirmed",
    favorSources: ARTISAN_FAVOR_SOURCES,
    contentsSources: CONTENTS_SOURCES,
    checked: "2026-12-22",
  },
  {
    itemId: 248713,
    name: "Waylaid Crate: Artisan Parts",
    rank: "Artisan",
    kind: "Parts",
    quality: 2,
    minLevel: 35,
    favor: 40,
    favorStatus: "confirmed",
    sealedItemId: 248773,
    fills: [
      { itemId: 15994, quantity: 5 }, // Thorium Widget
      { itemId: 18631, quantity: 5 }, // Truesilver Transformer
      { itemId: 16000, quantity: 2 }, // Thorium Tube
    ],
    contentsStatus: "confirmed",
    favorSources: ARTISAN_FAVOR_SOURCES,
    contentsSources: CONTENTS_SOURCES,
    checked: "2026-12-22",
  },
];

/** The items crates are filled with. */
export const MATERIALS: Material[] = [
  { itemId: 2447, name: "Peacebloom", quality: 1 },
  { itemId: 765, name: "Silverleaf", quality: 1 },
  { itemId: 2449, name: "Earthroot", quality: 1 },
  { itemId: 785, name: "Mageroyal", quality: 1 },
  { itemId: 2450, name: "Briarthorn", quality: 1 },
  { itemId: 2770, name: "Copper Ore", quality: 1 },
  { itemId: 2771, name: "Tin Ore", quality: 1 },
  { itemId: 2589, name: "Linen Cloth", quality: 1 },
  { itemId: 2318, name: "Light Leather", quality: 1 },
  { itemId: 10940, name: "Strange Dust", quality: 1 },
  { itemId: 10939, name: "Greater Magic Essence", quality: 2 },
  { itemId: 10978, name: "Small Glimmering Shard", quality: 3 },
  { itemId: 11084, name: "Large Glimmering Shard", quality: 3 },
  { itemId: 3820, name: "Stranglekelp", quality: 1 },
  { itemId: 2453, name: "Bruiseweed", quality: 1 },
  { itemId: 3355, name: "Wild Steelbloom", quality: 1 },
  { itemId: 3369, name: "Grave Moss", quality: 1 },
  { itemId: 3356, name: "Kingsblood", quality: 1 },
  { itemId: 2775, name: "Silver Ore", quality: 2 },
  { itemId: 2772, name: "Iron Ore", quality: 1 },
  { itemId: 2592, name: "Wool Cloth", quality: 1 },
  { itemId: 4306, name: "Silk Cloth", quality: 1 },
  { itemId: 2319, name: "Medium Leather", quality: 1 },
  { itemId: 11083, name: "Soul Dust", quality: 1 },
  { itemId: 11082, name: "Greater Astral Essence", quality: 2 },
  { itemId: 11138, name: "Small Glowing Shard", quality: 3 },
  { itemId: 11139, name: "Large Glowing Shard", quality: 3 },
  { itemId: 3357, name: "Liferoot", quality: 1 },
  { itemId: 3818, name: "Fadeleaf", quality: 1 },
  { itemId: 3821, name: "Goldthorn", quality: 1 },
  { itemId: 3358, name: "Khadgar's Whisker", quality: 1 },
  { itemId: 3819, name: "Wintersbite", quality: 1 },
  { itemId: 4625, name: "Firebloom", quality: 1 },
  { itemId: 8831, name: "Purple Lotus", quality: 1 },
  { itemId: 8836, name: "Arthas' Tears", quality: 1 },
  { itemId: 2776, name: "Gold Ore", quality: 2 },
  { itemId: 3858, name: "Mithril Ore", quality: 1 },
  { itemId: 4338, name: "Mageweave Cloth", quality: 1 },
  { itemId: 4234, name: "Heavy Leather", quality: 1 },
  { itemId: 11137, name: "Vision Dust", quality: 1 },
  { itemId: 11135, name: "Greater Mystic Essence", quality: 2 },
  { itemId: 11177, name: "Small Radiant Shard", quality: 3 },
  { itemId: 11178, name: "Large Radiant Shard", quality: 3 },
  { itemId: 13464, name: "Golden Sansam", quality: 1 },
  { itemId: 8838, name: "Sungrass", quality: 1 },
  { itemId: 8839, name: "Blindweed", quality: 1 },
  { itemId: 8845, name: "Ghost Mushroom", quality: 1 },
  { itemId: 8846, name: "Gromsblood", quality: 1 },
  { itemId: 13463, name: "Dreamfoil", quality: 1 },
  { itemId: 13465, name: "Mountain Silversage", quality: 1 },
  { itemId: 13466, name: "Plaguebloom", quality: 1 },
  { itemId: 13467, name: "Icecap", quality: 1 },
  { itemId: 7911, name: "Truesilver Ore", quality: 2 },
  { itemId: 10620, name: "Thorium Ore", quality: 1 },
  { itemId: 11099, name: "Dark Iron Ore", quality: 1 },
  { itemId: 14047, name: "Runecloth", quality: 1 },
  { itemId: 4304, name: "Thick Leather", quality: 1 },
  { itemId: 8170, name: "Rugged Leather", quality: 1 },
  { itemId: 11176, name: "Dream Dust", quality: 1 },
  { itemId: 11175, name: "Greater Nether Essence", quality: 2 },
  { itemId: 14343, name: "Small Brilliant Shard", quality: 3 },
  { itemId: 14344, name: "Large Brilliant Shard", quality: 3 },
  { itemId: 4231, name: "Cured Light Hide", quality: 1 },
  { itemId: 2996, name: "Bolt of Linen Cloth", quality: 1 },
  { itemId: 2840, name: "Copper Bar", quality: 1 },
  { itemId: 3576, name: "Tin Bar", quality: 1 },
  { itemId: 2841, name: "Bronze Bar", quality: 1 },
  { itemId: 4359, name: "Handful of Copper Bolts", quality: 1 },
  { itemId: 4361, name: "Copper Tube", quality: 1 },
  { itemId: 4363, name: "Copper Modulator", quality: 1 },
  { itemId: 2997, name: "Bolt of Woolen Cloth", quality: 1 },
  { itemId: 4305, name: "Bolt of Silk Cloth", quality: 1 },
  { itemId: 4233, name: "Cured Medium Hide", quality: 1 },
  { itemId: 2842, name: "Silver Bar", quality: 2 },
  { itemId: 3575, name: "Iron Bar", quality: 1 },
  { itemId: 4371, name: "Bronze Tube", quality: 1 },
  { itemId: 4375, name: "Whirring Bronze Gizmo", quality: 1 },
  { itemId: 4382, name: "Bronze Framework", quality: 1 },
  { itemId: 10558, name: "Gold Power Core", quality: 1 },
  { itemId: 4339, name: "Bolt of Mageweave", quality: 1 },
  { itemId: 4236, name: "Cured Heavy Hide", quality: 1 },
  { itemId: 3860, name: "Mithril Bar", quality: 1 },
  { itemId: 3859, name: "Steel Bar", quality: 1 },
  { itemId: 3577, name: "Gold Bar", quality: 2 },
  { itemId: 4387, name: "Iron Strut", quality: 1 },
  { itemId: 10559, name: "Mithril Tube", quality: 1 },
  { itemId: 10560, name: "Unstable Trigger", quality: 1 },
  { itemId: 10561, name: "Mithril Casing", quality: 1 },
  { itemId: 14048, name: "Bolt of Runecloth", quality: 1 },
  { itemId: 8172, name: "Cured Thick Hide", quality: 1 },
  { itemId: 11371, name: "Dark Iron Bar", quality: 1 },
  { itemId: 6037, name: "Truesilver Bar", quality: 2 },
  { itemId: 12359, name: "Thorium Bar", quality: 1 },
  { itemId: 15994, name: "Thorium Widget", quality: 1 },
  { itemId: 18631, name: "Truesilver Transformer", quality: 1 },
  { itemId: 16000, name: "Thorium Tube", quality: 1 },
];
