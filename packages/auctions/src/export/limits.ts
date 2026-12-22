// Hard limits on an upload (ADR-008). An export of 300,000 listings is about
// 56 MB of text and a few MB compressed.

export const EXPORT_LIMITS = {
  /** Bytes sent. Cloudflare stops a request at 100 MB on the site's plan. */
  bodyBytes: 100_000_000,
  /** Bytes of Lua after decompression. */
  textBytes: 256 * 1024 * 1024,
  /** Listings in one file, over all its auction houses. */
  listings: 1_000_000,
  /** Different items and variants in one auction house. */
  variants: 100_000,
  /** Auction houses (server keys) in one file. */
  houses: 32,
  /** Table depth of the file, and of a packed block of listings. */
  fileDepth: 12,
  blockDepth: 2,
  /** Longest string kept: an item link or a server key, in bytes. */
  stringBytes: 1024,
  /** Share of listings that may be unreadable before the file is refused. */
  badShare: 0.01,
  /** Fewer listings than this is not a full scan. */
  minListings: 100,
  /** Uploads one person may start in 24 hours. */
  perUserPerDay: 48,
  /** Files read at the same time by one process. */
  concurrent: 2,
  /** The longest an upload may take from first to last byte. */
  uploadMs: 10 * 60 * 1000,
  /** How long a one-time link works. */
  linkMs: 15 * 60 * 1000,
} as const;

/** The format version Auc-ScanData writes. */
export const EXPORT_VERSION = 1.4;

/** WoW Forever came out on 2026-11-04 in the first region; no scan is older. */
export const EARLIEST_SCAN = Date.UTC(2026, 10, 3) / 1000;
