import type { OwnProfession } from "@wow/crafting";
import { SECONDARY_PROFESSIONS, type Profession } from "@wow/crafting/types";

/** What the professions form sent. Not checked here: setOwnProfessions refuses what makes no sense. */
export function readProfessions(form: FormData): OwnProfession[] {
  const text = (name: string): string => {
    const value = form.get(name);
    return typeof value === "string" ? value.trim() : "";
  };
  const primary = (["first", "second"] as const).flatMap((slot) => {
    const profession = text(slot);
    return profession ? [{ profession: profession as Profession, skill: Number(text(`${slot}Skill`) || 1) }] : [];
  });
  const secondary = SECONDARY_PROFESSIONS.flatMap((profession) => {
    const skill = text(`skill-${profession}`);
    return skill ? [{ profession, skill: Number(skill) }] : [];
  });
  return [...primary, ...secondary];
}
