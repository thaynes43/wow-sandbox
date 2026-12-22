// The site's sections, in nav order. The header and the home page read this
// list; a new tool adds one entry here and its own route folder.
export interface Section {
  href: string;
  title: string;
  description: string;
}

export const SECTIONS: Section[] = [
  {
    href: "/auctions",
    title: "Auctions",
    description: "Item prices and price history from Blizzard and auction house scans.",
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
];
