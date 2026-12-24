import * as z from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import type { Database } from "@wow/db";
import { itemLine, listGameCategories, recordStatus, slotWord } from "@wow/auctions";
import {
  characterName,
  ChoiceRefused,
  className,
  containerName,
  createGearUploadLink,
  GEAR_LIMITS,
  GEAR_UPLOAD_LIST_MAX,
  getGearUpload,
  getSetGear,
  getSpecGear,
  LEDGER_FILE,
  listGearCharacters,
  listGearUploads,
  listOwnedItems,
  matchCharacters,
  OWNED_LIMITS,
  PLACES,
  saveGearChoices,
  SLOT_FILTERS,
  slotName,
  type GearCharacter,
  type GearItem,
  type GearSpec,
  type GearUpload,
  type OwnedPlace,
  type Place,
  type SeenPart,
  type SpecGroup,
  type WornGear,
} from "@wow/gear";
import { siteUrl } from "@wow/site";
import { UploadNotStarted } from "@wow/uploads";
import { mcpLog } from "../log.js";
import { findCategory, pageArg, pageView } from "./auction-lists.js";
import type { Problem } from "./errors.js";
import { fail, hoursSince, itemRef, money, noPersonalScope, NOT_SIGNED_IN, ok, READ_ONLY } from "./shared.js";
import { automaticUploads, caller, NO_UPLOAD_SCOPE, sentFrom } from "./uploads.js";

// What the caller's own characters wear and own (ADR-015). Whose they are comes
// from the token. A place nobody has looked into yet never reads as empty, and
// every answer says how old it is.

export const GEAR_TOOL_LIMITS = { itemsMax: 50, itemsDefault: 25, pageMax: OWNED_LIMITS.pageMax, placesMax: 20, lineMax: 300, uploadsDefault: 5 } as const;

const TABS: Record<SpecGroup, string> = { 1: "primary", 2: "secondary" };

const characterArg = z
  .string()
  .min(1)
  .max(100)
  .optional()
  .describe("A character of the user, by name (with or without the surname) or characterId. Leave it out with one character, or for the one played last; the answer names it.");

// --- whose, and which character ----------------------------------------------

const NO_GEAR: Problem = {
  reason: "no_data",
  message: `The user has sent no gear yet. It comes from the GearLedger addon: with it on, the game writes ${LEDGER_FILE} at logout. gear_create_upload_link gives a link to send that file to.`,
  useTool: "gear_create_upload_link",
};

interface Chosen {
  userId: string;
  scopes: string[];
  all: GearCharacter[];
  character: GearCharacter;
}

/** The caller's characters and the one a call is about. Messages never carry a name. */
async function choose(db: Database, authInfo: AuthInfo | undefined, wanted: string | undefined): Promise<Chosen | { error: Problem }> {
  const who = caller(authInfo);
  if (!who) return { error: NOT_SIGNED_IN };
  const all = await listGearCharacters(db, who.userId);
  if (all.length === 0) return { error: NO_GEAR };
  if (wanted === undefined) return { ...who, all, character: all[0]! };
  const matches = matchCharacters(all, wanted);
  if (matches.length === 1) return { ...who, all, character: matches[0]! };
  if (matches.length === 0) {
    return { error: { reason: "not_found", message: "The user has no character of that name here. gear_list_characters lists them.", fields: ["character"], useTool: "gear_list_characters" } };
  }
  const which = matches.slice(0, 5).map((c) => `${c.id} (${[c.level === null ? null : `level ${c.level}`, c.class && className(c.class)].filter(Boolean).join(" ") || "unknown"})`);
  return { error: { reason: "invalid_input", message: `More than one character has that name. Give the surname too, or one of these ids: ${which.join(", ")}.`, fields: ["character"], useTool: "gear_list_characters" } };
}

/** A character by name, and by id too where the name does not say which. */
const labels = (all: readonly GearCharacter[]): ((id: string) => string) => {
  const names = all.map(characterName);
  const byId = new Map(all.map((c, i) => [c.id, names.indexOf(names[i]!) === names.lastIndexOf(names[i]!) ? names[i]! : `${names[i]} (${c.id})`]));
  return (id) => byId.get(id) ?? id;
};

// --- how things are shown -----------------------------------------------------

const age = (seenAt: Date) => ({ seenAt: seenAt.toISOString(), hoursAgo: hoursSince(seenAt) });

const PLACE_WORDS: Record<Place, string> = { equipped: "worn gear", bags: "bags", bank: "bank", account_bank: "account bank" };
const bankNeverSeen = (which: string) => `The ${which} was never open while the addon was on. What is in it is not known, which does not mean that it is empty.`;
const NEVER_SEEN: Record<Place, string> = {
  equipped: "What this character wears was never recorded, so it is not known.",
  bags: "The bags of this character were never recorded, so what is in them is not known.",
  bank: bankNeverSeen("bank"),
  account_bank: bankNeverSeen("account bank"),
};

function placeView(place: Place, seen: SeenPart | null) {
  if (!seen) return { seen: false, note: NEVER_SEEN[place] };
  return { seen: true, items: seen.items, ...(seen.slots !== null && seen.slots >= seen.items ? { freeSlots: seen.slots - seen.items } : {}), ...age(seen.seenAt) };
}
const placesView = (c: GearCharacter) => Object.fromEntries(PLACES.map((place) => [place, placeView(place, c.places[place])]));
const unseen = (c: GearCharacter): Place[] => PLACES.filter((place) => !c.places[place]);

const talents = (spec: GearSpec) => (spec.trees ? Object.fromEntries(spec.trees.map((t) => [t.name, t.points])) : null);

function specView(c: GearCharacter, spec: GearSpec) {
  return {
    talentTab: TABS[spec.group],
    talents: talents(spec),
    ...(c.activeSpec === null ? {} : { activeNow: c.activeSpec === spec.group }),
    gearLastWorn: spec.wornAt ? { seen: true, ...age(spec.wornAt) } : { seen: false },
    equipmentSet: spec.chosenSet,
    ...(spec.chosenSet !== null && !spec.chosenSetExists ? { note: "The game no longer has that equipment set, so the gear last worn counts." } : {}),
  };
}

function characterView(c: GearCharacter) {
  const [main, off] = c.specs;
  return {
    characterId: c.id,
    name: characterName(c),
    class: c.class && className(c.class),
    // The addon writes the game's word: "NightElf".
    race: c.race && c.race.replace(/(\p{Ll})(\p{Lu})/gu, "$1 $2"),
    faction: c.faction,
    level: c.level,
    money: money(c.money),
    lastPlayed: c.lastPlayed.toISOString(),
    hoursAgo: hoursSince(c.lastPlayed),
    mainSpec: specView(c, main!),
    mainSpecChosenByUser: c.mainChosen,
    offSpec: off ? specView(c, off) : null,
    equipmentSetsInGame: c.sets ? c.sets.names : { seen: false },
    places: placesView(c),
  };
}

const cut = (line: string) => (line.length > GEAR_TOOL_LIMITS.lineMax ? `${line.slice(0, GEAR_TOOL_LIMITS.lineMax - 1).trimEnd()}…` : line);

function itemView(i: GearItem) {
  const line = i.details ? itemLine(i.details) : null;
  return {
    ...itemRef({ id: i.itemId, name: i.name, nameKnown: i.nameKnown, namedBy: i.namedBy, quality: i.quality }),
    ...(i.suffix ? { suffix: i.suffix } : i.bonusIds.length > 0 ? { bonusIds: i.bonusIds } : {}),
    ...(i.slotCode ? { wornIn: slotWord(i.slotCode) } : {}),
    itemLevel: i.itemLevel,
    category: i.category === null ? null : i.subcategory && i.subcategory !== i.category ? `${i.category}: ${i.subcategory}` : i.category,
    ...(i.enchant ? { enchant: i.enchant } : {}),
    ...(i.gems.length > 0 ? { gems: i.gems } : {}),
    ...(i.linkKnown || i.slotCode === null ? {} : { note: "The game gave only the item itself, so whether it has an enchant or a suffix is not known." }),
    does: line && cut(line),
    ...(i.details ? {} : { blizzardRecord: recordStatus(i.details) }),
  };
}

function gearView(gear: WornGear) {
  return {
    seen: true,
    from: gear.from,
    ...(gear.setName === null ? {} : { equipmentSet: gear.setName }),
    ...age(gear.seenAt),
    slots: gear.pieces.map((p) => ({
      slot: slotName(p.slot),
      ...itemView(p.item),
      now: p.where && { place: p.where.place, ...(containerName(p.where.place, p.where.container) ? { in: containerName(p.where.place, p.where.container) } : {}) },
    })),
    emptySlots: gear.empty.map(slotName),
    ...(gear.ignored.length > 0 ? { slotsTheSetLeavesAlone: gear.ignored.map(slotName) } : {}),
  };
}

const DOES = "does is null when Blizzard's record says nothing worth a line, when there is no record (blizzardRecord no_record), or until the site has looked it up, usually within hours (not_yet).";
const NO_SPEC_GEAR =
  'No gear is on record for this spec yet, which does not mean that it has none. The addon records gear for a spec after two minutes in it without a change. What the character has on right now, whatever the spec: gear_list_items with place "equipped".';
const SOURCES = "What an item does is from Blizzard, without its enchant, gems and random suffix. The rest is what the user's GearLedger addon recorded.";

function uploadView(u: GearUpload) {
  return {
    uploadId: u.id,
    status: u.status,
    message: u.message,
    sentFrom: sentFrom(u),
    createdAt: u.createdAt.toISOString(),
    linkExpiresAt: u.status === "waiting" ? (u.linkExpiresAt?.toISOString() ?? null) : null,
    fileSavedAt: u.savedAt?.toISOString() ?? null,
    charactersInFile: u.characters,
    newerParts: u.parts,
    itemsInThem: u.items,
    unreadable: u.skipped,
  };
}

// --- the tools ----------------------------------------------------------------

export function registerGearTools(server: McpServer, db: Database): void {
  server.registerTool(
    "gear_list_characters",
    {
      title: "My characters",
      description:
        "The user's own characters, the one played last first: class, level, money, talent points of the main and the off spec, the game's equipment sets, and when each place (equipped, bags, bank, account bank) was last seen. seen false means that nobody has looked there yet, not that it is empty. The main spec is the game's primary talent tab unless the user chose the other one.",
      inputSchema: {},
      annotations: READ_ONLY,
    },
    async (_args, extra) => {
      const who = caller(extra.authInfo);
      if (!who) return fail(NOT_SIGNED_IN);
      const all = await listGearCharacters(db, who.userId);
      mcpLog("tool", { name: "gear_list_characters", results: all.length });
      return ok({ characters: all.map(characterView), ...(all.length === 0 ? { hint: NO_GEAR.message } : {}) });
    },
  );

  server.registerTool(
    "gear_get_spec_gear",
    {
      title: "Gear of my main and off spec",
      description: [
        "What one of the user's characters wears in its main spec, its off spec or both, slot by slot, with enchant, suffix, item level and what the item does. from says whether that is the gear last worn in the spec or an equipment set of the game that the user chose for it (gear_save_choices).",
        "now is where the piece is at the moment: equipped, bags, bank or account_bank. now null means that it is in no place that was seen; look at places, which says when each was seen and which never was.",
        "equipmentSet shows any one of the game's own equipment sets instead.",
        DOES,
      ].join(" "),
      inputSchema: {
        character: characterArg,
        spec: z.enum(["main", "off", "both"]).optional().describe('Default "both".'),
        equipmentSet: z.string().min(1).max(200).optional().describe("One of the character's equipment sets in the game by name, from gear_list_characters. Instead of spec."),
      },
      annotations: READ_ONLY,
    },
    async ({ character: wanted, spec, equipmentSet }, extra) => {
      if (spec !== undefined && equipmentSet !== undefined) {
        return fail({ reason: "invalid_input", message: "spec and equipmentSet are two different questions. Give one of them.", fields: ["spec", "equipmentSet"] });
      }
      const chosen = await choose(db, extra.authInfo, wanted);
      if ("error" in chosen) return fail(chosen.error);
      const { userId, all, character: c } = chosen;
      const about = { characterId: c.id, character: labels(all)(c.id) };
      if (equipmentSet !== undefined) {
        if (!c.sets) return fail({ reason: "no_data", message: "The equipment sets of this character were never recorded. Leave equipmentSet out for the gear of its specs.", fields: ["equipmentSet"] });
        const name = c.sets.names.find((n) => n === equipmentSet) ?? c.sets.names.find((n) => n.toLowerCase() === equipmentSet.toLowerCase());
        const gear = name === undefined ? null : await getSetGear(db, userId, c, name);
        if (!gear) return fail(noSuchSet("equipmentSet"));
        mcpLog("tool", { name: "gear_get_spec_gear", results: gear.pieces.length });
        return ok({ ...about, equipmentSet: gearView(gear), places: placesView(c), sources: SOURCES });
      }

      if (spec === "off" && c.specs.length < 2) {
        return fail({ reason: "no_data", message: "This character has one talent spec in the game, so it has no off spec.", fields: ["spec"] });
      }
      const specs = await getSpecGear(db, userId, c);
      const view = (role: "main" | "off") => {
        const found = specs.find((s) => s.spec.role === role);
        if (!found) return null;
        const gone = found.spec.chosenSet !== null && !found.spec.chosenSetExists;
        return {
          talentTab: TABS[found.spec.group],
          talents: talents(found.spec),
          ...(gone ? { note: `The game no longer has the equipment set "${found.spec.chosenSet}" that the user chose for this spec, so this is the gear last worn.` } : {}),
          gear: found.gear ? gearView(found.gear) : { seen: false, note: NO_SPEC_GEAR },
        };
      };
      mcpLog("tool", { name: "gear_get_spec_gear", results: specs.length });
      return ok({
        ...about,
        ...(spec === "off" ? {} : { mainSpec: view("main") }),
        ...(spec === "main" ? {} : { offSpec: view("off") }),
        places: placesView(c),
        sources: SOURCES,
      });
    },
  );

  server.registerTool(
    "gear_list_items",
    {
      title: "What I own and where it is",
      description: [
        "Everything one of the user's characters has, or all of them have: what is equipped now, in the bags, in the bank and in the account bank, the best first. Filter by place, name, equipment slot or category. For example, spare trinkets are slot \"trinket\" with an empty usedBy.",
        "Each item says how many there are, where, whether they are bound, and which specs use it (usedBy). An item with another enchant or suffix is an entry of its own.",
        "places says when each place was seen. A place with seen false was never looked into: say so instead of saying that it is empty.",
        DOES,
      ].join(" "),
      inputSchema: {
        character: characterArg,
        allCharacters: z.boolean().optional().describe("True for all of the user's characters together. Instead of character."),
        place: z.enum(PLACES).optional().describe("equipped is what is worn right now."),
        query: z.string().min(1).max(64).optional().describe("Words of an item's name or suffix, or an item id."),
        slot: z.enum(SLOT_FILTERS).optional().describe("What could go in that equipment slot. One-hand weapons are in main_hand and off_hand, whether or not the character can use two."),
        category: z.string().min(1).max(80).optional().describe('Item category as in the game, e.g. "Consumable", "Trade Goods", "Recipe", or a subcategory such as "Potions". "none" for items whose category is unknown.'),
        subcategory: z.string().min(1).max(80).optional().describe('Subcategory, e.g. "Herb" of "Trade Goods".'),
        limit: z
          .number()
          .int()
          .min(1)
          .max(GEAR_TOOL_LIMITS.itemsMax)
          .optional()
          .describe(`Items per page: at most ${GEAR_TOOL_LIMITS.itemsMax}, default ${GEAR_TOOL_LIMITS.itemsDefault}.`),
        page: pageArg(GEAR_TOOL_LIMITS.pageMax),
      },
      annotations: READ_ONLY,
    },
    async (args, extra) => {
      if (args.allCharacters && args.character !== undefined) {
        return fail({ reason: "invalid_input", message: "Give character or allCharacters, not both.", fields: ["character", "allCharacters"] });
      }
      const chosen = await choose(db, extra.authInfo, args.character);
      if ("error" in chosen) return fail(chosen.error);
      const category = args.category === undefined && args.subcategory === undefined ? null : findCategory(await listGameCategories(db), args.category, args.subcategory);
      if (category !== null && typeof category === "object" && "error" in category) return fail(category.error);
      const characters = args.allCharacters ? chosen.all : [chosen.character];
      const { place } = args;
      if (place && characters.every((c) => !c.places[place])) {
        const note = args.allCharacters ? `The ${PLACE_WORDS[place]} of these characters was never seen by the addon, so it is not known.` : NEVER_SEEN[place];
        const how = place === "bank" || place === "account_bank" ? " Open it in the game, log out, and upload the file again." : "";
        return fail({ reason: "no_data", message: `${note}${how}`, fields: ["place"], useTool: "gear_list_characters" });
      }

      const limit = args.limit ?? GEAR_TOOL_LIMITS.itemsDefault;
      const found = await listOwnedItems(db, { userId: chosen.userId, characters, filters: { place, query: args.query, slot: args.slot, category }, page: args.page, pageSize: limit });
      const dataAt = new Date(Math.max(...characters.map((c) => c.storedAt.getTime())));
      const page = pageView({ asked: args.page, total: found.total, pages: found.pages, limit, dataAt }, { page: GEAR_TOOL_LIMITS.pageMax, limit: GEAR_TOOL_LIMITS.itemsMax });
      if ("error" in page) return fail(page.error);

      const label = labels(chosen.all);
      const whose = (id: string | null) => (args.allCharacters && id !== null ? { character: label(id) } : {});
      const whereView = (p: OwnedPlace) => ({
        ...whose(p.characterId),
        place: p.place,
        ...(p.slots.length > 0 ? { slots: p.slots.map(slotName) } : {}),
        ...(p.containers.length > 0 ? { in: p.containers.map((n) => containerName(p.place, n)) } : {}),
        ...(p.asBag ? { inUseAsBag: true } : {}),
        count: p.count,
        ...(p.bound === null ? {} : { bound: p.bound }),
      });
      const missing = place ? [] : [...new Set(characters.flatMap(unseen))];
      mcpLog("tool", { name: "gear_list_items", results: found.rows.length });
      return ok({
        ...(args.allCharacters ? { allCharacters: true } : { characterId: chosen.character.id, character: label(chosen.character.id) }),
        ...page,
        dataAt: dataAt.toISOString(),
        ...(missing.length > 0
          ? { note: `Never seen${args.allCharacters ? " for at least one of the characters" : ""}: ${missing.map((p) => PLACE_WORDS[p]).join(", ")}. Anything there is missing from this list.` }
          : {}),
        items: found.rows.map((r) => ({
          ...itemView(r.item),
          count: r.count,
          where: r.places.slice(0, GEAR_TOOL_LIMITS.placesMax).map(whereView),
          ...(r.places.length > GEAR_TOOL_LIMITS.placesMax ? { morePlaces: r.places.length - GEAR_TOOL_LIMITS.placesMax } : {}),
          usedBy: r.usedBy.map((u) => (args.allCharacters ? { character: label(u.characterId), spec: u.role } : u.role)),
        })),
        ...(args.allCharacters
          ? { characters: characters.map((c) => ({ character: label(c.id), lastPlayed: c.lastPlayed.toISOString(), hoursAgo: hoursSince(c.lastPlayed), neverSeen: unseen(c) })) }
          : { places: placesView(chosen.character) }),
        sources: SOURCES,
      });
    },
  );

  server.registerTool(
    "gear_save_choices",
    {
      title: "Say which spec is my main one",
      description:
        "Saves the user's own choices for one of their characters: which of the game's two talent tabs is the main spec, and for each spec one of the game's equipment sets to use in place of the gear last worn. Leave out what should stay as it is. Only change what the user asked for.",
      inputSchema: {
        character: characterArg,
        mainSpec: z.enum(["primary", "secondary"]).optional().describe("The talent tab of the main spec, as talentTab in gear_list_characters. The other one is the off spec."),
        mainSpecSet: z.string().min(1).max(200).nullable().optional().describe("Equipment set for the main spec by name, or null for the gear last worn."),
        offSpecSet: z.string().min(1).max(200).nullable().optional().describe("Equipment set for the off spec by name, or null for the gear last worn."),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ character: wanted, mainSpec, mainSpecSet, offSpecSet }, extra) => {
      if (!caller(extra.authInfo)?.scopes.includes("personal")) {
        mcpLog("tool_refused", { name: "gear_save_choices", reason: "insufficient_scope" });
        return fail(noPersonalScope(null, "your gear choices"));
      }
      if (mainSpec === undefined && mainSpecSet === undefined && offSpecSet === undefined) {
        return fail({ reason: "invalid_input", message: "Nothing to save. Give mainSpec, mainSpecSet or offSpecSet.", fields: ["mainSpec", "mainSpecSet", "offSpecSet"] });
      }
      const chosen = await choose(db, extra.authInfo, wanted);
      if ("error" in chosen) return fail(chosen.error);
      const { userId, character } = chosen;
      try {
        await saveGearChoices(db, {
          userId,
          characterId: character.id,
          choices: { main: mainSpec === undefined ? undefined : mainSpec === "primary" ? 1 : 2, mainSet: mainSpecSet, offSet: offSpecSet },
        });
      } catch (error) {
        if (!(error instanceof ChoiceRefused)) throw error;
        const field = { character: "character", main: "mainSpec", mainSet: "mainSpecSet", offSet: "offSpecSet" }[error.about];
        if (error.why === "no_such_set") return fail(noSuchSet(field));
        return fail({ reason: "invalid_input", message: `${error.message} Nothing was saved.`, fields: [field] });
      }
      const saved = (await listGearCharacters(db, userId)).find((c) => c.id === character.id)!;
      const [main, off] = saved.specs;
      mcpLog("tool", { name: "gear_save_choices", results: 1 });
      return ok({ saved: { characterId: saved.id, character: labels(chosen.all)(saved.id), mainSpec: specView(saved, main!), offSpec: off ? specView(saved, off) : null } });
    },
  );

  server.registerTool(
    "gear_create_upload_link",
    {
      title: "Get a link to upload my gear",
      description: [
        `Creates a one-time link for sending the GearLedger addon's file (${LEDGER_FILE}) as the signed-in user. The link works once and for a few minutes.`,
        `Send the file itself as the request body with PUT or POST, plain or gzip-compressed, at most ${GEAR_LIMITS.bodyBytes / 1e6} MB. Never paste the file into a tool call.`,
        `The file is at _forever_/WTF/Account/<account>/SavedVariables/${LEDGER_FILE} in the game folder. The game writes it at logout and at /reload, so log out first. It has all characters of that account.`,
        "Only what is newer than the stored data replaces it, so sending a file twice or an old one does no harm. Only the user sees it.",
        automaticUploads(),
      ].join(" "),
      inputSchema: {},
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (_args, extra) => {
      const who = caller(extra.authInfo);
      if (!who?.scopes.includes("upload")) {
        mcpLog("tool_refused", { name: "gear_create_upload_link", reason: "insufficient_scope" });
        return fail(NO_UPLOAD_SCOPE);
      }
      try {
        const link = await createGearUploadLink(db, who.userId);
        const url = `${siteUrl()}/gear/upload/${link.token}`;
        // The link is a credential: it is returned, never logged.
        mcpLog("tool", { name: "gear_create_upload_link", upload: link.id });
        return ok({
          uploadId: link.id,
          url,
          method: "PUT",
          expiresAt: link.expiresAt.toISOString(),
          check: `curl -sS "${url}"`,
          examples: { macOrLinux: `curl -sS -T ${LEDGER_FILE} "${url}"`, windows: `curl.exe -sS -T ${LEDGER_FILE} "${url}"` },
          next: "The response to the upload says what happened. gear_get_upload says it again later.",
        });
      } catch (error) {
        if (error instanceof UploadNotStarted) return fail({ reason: "limit_reached", message: error.message });
        throw error;
      }
    },
  );

  server.registerTool(
    "gear_get_upload",
    {
      title: "See what happened to a gear upload",
      description:
        "The outcome of one of the user's own gear uploads, or their newest ones: stored, unchanged (nothing in the file was newer than what the site has), refused (with the reason), failed, reading, waiting or expired (a link nobody used). Uploads are remembered for a month.",
      inputSchema: {
        uploadId: z.uuid().optional().describe("From gear_create_upload_link. Omit it for the newest uploads."),
        limit: z.number().int().min(1).max(GEAR_UPLOAD_LIST_MAX).optional().describe(`Without uploadId: at most ${GEAR_UPLOAD_LIST_MAX}; default ${GEAR_TOOL_LIMITS.uploadsDefault}.`),
      },
      annotations: READ_ONLY,
    },
    async ({ uploadId, limit }, extra) => {
      const who = caller(extra.authInfo);
      if (!who) return fail(NOT_SIGNED_IN);
      const uploads = uploadId ? [await getGearUpload(db, { userId: who.userId, id: uploadId })] : await listGearUploads(db, who.userId, limit ?? GEAR_TOOL_LIMITS.uploadsDefault);
      if (uploadId && !uploads[0]) {
        return fail({ reason: "not_found", message: "You have no gear upload with that id. Leave uploadId out for your newest ones.", fields: ["uploadId"], useTool: "gear_get_upload" });
      }
      mcpLog("tool", { name: "gear_get_upload", results: uploads.length });
      return ok({ uploads: uploads.map((u) => uploadView(u!)) });
    },
  );
}

const noSuchSet = (field: string): Problem => ({
  reason: "not_found",
  message: "This character has no equipment set of that name in the game. gear_list_characters lists the ones it has.",
  fields: [field],
  useTool: "gear_list_characters",
});
