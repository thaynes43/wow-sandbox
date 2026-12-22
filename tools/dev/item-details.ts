import { SEED_ITEMS } from "@wow/auctions";
import { parseItem, storeItems } from "@wow/auctions/feed";
import { itemRecord, type MadeUpItem } from "@wow/auctions/testing";
import type { Database } from "@wow/db";
import { CRATES, findSupplyItem, MATERIALS, REWARDS, type Reward } from "@wow/favor";

// Made-up item details for `pnpm dev`, in the shape of Blizzard's records and
// through the feed's own parser, so the cards and the lines on the favor page
// have something to show. The numbers and effects are invented; nothing here
// comes from Blizzard. A few items get none, as in the real data.

const QUALITY = ["POOR", "COMMON", "UNCOMMON", "RARE", "EPIC"];
const STATS = ["Agility", "Strength", "Intellect", "Spirit", "Stamina"];
const SCHOOLS = ["Frost Damage", "Fire Damage", "Spell Healing"];
const SLOTS: [RegExp, [string, string]][] = [
  [/belt|girdle|sash|waist|cord/i, ["WAIST", "Waist"]],
  [/glove|gauntlet|handwrap/i, ["HAND", "Hands"]],
  [/boot|sabaton|sandal/i, ["FEET", "Feet"]],
  [/helm|hood|circlet|goggle/i, ["HEAD", "Head"]],
  [/shoulder|pauldron/i, ["SHOULDER", "Shoulder"]],
  [/bracer|wrist|cuff/i, ["WRIST", "Wrist"]],
  [/leg|kilt/i, ["LEGS", "Legs"]],
];
const MATERIAL: Partial<Record<string, [number, string]>> = { Tailoring: [1, "Cloth"], Leatherworking: [2, "Leather"], Blacksmithing: [3, "Mail"] };
const LONG =
  "Use: Throw a made-up flask that covers the ground in fog for 12 sec. Anyone standing in it loses 5 health every 1 sec, sees half as far, and forgets where they put their keys. (2 Min Cooldown)";

/** What the reward's recipe makes, invented from its name. */
function made(reward: Reward, n: number): MadeUpItem {
  const name = reward.name.replace(/^[^:]+: /, "");
  const base = { id: 990_100 + n, name, sell: 125 + n * 37 };
  const requiredLevel = Math.max(1, Math.round((reward.skill ?? 1) / 5));
  const armor = MATERIAL[reward.profession ?? ""];
  const slot = SLOTS.find(([words]) => words.test(name))?.[1] ?? (["CHEST", "Chest"] as [string, string]);
  if (armor) {
    return {
      ...base,
      quality: QUALITY[reward.quality],
      class: [4, "Armor"],
      subclass: armor,
      slot,
      requiredLevel,
      bind: "Binds when picked up",
      armor: 20 + n,
      stats: [[STATS[n % 5]!, 3 + (n % 9)], [STATS[(n + 2) % 5]!, 2 + (n % 7)]],
      bonuses: n % 3 === 0 ? [[SCHOOLS[n % 9 % 3]!, 4 + (n % 11)]] : undefined,
      durability: 35,
    };
  }
  const effects = n % 7 === 6 ? [LONG] : [`Use: Drink to gain ${5 + n} ${STATS[n % 5]!}. Lasts for 1 hour. (3 Sec Cooldown)`];
  return { ...base, class: [0, "Consumable"], subclass: [2, "Elixirs"], requiredLevel, effects };
}

function rewardRecord(reward: Reward, id: number, name: string, n: number): MadeUpItem {
  const base: MadeUpItem = { id, name, quality: QUALITY[reward.quality], bind: "Binds when picked up", class: [9, "Recipe"], subclass: [1, reward.profession ?? "Other"], sell: 250 };
  if (reward.kind === "tabard") return { ...base, slot: ["TABARD", "Tabard"], hideSubclass: true };
  if (reward.kind === "toy") return { ...base, flavor: "Tells you how to get a made-up sign." };
  if (reward.kind !== "recipe") return { ...base, effects: [`Use: Does something made up with ${name}.\n\nNeeds a steady hand.`] };
  const skill: [string, number] = [reward.profession!, reward.skill!];
  if (name.startsWith("Formula: Enchant ")) return { ...base, skill, effects: [`Use: Teaches you how to permanently enchant an item to give +${3 + (n % 12)} ${STATS[n % 5]!}.`] };
  const materials = [0, 1, 2, 3].slice(0, 2 + (n % 3)).map((i): [number, string, number] => {
    const m = MATERIALS[(n * 7 + i * 13) % MATERIALS.length]!;
    return [m.itemId, m.name, 1 + ((n + i * 3) % 12)];
  });
  return { ...base, skill, flavor: `Teaches you how to make ${name}.`, makes: made(reward, n), materials };
}

/** Items the dev site has no record for, like Blizzard, and one nobody has looked up. */
const NO_RECORD = [250996, 11099];
const NOT_YET = 251366;

export async function storeMadeUpDetails(db: Database): Promise<number> {
  const records: MadeUpItem[] = [
    ...REWARDS.flatMap((r, n) => [rewardRecord(r, r.itemId, r.name, n), ...(r.hordeItemId ? [rewardRecord(r, r.hordeItemId, r.hordeName ?? r.name, n)] : [])]),
    ...[...MATERIALS.map((m) => ({ id: m.itemId, name: m.name, quality: m.quality })), ...SEED_ITEMS].map((i): MadeUpItem => ({
      id: i.id,
      name: i.name,
      quality: QUALITY[i.quality],
      class: [7, "Trade Goods"],
      reagent: true,
      sell: 10,
    })),
    ...CRATES.map((c): MadeUpItem => ({
      id: c.itemId,
      name: c.name,
      quality: QUALITY[c.quality],
      requiredLevel: c.minLevel,
      effects: [`Use: Fill the crate with one of these:\n${c.fills.map((f) => `- ${f.quantity} ${findSupplyItem(f.itemId)!.name}`).join("\n")}`],
      reagent: true,
    })),
    { id: 990001, name: "Trailworn Cloak", quality: "UNCOMMON", class: [4, "Armor"], subclass: [1, "Cloth"], slot: ["CLOAK", "Back"], bind: "Binds when equipped", armor: 24, requiredLevel: 28 },
    { id: 990002, name: "Ridgeback Leggings", quality: "UNCOMMON", class: [4, "Armor"], subclass: [2, "Leather"], slot: ["LEGS", "Legs"], bind: "Binds when equipped", armor: 71, durability: 55, requiredLevel: 38 },
  ];
  // The later record wins where an item is in two lists.
  const byId = new Map(records.filter((r) => r.id !== NOT_YET).map((r) => [r.id, parseItem(r.id, NO_RECORD.includes(r.id) ? null : itemRecord(r))]));
  await storeItems(db, [...byId.values()]);
  return byId.size;
}
