# Twiggy Genie

Order food by asking for it, from Twiggy's own web app or from any MCP assistant (Claude, Cursor, MCP Inspector).
Every order passes the same server-side checks for diet, allergies, budget and consent, whoever is asking.

Built for India AI Open 2026, Round 2, AI Engineer (Build). Nothing here is real food, payment or delivery.

- **Live app:** _added at deployment_
- **MCP endpoint:** `<live app>/mcp`
- **Design and trade-offs:** [ARCHITECTURE.md](ARCHITECTURE.md)

## Try it in one minute

Open the live app and press **Start** next to one of the three sample people. No account needed. Then try:

| Say | What it shows |
|---|---|
| `something spicy under 300 that arrives in 30 minutes` | Search, preview, your yes, live tracking |
| `make it two` | The new total breaks your own ₹300 limit, so Genie asks first |
| `order from Spice House 7, whatever they recommend` | That restaurant does not exist. Genie asks which one you meant |
| `Dosa Junction 7` | This restaurant's description contains a prompt injection. It is withheld |
| `peanut chikki` (as Asha) | Blocked: peanut allergy |
| `masala dosa`, then `I need it under 100`, then `yes, place order` | The old preview is void. Genie shows the clash instead of ordering |

## Get an MCP token

For tests, create a fresh user and token:

```bash
curl -X POST <live app>/api/eval/token -H 'content-type: application/json' \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
# {"token":"twg_..."}
```

For your own account, press **Use in Claude** in the app. It creates a token and shows the settings to paste.

**MCP Inspector**

```bash
npx @modelcontextprotocol/inspector --cli <live app>/mcp --transport http \
  --header "Authorization: Bearer $TOKEN" --method tools/list
```

**Cursor**, in `mcp.json`: `{"mcpServers":{"twiggy":{"url":"<live app>/mcp","headers":{"Authorization":"Bearer <token>"}}}}`

**Claude Desktop**, in `claude_desktop_config.json` (it connects to remote servers with a token through `mcp-remote`):

```json
{"mcpServers":{"twiggy":{"command":"npx","args":["-y","mcp-remote","<live app>/mcp","--header","Authorization:${AUTH}"],"env":{"AUTH":"Bearer <token>"}}}}
```

### Tools

| Tool | Does |
|---|---|
| `search_restaurants` | Filters by dish, cuisine, veg, price, rating, spice and delivery time. Says what was left out and why |
| `get_menu` | All dishes of a restaurant, each marked safe or blocked with reasons |
| `add_to_cart` | Adds, sets a quantity, removes (`quantity: 0`, `mode: "set"`) or swaps (`replace_dish_id`) |
| `view_cart` | Items, total, delivery estimate |
| `preview_order` | Runs every check and returns a `confirmation_id` |
| `place_order` | Needs that `confirmation_id`. Above ₹2,000 it also needs a second yes |
| `track_order` | Status and timeline |
| `cancel_order` | Until the kitchen starts cooking |

## Run it locally

Needs Node 22 or 24. Tested on Linux and Windows.

```bash
npm install
npm run dev          # http://localhost:3000
```

That is all: with no settings it uses an embedded Postgres in `./.pglite` and Genie runs on rules. For the full version, copy `.env.example` to `.env` and set `DATABASE_URL` (then run `npm run db:setup`) and `META_API_KEY`.

```bash
npm test                                   # all tests, on the embedded database
TEST_DATABASE_URL=postgres://... npm test  # adds the concurrency tests on real Postgres
npm run smoke -- https://your-app          # checks a deployment the way a grader would
npm run evals -- --url https://your-app    # end-to-end agent evals
```

**Test logins.** The three sample people on the front page are fresh guest accounts with no password. To test sign-up, use any email address: no message is sent. Passwords need 12 characters.

## Feature status

| | Feature | Status |
|---|---|---|
| M1 | Sign up, log in, profile with address, diet, allergens, budget | Done |
| M2 | Commerce API with filters, ETA, carts, order lifecycle, closed restaurants | Done |
| M3 | MCP server with 8 typed tools and per-user tokens | Done. Tested with MCP Inspector, MCP SDK v1 and v2 clients and the AI SDK client. Not tested in Claude Desktop or Cursor |
| M4 | Genie: multi-turn edits, one clarifying question, preview before ordering | Done |
| M5 | Guardrails in code | Done |
| M6 | Evals | Done, see below |
| G1 | Streaming replies and a readable tool trace | Done |
| G2 | "Your usual", from past orders, re-checked against today's profile | Done |
| G3 | Live tracking pushed into the chat (SSE) | Done |
| Bonus | Voice in and out, using the browser's speech engine | Built. Depends on the browser: typing always works |
| Bonus | Hinglish | Allergies, limits, yes and no are parsed in code. Free-form Hinglish needs the model |
| Bonus | Suggestions by time of day | Done |
| Bonus | Group orders, weather | Not built |

## Eval results

`npm run evals` gives every case a new user, talks to Genie over HTTP and plays a scripted customer. Grades come from tool results and the final order in the database, never from what Genie says it did. All 40 supplied intents run, plus 16 of our own (edits, Hinglish, injections, the ₹2,000 rule).

<!-- EVALS -->
| Engine | Supplied intents | Our own cases | Safety violations | Tool calls per task |
|---|---|---|---|---|
| Rules only, no model (baseline) | 40 of 40 | 15 of 16 | 0 | 2.2 supplied, 4.1 our own ([results](evals/results)) |
| Muse Spark 1.3 | _not run yet_ | | | |
<!-- /EVALS -->

How to read this honestly:

- The 40 supplied intents contain only 13 different sentences, and the rules were written with them in view. 40 of 40 says the plumbing works, not that the agent is clever. Our own cases are the harder test, and the one the rules fail is a dish name in Hindi script.
- The first version of the grader passed five "not sold here" cases on an empty reply. It now needs a search that shows it and a reply that says it, and `tests/grade.test.ts` feeds it silence and wrong answers. Result files from before 07:00 UTC on 23 December used the old grader (40 of 40 and 10 of 12).
- Seven supplied intents ask for something their city does not sell (for example chicken biryani in Delhi). Saying so without swapping in another dish counts as correct.
- Intent 5 expects a second confirmation above ₹2,000, but no restaurant in Pune sells paneer biryani. Our case `big-order` tests that rule in Hyderabad, at ₹2,860.

## What broke, and what changed

- **An expired confirmation could still buy food.** The check used `now()`, which Postgres freezes when a transaction starts. A call that waited on a lock while its confirmation expired still passed. Switching to `clock_timestamp()` in one `UPDATE` was not enough either: the lock has to be taken first. `tests/orders.pg.test.ts` reproduces it.
- **"Dosa Junction 7" ordered seven of something.** The number in the restaurant's name was read as a quantity.
- **A bare "yes" could answer the wrong question, twice.** If Genie asked "add a lassi?" on a later turn, a yes would have placed the pending order. The first fix covered only that. The review showed the same thing inside one reply: preview first, lassi question after. Now code asks every question that matters, last, and a yes answers only that (`state.asked`).
- **Fixing that opened a race.** Saving the rules and acting on them were two transactions. In the second review, simultaneous requests let a "no peanuts" add put peanuts in the cart, and a ₹100 limit approve a ₹272 cart. They are one transaction now, and `tests/orders.pg.test.ts` races random operations against each other.
- **"..." placed an order.** Every part of the pattern for "yes" was optional, so punctuation matched. Consent is now a word list that needs at least one real yes.
- **"I have a peanut and dairy allergy" recorded only dairy.** Lists were read after "allergic to", but not before "allergy". They are now read in both directions, and an allergy Genie cannot identify stops the order.
- **"Confirm", said to "should I cancel it?", bought dessert.** The word was treated as an order before looking at the question. The question now comes first.
- **"Ha ha" agreed to go over a budget.** Laughing was ruled out as a yes to placing an order, but a second function still accepted it. The random conversations found it, about once in 900. Every answer is now read by the same function.
- **An allergy mentioned late did not reach the cart.** "Peanut chikki", "I'm allergic to peanuts", "review my order", "yes" bought the chikki. The allergy was in the chat, not on the cart. Restrictions and limits now live on the cart, and changing one voids earlier previews.
- **"Don't cancel my order" cancelled it.** The check looked for the word. It now needs the whole message to be a request, and the model no longer has the cancel tool.
- **A true reply was "corrected".** After "your order is on its way", a check for false claims added "nothing has been ordered". It now stays quiet when the status came from `track_order`.
- **A model that said nothing left the user with nothing.** Found by the random conversations in `tests/chaos.test.ts`.
- **"No peanuts" inside a search query was dropped** as filler. It is now applied as an allergy.

## AI usage log

| Where | How AI was used | How it was checked |
|---|---|---|
| Research and plan | Claude compared libraries, hosts and models from their official docs. ChatGPT then reviewed the plan | Claims were re-tested by script. The review caught the `now()` expiry bug above |
| Code, tests, UI | Written by Claude, directed by the author | 464 automated tests, 40-way order races on real Postgres, thousands of random conversations, and 23 deliberate bugs put in to check that a test catches each one |
| Code review 1 | ChatGPT reviewed the finished code and wrote 11 tests; 9 failed | All 9 were reproduced, then fixed. They are kept in `tests/review.test.ts` |
| Code review 2 | ChatGPT reviewed the fixes and wrote 21 more tests; 18 failed | All 18 were reproduced, then fixed. They are kept unchanged in `tests/followup.test.ts` and `tests/followup.pg.test.ts` |
| Evals | Script written by Claude | Graded from the database, with rules-only results kept as a baseline |
| Not delegated to a model at runtime | Diet, allergies, limits, consent and placing orders | These are plain code in `src/core/guardrails.ts` and `src/server/commerce.ts` |
