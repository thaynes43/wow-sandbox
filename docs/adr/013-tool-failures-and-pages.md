# ADR-013: Why a tool cannot answer, and where a list ends

Date: 2026-12-23. Status: accepted. Builds on [ADR-002](002-site-stack-and-access.md) and [ADR-006](006-auction-browser.md). Tracker: OP1443. GitHub issues 16, 17 and 18.

## Context

Agents that used the live tools could go wrong without noticing. A misspelled category answered from another one. A range from high to low looked like a search without matches. A page past the end repeated the last one. A misspelled argument name was skipped. When a call did fail, only a sentence said why.

A person sees the filters above the list. An agent sees the answer and builds on it.

## Decisions

### 1. Refuse what would answer another question

- A category and a subcategory have to belong together. A wrong pair is refused with the right one, if there is one. One name alone still finds a subcategory ("Potions"), and "none" still works alone.
- A range from high to low is refused with both arguments named.
- An argument name that the tool does not have is refused (coordinator's ruling, 2026-12-23; decision 7).
- A page past the last one is refused. The other choice was to answer with the last page and a note. An agent that adds up pages can miss a note and count items twice; it cannot take an error for items.

The site's own pages still show the last page for such a link.

### 2. Nothing found is an answer

A valid search without matches succeeds with an empty list and `matches: 0`.

### 3. One list of reasons for every tool

A failed call carries this:

```json
{ "error": { "reason": "not_found", "message": "No item with id 5. Use auctions_search_items to find one.", "fields": ["itemId"], "useTool": "auctions_search_items" } }
```

- `reason` is one of the words in `apps/mcp/src/tools/errors.ts`, which also says what each means. It tells the caller what to do next, not which table was involved. A new reason needs a next step that no other has.
- `fields` are the arguments it is about, one inside a list as `items.quantity`. `useTool` is a tool of this server that helps. Both are left out when there is none.
- The words are stable. The message is for reading and may change.
- `fail("text")` alone still works and gives `unspecified`. Give a reason instead.

Successful answers are unchanged.

### 4. The reason is in the text and in the structured content

Clients show an agent one or the other, so each has the message and the reason: the first text block is the message, the second is the JSON above, and `structuredContent` is the same JSON.

| Client | What its agent sees of an error | How we know |
| --- | --- | --- |
| Claude Code 2.1.321 | Every text block, never the structured content | Tried with a stand-in server, 2026-12-23 |
| Codex CLI 0.177.3 | Only the structured content when there is any | [Its source](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/protocol/src/models.rs), `as_function_call_output_payload` |
| ChatGPT | Both | [OpenAI's reference](https://developers.openai.com/apps-sdk/reference), not tried |

The MCP specification allows structured content in an error, and wants its JSON in a text block too.

**`{"error_code":"INVALID_ARGUMENT"}` is not ours.** Before this change the server sent no structured content at all, and that text is nowhere in our code or the SDK's. Others see [OpenAI's connector write it over any result marked as an error](https://github.com/openai/codex/issues/58513), keeping what is nested below. So our reason is nested in `error`, and we use neither `error_code` nor `error_data`. Do not rely on `error_code` through that connector.

### 5. Failures that no tool sees have a reason too

The SDK answers these itself, with the bare text of the error. `apps/mcp/src/calls.ts` answers in its place:

- Arguments that the schema rejects: `invalid_input` with the arguments named. A client may check the schema first. Then the call never reaches us, and the error is the client's own.
- A tool that does not exist: `not_found`.
- A tool that throws: `server_error`. The SDK passed on the text of the exception, which for a failed query was the SQL with its parameters.

### 6. `nextPage` says whether to go on

- `auctions_browse` and `auctions_find_deals` return `nextPage`: a page that can be asked for, or null. Read until it is null.
- `pages` counts the pages that can be asked for, at most 1,000. `matches` is always the true number.
- When the pages do not reach every match, `cutOff` says how many are left out and which limit would reach them, from the first page on.
- A list is only the same while `dataAt` is. If it changes between two pages, start again.

### 7. A name the tool does not know

`apps/mcp/src/argument-names.ts` checks every tool's arguments, also inside lists, after the schema's own complaints.

- "minprice" is answered with "did you mean minPrice?". Only the same name in another spelling, or one letter off, counts as obvious. Two letters would send `minPrice` to `maxPrice` in `auctions_find_deals`, which has no lowest price. Otherwise the names the tool has are listed.
- **The published schemas do not declare it.** They say nothing about additional properties, and stay so on purpose: a client that reads `additionalProperties: false` may drop the name instead of sending it ([reported for an earlier Claude Code](https://github.com/anthropics/claude-code/issues/82414)), and then nobody tells the agent.
- **What clients add themselves** goes into the request's `_meta`, not among the arguments. Tried with Claude Code 2.1.321, which passes unknown names on unchanged. OpenAI's reference names only `_meta` fields for ChatGPT.
- The one exception is `link_id`. Codex 0.177.3 can [require it of its agent](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/core/src/mcp_tool_call/account.rs) when an app is connected with several accounts. OpenAI's connector may take it out again before it calls us; that is not known. So that name is let through and ignored.
- Refused names are in the log (`tool_refused`, `unknown_argument`), so a client that starts to add another one shows.

## Not known

- What ChatGPT's and Codex's connector passes on now. It takes a call through the real connector once this is live.
