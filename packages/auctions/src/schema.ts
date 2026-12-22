import { sql } from "drizzle-orm";
import { bigint, boolean, integer, jsonb, pgSchema, smallint, text, timestamp, uuid } from "drizzle-orm/pg-core";
import type { ItemDetails } from "./details.js";

// Auction tables, all in the `auctions` Postgres schema (migration 0003 is
// authoritative). Upload-derived history and Blizzard API data are separate
// tables; see the migration for the rules the database enforces.

export const auctionsSchema = pgSchema("auctions");

export const markets = auctionsSchema.table("markets", {
  id: smallint("id").primaryKey().generatedAlwaysAsIdentity(),
  region: text("region").notNull(),
  ruleset: text("ruleset").notNull(),
  faction: text("faction").$type<"alliance" | "horde">().notNull(),
  slug: text("slug")
    .notNull()
    .generatedAlwaysAs(sql`region || '-' || ruleset || '-' || faction`),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const items = auctionsSchema.table("items", {
  id: integer("id").primaryKey(),
  name: text("name").notNull(),
  quality: smallint("quality"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const itemVariants = auctionsSchema.table("item_variants", {
  itemId: integer("item_id").notNull(),
  suffixId: integer("suffix_id").notNull().default(0),
  suffixName: text("suffix_name"),
});

export const scans = auctionsSchema.table("scans", {
  id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
  marketId: smallint("market_id").notNull(),
  scannedAt: timestamp("scanned_at", { withTimezone: true }).notNull(),
  source: text("source").$type<"upload" | "seed">().notNull(),
  uploadedBy: uuid("uploaded_by"),
  complete: boolean("complete").notNull().default(true),
  listings: integer("listings"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const scanItemSummaries = auctionsSchema.table("scan_item_summaries", {
  scanId: bigint("scan_id", { mode: "number" }).notNull(),
  marketId: smallint("market_id").notNull(),
  scannedAt: timestamp("scanned_at", { withTimezone: true }).notNull(),
  itemId: integer("item_id").notNull(),
  suffixId: integer("suffix_id").notNull(),
  auctions: integer("auctions").notNull(),
  quantity: integer("quantity").notNull(),
  minUnitBuyout: bigint("min_unit_buyout", { mode: "number" }),
  medianUnitBuyout: bigint("median_unit_buyout", { mode: "number" }),
  minUnitBid: bigint("min_unit_bid", { mode: "number" }),
  secondUnitBuyout: bigint("second_unit_buyout", { mode: "number" }),
  seenAt: timestamp("seen_at", { withTimezone: true }),
});

export const apiSnapshots = auctionsSchema.table("api_snapshots", {
  id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
  marketId: smallint("market_id").notNull(),
  fetchedAt: timestamp("fetched_at", { withTimezone: true }).notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  houseId: integer("house_id"),
  auctionsModifiedAt: timestamp("auctions_modified_at", { withTimezone: true }),
  commoditiesModifiedAt: timestamp("commodities_modified_at", { withTimezone: true }),
  auctionCount: integer("auction_count").notNull().default(0),
  commodityCount: integer("commodity_count").notNull().default(0),
  skippedCount: integer("skipped_count").notNull().default(0),
});

export const apiItemPrices = auctionsSchema.table("api_item_prices", {
  snapshotId: bigint("snapshot_id", { mode: "number" }).notNull(),
  marketId: smallint("market_id").notNull(),
  fetchedAt: timestamp("fetched_at", { withTimezone: true }).notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  itemId: integer("item_id").notNull(),
  suffixId: integer("suffix_id").notNull().default(0),
  auctions: integer("auctions").notNull(),
  quantity: integer("quantity").notNull(),
  minUnitBuyout: bigint("min_unit_buyout", { mode: "number" }),
  medianUnitBuyout: bigint("median_unit_buyout", { mode: "number" }),
});

export const apiItemNames = auctionsSchema.table("api_item_names", {
  itemId: integer("item_id").primaryKey(),
  found: boolean("found").notNull(),
  name: text("name"),
  quality: smallint("quality"),
  itemClassId: smallint("item_class_id"),
  itemClass: text("item_class"),
  itemSubclassId: smallint("item_subclass_id"),
  itemSubclass: text("item_subclass"),
  inventoryType: text("inventory_type"),
  itemLevel: smallint("item_level"),
  requiredLevel: smallint("required_level"),
  details: jsonb("details").$type<ItemDetails>(),
  detailsVersion: smallint("details_version"),
  fetchedAt: timestamp("fetched_at", { withTimezone: true }).notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
});

export const apiPriceLevels = auctionsSchema.table("api_price_levels", {
  snapshotId: bigint("snapshot_id", { mode: "number" }).notNull(),
  marketId: smallint("market_id").notNull(),
  fetchedAt: timestamp("fetched_at", { withTimezone: true }).notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  itemId: integer("item_id").notNull(),
  suffixId: integer("suffix_id").notNull().default(0),
  unitPrice: bigint("unit_price", { mode: "number" }).notNull(),
  quantity: integer("quantity").notNull(),
});

export const scanPriceLevels = auctionsSchema.table("scan_price_levels", {
  scanId: bigint("scan_id", { mode: "number" }).notNull(),
  itemId: integer("item_id").notNull(),
  suffixId: integer("suffix_id").notNull(),
  unitPrice: bigint("unit_price", { mode: "number" }).notNull(),
  quantity: integer("quantity").notNull(),
});
