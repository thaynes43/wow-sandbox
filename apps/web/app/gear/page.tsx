import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { db } from "@wow/db";
import { getSpecGear } from "@wow/gear";
import { requireViewer } from "@/lib/session";
import { param } from "../auctions/_lib/market";
import { CharacterBar, GearHead } from "./_components/gear-head";
import { PlaceAges } from "./_components/places";
import { RemoveCharacter } from "./_components/remove-character";
import { SpecGear } from "./_components/spec-table";
import { resolveCharacter } from "./_lib/character";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Gear" };

export default async function GearPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = await searchParams;
  const asked = param(params.c);
  const { userId } = await requireViewer(asked ? `/gear?c=${encodeURIComponent(asked)}` : "/gear");
  const { all, character } = await resolveCharacter(userId, params.c);
  if (!character) redirect("/gear/upload");
  return (
    <div className="space-y-5">
      <GearHead current="specs" all={all} character={character} />
      <div className="space-y-2">
        <CharacterBar all={all} character={character} />
        <PlaceAges character={character} />
      </div>
      <SpecGear character={character} specs={await getSpecGear(db, userId, character)} />
      <RemoveCharacter character={character} />
    </div>
  );
}
