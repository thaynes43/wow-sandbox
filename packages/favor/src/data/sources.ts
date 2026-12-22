// Where the facts come from. `dated` is the page's own date, or null when it
// shows none. Facts are kept in our own words; nothing is copied from a page.

export interface Source {
  name: string;
  url: string;
  dated: string | null;
  note?: string;
}

const sources = {
  "wow-professions": {
    name: "WoW-Professions",
    url: "https://www.wow-professions.com/forever/merchants-favor-durotar-supply-azeroth-commerce",
    dated: null,
    note: "No date shown, but it covers the hotfix of 2026-12-08.",
  },
  "wow-gg": { name: "wow.gg", url: "https://wow.gg/guides/merchants-favor", dated: "2026-11-02" },
  "method-rewards": {
    name: "Method",
    url: "https://www.method.gg/wow-forever/azerorth-commerce-authority-and-durotar-supply-and-logistics-reputation-guide",
    dated: "2026-11-03",
  },
  "method-crates": {
    name: "Method",
    url: "https://www.method.gg/wow-forever/how-to-get-waylaid-crates-and-merchants-favor-in-wow-forever",
    dated: "2026-11-03",
  },
  "rankedboost-crates": {
    name: "RankedBoost",
    url: "https://rankedboost.com/world-of-warcraft/forever/professions/waylaid-crates/",
    dated: "2026-12-18",
  },
  "rankedboost-rewards": {
    name: "RankedBoost",
    url: "https://rankedboost.com/world-of-warcraft/forever/professions/merchants-favor/",
    dated: "2026-12-21",
  },
  "wiki-sealed-crate": {
    name: "Warcraft Wiki",
    url: "https://warcraft.wiki.gg/wiki/A_Sealed_Crate",
    dated: "2026-12-07",
  },
  "wow-pilot": {
    name: "WoW Pilot",
    url: "https://wow-pilot.cc/waylaid-crates",
    dated: "2026-12-22",
    note: "Its Artisan amounts are a player report by the author of Waylaid Auction Helper, 2026-11-12.",
  },
  "bald-gg": {
    name: "bald.gg",
    url: "https://bald.gg/wow-forever/blog/wow-forever-waylaid-crates",
    dated: "2026-12-22",
  },
  "wiki-vendors": {
    name: "Warcraft Wiki",
    url: "https://warcraft.wiki.gg/wiki/Gor%27mak",
    dated: "2026-11-22",
    note: "The vendor pages; this is the Blacksmithing one, the others are linked from it.",
  },
  "wiki-shipping-label": {
    name: "Warcraft Wiki",
    url: "https://warcraft.wiki.gg/wiki/Shipping_Label_(Alliance)",
    dated: "2026-11-23",
  },
  "blizzard-hotfixes": {
    name: "Blizzard hotfix notes",
    url: "https://worldofwarcraft.blizzard.com/en-us/news/24315281",
    dated: "2026-12-18",
  },
  "crate-tooltip": {
    name: "The crate's own tooltip",
    url: "https://www.wowhead.com/forever/item=248682",
    dated: null,
    note: "Read from each crate's item record on 2026-12-22; the link is one example.",
  },
} satisfies Record<string, Source>;

export const SOURCES: { [K in keyof typeof sources]: Source } = sources;
