import * as z from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import type { Database } from "@wow/db";
import {
  createUploadLink,
  DEFAULT_MARKET_SLUG,
  EXPORT_LIMITS,
  findMarket,
  FULL_SCAN_TIP,
  getItemOverview,
  getItemRecords,
  getUpload,
  listUploads,
  UPLOAD_MARKETS,
  UploadNotStarted,
  variantLabel,
  type Upload,
} from "@wow/auctions";
import { siteUrl } from "@wow/site";
import type { UploadVia } from "@wow/uploads";
import type { McpUser } from "../auth.js";
import { mcpLog } from "../log.js";
import { unknownItem, UNKNOWN_MARKET } from "./auctions.js";
import type { Problem } from "./errors.js";
import { fail, itemRef, money, NOT_SIGNED_IN, ok, READ_ONLY } from "./shared.js";

// Uploading an Auctioneer export, and the all-time records uploads build
// (ADR-008). An export is far too big for a tool call, so the upload tool hands
// out a one-time link and the agent sends the file there over plain HTTP. It is
// the only tool here that changes anything, and it needs the `upload` scope.

export const UPLOAD_TOOL_LIMITS = { listMax: 20, listDefault: 5 } as const;

/** What a connection without the `upload` scope is told. */
export const NO_UPLOAD_SCOPE: Problem = {
  reason: "not_allowed",
  message: "This connection may only read. To upload, disconnect this site in your agent, connect it again and allow uploads on the consent screen.",
};

const LINK_WRITES = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false } as const;

export function caller(authInfo: AuthInfo | undefined): { userId: string; scopes: string[] } | null {
  const user = authInfo?.extra?.user as McpUser | undefined;
  return authInfo && user ? { userId: user.userId, scopes: authInfo.scopes } : null;
}

/** Which way an upload came. A PC sends by itself, once the user set that up on the site (ADR-016). */
export const sentFrom = (upload: { via: UploadVia; pcName: string | null }) =>
  upload.via === "pc" ? { way: "automatic" as const, pc: upload.pcName } : { way: upload.via === "link" ? ("one_time_link" as const) : ("page" as const) };

/** What an agent says when the user would rather not think of uploading. There is no tool for it: a PC's key is given out on the page only. */
export const automaticUploads = () => `A Windows PC can send this file by itself after every logout. Only the user can set that up, at ${siteUrl()}/uploads.`;

function uploadView(upload: Upload) {
  return {
    uploadId: upload.id,
    status: upload.status,
    message: upload.message,
    sentFrom: sentFrom(upload),
    ...(upload.status === "stored" && upload.complete === false ? { tip: FULL_SCAN_TIP } : {}),
    market: upload.marketSlug,
    createdAt: upload.createdAt.toISOString(),
    linkExpiresAt: upload.status === "waiting" ? (upload.linkExpiresAt?.toISOString() ?? null) : null,
    scannedAt: upload.scannedAt?.toISOString() ?? null,
    completeScan: upload.complete,
    listings: upload.listings,
    items: upload.items,
    itemsNamed: upload.namesAdded,
    skipped: {
      unreadable: upload.skipped.bad,
      severalBonusIds: upload.skipped.multiBonus,
      noLongerListed: upload.skipped.gone,
    },
  };
}

export function registerUploadTools(server: McpServer, db: Database): void {
  server.registerTool(
    "auctions_create_upload_link",
    {
      title: "Get a link to upload an Auctioneer scan",
      description: [
        "Creates a one-time link for sending one Auctioneer export (the file Auc-ScanData.lua) as the signed-in user. The link works once and for a few minutes.",
        `Send the file itself as the request body with PUT or POST, plain or gzip-compressed, at most ${EXPORT_LIMITS.bodyBytes / 1e6} MB. Never paste the file into a tool call.`,
        "Before a large file, GET the link: it says at once whether the link works and does not use it up.",
        "The file is at WTF/Account/<account>/SavedVariables/Auc-ScanData.lua in the game folder. The game writes it at logout or /reload.",
        FULL_SCAN_TIP,
        "Ask the user which market the scan is from if you are not sure: the file usually cannot tell, and a scan under the wrong market spoils its history.",
        automaticUploads(),
      ].join(" "),
      inputSchema: {
        market: z
          .enum(UPLOAD_MARKETS.map((m) => m.slug) as [string, ...string[]])
          .describe("The market the scan was made in: region, ruleset and faction. No default."),
      },
      annotations: LINK_WRITES,
    },
    async ({ market }, extra) => {
      const who = caller(extra.authInfo);
      if (!who?.scopes.includes("upload")) {
        mcpLog("tool_refused", { name: "auctions_create_upload_link", reason: "insufficient_scope" });
        return fail(NO_UPLOAD_SCOPE);
      }
      try {
        const link = await createUploadLink(db, { userId: who.userId, market });
        const url = `${siteUrl()}/auctions/upload/${link.token}`;
        // The link is a credential: it is returned, never logged.
        mcpLog("tool", { name: "auctions_create_upload_link", upload: link.id });
        return ok({
          uploadId: link.id,
          url,
          method: "PUT",
          expiresAt: link.expiresAt.toISOString(),
          market: link.market.slug,
          check: `curl -sS "${url}"`,
          examples: {
            macOrLinux: `gzip -c Auc-ScanData.lua | curl -sS -T - "${url}"`,
            windows: `curl.exe -sS -T Auc-ScanData.lua "${url}"`,
          },
          next: "The response to the upload says what happened. auctions_get_upload says it again later.",
        });
      } catch (error) {
        if (error instanceof UploadNotStarted) {
          return fail(error.code === "unknown_market" ? { reason: "not_found", message: error.message, fields: ["market"] } : { reason: "limit_reached", message: error.message });
        }
        throw error;
      }
    },
  );

  server.registerTool(
    "auctions_get_upload",
    {
      title: "See what happened to an upload",
      description: `The outcome of one of the user's own uploads, or their newest ones: stored, duplicate (already uploaded), held (the prices don't look like the chosen market), refused (with the reason), failed, waiting or expired (a link nobody used), or removed. completeScan false means the scan counts as newest prices only.`,
      inputSchema: {
        uploadId: z.uuid().optional().describe("From auctions_create_upload_link. Omit it for the newest uploads."),
        limit: z
          .number()
          .int()
          .min(1)
          .max(UPLOAD_TOOL_LIMITS.listMax)
          .optional()
          .describe(`Without uploadId: at most ${UPLOAD_TOOL_LIMITS.listMax}; default ${UPLOAD_TOOL_LIMITS.listDefault}.`),
      },
      annotations: READ_ONLY,
    },
    async ({ uploadId, limit }, extra) => {
      const who = caller(extra.authInfo);
      if (!who) return fail(NOT_SIGNED_IN);
      const uploads = uploadId
        ? [await getUpload(db, { userId: who.userId, id: uploadId })]
        : await listUploads(db, who.userId, limit ?? UPLOAD_TOOL_LIMITS.listDefault);
      if (uploadId && !uploads[0]) return fail({ reason: "not_found", message: "You have no upload with that id. Leave uploadId out for your newest ones.", fields: ["uploadId"], useTool: "auctions_get_upload" });
      mcpLog("tool", { name: "auctions_get_upload", results: uploads.length });
      return ok({ uploads: uploads.map((u) => uploadView(u!)) });
    },
  );

  server.registerTool(
    "auctions_get_item_records",
    {
      title: "Get an item's all-time low and high",
      description:
        "The all-time low and high of an item variant's lowest asking price per unit in one market, with the date of each, how many full scans they rest on and since when. They come only from players' uploaded full scans, never from Blizzard's data or sample data. One odd listing cannot set a record: a second auction has to back the price up. A null low or high means no price is backed up yet.",
      inputSchema: {
        itemId: z.number().int().positive().max(2_147_483_647).describe("The game's item id."),
        suffixId: z.number().int().optional().describe("The variant's suffix id (bonus id); omitted means no suffix, or the first variant."),
        market: z
          .string()
          .regex(/^[a-z0-9-]{1,64}$/)
          .optional()
          .describe(`Market slug from auctions_list_markets. Defaults to ${DEFAULT_MARKET_SLUG}.`),
      },
      annotations: READ_ONLY,
    },
    async ({ itemId, suffixId, market }) => {
      const found = await findMarket(db, market ?? DEFAULT_MARKET_SLUG);
      if (!found) return fail(UNKNOWN_MARKET);
      const item = await getItemOverview(db, itemId, found.id);
      if (!item) return fail(unknownItem(itemId));
      const variant =
        suffixId !== undefined
          ? (item.variants.find((v) => v.suffixId === suffixId) ?? { suffixId, suffixName: null })
          : (item.variants.find((v) => v.suffixId === 0) ?? item.variants[0] ?? { suffixId: 0, suffixName: null });
      const records = await getItemRecords(db, { itemId, suffixId: variant.suffixId, marketId: found.id });
      mcpLog("tool", { name: "auctions_get_item_records", results: records ? 1 : 0 });
      return ok({
        item: itemRef(item),
        variant: { suffixId: variant.suffixId, variant: variantLabel(variant.suffixId, variant.suffixName) },
        market: found.slug,
        source: "uploaded scans",
        note: "Asking prices per unit in copper (1g = 100s = 10000c), not sale prices.",
        records: records
          ? {
              low: records.low ? { ...money(records.low.copper), at: records.low.at.toISOString() } : null,
              high: records.high ? { ...money(records.high.copper), at: records.high.at.toISOString() } : null,
              fullScans: records.scans,
              since: records.since.toISOString(),
            }
          : null,
      });
    },
  );
}
