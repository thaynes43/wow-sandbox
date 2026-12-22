import type { Metadata, Viewport } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { NOT_AFFILIATED, SITE_NAME } from "@wow/site";
import { currentViewer } from "@/lib/session";
import { NavLinks } from "./_components/nav-links";
import { SECTIONS } from "./sections";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: SITE_NAME, template: `%s · ${SITE_NAME}` },
  description: "Tools for a small invited group of World of Warcraft Forever players.",
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#fcfcfb" },
    { media: "(prefers-color-scheme: dark)", color: "#1a1a19" },
  ],
};

export default async function RootLayout({ children }: { children: ReactNode }) {
  const result = await currentViewer();
  const viewer = result.status === "signed_in" ? result.viewer : null;

  return (
    <html lang="en">
      <body className="flex min-h-dvh flex-col">
        <a
          href="#main"
          className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:rounded focus:bg-surface focus:px-3 focus:py-2"
        >
          Skip to content
        </a>
        <header className="border-b border-line bg-surface">
          <div className="mx-auto flex h-14 max-w-5xl items-center gap-3 px-4 sm:gap-5">
            <Link href="/" className="shrink-0 font-semibold tracking-tight text-fg no-underline">
              {SITE_NAME}
            </Link>
            {viewer ? (
              <nav aria-label="Sections" className="min-w-0">
                <NavLinks sections={SECTIONS} />
              </nav>
            ) : null}
            {viewer ? (
              <div className="ml-auto flex items-center gap-3">
                <span className="hidden max-w-48 truncate text-sm text-fg-2 sm:inline" title={viewer.email}>
                  {viewer.name ?? viewer.email}
                </span>
                <form action="/signout" method="post">
                  <button
                    type="submit"
                    className="rounded-md border border-line px-2.5 py-1.5 text-sm text-fg-2 hover:bg-surface-2 hover:text-fg"
                  >
                    Sign out
                  </button>
                </form>
              </div>
            ) : null}
          </div>
        </header>
        <main id="main" className="mx-auto w-full max-w-5xl flex-1 px-4 py-6 sm:py-8">
          {children}
        </main>
        <footer className="border-t border-line">
          <p className="mx-auto max-w-5xl px-4 py-6 text-xs leading-relaxed text-fg-3">{NOT_AFFILIATED}</p>
        </footer>
      </body>
    </html>
  );
}
