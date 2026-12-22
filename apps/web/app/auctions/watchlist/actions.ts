"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@wow/db";
import { findMarket, markWatchesSeen, parseMoney, removeWatchOn, saveWatch, WATCH_LIMITS, type ShownWatch, type WatchKey } from "@wow/auctions";
import { requireViewer } from "@/lib/session";

// Changes to the viewer's own watchlist. Whose it is comes from the session;
// nothing in a form can name another person.

const PATH = "/auctions/watchlist";

export interface SaveWatchState {
  error: string | null;
}

/** The item a form is about, or null when it names none. */
async function readKey(form: FormData): Promise<WatchKey | null> {
  const field = (name: string) => {
    const value = form.get(name);
    return typeof value === "string" ? value : "";
  };
  const market = await findMarket(db, field("m"));
  if (!market || !/^\d{1,10}$/.test(field("item")) || !/^(-?\d{1,10})?$/.test(field("suffix"))) return null;
  return { marketId: market.id, itemId: Number(field("item")), suffixId: field("suffix") === "" ? null : Number(field("suffix")) };
}

const full = `A watchlist holds ${WATCH_LIMITS.perPerson} items. Remove one first.`;

/** Watches the item, or changes the target of a watch. An empty target means "when it is a deal". */
export async function saveOwnWatch(_before: SaveWatchState, form: FormData): Promise<SaveWatchState> {
  const viewer = await requireViewer(PATH);
  const key = await readKey(form);
  const text = form.get("target");
  const target = typeof text === "string" && text.trim() ? parseMoney(text) : null;
  if (target === null && typeof text === "string" && text.trim()) return { error: "Write a price like 5g 50s." };
  const result = key ? await saveWatch(db, { ...key, userId: viewer.userId, target }) : { status: "unknown_item" as const };
  if (result.status !== "saved") {
    return { error: { full, bad_target: "Write a price like 5g 50s.", unknown_item: "Nobody has seen this item yet." }[result.status] };
  }
  revalidatePath("/", "layout");
  return { error: null };
}

/** The star: watches the item for a deal (`on` is 1) or stops watching it. */
export async function toggleOwnWatch(form: FormData): Promise<void> {
  const viewer = await requireViewer(PATH);
  const key = await readKey(form);
  if (!key) return;
  if (form.get("on") === "1") {
    const result = await saveWatch(db, { ...key, userId: viewer.userId, target: null });
    if (result.status === "full") redirect(`${PATH}?full=1`);
  } else {
    await removeWatchOn(db, { ...key, userId: viewer.userId });
  }
  revalidatePath("/", "layout");
}

/** The page calls this once it has shown the list, with what it showed. */
export async function markOwnWatchesSeen(shown: ShownWatch[]): Promise<void> {
  const viewer = await requireViewer(PATH);
  if (!Array.isArray(shown)) return;
  await markWatchesSeen(db, {
    userId: viewer.userId,
    shown: shown.filter((w) => typeof w?.watchId === "string" && Array.isArray(w.hits) && w.hits.every((hit) => hit !== null && typeof hit === "object")),
  });
}
