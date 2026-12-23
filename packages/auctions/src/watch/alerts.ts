import { sql, type SQL } from "drizzle-orm";
import { clockText, type AlertContent, type AlertSource } from "@wow/alerts";
import type { Database } from "@wow/db";
import { ITEM_FACTS, toItemFacts } from "../browse/query.js";
import { DEAL_KINDS, type DealKind } from "../deals/rule.js";
import { joinItemFacts, suffixName } from "../item-facts.js";
import { formatMoney } from "../money.js";
import { variantLabel } from "../queries.js";
import { AUCTION_LASTS, foundForWatches } from "./watchlist.js";

// What on a watchlist is worth a message to a phone (ADR-012). It is stricter
// than the page: a wrong or repeated line on a page costs a glance, on a phone
// it costs trust.

/**
 * Whether a deal measured against a usual price is sent. Off until such deals
 * have been checked on real history, from 2026-12-28 on (OP1413). A person's
 * own target price and the kinds of deal that need no history are always sent.
 */
export const ALERT_ON_USUAL_PRICE_DEALS: boolean = false;

const KINDS: readonly DealKind[] = DEAL_KINDS.filter((kind) => kind !== "usual" || ALERT_ON_USUAL_PRICE_DEALS);

/** A second alert for the same variant needs a price at least this much lower, or the first listing to be gone. */
const LOWER_BY_PERCENT = 10;
/** The deals follow the prices a moment later, in a transaction of their own. Wait for both, so that one hour makes one message. */
const SETTLED_AFTER = sql.raw("interval '2 minutes'");
/** Older data says too little about what is still listed. */
const STALE_AFTER = sql.raw("interval '3 hours'");
/** Named in a message; the rest are counted. */
const NAMED = 4;

/** Whether what the person was told before, here or on the site, may be this very listing. */
const toldBefore = (view: "live_api_watch_seen" | "live_api_watch_alerted"): SQL => sql`EXISTS (
        SELECT 1 FROM ${sql.raw(`auctions.${view}`)} t
         WHERE t.watch_id = f.watch_id AND t.suffix_id = f.suffix_id
           AND t.unit_price * ${100 - LOWER_BY_PERCENT} <= f.unit_price * 100 AND f.data_at <= t.data_at + ${AUCTION_LASTS})`;

/** What is worth telling the people whose watches `whose` picks: `told`, one row per watch and variant. */
const untold = (whose: SQL, now: Date): SQL => sql`
    ${foundForWatches(whose, KINDS)}, told AS (
      SELECT f.*, w.user_id, w.item_id, w.target_unit_price, w.market_id, h.id AS snapshot_id, h.fetched_at, h.expires_at
        FROM found f JOIN mine w ON w.id = f.watch_id JOIN heads h ON h.market_id = w.market_id
       WHERE h.fetched_at <= ${now}::timestamptz - ${SETTLED_AFTER} AND h.data_at > ${now}::timestamptz - ${STALE_AFTER}
         AND NOT ${toldBefore("live_api_watch_seen")} AND NOT ${toldBefore("live_api_watch_alerted")}
    )`;

/** Forgets what people were told about listings that the newest data shows to be gone, so the next one is news again. */
async function forgetGone(db: Database): Promise<void> {
  for (const table of ["api_watch_alerted", "api_watch_seen"] as const) {
    await db.execute(sql`
      DELETE FROM ${sql.raw(`auctions.${table}`)} t
       USING auctions.watches w CROSS JOIN LATERAL (
         SELECT b.id, b.fetched_at FROM auctions.live_api_snapshots b WHERE b.market_id = w.market_id ORDER BY b.fetched_at DESC, b.id DESC LIMIT 1
       ) h
       WHERE w.id = t.watch_id AND h.fetched_at > t.fetched_at
         AND NOT EXISTS (SELECT 1 FROM auctions.live_api_item_prices p
                          WHERE p.snapshot_id = h.id AND p.item_id = w.item_id AND p.suffix_id = t.suffix_id AND p.min_unit_buyout <= t.unit_price)`);
  }
}

interface News {
  watchId: string;
  itemId: number;
  suffixId: number;
  name: string;
  market: string;
  unitPrice: number;
  units: number;
  cost: number;
  target: number | null;
  kind: DealKind | null;
  worth: number;
  dataAt: Date;
}

const money = (copper: number): string => formatMoney(copper).replace(/( 0s)?( 0c)$/, "");

function reason({ target, kind, worth }: News): string {
  if (target !== null) return `Your price: ${money(target)} or less.`;
  if (kind === "vendor") return `A vendor pays ${money(worth)}.`;
  return kind === "usual" ? `Usually ${money(worth)}.` : `Others ask ${money(worth)} or more.`;
}

/** The message for what is new, cheapest to say first. Exported for the tests. */
export function watchlistMessage(news: readonly News[], timeZone: string): AlertContent {
  const at = news.reduce((oldest, n) => (n.dataAt < oldest ? n.dataAt : oldest), news[0]!.dataAt);
  const source = `Asking ${news.length === 1 ? "price" : "prices"} from Blizzard, ${clockText(at, timeZone)}.`;
  const [first] = news;
  if (news.length === 1) {
    const n = first!;
    return {
      title: `${n.name}: ${money(n.unitPrice)}`,
      body: `${n.units.toLocaleString("en-US")} for ${money(n.cost)}. ${reason(n)}\n${source}`,
      url: `/auctions/items/${n.itemId}?m=${n.market}${n.suffixId ? `&s=${n.suffixId}` : ""}`,
    };
  }
  const lines = news.slice(0, NAMED).map((n) => `${n.name}: ${money(n.unitPrice)} (${n.units.toLocaleString("en-US")} listed)`);
  const more = news.length - lines.length;
  return {
    title: `${news.length} watched items to buy now`,
    body: [...lines, ...(more > 0 ? [`and ${more} more`] : []), source].join("\n"),
    url: "/auctions/watchlist",
  };
}

/** The watchlist as a source of alerts. */
export const watchlistAlerts: AlertSource = {
  prepare: forgetGone,

  async waiting(db, userIds, now) {
    if (userIds.length === 0) return [];
    const result = await db.execute(sql`WITH ${untold(sql`user_id IN ${[...userIds]}`, now)} SELECT DISTINCT user_id FROM told`);
    return result.rows.map((row) => String(row.user_id));
  },

  async claim(tx, { userId, messageId, timeZone, now }) {
    // A person's own prices first, then the deals by what they gain.
    const result = await tx.execute(sql`
      WITH ${untold(sql`user_id = ${userId}`, now)}
      SELECT t.watch_id, t.item_id, t.suffix_id, t.unit_price, t.data_at, t.fetched_at, t.expires_at, t.target_unit_price, t.market_id, m.slug,
             ${ITEM_FACTS}, ${suffixName(sql`t.suffix_id`)} AS suffix_name, d.kind, d.worth,
             coalesce(d.units, lot.units) AS units, coalesce(d.cost, lot.cost) AS cost
        FROM told t
        JOIN auctions.markets m ON m.id = t.market_id ${joinItemFacts(sql`t.item_id`)}
        LEFT JOIN auctions.live_api_deals d
          ON t.target_unit_price IS NULL AND d.snapshot_id = t.snapshot_id AND d.item_id = t.item_id AND d.suffix_id = t.suffix_id
        LEFT JOIN LATERAL (
          SELECT sum(l.quantity) AS units, least(sum(l.quantity::numeric * l.unit_price), ${Number.MAX_SAFE_INTEGER}::bigint) AS cost
            FROM auctions.live_api_price_levels l
           WHERE l.snapshot_id = t.snapshot_id AND l.item_id = t.item_id AND l.suffix_id = t.suffix_id AND l.unit_price <= t.target_unit_price
        ) lot ON true
       WHERE coalesce(d.units, lot.units) > 0
       ORDER BY (t.target_unit_price IS NULL), d.gain DESC NULLS LAST, t.unit_price, t.item_id, t.suffix_id`);
    if (result.rows.length === 0) return null;
    for (const row of result.rows) {
      await tx.execute(sql`
        INSERT INTO auctions.api_watch_alerted (watch_id, suffix_id, message_id, unit_price, data_at, fetched_at, expires_at)
        VALUES (${row.watch_id}, ${row.suffix_id}, ${messageId}, ${row.unit_price}, ${row.data_at}, ${row.fetched_at}, ${row.expires_at})`);
    }
    // Someone can watch an item and one of its variants: the same listing is one piece of news.
    const listings = new Map(result.rows.map((row) => [`${row.market_id}.${row.item_id}.${row.suffix_id}`, row] as const).reverse());
    return watchlistMessage(
      [...listings.values()].reverse().map((row): News => {
        const suffixId = Number(row.suffix_id);
        const label = suffixId === 0 ? "" : ` ${(row.suffix_name as string | null) ?? `(${variantLabel(suffixId, null)})`}`;
        return {
          watchId: String(row.watch_id),
          itemId: Number(row.item_id),
          suffixId,
          name: `${toItemFacts(row).name}${label}`.slice(0, 80),
          market: String(row.slug),
          unitPrice: Number(row.unit_price),
          units: Number(row.units),
          cost: Number(row.cost),
          target: row.target_unit_price === null ? null : Number(row.target_unit_price),
          kind: (row.kind as DealKind | null) ?? null,
          worth: Number(row.worth ?? 0),
          dataAt: new Date(row.data_at as string),
        };
      }),
      timeZone,
    );
  },
};
