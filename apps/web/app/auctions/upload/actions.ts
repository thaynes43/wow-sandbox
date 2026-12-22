"use server";

import { revalidatePath } from "next/cache";
import { db } from "@wow/db";
import { removeUpload } from "@wow/auctions";
import { requireViewer } from "@/lib/session";

/** Removes one of the viewer's own uploads. Someone else's id does nothing. */
export async function removeOwnUpload(formData: FormData): Promise<void> {
  const viewer = await requireViewer("/auctions/upload");
  const id = formData.get("id");
  if (typeof id === "string") await removeUpload(db, { userId: viewer.userId, id });
  revalidatePath("/auctions/upload");
}
