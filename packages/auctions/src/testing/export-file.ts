// Made-up Auctioneer exports in the exact format the game writes, for tests
// and `pnpm dev`. Nothing here comes from a real file: items above 900000 do
// not exist, and names and prices are invented. The text is produced in pieces
// so a test can make a 300,000-listing file without holding or committing it.

export interface FakeListing {
  itemId: number;
  bonusIds?: number[];
  name: string;
  quality?: number;
  count?: number;
  /** For the whole stack; 0 or absent means bid only. */
  buyout?: number;
  minBid?: number;
  seen: number;
  timeLeft?: number;
  seller?: string;
  flags?: number;
}

export interface FakeRecord {
  size?: "Full" | "Partial" | "Micro";
  incomplete?: boolean;
  scanCount?: number;
  currentCount?: number;
  expired?: number;
  start: number;
  end: number;
}

export interface FakeHouse {
  key: string;
  listings: Iterable<FakeListing>;
  lastFullScan?: number | null;
  lastScan?: number;
  /** Newest first; the addon keeps three. */
  records?: FakeRecord[];
  /** Write the picture as a plain table instead of packed strings. */
  unpacked?: boolean;
}

const quoted = (text: string) => `"${text.replace(/[\\"]/g, "\\$&").replace(/\n/g, "\\\n")}"`;
const escaped = (lua: string) => lua.replace(/[\\"]/g, "\\$&").replace(/\n/g, "\\n");

export function fakeRow(l: FakeListing): string {
  const bonus = l.bonusIds?.length ? `${l.bonusIds.length}:${l.bonusIds.join(":")}` : "";
  const link = `|cnIQ${l.quality ?? 1}:|Hitem:${l.itemId}::::::::1:1482:::${bonus}::::::|h[${l.name}]|h|r`;
  const nextBid = l.minBid ?? 1;
  return (
    `{${quoted(link)},20,4,2,nil,${nextBid},${l.timeLeft ?? 4},${l.seen},${quoted(l.name)},nil,${l.count ?? 1},${l.quality ?? 1},false,15,` +
    `${l.minBid ?? 0},0,${l.buyout ?? 0},0,false,${quoted(l.seller ?? "")},${l.flags ?? 0},"",${l.itemId},0,0,0,0,}`
  );
}

function* recordTable(r: FakeRecord, key: string): Generator<string> {
  yield `{\n["serverKey"] = ${quoted(key)},\n["source"] = "scan",\n["expiredDeleteCount"] = ${r.expired ?? 0},\n["query"] = {\n["qryinfo"] = {\n`;
  yield `["scanSize"] = "${r.size ?? "Full"}",\n["query"] = nil --[[ skipped recursive table ]],\n["finished"] = true,\n["sig"] = "######",\n},\n},\n`;
  yield `["startTime"] = ${r.start},\n["started"] = 878336.243,\n["endTime"] = ${r.end},\n["scanCount"] = ${r.scanCount ?? 0},\n`;
  yield `["currentCount"] = ${r.currentCount ?? 0},\n["wasGetAll"] = true,\n["wasIncomplete"] = ${r.incomplete ?? false},\n["earlyDeleteCount"] = 0,\n}`;
}

/** The file, piece by piece. */
export function* fakeExport(houses: FakeHouse[], options: { version?: string } = {}): Generator<string> {
  yield `\nAucScanData = {\n["Version"] = ${options.version ?? "1.4"},\n["scans"] = {\n`;
  for (const house of houses) {
    yield `["${escaped(house.key)}"] = {\n["scanstats"] = {\n`;
    const [newest, ...older] = house.records ?? [];
    for (const r of older) {
      yield* recordTable(r, house.key);
      yield ",\n";
    }
    if (newest) {
      yield "[0] = ";
      yield* recordTable(newest, house.key);
      yield ",\n";
    }
    const last = house.lastScan ?? newest?.end ?? house.lastFullScan;
    if (last) yield `["ImageUpdated"] = ${last},\n`;
    if (house.lastFullScan) yield `["LastFullScan"] = ${house.lastFullScan},\n`;
    if (last) yield `["LastScan"] = ${last},\n`;
    yield "},\n";
    if (house.unpacked) {
      yield `["image"] = {\n`;
      for (const l of house.listings) yield `${fakeRow(l)},\n`;
      yield "},\n},\n";
      continue;
    }
    yield `["image"] = "rope",\n["ropes"] = {\n`;
    let length = 0;
    yield `"return {`;
    for (const l of house.listings) {
      const row = fakeRow(l);
      yield escaped(`${row},`);
      length += row.length;
      if (length > 2 ** 20) {
        yield `}",\n"return {`;
        length = 0;
      }
    }
    yield `}",\n},\n},\n`;
  }
  yield "},\n}\n";
}

/** Deterministic pseudo-random numbers, so every run makes the same file. */
export function prng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const FAKE_SUFFIXES = ["of the Wombat", "of the Stoat", "of Slow Mending", "of the Lantern", "of Loud Magic", "of the Heron"];
const FIRST = ["Rusty", "Gilded", "Plain", "Woven", "Heavy", "Bright", "Old", "Tidy", "Cracked", "Quiet"];
const SECOND = ["Kettle", "Boots", "Mantle", "Ladle", "Hatchet", "Lantern", "Satchel", "Buckler", "Whistle", "Cloak"];

export interface FakeMarketOptions {
  listings: number;
  items: number;
  /** Unix seconds of the scan's first listing. */
  at: number;
  /** The auction house: another seed is another house. */
  seed: number;
  /** How far prices have moved since `seed` was priced, 0 to 1 of items. */
  moved?: number;
  sellers?: boolean;
}

/** A plausible made-up auction house: goods in stacks, gear with and without suffixes. */
export function* fakeMarket(options: FakeMarketOptions): Generator<FakeListing> {
  // What an item is worth is the game's; what it costs today is the house's.
  const world = prng(7);
  const house = prng(options.seed);
  const moves = prng(options.seed + Math.round((options.moved ?? 0) * 1000) + 1);
  const items = Array.from({ length: options.items }, (_, i) => {
    const worth = Math.exp(world() * 12);
    let price = Math.max(2, Math.round(worth * (0.6 + house() * 0.9)));
    if (moves() < (options.moved ?? 0)) price = Math.max(1, Math.round(price * (0.8 + moves() * 0.35)));
    return {
      itemId: 900_001 + i,
      name: `${FIRST[i % 10]} ${SECOND[Math.floor(i / 10) % 10]} ${toWord(Math.floor(i / 100))}`.trim(),
      price,
      stack: i % 3 !== 0,
      suffixed: i % 3 === 0 && i % 2 === 0,
      weight: i % 3 !== 0 ? 1 + world() * 20 : 1 + world() * 3,
    };
  });
  const order: number[] = [];
  items.forEach((item, i) => {
    for (let k = 0; k < Math.ceil(item.weight); k++) order.push(i);
  });
  const random = prng(options.seed + 99);
  for (let n = 0; n < options.listings; n++) {
    // Every item once, then by weight. The first listing has the lowest price.
    const first = n < items.length;
    const item = items[first ? n : order[Math.floor(random() * order.length)]!]!;
    const suffix = item.suffixed ? (first ? 0 : Math.floor(random() * FAKE_SUFFIXES.length)) : -1;
    const count = item.stack ? 1 + Math.floor(random() * 200) : 1;
    const unit = Math.max(1, Math.round(item.price * (first ? 1 : 1 + random() * 1.5)));
    yield {
      itemId: item.itemId,
      bonusIds: suffix >= 0 ? [13_900 + suffix] : undefined,
      name: suffix >= 0 ? `${item.name} ${FAKE_SUFFIXES[suffix]}` : item.name,
      quality: 1 + (item.itemId % 3),
      count,
      buyout: unit * count,
      minBid: item.stack ? 0 : Math.max(1, Math.round(unit * 0.8)),
      seen: options.at + Math.floor((n / options.listings) * 110),
      timeLeft: 1 + Math.floor(random() * 4),
      seller: options.sellers ? `Madeup${n % 977} Seller` : "",
    };
  }
}

function toWord(n: number): string {
  let word = "";
  for (let v = n; v > 0; v = Math.floor(v / 26)) word = String.fromCharCode(97 + (v % 26)) + word;
  return word ? `Mark ${word[0]!.toUpperCase()}${word.slice(1)}` : "";
}

/** Text pieces as bytes in network-sized chunks. */
export async function* asBytes(pieces: Iterable<string>, chunk = 64 * 1024): AsyncGenerator<Uint8Array> {
  let parts: string[] = [];
  let length = 0;
  for (const piece of pieces) {
    parts.push(piece);
    length += piece.length;
    if (length >= chunk) {
      yield Buffer.from(parts.join(""), "utf8");
      parts = [];
      length = 0;
    }
  }
  if (length > 0) yield Buffer.from(parts.join(""), "utf8");
}
