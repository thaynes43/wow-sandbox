import { ExportRefused } from "./errors.js";
import { EXPORT_LIMITS, EXPORT_VERSION } from "./limits.js";
import { LuaReader, type Key, type LuaEvents, type StringUse, type Value } from "./lua-reader.js";

// Reads Auc-ScanData.lua as it arrives:
//
//   AucScanData = { Version = 1.4, scans = { [serverKey] = {
//     scanstats = { LastFullScan, LastScan, ImageUpdated, [0..2] = {…} },
//     image = "rope", ropes = { "return {{…},{…}}", … } } } }
//
// Every rope is a Lua string of about 1 MB that holds one 27-field row per
// auction. It is read by a second reader as it streams past, so neither the
// file nor a rope is ever held in memory. A row becomes a few numbers in typed
// arrays; the seller (field 20) is passed over without being decoded, and no
// other field can hold a player's name.

/** Row fields, by position. The addon's own names. */
const LINK = 1;
const NEXT_BID = 6;
const SEEN = 8;
const NAME = 9;
const COUNT = 11;
const QUALITY = 12;
const MIN_BID = 15;
const BUYOUT = 17;
const CURRENT_BID = 18;
const FLAGS = 21;
const ITEM_ID = 23;
const LAST_FIELD = 27;

/** Set by the addon on a listing the last complete scan did not see. */
const FLAG_UNSEEN = 2;

const MAX_ID = 2_147_483_647;
const MAX_COUNT = 1_000_000;
const MAX_COPPER = 1e13;

/** One earlier scan as the addon recorded it. */
export interface ScanRecord {
  full: boolean;
  incomplete: boolean;
  scanCount: number;
  currentCount: number;
  removed: number;
  start: number;
  end: number;
}

export interface Skipped {
  /** A field was missing or out of range. */
  bad: number;
  /** More than one bonus id: the item key cannot hold it. */
  multiBonus: number;
  /** Not seen by the scan that is being stored. */
  gone: number;
}

export interface Variant {
  itemId: number;
  bonusId: number;
  name: string | null;
  quality: number | null;
}

/** The listings of one auction house, as columns. */
export class House {
  readonly variants: Variant[] = [];
  count = 0;
  variantOf = new Int32Array(4096);
  unitPrice = new Float64Array(4096);
  unitBid = new Float64Array(4096);
  units = new Int32Array(4096);
  seen = new Float64Array(4096);
  readonly skipped = { bad: 0, multiBonus: 0, unseen: 0 };
  /** Rows met, readable or not. */
  rows = 0;

  lastFullScan: number | null = null;
  lastScan: number | null = null;
  imageUpdated: number | null = null;
  readonly records: ScanRecord[] = [];

  constructor(readonly key: string) {}

  private readonly index = new Map<string, number>();

  variantIndex(itemId: number, bonusId: number): number {
    const key = `${itemId}:${bonusId}`;
    let at = this.index.get(key);
    if (at === undefined) {
      if (this.variants.length >= EXPORT_LIMITS.variants) {
        throw new ExportRefused("too_many_listings", "The file lists more different items than an auction house has.");
      }
      at = this.variants.push({ itemId, bonusId, name: null, quality: null }) - 1;
      this.index.set(key, at);
    }
    return at;
  }

  add(variant: number, unitPrice: number, unitBid: number, units: number, seen: number): void {
    const i = this.count;
    if (i === this.units.length) this.grow();
    this.variantOf[i] = variant;
    this.unitPrice[i] = unitPrice;
    this.unitBid[i] = unitBid;
    this.units[i] = units;
    this.seen[i] = seen;
    this.count = i + 1;
  }

  private grow(): void {
    const size = this.units.length * 2;
    const copy = <T extends Int32Array | Float64Array>(from: T, to: T): T => (to.set(from as never), to);
    this.variantOf = copy(this.variantOf, new Int32Array(size));
    this.unitPrice = copy(this.unitPrice, new Float64Array(size));
    this.unitBid = copy(this.unitBid, new Float64Array(size));
    this.units = copy(this.units, new Int32Array(size));
    this.seen = copy(this.seen, new Float64Array(size));
  }

  /** The newest time anything in this house changed. */
  get updated(): number {
    return Math.max(this.lastScan ?? 0, this.imageUpdated ?? 0, this.lastFullScan ?? 0);
  }
}

interface LinkInfo {
  itemId: number;
  bonusIds: number[];
}

// item:<id>:<enchant>:<4 gems>:<suffix>:<unique>:<level>:<spec>:<modifiers mask>:<context>:<n>:<n bonus ids>:…
const LINK_SHAPE = /\|Hitem:(\d{1,10})((?::-?\d*)*)(?::[^|]*)?\|h/;

export function readItemLink(link: string): LinkInfo | null {
  const match = LINK_SHAPE.exec(link);
  if (!match) return null;
  const itemId = Number(match[1]);
  if (itemId < 1 || itemId > MAX_ID) return null;
  const parts = match[2]!.split(":"); // parts[0] is "", parts[k] is field k after the id
  const count = Number(parts[12] || 0);
  if (!Number.isInteger(count) || count < 0 || count > 32) return null;
  const bonusIds: number[] = [];
  for (let i = 0; i < count; i++) {
    const id = Number(parts[13 + i] || 0);
    if (!Number.isInteger(id) || id < 1 || id > MAX_ID) return null;
    bonusIds.push(id);
  }
  return { itemId, bonusIds };
}

/** Turns row values into a listing. Shared by packed and unpacked pictures. */
class RowReader {
  private readonly links = new Map<string, LinkInfo | null>();
  private readonly fields = new Float64Array(LAST_FIELD + 1);
  private link: LinkInfo | null = null;
  private name: string | null = null;
  house: House | null = null;
  total = 0;

  begin(): void {
    this.fields.fill(Number.NaN);
    this.link = null;
    this.name = null;
  }

  useString(field: Key | null): StringUse {
    if (field === LINK) return "keep";
    // The name is decoded only while the variant still needs one.
    if (field === NAME && this.link && this.needsName(this.link)) return "keep";
    return "skip";
  }

  private needsName(link: LinkInfo): boolean {
    if (link.bonusIds.length > 1) return false;
    return this.house!.variants[this.house!.variantIndex(link.itemId, link.bonusIds[0] ?? 0)]!.name === null;
  }

  value(field: Key | null, value: Value): void {
    if (typeof field !== "number" || field > LAST_FIELD) return;
    if (typeof value === "number") {
      this.fields[field] = value;
    } else if (typeof value === "string") {
      if (field === LINK) {
        let info = this.links.get(value);
        if (info === undefined) {
          info = readItemLink(value);
          if (this.links.size >= EXPORT_LIMITS.variants) this.links.clear();
          this.links.set(value, info);
        }
        this.link = info;
      } else {
        this.name = value;
      }
    }
  }

  finish(): void {
    const house = this.house!;
    if (++this.total > EXPORT_LIMITS.listings) {
      throw new ExportRefused("too_many_listings", `The file has more than ${EXPORT_LIMITS.listings.toLocaleString("en-US")} listings.`);
    }
    house.rows++;
    const f = this.fields;
    const link = this.link;
    const count = f[COUNT]!;
    const buyout = f[BUYOUT]!;
    const seen = f[SEEN]!;
    if (
      !link ||
      f[ITEM_ID] !== link.itemId ||
      !Number.isInteger(count) ||
      count < 1 ||
      count > MAX_COUNT ||
      !Number.isInteger(buyout) ||
      buyout < 0 ||
      buyout > MAX_COPPER ||
      !Number.isInteger(seen)
    ) {
      house.skipped.bad++;
      return;
    }
    if (link.bonusIds.length > 1) {
      house.skipped.multiBonus++;
      return;
    }
    const flags = f[FLAGS]!;
    if (Number.isInteger(flags) && (flags & FLAG_UNSEEN) !== 0) {
      house.skipped.unseen++;
      return;
    }
    const at = house.variantIndex(link.itemId, link.bonusIds[0] ?? 0);
    const variant = house.variants[at]!;
    if (variant.name === null && this.name !== null) variant.name = this.name;
    const quality = f[QUALITY]!;
    if (variant.quality === null && Number.isInteger(quality) && quality >= 0 && quality <= 7) variant.quality = quality;

    // The addon writes a next bid of 1 for an auction that takes no bids.
    const bid = f[MIN_BID]! > 0 || f[CURRENT_BID]! > 0 ? f[NEXT_BID]! : 0;
    house.add(
      at,
      buyout > 0 ? Math.max(1, Math.round(buyout / count)) : 0,
      Number.isInteger(bid) && bid > 0 && bid <= MAX_COPPER ? Math.max(1, Math.round(bid / count)) : 0,
      count,
      seen,
    );
  }
}

/** One rope: `return {{…},{…}}`. */
class RopeEvents implements LuaEvents {
  constructor(private readonly row: RowReader) {}
  open(_key: Key | null, depth: number): void {
    if (depth === 2) this.row.begin();
  }
  close(depth: number): void {
    if (depth === 2) this.row.finish();
  }
  value(key: Key | null, value: Value, depth: number): void {
    if (depth === 2) this.row.value(key, value);
    // The addon writes nil for a row it dropped while packing.
    else if (!(depth === 1 && value === null)) throw new ExportRefused("broken", "The file is damaged. Copy it again and retry.");
  }
  string(key: Key | null, depth: number): StringUse {
    return depth === 2 ? this.row.useString(key) : "keep";
  }
}

const num = (value: Value): number => (typeof value === "number" && Number.isFinite(value) ? value : 0);

/** Events of the outer file. `path` holds the key of every open table. */
export class ScanFileReader implements LuaEvents {
  readonly houses: House[] = [];
  private readonly reader: LuaReader;
  private readonly row = new RowReader();
  private readonly path: (Key | null)[] = [];
  private seenVariable = false;
  private version: Value = null;
  private house: House | null = null;
  private record: ScanRecord | null = null;

  constructor() {
    this.reader = new LuaReader(this, {
      shape: "assignments",
      maxDepth: EXPORT_LIMITS.fileDepth,
      maxString: EXPORT_LIMITS.stringBytes,
    });
  }

  push(chunk: Uint8Array): void {
    this.reader.push(chunk);
  }

  end(): House[] {
    if (!this.seenVariable) throw new ExportRefused("empty", "The file is empty.");
    this.reader.end();
    this.checkVersion();
    return this.houses;
  }

  private checkVersion(): void {
    if (this.version === EXPORT_VERSION) return;
    const found = typeof this.version === "number" ? String(this.version) : "none";
    throw new ExportRefused(
      "wrong_version",
      `This scan file has format version ${found}. The site reads version ${EXPORT_VERSION}, so the addon may have changed.`,
    );
  }

  assign(name: string): void {
    // The first name settles whether this is the right file, before the rest arrives.
    if (name !== "AucScanData" || this.seenVariable) {
      throw new ExportRefused("wrong_file", "This is not an Auctioneer scan file. Choose Auc-ScanData.lua.");
    }
    this.seenVariable = true;
  }

  // path: [null, "scans", <server key>, "scanstats" | "ropes" | "image", n, …]
  private at(depth: number): Key | null {
    return this.path[depth - 1] ?? null;
  }

  open(key: Key | null, depth: number): void {
    this.path[depth - 1] = key;
    this.path.length = depth;
    if (depth === 3 && this.at(2) === "scans") {
      if (this.houses.length >= EXPORT_LIMITS.houses) {
        throw new ExportRefused("broken", "The file lists more auction houses than there are.");
      }
      this.house = new House(String(key));
      this.houses.push(this.house);
      this.row.house = this.house;
    } else if (depth === 5 && this.house) {
      if (this.at(4) === "image") this.row.begin();
      else if (this.at(4) === "scanstats") {
        this.record = { full: false, incomplete: true, scanCount: 0, currentCount: 0, removed: 0, start: 0, end: 0 };
      }
    }
  }

  close(depth: number): void {
    if (depth === 5 && this.house) {
      if (this.at(4) === "image") this.row.finish();
      else if (this.record) {
        if (this.house.records.length < 8) this.house.records.push(this.record);
        this.record = null;
      }
    } else if (depth === 3) {
      this.house = null;
      this.row.house = null;
    }
    this.path.length = depth - 1;
  }

  string(key: Key | null, depth: number): StringUse {
    if (depth === 0) throw new ExportRefused("wrong_file", "This is not an Auctioneer scan file. Choose Auc-ScanData.lua.");
    if (!this.house) return depth === 1 && key === "Version" ? "keep" : "skip";
    if (depth === 4 && this.at(4) === "ropes") return this.openRope();
    if (depth === 5 && this.at(4) === "image") return this.row.useString(key);
    if (depth === 7 && key === "scanSize" && this.at(4) === "scanstats") return "keep";
    return "skip";
  }

  private openRope(): StringUse {
    const rope = new LuaReader(new RopeEvents(this.row), {
      shape: "return",
      maxDepth: EXPORT_LIMITS.blockDepth,
      maxString: EXPORT_LIMITS.stringBytes,
    });
    return (content, last) => {
      rope.push(content);
      if (last) rope.end();
    };
  }

  value(key: Key | null, value: Value, depth: number): void {
    if (depth === 0) throw new ExportRefused("wrong_file", "This is not an Auctioneer scan file. Choose Auc-ScanData.lua.");
    if (depth === 1 && key === "Version") {
      this.version = value;
      this.checkVersion();
      return;
    }
    const house = this.house;
    if (!house) return;
    if (depth === 5 && this.at(4) === "image") return this.row.value(key, value);
    if (this.at(4) !== "scanstats") return;
    if (depth === 4) {
      if (key === "LastFullScan") house.lastFullScan = num(value) || null;
      else if (key === "LastScan") house.lastScan = num(value) || null;
      else if (key === "ImageUpdated") house.imageUpdated = num(value) || null;
      return;
    }
    const record = this.record;
    if (!record) return;
    if (depth === 5) {
      if (key === "wasIncomplete") record.incomplete = value !== false;
      else if (key === "scanCount") record.scanCount = num(value);
      else if (key === "currentCount") record.currentCount = num(value);
      else if (key === "startTime") record.start = num(value);
      else if (key === "endTime") record.end = num(value);
      else if (key === "expiredDeleteCount" || key === "earlyDeleteCount") record.removed += num(value);
    } else if (depth === 7 && key === "scanSize" && value === "Full") {
      record.full = true;
    }
  }
}
