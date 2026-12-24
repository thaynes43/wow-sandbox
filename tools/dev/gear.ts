import { sql } from "drizzle-orm";
import { slotWord } from "@wow/auctions";
import { parseItem, storeItems } from "@wow/auctions/feed";
import { itemRecord } from "@wow/auctions/testing";
import { account, users, type Database } from "@wow/db";
import type { Persona } from "@wow/fake-oidc";
import { getGearItemIds, runGearUpload, startGearUpload } from "@wow/gear";
import { asBytes, fakeLedger, MADE_UP } from "@wow/gear/testing";

// Made-up characters for `pnpm dev`, for the person "Test Member" only: the
// "Test Newcomer" on the sign-in page has none, to see a first visit. They go
// in as uploads, and what their gear does is invented.

const STATS = ["Strength", "Agility", "Stamina", "Intellect", "Spirit"];
const QUALITY = ["POOR", "COMMON", "UNCOMMON", "RARE", "EPIC", "LEGENDARY"];

export async function storeMadeUpGear(db: Database, person: Persona): Promise<number> {
  // The person exists before they first sign in, so that the characters are theirs.
  const [user] = await db.insert(users).values({ email: person.email, name: person.name }).returning({ id: users.id });
  await db.insert(account).values({ userId: user!.id, providerId: "authentik", accountId: person.sub });

  const now = Math.floor(Date.now() / 1000);
  let characters = 0;
  for (const ledger of [MADE_UP.account(now - 2 * 3600), MADE_UP.newAccount(now)]) {
    const upload = await runGearUpload(db, await startGearUpload(db, user!.id), asBytes(fakeLedger(ledger)));
    if (upload.status !== "stored") throw new Error(`made-up gear: ${upload.status}, ${upload.message}`);
    characters += upload.characters ?? 0;
  }
  await storeWhatGearDoes(db);
  return characters;
}

/** Records in Blizzard's shape for what is worn, with invented numbers. The rest has none, as in the real data. */
async function storeWhatGearDoes(db: Database): Promise<void> {
  const worn = await db.execute(sql`
    SELECT g.*, c.class, c.subclass FROM auctions.game_items g JOIN auctions.game_item_categories c USING (class_id, subclass_id)
     WHERE g.item_id = ANY(${sql.param(await getGearItemIds(db))}::int[]) AND g.class_id IN (2, 4) AND g.name IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM auctions.api_item_names n WHERE n.item_id = g.item_id)`);
  await storeItems(
    db,
    worn.rows.map((r) => {
      const [id, level] = [Number(r.item_id), Number(r.item_level ?? 1)];
      const stat = (n: number): [string, number] => [STATS[(id + n) % STATS.length]!, 1 + ((id + n * 3) % Math.max(2, Math.round(level / 3)))];
      const slot = String(r.inventory_type);
      return parseItem(
        id,
        itemRecord({
          id,
          name: String(r.name),
          quality: QUALITY[Number(r.quality)],
          class: [Number(r.class_id), String(r.class)],
          subclass: [Number(r.subclass_id), String(r.subclass)],
          slot: [slot, slotWord(slot) ?? "Worn"],
          level,
          requiredLevel: Number(r.required_level ?? 0),
          bind: "Binds when picked up",
          ...(Number(r.class_id) === 2 ? { weapon: { damage: `${level} - ${level * 2} Damage`, speed: "Speed 2.60", dps: "(made-up damage per second)" } } : { armor: level * 5 }),
          stats: [stat(0), stat(2)],
          durability: 60,
        }),
      );
    }),
  );
}
