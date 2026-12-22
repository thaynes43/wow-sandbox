import Link from "next/link";
import { requireViewer } from "@/lib/session";
import { SECTIONS } from "./sections";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  await requireViewer("/");
  return (
    <div className="space-y-5">
      <h1 className="text-2xl font-semibold tracking-tight">Tools</h1>
      <ul className="grid gap-3 sm:grid-cols-2">
        {SECTIONS.map((section) => (
          <li key={section.href}>
            <Link
              href={section.href}
              className="group block rounded-lg border border-line bg-surface p-4 text-fg no-underline transition-colors hover:border-line-strong"
            >
              <span className="flex items-center justify-between text-lg font-medium">
                {section.title}
                <span aria-hidden className="text-fg-3 transition-transform group-hover:translate-x-0.5">
                  →
                </span>
              </span>
              <span className="mt-1 block text-sm text-fg-2">{section.description}</span>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
