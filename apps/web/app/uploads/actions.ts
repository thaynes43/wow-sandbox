"use server";

import { revalidatePath } from "next/cache";
import { findUploadMarket } from "@wow/auctions";
import { db } from "@wow/db";
import { siteUrl } from "@wow/site";
import { addPc, PC_LIMITS, removePc, setupCommand } from "@wow/uploads";
import { requireViewer } from "@/lib/session";

// The viewer's own PCs. Whose they are comes from the session.

const PATH = "/uploads";

export interface AddedPc {
  error: string | null;
  /** The command to paste. This answer is the only place that ever holds its code. */
  added: { id: string; name: string; command: string; expiresAt: string } | null;
}

export async function startPcSetup(_before: AddedPc, form: FormData): Promise<AddedPc> {
  const viewer = await requireViewer(PATH);
  const market = form.get("market");
  if (typeof market !== "string" || !findUploadMarket(market)) return { error: "Choose the market you scan.", added: null };
  const result = await addPc(db, { userId: viewer.userId, name: form.get("name"), marketSlug: market });
  if (result.status === "bad_name") return { error: `Give the PC a name of at most ${PC_LIMITS.name} characters.`, added: null };
  if (result.status === "full") return { error: `You have ${PC_LIMITS.perUser} PCs already. Remove one first.`, added: null };
  return { error: null, added: { id: result.id, name: result.name, command: setupCommand(siteUrl(), result.code), expiresAt: result.expiresAt.toISOString() } };
}

/** Ends a PC's access at once. Someone else's id does nothing. */
export async function removeOwnPc(form: FormData): Promise<void> {
  const viewer = await requireViewer(PATH);
  const id = form.get("id");
  if (typeof id === "string") await removePc(db, { userId: viewer.userId, id });
  revalidatePath(PATH);
}
