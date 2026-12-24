"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { characterCookie } from "../_lib/remembered";

/** Switches the character and stays on the page, with its filters. Without script, the Go button does the same. */
export function CharacterSwitch({ current, characters }: { current: string; characters: { id: string; label: string }[] }) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();

  function choose(id: string) {
    document.cookie = characterCookie(id);
    const params = new URLSearchParams(searchParams.toString());
    params.set("c", id);
    params.delete("page");
    router.push(`${pathname}?${params.toString()}`);
  }

  return (
    <form method="get" className="flex w-full items-center gap-2 sm:w-auto" onSubmit={(e) => e.preventDefault()}>
      <select
        key={current}
        name="c"
        aria-label="Character"
        defaultValue={current}
        onChange={(e) => choose(e.target.value)}
        className="w-full min-w-0 max-w-full truncate rounded-md border border-line bg-surface py-1.5 pl-2 pr-1 text-base font-semibold text-fg"
      >
        {characters.map((c) => (
          <option key={c.id} value={c.id}>
            {c.label}
          </option>
        ))}
      </select>
      <noscript>
        <button type="submit" className="rounded-md border border-line px-2 py-1.5 text-sm font-normal">
          Go
        </button>
      </noscript>
    </form>
  );
}
