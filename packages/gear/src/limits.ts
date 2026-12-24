// Hard limits on a gear file (ADR-015). A real one is a few hundred KB: some
// characters with a few hundred items each, about 80 bytes an item.

export const GEAR_LIMITS = {
  /** Bytes sent, and bytes of Lua after decompression. */
  bodyBytes: 10_000_000,
  textBytes: 10 * 1024 * 1024,
  /** Characters in one file, and kept per person. */
  characters: 50,
  /** Items in one file, over everything in it. */
  items: 50_000,
  /** Places in one bag or bank tab. */
  containerSlots: 200,
  /** The game's equipment sets per character. */
  sets: 50,
  trees: 6,
  bonusIds: 32,
  /** Table depth of the file. The format needs 8. */
  fileDepth: 16,
  /** Longest string read, in bytes. */
  stringBytes: 1024,
  /** Characters kept of a name, and of a set's name. */
  name: 40,
  setName: 60,
  /** Uploads one person may start in 24 hours. The game writes the file at every logout and /reload. */
  perUserPerDay: 200,
  /** Files read at the same time by one process. */
  concurrent: 2,
  /** The longest an upload may take from first to last byte. */
  uploadMs: 3 * 60 * 1000,
  /** How long a one-time link works. */
  linkMs: 15 * 60 * 1000,
  /** Uploads older than this are forgotten. */
  uploadDays: 30,
} as const;

/** The format GearLedger writes. */
export const LEDGER_FORMAT = 1;

/** WoW Forever came out on 2026-11-04 in the first region; nothing was seen earlier. */
export const EARLIEST = Date.UTC(2026, 10, 3) / 1000;
