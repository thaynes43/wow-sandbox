import { cookies } from "next/headers";
import { notFound } from "next/navigation";
import { db } from "@wow/db";
import { listGearCharacters, type GearCharacter } from "@wow/gear";
import { CHARACTER_COOKIE } from "./remembered";

/**
 * The viewer's characters and the one a page is about: ?c=, else the one they
 * switched to lately, else the one played last. An id that is not the viewer's
 * is not found, whoever it belongs to. Null: they have none yet.
 */
export async function resolveCharacter(userId: string, asked: string | string[] | undefined): Promise<{ all: GearCharacter[]; character: GearCharacter | null }> {
  const all = await listGearCharacters(db, userId);
  if (asked !== undefined) return { all, character: all.find((c) => c.id === asked) ?? notFound() };
  const remembered = (await cookies()).get(CHARACTER_COOKIE)?.value;
  return { all, character: all.find((c) => c.id === remembered) ?? all[0] ?? null };
}

/** What links within the section carry: the character, unless there is only one. */
export const carried = (all: readonly GearCharacter[], character: GearCharacter | null): string | undefined => (all.length > 1 ? character?.id : undefined);
