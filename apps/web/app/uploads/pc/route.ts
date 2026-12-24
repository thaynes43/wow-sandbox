import { eq } from "drizzle-orm";
import { findUploadMarket } from "@wow/auctions";
import { db, users } from "@wow/db";
import { setUpRoute } from "@/lib/uploads/pcs";

// Where the script on a PC trades its setup code for a key.
export const dynamic = "force-dynamic";

export const POST = setUpRoute(async (pc) => {
  const [person] = await db.select({ name: users.name }).from(users).where(eq(users.id, pc.userId)).limit(1);
  return { name: pc.name, person: person?.name ?? null, market: findUploadMarket(pc.marketSlug)?.label ?? pc.marketSlug };
});
