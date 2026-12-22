"use client";

import { removeOwnUpload } from "../actions";

/** Takes back one's own upload, after asking once. */
export function RemoveButton({ id, what }: { id: string; what: string }) {
  return (
    <form
      action={removeOwnUpload}
      onSubmit={(e) => {
        if (!window.confirm(`Remove ${what}? Its prices leave the history.`)) e.preventDefault();
      }}
    >
      <input type="hidden" name="id" value={id} />
      <button type="submit" aria-label={`Remove ${what}`} className="rounded-md border border-line px-2 py-1 text-xs text-fg-2 hover:bg-surface-2">
        Remove
      </button>
    </form>
  );
}
