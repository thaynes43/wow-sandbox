"use client";

import { removeOwnPc } from "../actions";

export function RemovePc({ id, name }: { id: string; name: string }) {
  return (
    <form
      action={removeOwnPc}
      onSubmit={(e) => {
        if (!window.confirm(`Remove ${name}? It can't send files any more.`)) e.preventDefault();
      }}
    >
      <input type="hidden" name="id" value={id} />
      <button type="submit" aria-label={`Remove ${name}`} className="rounded-md border border-line px-2 py-1 text-xs text-fg-2 hover:bg-surface-2">
        Remove
      </button>
    </form>
  );
}
