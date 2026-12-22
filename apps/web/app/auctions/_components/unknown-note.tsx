import Link from "next/link";
import { formatCount } from "@/lib/format";
import type { View } from "../_lib/browse";

/** How many the filters left out only because a fact about them is unknown, with a link to those without a category. */
export function UnknownNote({ count, view, href }: { count: number; view: View<string>; href: string }) {
  if (count === 0) return null;
  return (
    <p className="text-sm text-fg-2">
      {formatCount(count)} more {count === 1 ? "has" : "have"} no known {unknownFacts(view)}.
      {view.category !== "none" && (view.category || view.minLevel !== null || view.maxLevel !== null) ? (
        <>
          {" "}
          <Link href={href}>Show them</Link>
        </>
      ) : null}
    </p>
  );
}

/** The facts the filters need and some items lack: "category or level". */
function unknownFacts(view: View<string>): string {
  return [
    view.category && view.category !== "none" ? "category" : null,
    view.minLevel !== null || view.maxLevel !== null ? "level" : null,
    view.qualities.length > 0 ? "quality" : null,
  ]
    .filter(Boolean)
    .join(" or ");
}
