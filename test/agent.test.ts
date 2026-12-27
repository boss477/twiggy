// Runs Genie's real loop, tools and database rules with a fake model that misbehaves on purpose.
// The evals show how often a real model does these things. These tests show what happens when it does.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, beforeEach, test } from "node:test";
import { getPlatformProxy } from "wrangler";
import { cuisineIsAGuess, isClearRequest, needsSearch, prices, runTurn, saysOrdered, withAskedFood, withNeeds, type GenieEvent } from "../src/agent";
import { addToCart, trackOrder, viewCart } from "../src/commerce";
import type { User } from "../src/rules";

type Reply = { text?: string; calls?: [name: string, args: object | string][] };
const user: User = { id: "u1", email: null, diet: "veg", allergens: [], city: "Bengaluru", address: "Home", lat: 12.968, lng: 77.587, budget: null };
const env = { LLM_API_KEY: "test", LLM_BASE_URL: "https://model.test/v1", LLM_MODEL: "fake", LLM_PRICE_IN: "0", LLM_PRICE_OUT: "0", BACKUP_MODEL: "none", BACKUP_PRICE_IN: "0", BACKUP_PRICE_OUT: "0" } as any;
const dishes = JSON.parse(readFileSync("twiggy_genie_v1/dishes.json", "utf8")) as any[];
const open = new Set((JSON.parse(readFileSync("twiggy_genie_v1/restaurants.json", "utf8")) as any[]).filter((r) => r.city === user.city && r.is_open).map((r) => r.id));
const dish = dishes.find((d) => open.has(d.restaurant_id) && d.veg_type === "veg" && d.price < 400);

const realFetch = globalThis.fetch;
let local: Awaited<ReturnType<typeof getPlatformProxy<{ DB: D1Database }>>>;
let db: D1Database;
let script: Reply[] = [];
let failures = 0; // how many of the next database batches fail
const flaky = { prepare: (sql: string) => db.prepare(sql), batch: (all: D1PreparedStatement[]) => (failures-- > 0 ? Promise.reject(new Error("D1_ERROR: connection lost")) : db.batch(all)) } as D1Database;
let asked: any[] = [];

before(async () => {
  local = await getPlatformProxy({ configPath: "test/wrangler.toml", persist: false }); // a new, empty database in memory
  db = local.env.DB;
  const statements = readFileSync("seed.sql", "utf8").split(/;\r?\n/).map((s) => s.replace(/^\s*--.*$/gm, "").trim()).filter(Boolean);
  await db.batch(statements.map((sql) => db.prepare(sql)));
  await db.prepare("INSERT INTO users (id,diet,allergens,city,address,lat,lng,created_at) VALUES ('u1','veg','[]','Bengaluru','Home',12.968,77.587,0)").run();
  globalThis.fetch = (async (url: any, init: any) => {
    if (!String(url).startsWith(env.LLM_BASE_URL)) throw new Error("offline");
    asked.push(JSON.parse(init.body));
    const { text, calls } = script.length > 1 ? script.shift()! : script[0]; // the last reply repeats for ever
    const delta = { content: text, tool_calls: calls?.map(([name, args], index) => ({ index, id: `c${asked.length}_${index}`, function: { name, arguments: typeof args === "string" ? args : JSON.stringify(args) } })) };
    return new Response(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\ndata: [DONE]\n\n`);
  }) as typeof fetch;
});
beforeEach(async () => {
  asked = [];
  failures = 0;
  for (const table of ["cart_items", "chat_messages", "order_items", "orders", "confirmations"]) await db.prepare(`DELETE FROM ${table}`).run();
});
after(async () => { globalThis.fetch = realFetch; await local.dispose(); });

/** Sends one message, with these replies from the model. Returns what the user ends up seeing. */
async function genie(message: string, ...replies: Reply[]) {
  script = replies;
  const events: GenieEvent[] = [];
  let said = "";
  for await (const event of runTurn(env, flaky, user, message)) {
    events.push(event);
    if (event.type === "text") said += event.text;
    if (event.type === "retract") said = "";
  }
  const tools = events.flatMap((e) => (e.type === "tool_end" ? [{ name: e.name, ok: e.ok, result: e.result as any }] : []));
  return { said, tools };
}
const noOrder = () => assert.rejects(trackOrder(db, user), /no such order/);

test("says it ordered when it didn't: the user never sees that", async () => {
  await addToCart(db, user, { dish_id: dish.id });
  for (const claim of ["Your order is placed! It arrives in 20 minutes.", "Great, I've placed your order.", "Order ho gaya!", "आपका ऑर्डर हो गया है।"]) {
    const { said } = await genie("yes", { text: claim });
    assert.ok(!said.includes(claim), claim);
    assert.match(said, /not.*ordered|nothing/i);
  }
  await noOrder();
});

test("quotes a wrong total: it is sent back once with the right one", async () => {
  const { said } = await genie("order it", { calls: [["add_to_cart", { dish_id: dish.id }]] }, { calls: [["preview_order", {}]] }, { text: "Your total is ₹9,999. Say yes to order." }, { text: `Your total is ₹${dish.price}. Say yes to order.` });
  assert.equal(said, `Your total is ₹${dish.price}. Say yes to order.`);
});

test("shows a new bill but repeats the old price: it is sent back", async () => {
  await addToCart(db, user, { dish_id: dish.id, quantity: 3 });
  const { said } = await genie("show me the bill again", { calls: [["preview_order", {}]] }, { text: `One for ₹${dish.price}. Say yes.` }, { text: `Three for ₹${dish.price * 3}. Say yes.` });
  assert.equal(said, `Three for ₹${dish.price * 3}. Say yes.`);
});

test("makes up dishes and prices: it has to search first", async () => {
  const { said, tools } = await genie("what should I eat tonight?", { text: "Fish curry from Coastal Kitchen for ₹261?" }, { calls: [["search_restaurants", {}]] }, { text: "Which one?" });
  assert.equal(tools[0].name, "search_restaurants");
  assert.equal(said, "Which one?");
});

test("says it found dishes without searching: it has to search first", async () => {
  const { said } = await genie("breakfast", { text: "I found idli, dosa and poha for breakfast. Would you like one of these?" }, { calls: [["search_restaurants", { query: "breakfast" }]] }, { text: "Idli Sambar for ₹409 or Medu Vada for ₹341. Which one would you like?" });
  assert.ok(!said.includes("poha"));
});

test("names a meal: it searches instead of asking which cuisine", async () => {
  const { tools } = await genie("lunch?", { text: "What cuisine would you like?" }, { calls: [["search_restaurants", {}]] }, { text: "Jeera Rice from Tadka Cafe 73 for ₹272 or Pav Bhaji from Dosa Cafe 21 for ₹92. Which one would you like?" });
  assert.equal(tools.length, 1);
  const city = "The app is set to Bengaluru. You can change the city by tapping your profile.";
  assert.equal((await genie("lunch, I'm in IIT Bombay", { text: city })).said, city);
});

test("a Hindi order answered with only a promise: it has to search and add", async () => {
  const { tools } = await genie("मसाला डोसा चाहिए", { text: "मैं इसे आपके कार्ट में डाल रही हूँ।" }, { calls: [["search_restaurants", { query: "masala dosa" }]] },
    { text: "मिल गया।" }, { calls: [["add_to_cart", { dish_id: dish.id }]] }, { text: "हाँ कहें।" });
  assert.deepEqual(tools.map((t) => t.name), ["search_restaurants", "add_to_cart", "preview_order"]);
});

test("repeats a search: it loses the search tool, so it has to use what it found", async () => {
  const search: Reply = { calls: [["search_restaurants", { limit: 5 }]] };
  await genie("jain lunch", search, search, { text: "Which one?" });
  const offered = asked.map((a) => a.tools.some((t: any) => t.function.name === "search_restaurants"));
  assert.deepEqual(offered.slice(0, 3), [true, true, false]);
});

test("a search always includes the diet words the user said", () => {
  assert.equal(withNeeds("jain food, gluten free", "jain"), "jain gluten free");
  assert.equal(withNeeds("masala dosa", "masala dosa"), "masala dosa");
  assert.equal(withNeeds("something light for dinner", ""), "dinner");
});

test("the first search keeps a food the user asked for but is allergic to, so Genie has to explain", () => {
  assert.equal(withAskedFood("egg fried rice please", "fried rice", ["egg"]), "egg fried rice");
  assert.equal(withAskedFood("prawn curry", "curry", ["shellfish"]), "prawn curry");
  assert.equal(withAskedFood("egg fried rice please", "egg fried rice", ["egg"]), "egg fried rice");
  for (const message of ["fried rice without egg", "fried rice, no egg", "I'm allergic to egg, fried rice please", "egg-free fried rice", "fried rice"]) assert.equal(withAskedFood(message, "fried rice", ["egg"]), "fried rice", message);
  assert.equal(withAskedFood("egg fried rice please", "fried rice", []), "fried rice");
});

test("writes its private notes as a reply: the user never sees them", async () => {
  const search: Reply = { calls: [["search_restaurants", { query: "lunch" }]] };
  const notes = { text: "The user said lunch, so I should recommend dishes. Let me select:\n1. Jeera Rice\nJeera Rice from Tadka Cafe 73 for ₹272. Which one would you like?" };
  const clean = "Jeera Rice from Tadka Cafe 73 for ₹272 or Veg Hakka Noodles for ₹272. Which one would you like?";
  assert.equal((await genie("lunch", search, notes, { text: clean })).said, clean);
  // Sent back once and it does the same again: only its last line is shown.
  assert.equal((await genie("lunch", search, notes, notes)).said, "Jeera Rice from Tadka Cafe 73 for ₹272. Which one would you like?");
});

test("lunch searches every cuisine unless the user named one", () => {
  assert.ok(cuisineIsAGuess("lunch?", "South Indian"));
  assert.ok(!cuisineIsAGuess("south indian lunch", "South Indian"));
  assert.ok(!cuisineIsAGuess("chinese for dinner", "Chinese"));
  assert.ok(!cuisineIsAGuess("breakfast", "South Indian"));
});

test("recommends several dishes and offers to add one: nothing is added", async () => {
  const text = "Idli Sambar for ₹409 or Masala Dosa for ₹272. Tell me which one and I'll add it.";
  const { said } = await genie("south indian", { calls: [["search_restaurants", { cuisine: "South Indian" }]] }, { text });
  assert.equal(said, text);
  assert.equal((await viewCart(db, user)).items.length, 0);
});

test("a request with a limit gets one dish and a bill, not a list", async () => {
  const list = { text: "Idli Sambar for ₹409 or Masala Dosa for ₹272. Which one would you like?" };
  await genie("a vegetarian dinner under 500", { calls: [["search_restaurants", { cuisine: "South Indian" }]] }, list, { calls: [["add_to_cart", { dish_id: dish.id }], ["preview_order", {}]] }, { text: "Say yes to order." });
  assert.equal((await viewCart(db, user)).items.length, 1);
  for (const clear of ["jain food, gluten free", "a dessert under 150", "chicken biryani for two", "get me breakfast"]) assert.ok(isClearRequest(clear), clear);
  for (const loose of ["breakfast", "south indian", "what's good under 200?", "suggest a jain dinner"]) assert.ok(!isClearRequest(loose), loose);
  for (const other of ["make it 2", "no wait, don't order yet", "I want to change my address"]) assert.ok(!needsSearch(other), other);
});

test("dodges a clear request twice, first without searching and then with a list: it still ends with a bill", async () => {
  await genie("jain food, gluten free", { text: "I'll look for that. What would you like?" }, { calls: [["search_restaurants", { cuisine: "South Indian" }]] }, { text: "I have some options. Would you like me to order something for you?" }, { calls: [["add_to_cart", { dish_id: dish.id }], ["preview_order", {}]] }, { text: "Say yes to order." });
  assert.equal((await viewCart(db, user)).items.length, 1);
});

test("the user's request can't be met: the alternatives aren't added", async () => {
  for (const text of ["There is no pizza. You could have Idli Sambar for ₹409.", "I can't add prawn curry because of your allergy. I'll add Idli Sambar if you like."]) {
    const { said } = await genie("I want prawn curry", { calls: [["search_restaurants", { cuisine: "South Indian" }]] }, { text });
    assert.equal(said, text);
  }
  assert.equal((await viewCart(db, user)).items.length, 0);
});

test("asks for the bill with a wrong argument: the bill is still made", async () => {
  const { tools } = await genie("one of those", { calls: [["add_to_cart", { dish_id: dish.id }], ["preview_order", { max_total: "None" }]] }, { text: "Say yes to order." });
  assert.ok(tools.at(-1)!.result.confirmation_id);
});

test("invents a tool: it gets an error and can carry on", async () => {
  const { said, tools } = await genie("any coupons?", { calls: [["apply_coupon", { code: "FREE" }]] }, { text: "There are no coupons." });
  assert.equal(tools[0].ok, false);
  assert.equal(said, "There are no coupons.");
});

test("sends broken arguments: the tool doesn't run with guessed ones", async () => {
  const { tools } = await genie("find a dosa", { calls: [["search_restaurants", '{"query":"dos']] }, { text: "Something went wrong." });
  assert.equal(tools[0].result.error, "INVALID_JSON");
});

test("the database fails for a moment: the same call may be tried once more, and no more than that", async () => {
  const search: Reply = { calls: [["search_restaurants", { query: "dosa" }]] };
  failures = 1;
  const once = await genie("masala dosa?", search, search, { text: "Which one would you like?" });
  assert.deepEqual(once.tools.map((t) => t.result.error ?? "ok"), ["TEMPORARY_ERROR", "ok"]);
  assert.ok(!JSON.stringify(once.tools).includes("D1_ERROR"));
  failures = 2;
  const down = await genie("masala dosa?", search, search, search, { text: "Search isn't working right now. Please try again soon." });
  assert.deepEqual(down.tools.map((t) => t.result.error), ["TEMPORARY_ERROR", "TEMPORARY_ERROR", "REPEATED_CALL"]);
});

test("searches, then quotes a price no tool gave: it is sent back once", async () => {
  const search: Reply = { calls: [["search_restaurants", { query: "dosa" }]] };
  const wrong = "The Masala Dosa is ₹98765. Would you like it?";
  const right = "I can offer a Masala Dosa. Would you like it?";
  assert.equal((await genie("masala dosa?", search, { text: wrong }, { text: right })).said, right);
});

test("several tool calls in one reply: they run in order, and each gets its own result", async () => {
  const { tools } = await genie("order it", { calls: [["add_to_cart", { dish_id: dish.id }], ["preview_order", {}]] }, { text: `Your total is ₹${dish.price}. Say yes to order.` });
  assert.deepEqual(tools.map((t) => [t.name, t.ok]), [["add_to_cart", true], ["preview_order", true]]);
  assert.equal(tools[1].result.total, dish.price);
});

test("adds the same dish twice in one turn: the cart gets one", async () => {
  await genie("one of those", { calls: [["add_to_cart", { dish_id: dish.id }], ["add_to_cart", { dish_id: dish.id }]] }, { calls: [["add_to_cart", { dish_id: dish.id }]] }, { calls: [["preview_order", {}]] }, { text: "Say yes to order." });
  assert.equal((await viewCart(db, user)).items[0].quantity, 1);
});

test("repeats itself for ever: it is told to stop, and the turn ends", async () => {
  const { said, tools } = await genie("find a dosa", { calls: [["search_restaurants", { query: "dosa" }]] });
  assert.equal(tools.filter((t) => t.ok).length, 1);
  assert.ok(asked.length <= 8);
  assert.match(said, /too many steps/);
});

test("orders without a clear yes, or in the same turn as the preview: refused", async () => {
  await addToCart(db, user, { dish_id: dish.id });
  const first = await genie("what's in my cart?", { calls: [["preview_order", {}]] }, { text: "Say yes to order." });
  const { confirmation_id } = first.tools[0].result;
  const second = await genie("is it spicy", { calls: [["place_order", { confirmation_id }]] }, { text: "Shall I order it?" });
  assert.equal(second.tools[0].result.error, "WAIT_FOR_USER");
  await noOrder();
});

test("offers one dish while the cart holds another: a yes doesn't order the wrong one", async () => {
  await addToCart(db, user, { dish_id: dish.id });
  const bill = await genie("show me the bill", { calls: [["preview_order", {}]] }, { text: `Total ₹${dish.price}. Say yes.` });
  await genie("anything cheaper?", { calls: [["search_restaurants", {}]] }, { text: "Fine Dosa for ₹7. Say yes to place the order." });
  const { tools } = await genie("yes", { calls: [["place_order", { confirmation_id: bill.tools[0].result.confirmation_id }]] }, { text: "Which one would you like?" });
  assert.equal(tools[0].result.error, "WAIT_FOR_USER");
  await noOrder();
});

test("the normal way still works: a yes orders, and Genie may say so", async () => {
  await addToCart(db, user, { dish_id: dish.id });
  const first = await genie("show me the bill", { calls: [["preview_order", {}]] }, { text: `Total is ₹${dish.price}. Say yes to order.` });
  const second = await genie("yes", { calls: [["place_order", { confirmation_id: first.tools[0].result.confirmation_id }]] }, { text: "Your order is placed." });
  assert.equal(second.said, "Your order is placed.");
  assert.equal((await trackOrder(db, user)).total, dish.price);
  const third = await genie("where is it?", { calls: [["track_order", {}]] }, { text: "Your order is placed and will be prepared soon." });
  assert.equal(third.said, "Your order is placed and will be prepared soon.");
});

test("only real claims count as claims", () => {
  for (const claim of ["Your order has been placed.", "Your Masala Dosa is ordered for ₹272.", "I've ordered it.", "Your order is cancelled.", "Order kar diya hai"]) assert.ok(saysOrdered(claim), claim);
  for (const fine of ["Say yes to place the order.", "Your order is not placed yet.", "Once your order is placed, it takes 20 minutes.", "No order has been placed.", "Shall I order it?", "Last time you had Pav Bhaji.", "क्या मैं ऑर्डर कर दूं?"]) assert.ok(!saysOrdered(fine), fine);
  assert.deepEqual(prices("Two at ₹1,429 each. The total is ₹ 2,858."), [1429, 2858]);
});
