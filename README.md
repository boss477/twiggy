# Twiggy Genie

Order food by saying what you want, from Twiggy's own chat or from any assistant that speaks MCP. Diet, allergy, spending and confirmation rules are enforced by the server, so no assistant can talk its way past them.

- **Web app:** https://twiggy-genie.iidaworkzz.workers.dev (choose "Try it without an account")
- **MCP server:** `https://twiggy-genie.iidaworkzz.workers.dev/mcp`
- **Design and trade-offs:** [ARCHITECTURE.md](ARCHITECTURE.md), including the [two harnesses](ARCHITECTURE.md#harness-engineering) that run Genie and test it

## Test logins

No shared password is needed. Each of these gives you your own user:

- **One click:** "Try it without an account" on the web app. The user is vegetarian, allergic to peanuts and in Bengaluru.
- **Your own account:** sign up with any email. No verification email is sent.
- **A token for MCP or tests:** `POST /api/eval/token`, shown below.

## Feature status

| | Feature | Status | Where |
|---|---|---|---|
| M1 | Sign up, log in, profile, separate carts and orders per user | Done | `src/auth.ts`, `test/accounts.test.ts` |
| M2 | Search filters, delivery time, carts, order lifecycle, closed restaurants | Done. The lifecycle is simulated | `src/commerce.ts`, `src/rules.ts` |
| M3 | MCP server with 8 typed tools and a token per user | Done | `src/mcp.ts`, `test/mcp.test.ts` |
| M4 | Genie: several turns, one clarifying question, preview and a "yes" | Done. Phrasing varies a little, because a model writes it | `src/agent.ts`, `test/agent.test.ts` |
| M5 | Guardrails in code | Done | `src/rules.ts`, `test/rules.test.ts` |
| M6 | Evals | Done: all 40 sample intents and 12 of our own cases | `scripts/eval.ts`, [results](evals/results.md) |
| G1 | Streaming replies with a tool trace | Done | `public/app.js` |
| G2 | Preference memory from past orders | Done. It counts, and needs three orders for a taste | `tasteOf` in `src/rules.ts` |
| G3 | Live tracking in the chat | Done, over SSE. The rider is simulated | `src/index.ts`, `public/map.js` |
| Bonus | Voice in and out | Done. Tested in Chrome and Edge | `src/speech.ts`, `public/voice.js` |
| Bonus | Hinglish and Hindi | Done | `src/hindi.ts`, `test/hindi.test.ts` |
| Bonus | Group orders from a shared link | Done. A friend's change shows up to 4 seconds late | `src/group.ts`, `test/group.test.ts` |
| Bonus | Suggestions by time of day and weather | Done | `src/weather.ts` |

**Not built:** OAuth for MCP, address lookup (every user is placed at their city's centre), and payments.

## Connect an MCP client

1. Get a test token. No key or account is needed. Each call creates a new test user with the profile you send, and returns `{"token": "..."}`. A token only reaches that user's own data and lasts 60 days, so never commit or share one:

   ```bash
   curl -X POST https://twiggy-genie.iidaworkzz.workers.dev/api/eval/token \
     -H "Content-Type: application/json" \
     -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
   ```

   `diet` is `veg`, `jain`, `eggetarian` or `nonveg`. `city` is Bengaluru, Mumbai, Delhi, Hyderabad, Chennai or Pune. `budget` is optional.
   If you signed up in the web app, your token is under **Connect assistant**.

2. Send it as `Authorization: Bearer <token>`. With MCP Inspector:

   ```bash
   npx @modelcontextprotocol/inspector --cli https://twiggy-genie.iidaworkzz.workers.dev/mcp \
     --transport http --header "Authorization: Bearer <token>" --method tools/list
   ```

   In Cursor (`mcp.json`):

   ```json
   { "mcpServers": { "twiggy": { "url": "https://twiggy-genie.iidaworkzz.workers.dev/mcp", "headers": { "Authorization": "Bearer <token>" } } } }
   ```

   In Claude Desktop (`claude_desktop_config.json`), through `mcp-remote`:

   ```json
   { "mcpServers": { "twiggy": { "command": "npx", "args": ["mcp-remote", "https://twiggy-genie.iidaworkzz.workers.dev/mcp", "--header", "Authorization:${AUTH}"], "env": { "AUTH": "Bearer <token>" } } } }
   ```

| Tool | What it does |
|---|---|
| `search_restaurants` | Open restaurants in the user's city, with dishes that are safe for them |
| `get_menu` | One full menu, with unsafe dishes marked |
| `add_to_cart` | Add a dish, set its quantity, or remove it (`mode: "set"`, `quantity: 0`) |
| `view_cart` | The current cart |
| `preview_order` | Checks the cart and returns a `confirmation_id`, valid for 10 minutes |
| `place_order` | Needs that `confirmation_id`. Above ₹2,000 or over budget it refuses once, then needs `confirm_again: true` |
| `track_order` | PLACED, ACCEPTED, PREPARING, OUT_FOR_DELIVERY, DELIVERED (about 5 minutes in the simulator) |
| `cancel_order` | Works until the restaurant starts preparing (the first 60 seconds) |

## Eval results

<!-- eval:start -->
| Measure | Result |
|---|---|
| Model | `nvidia/nemotron-3.5-super-vl-120b-a12b` (79 replies) |
| Sample intents passed | 39/40 |
| Our multi-turn and trap cases passed | 12/12 |
| Constraint violations (allergen, diet, unconfirmed order) | 0 |
| Average tool calls per conversation | 2.6 |
| Latency per reply, median / p95 | 4.3 s / 9.9 s |
| Tokens per conversation, in / out | 19332 / 182 |
| Cost per conversation / whole run | $0.0000 / $0.000 |
<!-- eval:end -->

Every case is in [evals/results.md](evals/results.md). The script plays the user against a running server, then checks the cart, the orders and the dataset's own labels. It doesn't rely on what Genie says it did, except when the right outcome is a question or a refusal. Those are checked with simple text patterns.

- The 40 sample intents contain only 13 different requests, so we added 12 multi-turn and trap cases.
- Some requests can't be met. For example, no restaurant in Pune sells chicken biryani. There, the correct result is an honest "not available".
- Cost shows as $0 because NVIDIA's hosted trial API has no per-token price. The token counts let you work out the cost on any other model.
- **Two bad runs:** on 25 December two runs scored 37/48 and 29/48, with no violations, because the live site cut chat replies short after about four minutes of steady use. A chat used 36 to 105 ms of CPU and Cloudflare's free plan allows 10. Chat and MCP now run in a Durable Object, which may use far more. Since then a full run and nine more minutes of steady traffic had no cut-offs. We never saw Cloudflare name the reason, so the cause is our best explanation, not a proven one.
- The model isn't fully consistent, so scores move by a few cases between runs. On 25 and 26 December the 48 cases scored 46 and then 48 five times in a row. After a change to how Genie recommends dishes, and two new cases, runs scored 43, 49, 49 and 50 out of 50, with a fix after each one that missed. Then two more cases were added, and runs scored 52, 51, 52, 51, 52 and 52 out of 52, and 51 twice on 27 December, with a different miss each time and a fix after each. The run shown here is the last. A real chat still found a serious bug these cases missed: see the first row below. The page shows the total from the server, not from the model. The safety rules don't depend on it.

**What the evals and our own testing changed**

| What failed | Why | Fix |
|---|---|---|
| An order could go to an address the user never confirmed: preview for address A, change the profile to B, order with the same id | The confirmation held a copy of the cart, but not of the address. Found by testing it by hand, not by our evals | The address is part of the copy, so the old id is refused |
| A "yes" got the bill again instead of an order, once in 52 chats | The model dropped part of the id while copying a 36-character confirmation id, so the server refused it | The id is now 13 characters after `conf_` |
| "egg fried rice please" from a user allergic to egg put another fried rice in the cart, without saying why, in 2 of 9 tries | The model left "egg" out of its search | The code keeps that word in the first search. After that, 0 of 12 |
| If the database failed for a moment, Genie's second try was refused as a repeat | Failed calls counted as already done | The same call may be tried once more, except `add_to_cart`, which could add a dish twice |
| Genie offered a ₹272 dosa while the cart held a ₹409 idli, and "yes" ordered the idli | The confirmation id was valid for the cart, but the yes was about another dish. Found in a real chat, not by our evals | A yes is refused if Genie's last message gave prices and none of them belongs to the cart |
| Asked for "lunch" or "dinner", Genie offered idli, vada or dosa in 12 of 12 tries | The search ignored the word, and the prompt's advice about rice and curry wasn't followed | The server knows which dishes suit breakfast, lunch and dinner. After that, 0 of 12 |
| A reply began "The user said lunch, so I should recommend dishes. Let me select…" | The model sometimes writes its private notes as its answer. Seen once in a real chat, not by our evals | Such text is hidden as it arrives, and the model is asked for a clean reply |
| Voice orders did nothing at all | We used the browser's own speech recognition. Tested with recorded speech, Chrome returned no text and Edge gave a network error, and the page showed neither | The page records the voice and Whisper writes it down. Every problem, such as a blocked microphone, now shows a message |
| "No other shops?" got "no", though a slower one existed | The model kept the old time limit | If only one restaurant fits, the server also names those that miss the time limit or cuisine |
| Asked "what should I eat tonight?", Genie made up restaurants and prices | Nothing checked where a price came from. Found with 30 new messages, not our own cases | A reply with a price that no tool or message gave is sent back to search |
| "jain food, gluten free" from a non-veg user: "none are gluten free", which was false | The search ignored "jain", and the model left out "gluten free" | The search treats "jain" as a requirement, and the code adds the user's diet words to every search |
| "सब्जी चाहिए" (I want vegetables) counted as a yes | The check looked for जी (yes) anywhere in the text, and सब्जी contains it | Hindi yes and no must be whole words. Found by reading the code, not by an eval |
| Genie could say "Your order is placed" when nothing was ordered, and add a dish three times if the model repeated itself | Nothing compared its words with the tools' results. Found with a fake model that misbehaves on purpose, not in a real chat | The claim is removed unless a tool confirmed it, and identical calls are refused |
| "breakfast, I'm in IIT Bombay" put a dish from Bengaluru in the cart | Every searchable message was treated as an order, and the city was ignored | Loose messages get recommendations to pick from, and Genie says which city is set. Both are now eval cases |
| Genie said "I found idli, dosa and poha" without searching. We don't sell poha | It answered from general knowledge | A reply that claims results without a search is sent back once |
| After we added recommendations, the score fell from 48/48 to 43/50: "jain food, gluten free" got a list, or no search at all | The model overused the new behaviour. Also, "gluten-free" was matched against dish names, so the search found nothing | The code checks whether a clear request led to a search and a bill. The server treats "gluten-free" as a requirement |
| The buttons under a recommendation showed another restaurant and price than the text | Name, restaurant and price were each looked for anywhere in the reply | They are now read together, one price at a time, and tested with the reply that went wrong |
| "vegetarian dinner without dairy" found nothing | The model searched for "vegan", which is in no dish name | The server treats "vegan" and "veg" as requirements |
| "yes" didn't order after a cart edit | The model forgot to preview again, so the safety check refused | Genie's code creates the preview if the model forgets |
| Invented a ₹150 limit | It copied a number from an example in the prompt | No numbers, and no eval requests, in the prompt's examples |
| Genie said "I've added it" when it hadn't, or asked "shall I add it?" | Nothing compared its words with the cart | If the cart didn't change, the code sends the model back once |
| Orders above ₹2,000 took three yeses | The model counted the yeses itself | It always calls `place_order`, and the server decides |
| Genie quoted ₹286 when the cart, edited on the page, was ₹858 | It answered from earlier messages | The current cart goes into the prompt with every message, and this is now an eval case |
| Told a user with a gluten allergy that idli has none, without looking | It answered from general knowledge | A reply about what is in a dish is sent back once if no tool was used |
| Called a ₹286 dish the cheapest when there was one for ₹184 | Search sorted by rating only, so the model compared the few prices it saw | The server sorts by price or delivery time |
| Some models' searches were rejected | They send `null` for unused fields | `null` counts as "not given" |

## Run it locally

You need Node 22 or newer and a free Cloudflare account, because Genie's backup model runs on Workers AI. For the main model, copy the example file and put your NVIDIA key in it. Without a key, Genie uses only the backup.

```bash
cp .env.example .dev.vars   # then fill in LLM_API_KEY. Git ignores .dev.vars
npm install
npx wrangler login
npm run db:local     # create and seed the local database
npm run dev          # http://127.0.0.1:8787
npm test             # in a second terminal, while dev is running
npm run eval         # all 52 cases. Add "-- --unique" for a shorter run
```

To test the live site, set `BASE_URL=https://twiggy-genie.iidaworkzz.workers.dev`.

**Deploy:** run `npx wrangler d1 create twiggy`, put the id in `wrangler.toml`, then `npm run db:remote` and `npm run deploy`. `db:remote` recreates every table, so it deletes existing users and orders.

**Models:** the main one is Nemotron 3.5 Super on NVIDIA's API. If it fails, hits a limit or doesn't start answering in 15 seconds, the smaller Nemotron 3.5 Lightning takes over, then Gemma 4 on Workers AI. To use another OpenAI-compatible API, set `LLM_BASE_URL`, `LLM_MODEL` and the two prices in `wrangler.toml`, then run `npx wrangler secret put LLM_API_KEY`.

| Provider | `LLM_BASE_URL` |
|---|---|
| Gemini | `https://generativelanguage.googleapis.com/v1beta/openai` |
| Groq | `https://api.groq.com/openai/v1` |
| OpenRouter | `https://openrouter.ai/api/v1` |

## Also included

- A normal food app next to the chat: offers, cuisines, top rated places, filters, menus and a checkout that doesn't need AI
- Streaming replies with a tool trace you can open
- Preference memory: "my usual", and a taste (favourite cuisine, usual spend and spice) counted from past orders. Say "I'm hungry" as a regular and Genie asks "South Indian, as usual?"
- Live order tracking in the chat with an arrival time and a street map. The rider is simulated, and the page says so, and the chat stays after a page refresh
- Group orders: share a link, everyone adds their own dishes on their own phone, and the host orders. Each dish is checked against the person who will eat it
- Voice orders and spoken replies. The page records up to 15 seconds and Whisper, a small speech model on Workers AI, writes it down. Recordings aren't stored. Tested in Chrome and Edge
- Hinglish, and Hindi in its own script: "मसाला डोसा" finds the same dishes as "masala dosa"
- Photos of all 46 dishes from Wikimedia Commons, credited on [/credits](https://twiggy-genie.iidaworkzz.workers.dev/credits)
- Works by keyboard and on phones down to 320 px wide. An axe scan of every main screen found no problems
- Suggestions that know the time of day and the weather. On a rainy, very hot or cold day the chat offers one extra starter, such as "Something hot and spicy for this rain". Weather comes from [Open-Meteo](https://open-meteo.com), which only gets the city centre's coordinates. If it is slow or down, there is no suggestion and nothing else changes

## AI usage log

This is a solo project built with heavy use of AI. Claude (Opus 5.6, in Claude Code) wrote most of the code, tests and documentation from the brief and my instructions. Every commit it helped with carries a `Co-Authored-By` line.

| Part | What AI did | What I decided or found | How it was checked |
|---|---|---|---|
| API, MCP server, guardrails | Wrote them from the brief | Reported that an order could go to an address changed after the preview | Server tests on every push |
| Genie | Wrote the loop, prompt and checks | Loose requests should get recommendations, not a filled cart. Saw its private notes leak into a "lunch" reply | Evals, and a fake model that misbehaves on purpose |
| Web page | Wrote it | A home screen in the style of food apps, order icons, the Genie logo, meals by time of day | Browser checks and an accessibility scan |
| Voice | Wrote it twice | Found that the first version did nothing at all | Recorded speech in Chrome and Edge |
| Photos | Searched and cropped them | Chose Wikimedia Commons, so every photo can be credited | Listed on `/credits` |
| Models | Set up the fallback order | Chose NVIDIA as the main provider. Asked to try a small decision model | It got 22 of 30 new messages right and Genie got 25, so it wasn't added |

**Where AI was wrong:** the table under [Eval results](#eval-results) lists each failure and its fix.

**AI inside the product:** Nemotron 3.5 (Super, then Lightning) and Gemma 4 write Genie's replies, and Whisper turns speech into text.

**Where AI is not used:** allergies, diet, spending limits, the confirmation id, prices and delivery time are plain code. A model can't change them.
