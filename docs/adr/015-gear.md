# ADR-015: Gear: what is kept, whose it is, and what nobody has seen

Date: 2026-12-24. Status: accepted. Builds on [ADR-008](008-export-uploads-and-records.md), [ADR-011](011-item-names-from-the-game.md) and [ADR-013](013-tool-failures-and-pages.md). Tracker: OP1497.

## Context

People want their agents to know what they wear in each spec, what else they own and where it is. Blizzard's API is not used for this. The [GearLedger](../../addons/GearLedger/README.md) addon records it, the game writes it to `GearLedger.lua` (format 1), and that file is uploaded here.

## Decisions

### 1. Only the latest state, part by part

- A part is what was seen together: equipped, bags, bank, account bank, the game's equipment sets, and the gear last worn in each spec. Each has its own time.
- A part replaces the stored one only when it was seen later, and then whole. Two PCs and an old file can therefore be sent in any order.
- What a file leaves out stays: parts, talents, characters.
- **A time ahead of the site's clock counts as the moment of the upload.** Kept as it is, it would make every later upload look older. The price: of two files from such a clock, the one sent last wins. The addon uses the game server's time, so this should not happen.

### 2. Never seen is not empty

The game shows a bank only while it is open. A place nobody has looked into has no row, and every answer says so: `seen: false` with a sentence, or the reason `no_data` when that place was asked for. An empty bank is `seen: true, items: 0`. The same goes for a spec without gear on record, and for equipment sets.

### 3. Each person sees only their own

- Every query takes the user id from the session or the token. The tables carry it too, with composite keys, so a part cannot belong to somebody else's character.
- A character is the game's id (GUID) **for one person**. Two people who send the same character have two, and neither sees the other's.
- The GUID is never shown. Names are in answers to their owner only: not in logs, error messages or the upload's record.
- Names are anybody's text. Control, invisible and direction-changing characters are removed and the length is cut. They are shown as text, never as HTML.
- The `read` scope covers reading gear, `upload` sending it, `personal` the choices of decision 5.

### 4. A game account is the characters that were in one file

The account bank belongs to the account, and the file does not name the account. Its characters do: a file that has a character the site knows is from that character's account. A file with characters of two accounts shows that they were one, and the bank seen last stays.

So several accounts of one person stay apart. The case it gets wrong: one account played on two PCs, with no character played on both, has its bank here twice until one file has a character of each.

### 5. Main spec, off spec and equipment sets

The game's primary tab is the main spec and the secondary the off spec, unless the person says otherwise. For each spec they can choose one of the game's equipment sets in place of the gear last worn. A set is remembered by name: the game gives a deleted set's number to the next one. When the set is gone, the gear last worn counts again and the answer says so.

### 6. Where a piece is

A spec's gear is matched with the owned items: first by item, enchant, gems and bonus ids, then by item and bonus ids (it was enchanted anew), then by item alone where the game gave no more than the id. The rest of a link changes while the item stays the same, so whole links are never compared. A copy is one piece, so a pair of rings needs two.

### 7. Uploads share everything with auction scans

`packages/uploads` has the strict Lua reader, item links, unpacking with limits, one-time links and what is noted about a failure. `apps/web/lib/uploads` has the two kinds of endpoint and the answer that waits until the sender has finished. A section brings its table, its limits and its format.

- Only the fields of the format are read (`SHAPE` in `read-ledger.ts`). Others are passed over, and an entry that is not as the format says is left out and counted. A part most of which cannot be read is not used, so it cannot pass for an empty one.
- Refused, with what to do about it: another addon's file, another format number, a damaged or cut file, a file without characters.
- Limits: 10 MB, 50 characters a file and a person, 50,000 items, 200 uploads a day, two files at a time per process, 3 minutes. The hourly `purge` forgets uploads after 30 days, not what they stored.

### 8. What an item is called

- Name, quality, slot, category and suffix come by the rule of ADR-011, what it does from Blizzard's live record. An item nobody can name is still listed, with its id.
- Enchants are numbers in a link. `gear.game_enchants` has their names from the game's table `SpellItemEnchantment`, as a reference file that `import-items` writes. Of 2,220 enchants, 2,200 have a name. 19 need a number that the tables do not give, one has no words. For these the answer has the id only.
- The auction feed looks up the items people own, at most 5,000, after those the sections show. `apps/jobs` brings the two together. If that query fails, prices are fetched all the same.

### 9. The pages

- A character's id in a URL or a form is looked up among the viewer's own. Any other is not found, whether or not somebody else has it.
- Both specs use **the same piece** when it is the same owned copy, also when it was enchanted anew in between. Rings and trinkets are compared as pairs, whichever slot each is in.
- A piece that is in no place that was seen says where it may still be: "Maybe in the bank" while nobody has opened one.
- `pnpm dev` has made-up characters for every one of these cases (`packages/gear/src/testing/made-up.ts`). Add one there for a new case.

## Measured

In a dev pod, with made-up files: six characters with 1,800 items (0.17 MB) are read and stored in 0.05 s. A file close to the limit of 50,000 items (5 MB) takes 0.4 s and about 20 MB of memory.

## Not known

- How a real file looks. The addon's test writes one with a simulated client, and the site reads it without leaving anything out.
- What an enchant, a gem or a random suffix adds. Blizzard's record is of the plain item.
