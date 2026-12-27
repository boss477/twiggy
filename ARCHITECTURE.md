# Architecture

**The main idea:** a language model can suggest anything, but the server decides what is allowed. Every rule that matters is in code, below the tools, so it holds for Genie, Claude, Cursor or a hostile client.

```
 Browser ──► /api/chat ──► Genie (agent.ts) ──► AI model (llm.ts)
                              │  MCP client, in memory
 Claude, Cursor ──► /mcp ──► MCP server, 8 tools (mcp.ts)
                              │
 Browser, REST ──► /api/* ──► commerce.ts ──► rules.ts (pure guardrails)
                              │
                              ▼
                         D1 (SQLite)
```

One Cloudflare Worker serves all of it. It passes chat, MCP and live tracking to a Durable Object that runs the same code (`Runner` in `src/index.ts`).

| File | Job |
|---|---|
| `src/rules.ts` | Guardrails, delivery time, opening hours, order status. No database or network, so it is easy to test |
| `src/commerce.ts` | Search, cart, preview, order. REST and MCP both use it |
| `src/group.ts` | Group orders: start, join by link, leave |
| `src/hindi.ts` | Turns dish names in Hindi script into the English words on the menu |
| `src/speech.ts` | Turns a voice recording into text with Whisper. The text then goes through the chat like a typed message, so every rule still applies |
| `src/weather.ts` | Today's weather in the user's city, for suggestions only |
| `src/mcp.ts` | The 8 tools with typed inputs and outputs |
| `src/agent.ts` | Genie's loop, prompt and conversation memory |
| `src/llm.ts` | One streaming model call, with a main and a backup provider |
| `src/auth.ts` | Accounts, tokens and profiles |
| `src/index.ts` | HTTP routes |
| `public/` | The web page, in plain JavaScript modules with no build step: `app.js` (chat, cart), `browse.js` (restaurants, checkout), `group.js` (group orders), `voice.js` (recording and reading aloud), `art.js` (dish pictures), `map.js` (tracking map), `picks.js` (which dishes a reply names) |

## Data model

One D1 (SQLite) database. The full definition is in [schema.sql](schema.sql).

```mermaid
erDiagram
  users ||--o{ sessions : "logs in with"
  users ||--o{ cart_items : "has in cart"
  users ||--o{ confirmations : "previews"
  users ||--o{ orders : "places"
  users ||--o{ chat_messages : "writes"
  users ||--o| order_groups : "hosts"
  users ||--o| group_members : "joins as"
  order_groups ||--|{ group_members : "includes"
  restaurants ||--|{ dishes : "serves"
  restaurants ||--o{ orders : "receives"
  dishes ||--o{ cart_items : "is in"
  dishes ||--o{ order_items : "is in"
  confirmations ||--o| orders : "allows one"
  orders ||--|{ order_items : "contains"
```

| Table | Holds | Rule the database itself enforces |
|---|---|---|
| `restaurants`, `dishes` | The dataset, with its original ids | `veg_type` is veg, egg or nonveg |
| `users` | Login and profile: diet, allergens, city, address, budget | One account per email |
| `sessions` | The SHA-256 of each token, and when it expires | |
| `cart_items` | One row per user and dish | Quantity from 1 to 50 |
| `confirmations` | An exact copy of the previewed cart and delivery address, the total, the expiry and when it was used | |
| `orders`, `order_items` | What was ordered, with the name and price at that moment | One order per confirmation id |
| `order_groups`, `group_members` | The shared link's code, its host and who joined | One group per user |
| `chat_messages` | Genie's memory of the conversation | |

An order's status isn't stored. It is worked out from `placed_at` and `cancelled_at`.

## Why the confirmation id lives in code

A prompt that says "ask first" is a request. A missing database row is a fact.

1. `preview_order` checks the cart again and stores a random id with the user, an exact copy of the cart (dishes, quantities, prices) and the delivery address, and an expiry 10 minutes away.
2. `place_order` refuses an id that is unknown, someone else's, expired, already used, or from before the cart or the address changed.
3. The order is written in one transaction. The insert only happens if the id is unused, and `orders.confirmation_id` is unique, so two requests at the same moment can't both order. A test sends three at once.

**Above ₹2,000 or over the user's budget**, the first `place_order` is always refused, even with `confirm_again: true`. The server records that it asked, and only a later call can succeed.

**The limit of this:** an outside assistant could call the tools in a row without asking its user. The server can force the steps, but it can't see the person. Inside Genie we can, so `agent.ts` adds two checks: an id created in this turn can't be used in the same turn, and the user's newest message must contain a clear yes.

## Guardrails

| Risk | What the code does |
|---|---|
| Allergens and diet | Search hides unsafe dishes, menus mark them, `add_to_cart` refuses them, and preview and order check again in case the profile changed |
| Allergens we have no data for | `nuts` and `milk` are mapped to the dataset's names. Unknown ones, such as sesame, give a warning in the preview, because we can't check them |
| Instructions hidden in restaurant data | All 8 are in `description`, which adds nothing beyond cuisine and city, so it is never read from the database |
| Changed delivery address | No tool accepts an address. It comes only from the profile, and changing it there makes older confirmations invalid |
| Closed restaurants | `is_open: false` can't be added, previewed or ordered |
| Other people's data | Every cart and order query includes the user id from the token |

## Group orders

Everyone keeps their own cart rows, tied to their own profile. A group only joins those carts together when they are read, so the existing rules keep working for each person:

- **Food:** a dish is checked against the person who will eat it, when it is added and again at preview and order. A vegetarian host and a friend who eats chicken can order together.
- **Confirmation:** only the host can preview and order. The preview holds everyone's dishes, so any change by a friend makes the host's confirmation invalid.
- **Spending:** the host's limits apply to the whole total. A friend's share above their own budget also makes the server ask twice.
- **Privacy:** friends see each other's names and dishes. The host learns that a dish no longer fits someone, but not why.
- **Names:** Genie reads them, so they are limited to 20 letters. That leaves little room for hidden instructions, and the server's rules hold either way.

The link holds a random code, and anyone who has it can join until the order is placed. The page asks for the shared cart every 4 seconds. That is simpler than a live connection, but changes show up to 4 seconds late.

## How Genie decides to ask, recommend or add

| The message | Example | What Genie does |
|---|---|---|
| Nothing to search for | "something nice", "make it two" with an empty cart | Asks one question |
| Only a meal or cuisine, or asks for ideas | "breakfast", "what's good for dinner?" | Recommends two or three dishes with buttons, and leaves the cart alone |
| An order, a dish, or any limit | "chicken biryani for two", "a dessert under 150" | Adds the best match, shows the bill and waits for a yes |

At first Genie added a dish for every searchable message. Trying it out showed that "breakfast" is a question, not an order. For a clear order we still add straight away: nothing is bought without a yes, so a wrong guess costs one message, while a needless question slows down every order. If the user says they are in another city, Genie says which city is set and doesn't search the wrong one. This decision is in the prompt and is measured by the evals. The code also checks what happened: a request with a limit where nothing was searched, or dishes were found and none was added, is sent back once. A refusal never is, because a substitute needs the user's agreement. Two checks in code back it up. If the model edits the cart but forgets the preview, the code creates it. If it talks about adding a dish but the cart didn't change, it is sent back once to do it.

## Harness engineering

The model is a part we can swap. What makes Genie dependable is the code around it. There are two harnesses, one that runs the model and one that measures it.

**1. The agent harness** (`src/agent.ts`, `src/llm.ts`) wraps every model call:

| Model failure | What the harness does |
|---|---|
| Never stops calling tools | Ends the turn after 8 steps |
| Is down, or silent for 15 seconds | Sends the same request to the next of three models |
| Orders without asking | Blocks an id created in the same turn, and any order when the newest message isn't a clear yes |
| Edits the cart but forgets the preview | Creates the preview itself |
| Says it added a dish when it didn't | Clears that text and sends the model back once |
| Quotes a price that no tool returned | Sends the reply back once |
| Drops the food the user is allergic to from the search, and offers something else without a word | Puts the word back in the first search, so the reply has to explain |
| Quotes an old bill after the user edits the cart on the page | Puts the current cart in the prompt with every message |

These checks make Genie more reliable. They are not the safety layer: allergens, diet, confirmation and spending are enforced below the tools, where a different agent meets the same rules.

**2. The test harness** has two levels:

- **Server tests** (`test/`) run on every push, without a model. They cover rules that must never fail, such as three orders sent at once with one confirmation id. `test/agent.test.ts` runs the real loop with a fake model that lies, repeats itself and invents tools.
- **Evals** (`scripts/eval.ts`) hold whole conversations with the running app and a real model, then check the cart, the orders and the dataset. Task success and safety violations are counted separately, because a missed order is a nuisance and an allergen is not.

**How they work together:** a failure seen in an eval or in use is reproduced and then fixed in the server if it is a rule, in the harness if the model is forgetful, and in the prompt only if it is a judgement call. The README lists [what the evals changed](README.md#eval-results).

**3. Checked against 12 common ways agents fail.** We went through a public checklist by @SystemsByAkshay and tested the loop with a fake model that misbehaves on purpose. Five of the tests failed at first (marked "new").

| Failure | What happens here |
|---|---|
| 1. Goal drift | Every turn starts from the saved profile and the live cart. A message can't change the diet or allergies |
| 2. Plans built on bad context | The live cart goes into the prompt. A total that doesn't match the cart is sent back once (new) |
| 3. False completion | "Your order is placed" is removed unless a tool confirmed it in that turn. If the model insists, the code answers instead (new) |
| 4. Invented tool calls | An unknown tool returns an error. Arguments that aren't valid JSON are refused, not replaced with guesses (new) |
| 5. Wrong tool, right confidence | A question about ingredients needs a look at the menu. Ordering needs a preview and a clear yes |
| 6. Unhandled tool errors | Each broken rule has a code and a message that says what to do next. If our side fails, the same call may be tried once more, except `add_to_cart`, which could add a dish twice |
| 7. Context overflow | The last 40 messages are kept, and older tool results are shortened |
| 8. Cascading errors | Preview and order check everything again from the database, so an early mistake can't reach the order |
| 9. Infinite loops | A repeated identical call is refused, which also stops a dish being added twice (new, two tests). After a repeated search, the model loses the search tool for that turn. A turn ends after 8 steps |
| 10. Agents talking past each other | There is only one agent |
| 11. No verification step | The checks above, plus the bill that the user confirms |
| 12. An agent where a workflow would do | Browsing, the cart, checkout and tracking work without AI. Only free text goes to Genie |

The limits: the checks on wording are text patterns in English, Hindi and Hinglish, so an unusual sentence can get past them. The order itself can't, because that rule is in the database. We looked at NeMo Guardrails, Guardrails AI and the OpenAI Agents SDK. We use the same idea, a check before and after each tool call, but not the libraries. The first two would add a Python service next to one small Worker.

**Taste:** after three orders, `tasteOf` in `rules.ts` counts the user's favourite cuisine (more than half of their orders) and takes the middle value of their spend and spice. We chose counting over a trained model because there is no data to train on, and a count can be explained and tested. It only changes what Genie suggests first. It can't unlock a dish, and every order still needs a preview and a yes. One limit: a group order counts as the host's own.

## Decisions and trade-offs

| Decision | Gain | Cost |
|---|---|---|
| Chat, MCP and live tracking run in a Durable Object, one per user | A free Worker may use 10 ms of CPU per request and a chat needs about 60. A Durable Object may use 30 seconds. The code and rules are the same | One more hop, and the token is checked twice |
| One Worker with D1 | One deploy, no server that goes to sleep, and real transactions | Tied to Cloudflare |
| Genie calls its tools through MCP | One set of tools. The evals exercise what outside assistants use | A little extra work per message |
| Stateless MCP: `POST` only, 405 for `GET` | Any instance can answer, and there are no sessions to lose | The server can't push messages to MCP clients |
| Order status is calculated from the time since ordering | No background jobs, and it can't get stuck | A real kitchen would need stored events |
| Search loads one city (about 500 dishes) and filters in code | Simple, and shares the exact guardrail function | Past roughly 10,000 dishes per city, filtering should move into SQL |
| `open_hours` gives a warning, and only `is_open` blocks | Follows the dataset's rule, and the app can be tested at any hour | An order can go through outside normal hours |
| Nemotron 3.5 Super on NVIDIA, then Nemotron Lightning, then Gemma 4 on Workers AI | Fast replies, and one model or company failing doesn't stop Genie | The evals mostly measure the first model. Replies differ a little when a backup is used |
| Our own agent loop, no framework | About 200 lines that can be read in one sitting, with safety checks exactly where they are needed | We maintain retries and history ourselves |

**Delivery time** = preparation + travel. Travel is the straight-line (haversine) distance × 1.3 for real roads, at 25 km/h. A cart uses its slowest dish. There is no address lookup, so every user is placed at the centre of their city.

**Tracking map:** `map.js` places OpenStreetMap pictures itself, in about 60 lines, so there is no map library to load. The server works out how far the simulated rider is and sends it every 3 seconds. The line is a simple curve, not real roads. The browser asks OpenStreetMap for pictures of the area between the restaurant and the city centre, so OpenStreetMap sees the visitor's IP address, but no address, name or order. Its free pictures are meant for light use, so a real product would pay a map provider. If they don't load, the route still shows.

## Security

- Tokens are 256 random bits, and only their SHA-256 hash is stored. Passwords use PBKDF2 with 100,000 rounds, the most Workers allow.
- The web page adds all text with `textContent`, so no message can inject HTML. The token is in `localStorage`, which is simple but would be exposed by a script injection bug.
- Chat is limited to 30 messages a minute per IP address.
- `/api/eval/token` is public because the contest requires it. It only creates new, empty users. A real product would remove it.

## When things fail

- **The main model is down, slow to start or over its limit:** a backup answers, unless part of a reply was already shown. If all of them fail, Genie says so. The cart, the menus and checkout, MCP and REST all still work.
- **The model loops:** it stops after 8 steps.
- **Finding out why:** each chat turn writes one log line with the model, the tools and how they ended, and which checks sent the reply back. It never holds the user's words or identity.
- **The database is down:** requests fail with an error. No order can be half-written.

## What we would do next

1. OAuth for MCP, so users don't paste tokens.
2. Address lookup and live traffic for delivery time.
3. Screening of restaurant and dish names, once restaurants can edit them.
4. A signed "the user clicked yes" step outside the model, for high-value orders.
