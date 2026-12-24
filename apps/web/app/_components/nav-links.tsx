"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { Section } from "../sections";

export function NavLinks({ sections }: { sections: Section[] }) {
  const pathname = usePathname();
  return (
    <ul className="flex items-center gap-1">
      {sections.map((section) => {
        const active = pathname === section.href || pathname.startsWith(`${section.href}/`);
        return (
          <li key={section.href}>
            <Link
              href={section.href}
              aria-current={active ? "page" : undefined}
              className={`whitespace-nowrap rounded-md px-2.5 py-1.5 text-sm no-underline transition-colors ${
                active ? "bg-surface-2 font-medium text-fg" : "text-fg-2 hover:bg-surface-2 hover:text-fg"
              }`}
            >
              {section.title}
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
