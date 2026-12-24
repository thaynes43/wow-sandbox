import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { db } from "@wow/db";
import { listOwnedCategories, listOwnedItems, type GearCharacter } from "@wow/gear";
import { formatCount } from "@/lib/format";
import { requireViewer } from "@/lib/session";
import { Pager } from "../../auctions/_components/pager";
import type { Params } from "../../auctions/_lib/browse";
import { categoryOptions } from "../../auctions/_lib/categories";
import { param } from "../../auctions/_lib/market";
import { CharacterBar, GearHead } from "../_components/gear-head";
import { ItemsForm } from "../_components/items-form";
import { ItemsTable } from "../_components/items-table";
import { PlaceFilter, Unseen } from "../_components/places";
import { carried, resolveCharacter } from "../_lib/character";
import { itemsQuery, parseItemsView, type ItemsView } from "../_lib/view";
import { unseenText } from "../_lib/words";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Bags and bank" };

export default async function ItemsPage({ searchParams }: { searchParams: Promise<Params> }) {
  const params = await searchParams;
  const view = parseItemsView(params);
  const { userId } = await requireViewer(`/gear/items${itemsQuery(view, param(params.c))}`);
  const { all, character } = await resolveCharacter(userId, params.c);
  if (!character) redirect("/gear/upload");
  return (
    <div className="space-y-5">
      <GearHead current="items" all={all} character={character} />
      <CharacterBar all={all} character={character} />
      <Items userId={userId} character={character} carry={carried(all, character)} view={view} />
    </div>
  );
}

async function Items({ userId, character, carry, view }: { userId: string; character: GearCharacter; carry: string | undefined; view: ItemsView }) {
  const mine = { userId, characters: [character] };
  const { place, q, slot, category } = view;
  const [found, { categories, uncategorized }] = await Promise.all([
    listOwnedItems(db, { ...mine, filters: { place: place ?? undefined, query: q, slot: slot ?? undefined, category }, page: view.page }),
    listOwnedCategories(db, mine),
  ]);
  const link = (next: Partial<ItemsView>) => `/gear/items${itemsQuery({ ...view, page: 1, ...next }, carry)}`;
  const filtered = q !== "" || slot !== null || category !== null;
  // A place nobody has looked into has no items to show, which is not "none".
  const unseen = place && unseenText(character, place);
  return (
    <>
      <PlaceFilter character={character} current={place} href={(p) => link({ place: p })} />
      {unseen ? (
        <p className="text-sm text-note-fg">{unseen}</p>
      ) : (
        <>
          {place ? null : <Unseen character={character} />}
          <ItemsForm view={view} character={carry} categories={categoryOptions(categories, uncategorized, false)} />
          <section aria-labelledby="items" className="space-y-2">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <h2 id="items" className="text-base font-medium" aria-live="polite">
                {found.total === 1 ? "1 item" : `${formatCount(found.total)} items`}
              </h2>
              {filtered ? (
                <Link href={link({ q: "", slot: null, category: null })} scroll={false} className="text-sm">
                  Clear filters
                </Link>
              ) : null}
            </div>
            {found.rows.length > 0 ? (
              <ItemsTable character={character} rows={found.rows} />
            ) : filtered ? (
              <p className="text-sm text-fg-2">Nothing here matches.</p>
            ) : place || !unseenText(character) ? (
              <p className="text-sm text-fg-2">Nothing in it.</p>
            ) : null}
            <Pager page={found.page} pages={found.pages} href={(page) => link({ page })} />
          </section>
        </>
      )}
    </>
  );
}
