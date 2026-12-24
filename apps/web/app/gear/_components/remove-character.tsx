import { characterName, type GearCharacter } from "@wow/gear";
import { removeCharacter } from "../actions";

/** Opening it is the first step, the button inside the second. */
export function RemoveCharacter({ character: c }: { character: GearCharacter }) {
  return (
    <details className="text-sm">
      <summary className="w-fit cursor-pointer rounded text-fg-2 hover:text-fg">Remove this character</summary>
      <form action={removeCharacter} className="mt-2 space-y-3 rounded-lg border border-line bg-surface p-4">
        <input type="hidden" name="character" value={c.id} />
        <p className="text-fg-2">Its gear, bags and bank leave the site. The next file that has the character brings it back.</p>
        <button type="submit" className="max-w-full rounded-md border border-line px-3 py-1.5 text-left text-sm font-medium text-danger [overflow-wrap:anywhere] hover:bg-surface-2">
          Remove {characterName(c)}
        </button>
      </form>
    </details>
  );
}
