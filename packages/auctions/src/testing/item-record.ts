// Made-up item records in the shape Blizzard's item endpoint answers with, for
// tests and `pnpm dev`. The field names are Blizzard's; the values are whatever
// the caller invents.

export interface MadeUpItem {
  id: number;
  name: string;
  quality?: string;
  class?: [id: number, name: string];
  subclass?: [id: number, name: string];
  /** The game hides a subclass that says nothing, such as "Other". */
  hideSubclass?: boolean;
  slot?: [code: string, name: string];
  level?: number;
  requiredLevel?: number;
  bind?: string;
  unique?: string;
  bag?: string;
  weapon?: { damage: string; speed: string; dps: string };
  armor?: number;
  stats?: [name: string, value: number][];
  /** Shown in green. */
  bonuses?: [name: string, value: number][];
  effects?: string[];
  durability?: number;
  skill?: [profession: string, level: number];
  flavor?: string;
  reagent?: boolean;
  sell?: number;
  makes?: MadeUpItem;
  materials?: [id: number, name: string, quantity: number][];
}

const display = (display_string: string) => ({ display_string });

function preview(i: MadeUpItem): Record<string, unknown> {
  const stat = (green: boolean) => (s: [string, number]) => ({
    type: { type: s[0].toUpperCase().replace(/ /g, "_"), name: s[0] },
    value: s[1],
    ...(green ? { is_equip_bonus: true } : {}),
    display: { ...display(`+${s[1]} ${s[0]}`), color: { r: 255, g: 255, b: 255, a: 1 } },
  });
  const stats = [...(i.stats ?? []).map(stat(false)), ...(i.bonuses ?? []).map(stat(true))];
  const requirements = {
    ...(i.requiredLevel ? { level: { value: i.requiredLevel, ...display(`Requires Level ${i.requiredLevel}`) } } : {}),
    ...(i.skill ? { skill: { profession: { name: i.skill[0], id: 1 }, level: i.skill[1], ...display(`Requires ${i.skill[0]} (${i.skill[1]})`) } } : {}),
  };
  return {
    item: { key: { href: "https://example.test/" }, id: i.id },
    quality: { type: i.quality ?? "COMMON", name: "" },
    name: i.name,
    item_class: { id: i.class?.[0] ?? 15, name: i.class?.[1] ?? "Miscellaneous" },
    item_subclass: { id: i.subclass?.[0] ?? 0, name: i.subclass?.[1] ?? "Junk" },
    inventory_type: { type: i.slot?.[0] ?? "NON_EQUIP", name: i.slot?.[1] ?? "Non-equippable" },
    ...(i.hideSubclass ?? !i.slot ? { is_subclass_hidden: true } : {}),
    ...(i.bind ? { binding: { type: "ON_ACQUIRE", name: i.bind } } : {}),
    ...(i.unique ? { unique_equipped: i.unique } : {}),
    ...(i.bag ? { container_slots: { value: 1, ...display(i.bag) } } : {}),
    ...(i.weapon
      ? { weapon: { damage: display(i.weapon.damage), attack_speed: display(i.weapon.speed), dps: display(i.weapon.dps) } }
      : {}),
    ...(i.armor ? { armor: { value: i.armor, display: display(`${i.armor} Armor`) } } : {}),
    ...(stats.length > 0 ? { stats } : {}),
    ...(i.effects ? { spells: i.effects.map((description, n) => ({ spell: { name: "Made up", id: n + 1 }, description })) } : {}),
    ...(i.durability ? { durability: { value: i.durability, ...display(`Durability ${i.durability} / ${i.durability}`) } } : {}),
    ...(Object.keys(requirements).length > 0 ? { requirements } : {}),
    ...(i.flavor ? { description: i.flavor } : {}),
    ...(i.reagent ? { crafting_reagent: "Crafting Reagent" } : {}),
    ...(i.sell ? { sell_price: { value: i.sell, display_strings: { header: "Sell Price:" } } } : {}),
    ...(i.makes
      ? {
          recipe: {
            item: preview(i.makes),
            reagents: (i.materials ?? []).map(([id, name, quantity]) => ({ reagent: { name, id }, quantity })),
            reagents_display_string: "",
          },
        }
      : {}),
  };
}

export function itemRecord(i: MadeUpItem): Record<string, unknown> {
  const p = preview(i);
  return {
    id: i.id,
    name: i.name,
    quality: p.quality,
    level: i.level ?? 1,
    required_level: i.requiredLevel ?? 0,
    item_class: p.item_class,
    item_subclass: p.item_subclass,
    inventory_type: p.inventory_type,
    preview_item: p,
  };
}
