"use server";

import { revalidatePath } from "next/cache";
import { db } from "@wow/db";
import { ProfessionsRefused, setKnownRecipes, setOwnProfessions } from "@wow/crafting";
import { requireViewer } from "@/lib/session";
import { readProfessions } from "./_lib/professions-form";

// Changes to the viewer's own professions and recipes. Whose they are comes
// from the session; nothing in the form can name another person.

export interface SaveResult {
  error: string | null;
  /** After an error: what was sent, to go on from there. */
  sent?: Record<string, string>;
  /** Refused saves in a row. */
  tries?: number;
}

export async function saveProfessions(before: SaveResult, form: FormData): Promise<SaveResult> {
  const viewer = await requireViewer("/crafting");
  try {
    await setOwnProfessions(db, viewer.userId, readProfessions(form));
  } catch (error) {
    if (!(error instanceof ProfessionsRefused)) throw error;
    // React's own fields start with a $.
    const sent = [...form].flatMap(([name, value]) => (typeof value === "string" && !name.startsWith("$") ? [[name, value.slice(0, 40)]] : []));
    return { error: error.message, sent: Object.fromEntries(sent) as Record<string, string>, tries: (before.tries ?? 0) + 1 };
  }
  revalidatePath("/crafting");
  return { error: null };
}

/** The viewer has a recipe, or does not have it after all. */
export async function markRecipe(form: FormData): Promise<void> {
  const viewer = await requireViewer("/crafting");
  const id = Number(form.get("recipe"));
  try {
    if (Number.isInteger(id)) await setKnownRecipes(db, viewer.userId, [id], form.get("known") === "1");
  } catch (error) {
    // An id that is no recipe changes nothing.
    if (!(error instanceof ProfessionsRefused)) throw error;
  }
  revalidatePath("/crafting");
}
