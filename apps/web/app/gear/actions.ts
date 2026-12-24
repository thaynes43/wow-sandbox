"use server";

import { revalidatePath } from "next/cache";
import { notFound, redirect } from "next/navigation";
import { db } from "@wow/db";
import { ChoiceRefused, listGearCharacters, removeGearCharacter, saveGearChoices, type GearCharacter } from "@wow/gear";
import { requireViewer } from "@/lib/session";

// Changes to the viewer's own characters. Whose they are comes from the
// session. A character that is not the viewer's is not found, whether or not
// somebody else has it.

const text = (form: FormData, name: string): string => {
  const value = form.get(name);
  return typeof value === "string" ? value : "";
};

async function ownCharacter(form: FormData): Promise<{ userId: string; character: GearCharacter }> {
  const { userId } = await requireViewer("/gear");
  const id = text(form, "character");
  return { userId, character: (await listGearCharacters(db, userId)).find((c) => c.id === id) ?? notFound() };
}

/** Makes one of the game's two specs the main one; the other is the off spec. */
export async function makeMain(form: FormData): Promise<void> {
  const { userId, character } = await ownCharacter(form);
  const spec = character.specs.find((s) => String(s.group) === text(form, "group")) ?? notFound();
  await saveGearChoices(db, { userId, characterId: character.id, choices: { main: spec.group } });
  revalidatePath("/gear");
}

/** Which gear counts as a spec's: one of the game's equipment sets by name, or "" for the gear last worn. */
export async function saveSpecGear(form: FormData): Promise<{ error: string | null }> {
  const { userId, character } = await ownCharacter(form);
  const spec = character.specs.find((s) => String(s.group) === text(form, "group")) ?? notFound();
  const set = text(form, "set") || null;
  try {
    await saveGearChoices(db, { userId, characterId: character.id, choices: spec.role === "main" ? { mainSet: set } : { offSet: set } });
  } catch (error) {
    // The game's sets changed with an upload since the page was drawn.
    if (!(error instanceof ChoiceRefused)) throw error;
    revalidatePath("/gear");
    return { error: "That set is gone. These are the ones there are now." };
  }
  revalidatePath("/gear");
  return { error: null };
}

/** Forgets a character. The next file that has it brings it back. */
export async function removeCharacter(form: FormData): Promise<void> {
  const { userId, character } = await ownCharacter(form);
  await removeGearCharacter(db, { userId, characterId: character.id });
  redirect("/gear");
}
