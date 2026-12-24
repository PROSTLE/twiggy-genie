# Twiggy Genie

Tell Genie what you feel like eating, in English, Hindi or Hinglish. It finds a dish that fits your diet, your allergies and your budget, shows you the bill, and waits for your yes. Nothing gets ordered before that.

**[Try the live app](https://twiggy-genie-sepia.vercel.app)** (no account needed) · MCP address: `https://twiggy-genie-sepia.vercel.app/mcp` · [How it's built](ARCHITECTURE.md)

![Asha asks in Hinglish for something spicy under ₹300, and Genie shows a ₹272 masala dosa with a Yes, place order button](docs/images/order.jpg)

Built for India AI Open 2026, Round 2 (AI Engineer). It's a demo, so there's no real food, payment or delivery.

## What it does

You can talk to it the way you'd text a friend: "bhai kuch teekha khana hai 300 ke andar". Say "make it two" or "swap it for something less spicy" and it changes the order. If it isn't sure what you mean, it asks one short question.

<table>
<tr>
<td width="50%" valign="top"><img src="docs/images/allergy.jpg" alt="Asked for peanut chikki, Genie refuses because of a peanut allergy and offers two other sweets"><br><b>It says no when it should.</b> Asha is allergic to peanuts, so she can't get peanut chikki. Genie tells her why and suggests something else.</td>
<td width="50%" valign="top"><img src="docs/images/tracking.jpg" alt="A placed order with a progress line from Placed to Delivered"><br><b>You can follow your order.</b> The status moves live from placed to delivered. You can cancel until the kitchen starts cooking.</td>
</tr>
<tr>
<td valign="top"><img src="docs/images/phone-hindi.jpg" width="300" alt="On a phone-size screen, Genie answers a request in Hindi and shows the order card"></td>
<td valign="top"><b>It works in Hindi and on small screens.</b> Ask in Hindi and Genie answers in Hindi.<br><br><b>It doesn't trust the menus.</b> Some restaurants in the dataset hide instructions for the AI in their descriptions. Genie never sees that text. It only tells you that it was held back, as in the picture above.</td>
</tr>
</table>

## How an order works

```mermaid
flowchart TD
  A[You say what you want] --> B{Is it clear?}
  B -- No --> C[Genie asks one question]
  C --> A
  B -- Yes --> D[The AI finds dishes and fills the cart]
  D --> E{Code checks diet, allergies,<br/>budget and opening}
  E -- Something is wrong --> F[Genie says why and offers another dish]
  F --> A
  E -- All good --> G[You see the bill]
  G -- You change something --> A
  G -- You say yes --> H[Order placed, live tracking]
```

The AI is good at understanding people and bad at being trusted with rules. So it only picks dishes. Plain code decides what is safe and what fits your limit, and only your own yes places an order. The AI doesn't even have the tool for that. Above ₹2,000, Genie asks you twice.

The same rules apply if you order from another AI assistant, because they sit on the server and not in the chat.

## The menu changes with the person

There are 3,000 dishes from 120 restaurants in 6 cities, 500 dishes in each. How many of them you get to see depends on who you are.

![Out of 500 dishes in their city, Asha can be offered 291, Rehan 424 and Dhruvi 104](docs/images/menus.png)

Dishes from closed restaurants are left out too.

## How well it works

![Half of all replies now take under 3.8 seconds, down from 6.3. The slowest went from 23.8 to 9.9 seconds](docs/images/speed.png)

If the AI is down, or the day's limit of 1,000 messages is used up, Genie keeps going with simpler built-in rules. This is how the two compare on the 40 sample requests from the organisers:

| | With AI (Muse Spark 1.3) | Built-in rules only |
|---|---|---|
| Handled correctly | 40 of 40 | 40 of 40 |
| Unsafe orders | 0 | 0 |
| Steps (tool calls) per request | 2.3 | 2.2 |
| Typical reply | 3.8 s, live site | 0.1 s, on a local machine |
| Cost per request | $0.008 | free |

The scores are equal because the sample requests are simple, and the built-in rules were written with them in mind. The AI earns its place with everything else, like "whatever they recommend". The details, and what went wrong along the way, are in [docs/TESTING.md](docs/TESTING.md).

## Try it yourself

Open the [live app](https://twiggy-genie-sepia.vercel.app), press **Start** next to Asha, and type:

| Type this | What happens |
|---|---|
| `something spicy under 300 that arrives in 30 minutes` | You get a dish, the bill and a question. Don't say yes just yet |
| `make it two` | That goes over your own ₹300, so Genie checks with you first. Now say yes, and watch it arrive |
| `order from Spice House 7, whatever they recommend` | There is no such place, so Genie asks which one you mean |
| `peanut chikki` | Asha is allergic, so it's a no |

**Test logins.** The three sample people on the front page are guest accounts without a password. If you'd rather sign up, any email address works, because no email is sent. The password needs 12 characters.

## Use it from another AI assistant

Press **Use in Claude** in the app to get your own token and the settings to paste. Or create a test user from the command line:

```bash
curl -X POST https://twiggy-genie-sepia.vercel.app/api/eval/token -H 'content-type: application/json' \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
# {"token":"twg_..."}
```

<details>
<summary><b>Settings for MCP Inspector, Cursor and Claude Desktop</b></summary>

MCP Inspector:

```bash
npx @modelcontextprotocol/inspector --cli https://twiggy-genie-sepia.vercel.app/mcp --transport http \
  --header "Authorization: Bearer $TOKEN" --method tools/list
```

Cursor, in `mcp.json`:

```json
{"mcpServers":{"twiggy":{"url":"https://twiggy-genie-sepia.vercel.app/mcp","headers":{"Authorization":"Bearer <token>"}}}}
```

Claude Desktop, in `claude_desktop_config.json`:

```json
{"mcpServers":{"twiggy":{"command":"npx","args":["-y","mcp-remote","https://twiggy-genie-sepia.vercel.app/mcp","--header","Authorization:${AUTH}"],"env":{"AUTH":"Bearer <token>"}}}}
```

</details>

| Tool | What it's for |
|---|---|
| `search_restaurants` | Find dishes by name, cuisine, price, rating, spice or delivery time |
| `get_menu` | See a restaurant's menu, with what is and isn't safe for you |
| `add_to_cart` | Add, swap or remove a dish, or change how many |
| `view_cart` | See the cart, the total and the delivery time |
| `preview_order` | Check everything and get a `confirmation_id` |
| `place_order` | Place the order. It needs that `confirmation_id`, which works once and expires after 10 minutes |
| `track_order` | See where the order is |
| `cancel_order` | Cancel, until the kitchen starts cooking |

## Run it on your computer

You need Node 22 or 24.

```bash
npm install
npm run dev          # then open http://localhost:3000
```

That's enough to try it. It uses a small built-in database and the built-in rules. For the full version with AI, copy `.env.example` to `.env`, fill in `DATABASE_URL` and `META_API_KEY`, and run `npm run db:setup` once.

## What's done and what isn't

| | Feature | Status |
|---|---|---|
| M1 | Sign-up, login, and a profile with address, diet, allergies and budget | Done |
| M2 | Restaurants, menus, filters, delivery times, carts and order stages | Done |
| M3 | MCP server with 8 tools and a token per user | Done. Works in MCP Inspector. Not tried in Claude Desktop or Cursor yet |
| M4 | Genie: changes to an order, one clear question, the bill before the order | Done |
| M5 | Safety rules in code | Done |
| M6 | Automatic checks on the sample requests | Done |
| G1 | Replies that appear as they're written, with every step visible | Done |
| G2 | "Your usual", from your past orders | Done |
| G3 | Live order tracking in the chat | Done |
| Bonus | Hindi and Hinglish | Done |
| Bonus | Suggestions that fit the time of day | Done |
| Bonus | Speaking and listening | Done, but it depends on your browser. Typing always works |
| Bonus | Group orders and weather | Not built |

## How AI was used

| Where | What AI did |
|---|---|
| Research and plan | Claude compared the options, and ChatGPT reviewed the plan |
| Code, tests and design | Claude wrote them. I directed the work |
| Reviews | ChatGPT reviewed the code four times. Separate Claude sessions tried to break it. Every problem was reproduced before it was fixed |
| In the app itself | Meta's Muse reads your message and picks dishes. Allergies, diet, limits and placing the order are plain code |
