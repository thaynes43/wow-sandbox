# ADR-012: Alerts on phones and desktops

Date: 2026-12-23. Status: accepted. Builds on [ADR-002](002-site-stack-and-access.md) and [ADR-010](010-deals-and-watchlist.md), and does what ADR-010 left as the next step. Tracker: OP1414.

## Context

The site shows a star when a watched item can be bought. The owner wants to hear of it with the page closed, on a phone or a desktop, without a new account, a paid service or a secret that someone has to copy.

## Decisions

### 1. Web Push from our own site

The browser gives the site an address at its maker's push service: Google's, Apple's, Mozilla's or Microsoft's. The site posts a message there, encrypted so that only that browser can read it. This needs no account.

- `packages/alerts` is site-wide, like sign-in. It knows devices, quiet hours and limits, and nothing about auctions. A section that has something to say implements `AlertSource`; the watchlist's is `packages/auctions/src/watch/alerts.ts`. They meet in `apps/web/alerts.ts`.
- The encryption (RFC 8291) and the signature (RFC 8292) are about 60 lines on `node:crypto`. The usual library brings nine packages and an HTTP client of its own, which would bypass the checks of decision 5. A test holds ours to the RFC's own example byte for byte, and the stand-in that receives messages in tests opens them with other code (WebCrypto and jose).

### 2. The web process sends

Once a minute it looks for people with something new to hear. Not the feed, and not a job of its own:

- Whether someone still has access is Authentik's to say, and only the web role has those settings and `AUTH_SECRET`. No secret goes anywhere new.
- It needs the push key anyway, for the test alert.
- The feed stays as it was. A push service in trouble cannot touch the prices.
- While Authentik is down, nobody's access can be confirmed and nothing is sent. *(Corrected 2026-12-23, OP1415: this said that Better Auth reads Authentik's addresses once per process, so that a start during an outage needed a restart. It does try again. What was wrong instead is in [ADR-002](002-site-stack-and-access.md), "When Authentik is down".)*

A round with nothing new takes 75 ms for ten people with 200 watches each.

### 3. The key pair makes itself

The web role makes it when it is first needed and keeps it in `alert_keys`. All roles share one database login, so the private half is encrypted with a key derived from `AUTH_SECRET`, which only the web role has. A copy of the database does not reveal it either.

Changing `AUTH_SECRET` makes the pair unreadable. A new one is then made and every device is forgotten, since browsers accept messages only from the key they subscribed with. People turn alerts on again.

### 4. What is sent, and when

- **A person's own target price, and the deals that need no history** (ADR-010, decision 3). Deals against a usual price are not sent until they have been checked on real history: `ALERT_ON_USUAL_PRICE_DEALS`, one constant, off. The page says so.
- **One message for everything new,** at most one an hour, because the data changes hourly. It names the item, the price and how many, and opens the item or, for several, the watchlist. It names Blizzard and the time of the data.
- **Never twice for the same listing.** ADR-010's rule, with a memory of its own (`auctions.api_watch_alerted`), and two changes:
  - What the person has looked at on the site, or an agent has told them, is not sent either. That is only what was named to them (ADR-010, decision 7).
  - A lower price is news only from 10% lower on. On a page every copper may count; a phone should not follow sellers undercutting each other.
- **A listing that is gone is forgotten,** so the next one is news. The sender checks that every hour, for the site's star too. This lifts the cost that ADR-010 named: another listing at the same price is now called new once the first is gone.
- **Quiet hours** from 23:00 to 08:00 and **five messages a day** unless the person chooses otherwise, on their own clock. The time zone comes from their first device. Nothing is stored up at night: in the morning they hear what is still there.
- The record is written before the message goes out. A crash in between loses one message and repeats none. The record is taken back only when certainly no device was reached. If a service took the message and never answered, it stays. A device that fails while another one got the message misses it.
- Data older than three hours sends nothing.

### 5. The address comes from a browser, so it is not trusted

- Only https, only the push services in `PUSH_SERVICES`, on the standard port, checked before it is stored and again before it is used. A new browser needs a line there.
- The connection refuses any private address, at the moment it is made. Redirects are not followed. Eight seconds for everything. Of the answer only the status is read.
- `pnpm dev` sends to a stand-in on this machine instead (`DEV_PUSH_SERVICE`). Production ignores that setting.

### 6. Devices

- Alerts are turned on per browser, on the watchlist page, and a test alert follows at once. The list shows each by browser and system ("Chrome on Android"), with a test and an off button. At most ten.
- A browser belongs to whoever turned alerts on last. A person's devices are read right before sending, so a change during a round counts. Signing out ends them on that browser, and so does someone else opening their watchlist there.
- A device whose service says it is gone (404, 410) is removed. One that fails is tried less and less often and removed after a week.

### 7. Access

- Before every message the site asks whether the person still has access, by the same check as every page: at most five minutes old. No answer means no message this time.
- A no removes their devices along with their sessions.
- Everyone with alerts is asked about at least once a day. That also keeps their grant at Authentik from running out while they wait for an alert without visiting.

### 8. The Home Screen

An iPhone gives push only to a site opened from the Home Screen ([WebKit](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/)). So the site has a manifest and an icon: our coin with the watchlist's star, drawn for this (`apps/web/icons`). The service worker shows alerts and nothing else. It caches nothing.

## Checked

- Against a stand-in push service that is as strict as the real ones, in tests and in a browser: Chromium's own service worker showed the message.
- The production build against Google's real service with a made-up address: it answered 410, and the device was removed. All four services are reachable from the cluster.
- Not checked: a real phone, and a message that a real service delivers.

## Open questions

- **Q-01: after 2026-12-28.** Once an item has seven days of prices, its deals rest on the usual price and no longer send. Until the constant is turned on, a watch for "any deal" on such an item is nearly silent on phones. The site still shows it.
- **Q-02: a browser that renews its address by itself.** Rare. The old one then dies and is removed, and the watchlist offers to turn alerts on again. Nothing tells the person before they look.
- **Q-03: 10%, five a day.** Look again when people use it.
