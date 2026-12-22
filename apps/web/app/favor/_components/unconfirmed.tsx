/** Marks a fact our sources do not settle yet. */
export function Unconfirmed({ title }: { title?: string }) {
  return (
    <span
      title={title}
      className="inline-block whitespace-nowrap rounded border border-note-line bg-note px-1 text-xs font-medium text-note-fg"
    >
      unconfirmed
    </span>
  );
}
