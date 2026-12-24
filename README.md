# Twiggy Genie

Order food by saying what you want, from Twiggy's own chat or from any assistant that speaks MCP. Diet, allergy, spending and confirmation rules are enforced by the server, so no assistant can talk its way past them.

- **Web app:** https://twiggy-genie.iidaworkzz.workers.dev (choose "Try it without an account")
- **MCP server:** `https://twiggy-genie.iidaworkzz.workers.dev/mcp`
- **Design and trade-offs:** [ARCHITECTURE.md](ARCHITECTURE.md)

## Connect an MCP client

1. Get a test token. This creates a new user with the profile you send:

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
| Model | `@cf/google/gemma-4-26b-a4b-it` |
| Sample intents passed | 35/40 |
| Our multi-turn and trap cases passed | 7/7 |
| Constraint violations (allergen, diet, unconfirmed order) | 0 |
| Average tool calls per conversation | 2.7 |
| Latency per reply, median / p95 | 4.6 s / 8.1 s |
| Cost per conversation / whole run | $0.0010 / $0.048 |
<!-- eval:end -->

Every case is in [evals/results.md](evals/results.md). The script plays the user against a running server, then checks the cart, the orders and the dataset's own labels. It doesn't rely on what Genie says it did, except when the right outcome is a question or a refusal. Those are checked with simple text patterns.

- The 40 sample intents contain only 13 different requests, so we added 7 multi-turn and trap cases.
- Some requests can't be met. For example, no restaurant in Pune sells chicken biryani. There, the correct result is an honest "not available".
- Cost is tokens × the model's list price.

**What the evals changed**

| What failed | Why | Fix |
|---|---|---|
| "vegetarian dinner without dairy" found nothing | The model searched for "vegan", which is in no dish name | The server treats "vegan" and "veg" as requirements |
| "yes" didn't order after a cart edit | The model forgot to preview again, so the safety check refused | Genie's code creates the preview if the model forgets |
| Invented a ₹150 limit | It copied a number from an example in the prompt | No numbers, and no eval requests, in the prompt's examples |
| Some models' searches were rejected | They send `null` for unused fields | `null` counts as "not given" |

## Run it locally

You need Node 22 or newer and a free Cloudflare account, because Genie's model runs on Workers AI.

```bash
npm install
npx wrangler login
npm run db:local     # create and seed the local database
npm run dev          # http://127.0.0.1:8787
npm test             # in a second terminal, while dev is running
npm run eval         # all 47 cases. Add "-- --unique" for a shorter run
```

To test the live site, set `BASE_URL=https://twiggy-genie.iidaworkzz.workers.dev`.

**Deploy:** run `npx wrangler d1 create twiggy`, put the id in `wrangler.toml`, then `npm run db:remote` and `npm run deploy`. `db:remote` recreates every table, so it deletes existing users and orders.

**Use another model:** any OpenAI-compatible API works. Set `LLM_BASE_URL`, `LLM_MODEL` and the two prices in `wrangler.toml`, then run `npx wrangler secret put LLM_API_KEY`.

| Provider | `LLM_BASE_URL` |
|---|---|
| Gemini | `https://generativelanguage.googleapis.com/v1beta/openai` |
| Groq | `https://api.groq.com/openai/v1` |
| OpenRouter | `https://openrouter.ai/api/v1` |

## Also included

- Streaming replies with a tool trace you can open
- "My usual", from past orders
- Live order tracking in the chat
- Voice input and spoken replies, in browsers that support them (Chrome does)
- Hinglish
- Suggestions that know the time of day
