# ADR-008: Auctioneer uploads, permanent history and all-time records

Date: 2026-12-22. Status: accepted. Builds on [ADR-001](001-monorepo-and-market-data.md), [ADR-002](002-site-stack-and-access.md) and [ADR-003](003-blizzard-auction-feed.md). Tracker: OP1386.

## What the file holds

The addon is Auctioneer (Forever) by crediar. Its own 4.0.17 source could not be read: CurseForge links none and does not allow automated downloads. The format below comes from the public GPLv2 code the addon is built on ([auc-scandata](https://gitlab.com/norganna-wow/auctioneer/auc-scandata), [auc-advanced](https://gitlab.com/norganna-wow/auctioneer/auc-advanced)), and it agrees with a file that a Forever client wrote and its owner published. No code or data was copied.

- `WTF\Account\<account>\SavedVariables\Auc-ScanData.lua`, written at logout or `/reload`. One table, `AucScanData`, `Version = 1.4`.
- One picture per server key (auction house), merged from scans. There are no old scans, only statistics of the last three. Pictures older than 14 days are dropped.
- Listings are packed in Lua strings of about 1 MB, each `return {{…},{…}}` with 27 fields per auction: item link, stack size, buyout for the whole stack, bids, time left (four classes), when it was seen, seller, flags.
- **Suffix (ADR-002 Q-01): the item link carries it as a bonus id**, the same id Blizzard's API uses, so item id plus bonus id keys both sources. Each bonus id has one suffix name.
- **Market:** the server key was `<realm>_<faction>`, and the internal realm name (`CAMWOWUS1Realm7PvE`) gave region and ruleset. Since client build 71037 (2026-11-20) the game gives addons an empty realm name, so a current file most likely proves only the faction.
- Player names appear only as the seller.

## Decisions

### 1. The file goes to the web app over plain HTTP, read as it arrives

- The page `/auctions/upload` posts it to `/auctions/upload/send`. An agent gets a one-time link, `/auctions/upload/<token>`, from the tool `auctions_create_upload_link` and sends the file there with PUT or POST.
- The reader is a streaming tokenizer of our own for the literals the game writes. It evaluates nothing: any operator, call or unknown name refuses the file. Listings become numbers in typed arrays. The seller field is skipped without being decoded. The file is never written to disk, stored or logged.
- It runs in the web process, in slices of about 8 ms with a turn of the event loop between them. A worker thread or a queue would add parts without a need. Measured on the production build with a made-up export of 300,000 listings (64 MB of text, 8 MB compressed): 1 to 3 s from first byte to answer, of which reading takes 0.6 s; the sign-in page, asked for all the while, answered in 6 to 10 ms at the median and 128 ms at worst; the process went from 117 MB to a peak of 370 MB. Two such uploads at once peaked at 503 MB.
- Limits: 100 MB sent (Cloudflare's limit), 256 MB of text, 1,000,000 listings, 12 levels of nesting, 1 KB per string, two files at a time per process, 48 uploads per person per day, 10 minutes per upload. Plain text and gzip are both accepted. The page compresses in the browser.
- Another format version is refused, and the message names it.
- **An answer waits until the sender has finished sending** (added 2026-12-22, after the first live test). Behind Cloudflare, the tunnel and Traefik, an answer given while the file is still on its way is lost some of the time: the sender sees a 502 or half an answer. So a refusal reads and drops the rest of the file first.
  - Anyone can reach these addresses, so the wait is bounded per request and in number. For strangers (an unknown link, a wrong origin, nobody signed in): 100 MB, 60 seconds, four at once. For people (signed in, or holding a link the site made, even a used one): 100 MB, 10 minutes, eight at once. Strangers cannot take a person's place, and neither takes one of the two places for reading a file.
  - 100 MB is Cloudflare's own limit, so no file that can arrive is cut short. A minute is enough for a compressed export at 2 Mbit/s.
  - Past a bound the answer goes out at once and the connection is closed, which stops the reading. Such a sender may see a 502.
  - `GET` on a link says at once whether it works, without using it up. The tool tells agents to ask before they send a large file.
  - The tests put the endpoints behind a proxy that always loses an early answer (`apps/web/test/http.ts`), because on the live path it is a race.

### 2. Who may upload

Everyone who can sign in. Agents need the new site-wide scope `upload`, which has its own line on the consent screen and is never a default. A token without it cannot create a link, so agents connected before this change stay read-only until they are connected again. A link belongs to one person, works once within 15 minutes, is stored only as a hash, and that person's access is checked again when it is used.

### 3. The market is chosen, never guessed

- The uploader names it. The page preselects their last choice and repeats it on the button; the tool requires it.
- A file that contradicts the choice is refused. A goblin auction house is refused, since the site has no such market.
- **Safety net:** when Blizzard has a snapshot of the chosen market within three hours of the scan, the lowest prices are compared. If fewer than 40% are within 2% of each other, the scan is held: nothing is stored, and the uploader is told why. In made-up data the same house passes with half its prices moved, and other houses are held. Public comparisons of real scans with Blizzard's data found 67% to 94% equal prices for the right house and at most 25% for others. The comparison reads the live views and keeps nothing.

### 4. Complete and partial scans

After a full scan, every search the player makes removes listings whose time ran out and adds none that are new. In the published file one search 16 hours later had removed 120,844 of 163,847. The addon's "last full scan" time therefore does not prove the picture is whole.

- **Complete:** the last search ended within 30 minutes of the full scan (the shortest time-left class, so nothing can have been removed), or the addon's statistics show that at most 2% was removed since.
- **Partial:** anything else, including a newer full scan that broke off.
- Only complete scans are history. Charts, scan counts, price levels and records read nothing else. A partial scan is kept only while it is the market's newest, as current prices, and is marked.
- A scan is identified by market and the time the full scan ended. The same scan again is a duplicate. An older complete scan joins the history and leaves the newest prices alone. The first real scan of a market removes its sample data.

### 5. The record rule

> A scan's lowest price counts once a second auction backs it up.

- The second auction is the next one in the same scan, asking at most double. If the item had a single auction, it is a scan more than two days away whose lowest price was within double or half. An auction runs for at most two days (the addon's own table), so that is a different auction.
- The all-time low is the lowest such price, the high is the highest. Both come from complete uploads only, per item, variant and market, and are computed when read, so removing a bad upload corrects them.
- In the published file the second auction was within double for 95.6% of variants with two or more auctions, and for 99.4% of those with ten or more, so the rule rarely drops a real price.
- What it does not catch: two absurd auctions at once with nothing cheaper left, or the same absurd price asked again for more than two days. Sellers are not stored, so two auctions by one person count as two.

### 6. Names

- An upload fills `auctions.items` and `item_variants.suffix_name`. The first report names an item or a suffix. Changing a name takes two people who agree, so no single upload can rename anything.
- A name must be 2 to 80 characters of letters, digits and the punctuation item names use. A name that Blizzard's live data contradicts is dropped. If more than 10% of the comparable names are contradicted (another language, or made up), the upload names nothing.
- An item nobody can name still keeps its prices, so `item_variants` no longer requires a row in `items`.

### 7. Taking data back

`auctions.uploads` records who sent what, when and what came of it. A person can remove their own upload on the page. The `remove-uploads` role removes everything one person sent, with the names only they gave.

## Consequences

- History depends on players who upload soon after a full scan.
- A complete scan adds roughly 20,000 permanent rows (a few MB). Nothing thins them yet.
- The upload link is in the URL and so may appear in proxy logs. It is single-use and expires.

## Open

- Q-01: confirm with a real 4.0.17 export: the format version, the server key it writes now, how often a full scan is flagged incomplete, and the file size.
  - Answered 2026-12-23 from one real Alliance scan of 2026-12-22 (OP1446). The file does not record the addon's own version.
  - The format version is 1.4 and the server key is `_Alliance`, so the file proves the faction only.
  - None of the three full scans in its statistics is flagged incomplete. That is one file, not a rate.
  - 300,665 listings make 58 MB of Lua, 8 MB gzipped. The importer read all of them with none skipped and stored the scan as complete, in about 2 s in a dev pod.
  - Every item in it has a name in the game's item list. The upload itself could name all but one, whose name starts with a quotation mark.
- Q-02: thinning old scans if many people upload many times a day.
