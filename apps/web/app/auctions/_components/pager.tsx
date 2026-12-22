import Link from "next/link";
import { pagerNumbers } from "../_lib/browse";

const cell = "flex min-w-9 items-center justify-center rounded-md px-2 py-1.5 text-sm no-underline";

export function Pager({ page, pages, href }: { page: number; pages: number; href: (page: number) => string }) {
  if (pages <= 1) return null;
  return (
    <nav aria-label="Pages" className="flex justify-center">
      <ul className="flex items-center gap-1">
        <Step label="Previous page" text="‹" page={page > 1 ? page - 1 : null} href={href} />
        {pagerNumbers(page, pages).map((n, i) =>
          n === null ? (
            <li key={`gap${i}`} aria-hidden className="px-1 text-fg-3">
              …
            </li>
          ) : (
            <li key={n}>
              <Link
                href={href(n)}
                aria-label={`Page ${n}`}
                aria-current={n === page ? "page" : undefined}
                className={`num ${cell} ${n === page ? "bg-surface-2 font-medium text-fg" : "text-fg-2 hover:bg-surface-2"}`}
              >
                {n}
              </Link>
            </li>
          ),
        )}
        <Step label="Next page" text="›" page={page < pages ? page + 1 : null} href={href} />
      </ul>
    </nav>
  );
}

function Step({ label, text, page, href }: { label: string; text: string; page: number | null; href: (page: number) => string }) {
  return (
    <li>
      {page === null ? (
        <span aria-hidden className={`${cell} text-line-strong`}>
          {text}
        </span>
      ) : (
        <Link href={href(page)} aria-label={label} className={`${cell} text-fg-2 hover:bg-surface-2`}>
          <span aria-hidden>{text}</span>
        </Link>
      )}
    </li>
  );
}
