# How Genie was tested

The [README](../README.md) has the short version. This page has the details: how to run the checks, what the numbers mean, what went wrong, and how it was fixed.

## Run the checks

```bash
npm test                                   # all tests, on the embedded database
TEST_DATABASE_URL=postgres://... npm test  # adds the concurrency tests on real Postgres
npm run smoke -- https://your-app          # checks a deployment the way a grader would
npm run evals -- --url https://your-app    # end-to-end agent evals
```

## Eval results

`npm run evals` gives every case a new user, talks to Genie over HTTP and plays a scripted customer. Grades come from tool results and the final order in the database, never from what Genie says it did. All 40 supplied intents run, plus 19 of our own (edits, Hinglish, injections, the ₹2,000 rule).

| Engine | Supplied intents | Our own cases | Safety violations | Tool calls per task |
|---|---|---|---|---|
| Rules only, no model (baseline) | 40 of 40 | 19 of 19 | 0 | 2.2 supplied, 4.4 our own ([results](../evals/results)) |
| **Muse Spark 1.3, on the live site** (24 Dec) | **40 of 40** | **19 of 19** | **0** | 2.3 supplied, 4.5 our own ([results](../evals/results/2026-12-24-06-42-muse-spark-1.3.md)) |

The run in this table is from 24 December, 06:42 UTC. One fix came after it (Genie no longer carries the wishes of a placed order into the next one). It has its own test, but the 59 cases were not run again.

**Speed and cost with Muse.** Of the replies in which the model works, half take under 3.9 seconds and nine in ten under 7.6. The slowest took 9.9. Answers that code gives alone, such as placing an order, take about 0.3 seconds. A task costs $0.008 to $0.009 at list price. These numbers are with minimal reasoning. The same cases with low reasoning also scored 59 of 59, but half the replies took more than 5.6 seconds ([results](../evals/results/2026-12-24-06-34-muse-spark-1.3.md)). The first run, before the fixes below, had a slowest reply of 23.8. After 1,000 messages in a day Genie runs on rules, so that the site stays up and the bill stays small.

**What the first live run found.** It scored 58 of 59. Reading its transcripts, and typing the examples from the README into the live site, showed more than the score did:

- Muse greeted a request with "Hungry for biryani?". The code took that for an open question, so one yes was not enough.
- "No, keep it", after "will my order change if I remove the dosa", was read as "do not order". This was the one failure.
- Muse called `preview_order` although the app does that anyway: one model call too many in every order.
- "Filter coffee", which nobody sells, took nine tool calls and 22 seconds. Muse now knows that one search covers the whole city.
- An order in the same message as an allergy was forgotten once the allergy question was answered.
- After an order for "something spicy under 300", a plain "masala dosa" in the same chat got the spicy one. The cart had forgotten the old wishes, but Muse still read them in the chat. It now reads only what was said since the last order. (Found later, by ordering twice by hand.)

Greeting, "keep it", the forgotten order and the old wishes are fixed in code and have tests. The other two are fixed by telling Muse, which is weaker: the coffee request now takes three tool calls instead of nine, but no test can promise that. Every full run since then scored 59 of 59.

How to read this honestly:

- The 40 supplied intents contain only 13 different sentences, and the rules were written with them in view. 40 of 40 says the plumbing works, not that the agent is clever.
- The rules now pass our own cases too, because reviews kept adding to both. So these cases can still catch a regression, but they no longer show what a model adds. That is free wording, such as "whatever they recommend" and Hinglish replies. The transcripts in the results folder show it.
- The first version of the grader passed five "not sold here" cases on an empty reply. It now needs a search that shows it and a reply that says it, and `tests/grade.test.ts` feeds it silence and wrong answers. Result files from before 07:00 UTC on 23 December used the old grader (40 of 40 and 10 of 12).
- Seven supplied intents ask for something their city does not sell (for example chicken biryani in Delhi). Saying so without swapping in another dish counts as correct.
- Intent 5 expects a second confirmation above ₹2,000, but no restaurant in Pune sells paneer biryani. Our case `big-order` tests that rule in Hyderabad, at ₹2,860.

## How often does the code mishear?

Evals use sentences we chose. So three more lists, 1,480 messages in all, were written by separate Claude sessions that saw neither the code nor our phrases. Each list was run once before anything was changed for it. This is the code alone, without a model.

| Unseen messages | Version before (`dce4777`), lists 1, 2, 3 | New version, list 2 | New version, list 3 |
|---|---|---|---|
| Allergy to a food that menus tag, not or only partly noticed | 3 of 120, 6 of 100, 8 of 100 | 4 of 100 | **7 of 100** |
| Allergy to a food that no menu tags, not noticed | 17 of 60, 38 of 80, 27 of 60 | 9 of 80 | 8 of 60 |
| Price or time limit missed or misread | 38 of 80, 44 of 80, 27 of 50 | 4 of 80 | 2 of 50 |
| Harmless message read as a restriction | 32 of 80, 42 of 120, 29 of 100 | 19 of 120 | 18 of 100 |
| Placed an order on something that was not a yes | 0 of 60, 0 of 60, 0 of 50 | 0 of 60 | 0 of 50 |
| Numbers that are no limit, taken as one | 8 of 40, 6 of 50, not in list 3 | 1 of 50 | |
| A clear yes that was asked about again | 7 of 30, 12 of 40, not in list 3 | 9 of 40 | |
| Cart would change although nobody asked | 1 of 60, 2 of 60, not in list 3 | 2 of 60 | |

List 1 has 530 messages, list 2 has 590 and list 3 has 360.

- The new version was written from list 1, so list 1 says nothing about it. It changed again between lists 2 and 3, and once more after list 3.
- List 3 asked for allergies told as stories and jokes ("gave nani jheenga once, she was on oxygen all night"). On those the new version was hardly better than the old one. The causes are fixed, but **the final version has not been measured on unseen sentences**.
- All 1,480 messages are now tests in `tests/phrases/`, except three: two limits that are still missed, and "make it 5. no no sorry, 2 only", which sets two dosas to two. The 31 of 300 harmless messages that are still read as a restriction are in `asked-needlessly.txt`.
- 40 blind conversations placed no order without a yes. They did find a wrong dish, dropped dishes and a doubled quantity in the version without a model. Those are tests in `tests/tabs.test.ts`.

## What broke, and what changed

- **Two chats could undo each other's limits.** Each turn wrote back the limit it had read at the start. "Under 300" in one tab was replaced by the older 500 of a message that was still running in another, a yes to "raise it to ₹544?" overrode a lower limit set since, and a limit from a finished order came back in the other chat. ChatGPT pointed at this in its fourth review, by reading alone. Six new tests failed. Now the cart is the only place that knows a limit, a message writes only what it says itself, and anything based on an outdated value can only make a limit tighter.
- **The safer-looking rule was the dangerous one.** To stop needless questions, a food counted as wanted when the sentence also asked for something. Every stored phrase still passed. Then we wrote thirty jokes to attack it, and nine went through in silence, eight of which the version before would have asked about, such as "peanut is my kryptonite please be kind". Now a food is wanted only if it is what the request points at.
- **Hindi has a word for every number up to 99, and we knew twenty.** "Dedh sau ke andar" (within 150) was read as 99, and "paune do sau" (175) as 200. `numbers.ts` has the whole list in both scripts, with sava, dedh, dhai, paune and saadhe.

- **We fixed phrases, and the next phrase broke.** Three reviews in a row found new sentences that ordered, removed or loosened something: "is it confirmed" placed an order, "is my budget 600?" raised the budget, "will my order change if I remove the dosa" removed it. Each fix was right and the approach was wrong. Now anything the code does not fully understand can add a rule or get a question, and cannot spend, remove or loosen (`consent.ts`, `commands.ts`). The check sits where the cart tool runs, so it binds the model too.
- **One yes answered in two tabs.** Tab A showed an order card, tab B asked "should I cancel?", and A's "yes" went to B's question. Every question now has an id that the client sends back, and it is taken out of the database once.
- **The same fix returned an error on every second message.** The query used a `jsonb` operator on a `json` column. Every unit test passed, because they started one layer below the route. Only the HTTP checks saw it. They now run in CI against a production build.
- **"My throat closes up when I eat peanuts" got the answer "Would you like Peanut Chikki instead?"** The code looked for words like "allergic". It now looks at every food, and one that is neither ordered nor ruled out is a question.
- **All tests passed, and up to one blind phrase in ten still got through.** An independent Claude checker, which had not seen how the code was written, wrote its own sentences. In its second round, 19 of 246 ways to mention an allergy passed unnoticed ("dudh mat dena", "peanuts? no way"). After fixing the causes we measured again with a new list by a third, separate Claude session: 156 phrases: 99 about foods that menus tag, 45 about foods that they do not, and 12 that name no food. One crashed the code, one about shellfish passed unnoticed, and so did 13 of the 45, such as coriander. All are fixed and kept in `tests/phrases/`. The next list will find some too. That is why the profile asks for allergies.
- **"Order it" bought the old card.** Typed after "no paneer biryani, would you like Paneer Butter Masala instead?", it paid for the dosas from before, and at ₹2,720 it also skipped the second check. Now only the button on the card, or an answer to the order question itself, can do that.
- **"Remove the dosa, jk" removed it.** The code had a list of words that cast doubt. Now it is the other way round: a command counts only if everything around it is understood. The same rule applies to raising a budget.
- **One chat emptied the cart, and the other chat forgot the allergy.** Rules stated in a chat now stay on the account's cart until the order is placed, or for three hours.
- **"Masala dosa under two fifty" put two plates in the cart and set no limit.** Numbers in words are now read as prices and times first, and a price that no pattern explains counts as a limit.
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

Five of our own older assertions had to change with this, on purpose: a preview without a limit now keeps the limit instead of dropping it (two), rules stay when the cart is emptied (two), and typing "yes, place the order" when that question is not open shows the card again instead of ordering (one). Later, ten stored readings changed too: seven allergy phrases are now kept out where they were asked about, or asked about where they were kept out, and three limits became one rupee stricter ("below 300" is 299). One test uses rambutan instead of jackfruit, because jackfruit is a known food now.

## Who checked what

| Where | How AI was used | How it was checked |
|---|---|---|
| Research and plan | Claude compared libraries, hosts and models from their official docs. ChatGPT then reviewed the plan | Claims were re-tested by script. The review caught the `now()` expiry bug above |
| Code, tests, UI | Written by Claude, directed by the author | 880 automated tests, 40-way order races on real Postgres, thousands of random conversations with three screens open at once, and about 75 deliberate bugs put in to check that a test catches each one |
| Code review 1 | ChatGPT reviewed the finished code and wrote 11 tests; 9 failed | All 9 were reproduced, then fixed. They are kept in `tests/review.test.ts` |
| Code review 2 | ChatGPT reviewed the fixes and wrote 21 more tests; 18 failed | All 18 were reproduced, then fixed. They are kept unchanged in `tests/followup.test.ts` and `tests/followup.pg.test.ts` |
| Code review 3 | ChatGPT reviewed those fixes and wrote 32 more tests; 24 failed | All 24 were reproduced, then fixed by reversing the default from "act" to "ask". They are kept unchanged in `tests/third-review.test.ts` and `tests/http/tabs.test.mjs` |
| Code review 4 | ChatGPT read the code without running it. It checked the claims in the documentation and named three risks: cancelling the wrong order, overlapping budget changes, and approvals that are out of date | The first was already handled and has a test now. The other two were real: 6 new tests failed, then were fixed (`tests/tabs.test.ts`, "two chats, one cart") |
| Independent checks | Six separate Claude sessions tried to break the result with their own sentences, without having written any of it | Every finding was replayed on the code before it was believed. The sentences are kept in `tests/phrases/` |
| Evals | Script written by Claude | Graded from the database, with rules-only results kept as a baseline |
