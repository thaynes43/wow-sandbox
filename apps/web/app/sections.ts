// The site's sections, in nav order. The header and the home page read this
// list; a new tool adds one entry here and its own route folder.
export interface Section {
  href: string;
  title: string;
  description: string;
  /** Something this section wants to tell a signed-in person on every page. */
  mark?: Mark;
}

/** A star in the header. `countHref` answers the signed-in person with a MarkCount. */
export interface Mark {
  href: string;
  label: string;
  countHref: string;
}

export interface MarkCount {
  /** The person uses this at all; the star stays away otherwise. */
  inUse: boolean;
  /** Things that hold right now. */
  count: number;
  /** Of those, the ones the person has not been shown. */
  fresh: number;
}

export const SECTIONS: Section[] = [
  {
    href: "/auctions",
    title: "Auctions",
    description: "Item prices, deals and price history from Blizzard and auction house scans, and your watchlist.",
    mark: { href: "/auctions/watchlist", label: "Watchlist", countHref: "/auctions/watchlist/count" },
  },
  {
    href: "/favor",
    title: "Merchant's Favor",
    description: "Pick recipes and rewards, get the crates and materials to buy for them.",
  },
  {
    href: "/crafting",
    title: "Crafting",
    description: "What to make or farm for gold with your professions, and what every recipe costs and sells for.",
  },
  {
    href: "/gear",
    title: "Gear",
    description: "What your characters wear in their main and off spec, and everything in their bags and bank.",
  },
];
