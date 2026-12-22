import { and, eq, inArray } from "drizzle-orm";
import { integer, pgSchema, primaryKey, smallint, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { users, type Database } from "@wow/db";
import { canBeLearned, findRecipe, PROFESSIONS, SECONDARY_PROFESSIONS, SKILL_MAX, type Profession } from "./data/index.js";
import { isAssumed, type Crafter, type OwnProfession } from "./recommend.js";

// A person's own professions and recipes (migration 0009). Every function takes
// the user's id and touches only that user's rows. Callers take the id from the
// session or the agent's token, never from what someone sent.

export const craftingSchema = pgSchema("crafting");

export const ownProfessions = craftingSchema.table(
  "professions",
  {
    userId: uuid("user_id").notNull(),
    profession: text("profession").$type<Profession>().notNull(),
    skill: smallint("skill").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.profession] })],
);

export const knownRecipes = craftingSchema.table(
  "known_recipes",
  {
    userId: uuid("user_id").notNull(),
    recipeId: integer("recipe_id").notNull(),
    addedAt: timestamp("added_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.recipeId] })],
);

/** A character can learn this many primary professions, and all of the secondary ones. */
export const PRIMARY_MAX = 2;

const isPrimary = (p: Profession): boolean => !(SECONDARY_PROFESSIONS as readonly Profession[]).includes(p);

/** What is wrong with a set of professions, in words for people, or null. */
export function professionsProblem(professions: readonly OwnProfession[]): string | null {
  const names = professions.map((p) => p.profession);
  if (names.some((p) => !PROFESSIONS.includes(p))) return "Unknown profession.";
  if (new Set(names).size !== names.length) return "The same profession twice.";
  if (names.filter(isPrimary).length > PRIMARY_MAX) return `A character has at most ${PRIMARY_MAX} primary professions, plus ${SECONDARY_PROFESSIONS.join(", ").replace(/, ([^,]*)$/, " and $1")}.`;
  if (professions.some((p) => !Number.isInteger(p.skill) || p.skill < 1 || p.skill > SKILL_MAX)) return `Skill is a number from 1 to ${SKILL_MAX}.`;
  return null;
}

export class ProfessionsRefused extends Error {}

const order = (a: OwnProfession, b: OwnProfession) => Number(isPrimary(b.profession)) - Number(isPrimary(a.profession)) || a.profession.localeCompare(b.profession);

/** The person's professions, primary ones first, and the recipes they marked as known. */
export async function getOwnCrafts(db: Database, userId: string): Promise<{ professions: OwnProfession[]; recipes: number[] }> {
  const professions = await db.select({ profession: ownProfessions.profession, skill: ownProfessions.skill }).from(ownProfessions).where(eq(ownProfessions.userId, userId));
  const recipes = await db.select({ id: knownRecipes.recipeId }).from(knownRecipes).where(eq(knownRecipes.userId, userId)).orderBy(knownRecipes.recipeId);
  return { professions: professions.sort(order), recipes: recipes.map((r) => r.id).filter((id) => findRecipe(id)) } satisfies Crafter;
}

/** Replaces the person's professions with these. An empty list removes them all. Known recipes stay. */
export async function setOwnProfessions(db: Database, userId: string, professions: readonly OwnProfession[]): Promise<void> {
  const problem = professionsProblem(professions);
  if (problem) throw new ProfessionsRefused(problem);
  await db.transaction(async (tx) => {
    // Two saves at once would otherwise mix; the row lock makes the second wait.
    await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for("update");
    await tx.delete(ownProfessions).where(eq(ownProfessions.userId, userId));
    if (professions.length > 0) await tx.insert(ownProfessions).values(professions.map((p) => ({ userId, profession: p.profession, skill: p.skill })));
  });
}

/** Marks recipes the person has, or no longer has. Recipes every trainer teaches need no mark and get none. */
export async function setKnownRecipes(db: Database, userId: string, recipeIds: readonly number[], known: boolean): Promise<void> {
  const ids = [...new Set(recipeIds)].filter((id) => Number.isInteger(id) && id > 0 && id <= 2_147_483_647);
  if (ids.length === 0) return;
  if (!known) {
    await db.delete(knownRecipes).where(and(eq(knownRecipes.userId, userId), inArray(knownRecipes.recipeId, ids)));
    return;
  }
  const recipes = ids.map(findRecipe);
  if (recipes.some((r) => !r || !canBeLearned(r))) throw new ProfessionsRefused("Unknown recipe.");
  const marked = recipes.filter((r) => !isAssumed(r!)).map((r) => ({ userId, recipeId: r!.id }));
  if (marked.length > 0) await db.insert(knownRecipes).values(marked).onConflictDoNothing();
}
