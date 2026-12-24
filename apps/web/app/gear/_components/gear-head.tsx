import Link from "next/link";
import { characterName, className, type GearCharacter } from "@wow/gear";
import { carried } from "../_lib/character";
import { Ago } from "./ago";
import { CharacterSwitch } from "./character-switch";

const PAGES = [
  { key: "specs", label: "Specs", href: "/gear" },
  { key: "items", label: "Bags and bank", href: "/gear/items" },
  { key: "upload", label: "Upload", href: "/gear/upload" },
] as const;

/** The section's title and pages. The character goes along from page to page. */
export function GearHead({ current, all, character }: { current: (typeof PAGES)[number]["key"]; all: GearCharacter[]; character: GearCharacter | null }) {
  const c = carried(all, character);
  return (
    <>
      <h1 className="text-2xl font-semibold tracking-tight">Gear</h1>
      {/* Without a character the upload is all there is. */}
      {all.length > 0 ? (
        <nav aria-label="Gear" className="border-b border-line">
          <ul className="-mb-px flex gap-4 text-sm">
            {PAGES.map((page) => (
              <li key={page.key}>
                <Link
                  href={`${page.href}${c ? `?c=${c}` : ""}`}
                  aria-current={page.key === current ? "page" : undefined}
                  className={`block border-b-2 px-0.5 py-2 no-underline ${
                    page.key === current ? "border-(--link) font-medium text-fg" : "border-transparent text-fg-2 hover:border-line-strong hover:text-fg"
                  }`}
                >
                  {page.label}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
      ) : null}
    </>
  );
}

const kind = (c: GearCharacter): string => [c.level === null ? null : `Level ${c.level}`, c.class && className(c.class)].filter(Boolean).join(" ");

/** Whose gear it is. With several characters their names are where to switch. */
export function CharacterBar({ all, character: c }: { all: GearCharacter[]; character: GearCharacter }) {
  const several = all.length > 1;
  const names = all.map(characterName);
  // Two of the same name need more to tell them apart.
  const label = (o: GearCharacter, name: string) => (names.filter((n) => n === name).length > 1 && kind(o) ? `${name} (${kind(o)})` : name);
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
      <h2 className={several ? "sr-only" : "min-w-0 text-lg font-semibold tracking-tight [overflow-wrap:anywhere]"}>{characterName(c)}</h2>
      {several ? <CharacterSwitch current={c.id} characters={all.map((o, i) => ({ id: o.id, label: label(o, names[i]!) }))} /> : null}
      <p className="text-sm text-fg-2">
        {kind(c) ? `${kind(c)}, played ` : "Played "}
        <Ago at={c.lastPlayed} />
      </p>
    </div>
  );
}
