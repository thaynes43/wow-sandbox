import type { Metadata, Viewport } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { NOT_AFFILIATED, SITE_NAME } from "@wow/site";
import { currentViewer } from "@/lib/session";
import { HeaderMark } from "./_components/header-mark";
import { NavLinks } from "./_components/nav-links";
import { SECTIONS } from "./sections";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: SITE_NAME, template: `%s · ${SITE_NAME}` },
  description: "Tools for World of Warcraft Forever players.",
  robots: { index: false, follow: false },
  icons: { apple: "/icons/app-180.png" },
  appleWebApp: { capable: true, title: "WoW tools" },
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
          <div className="mx-auto flex max-w-5xl flex-wrap items-center gap-x-3 px-4 md:h-14 md:flex-nowrap md:gap-x-5">
            <Link href="/" className="flex h-14 shrink-0 items-center font-semibold tracking-tight text-fg no-underline">
              {SITE_NAME}
            </Link>
            {viewer ? (
              <nav aria-label="Sections" className="order-last -mx-2.5 w-full overflow-x-auto pb-2 md:order-none md:mx-0 md:w-auto md:shrink-0 md:pb-0">
                <NavLinks sections={SECTIONS} />
              </nav>
            ) : null}
            {viewer ? (
              <div className="ml-auto flex min-w-0 items-center gap-3">
                {/* A new time with every render of the layout, so a saved change is counted at once. */}
                {SECTIONS.map(({ mark }) => (mark ? <HeaderMark key={mark.href} mark={mark} renderedAt={Date.now()} /> : null))}
                <span className="hidden max-w-48 truncate text-sm text-fg-2 sm:inline" title={viewer.email}>
                  {viewer.name ?? viewer.email}
                </span>
                <form action="/signout" method="post">
                  <button
                    type="submit"
                    className="whitespace-nowrap rounded-md border border-line px-2.5 py-1.5 text-sm text-fg-2 hover:bg-surface-2 hover:text-fg"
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
