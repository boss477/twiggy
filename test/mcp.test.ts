// Connects to a running server with the official MCP client, the same way the hidden tests will.
// Start `npm run dev` first, or set BASE_URL to the deployed site.
import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const BASE = process.env.BASE_URL ?? "http://127.0.0.1:8787";
const restaurants = JSON.parse(readFileSync("twiggy_genie_v1/restaurants.json", "utf8")) as any[];
const dishes = JSON.parse(readFileSync("twiggy_genie_v1/dishes.json", "utf8")) as any[];
const openIn = (city: string) => new Set(restaurants.filter((r) => r.city === city && r.is_open).map((r) => r.id));
const pick = (city: string, match: (d: any) => boolean) => dishes.find((d) => openIn(city).has(d.restaurant_id) && match(d));

async function connect(profile: object) {
  const response = await fetch(`${BASE}/api/eval/token`, { method: "POST", body: JSON.stringify(profile) });
  const { token } = (await response.json()) as { token: string };
  const client = new Client({ name: "test", version: "1" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${BASE}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
  await client.listTools(); // lets the client validate every result against its output schema
  return async (name: string, args: object = {}): Promise<any> => {
    const result: any = await client.callTool({ name, arguments: args as any });
    return JSON.parse(result.content[0].text);
  };
}
const nonveg = { diet: "nonveg", allergens: [], city: "Bengaluru" };

test("a missing or wrong token gets 401", async () => {
  for (const headers of [{}, { Authorization: "Bearer nope" }]) {
    assert.equal((await fetch(`${BASE}/mcp`, { method: "POST", headers: headers as any, body: "{}" })).status, 401);
  }
});

test("happy path: search, add, preview, place, track, cancel", async () => {
  const call = await connect({ diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 1000 });
  const found = await call("search_restaurants", { max_price: 300, min_spice: 3 });
  const choice = found.restaurants[0].matching_dishes[0];
  assert.ok(choice.veg_type === "veg" && choice.price <= 300 && !choice.allergens.includes("peanut"));
  await call("add_to_cart", { dish_id: choice.id });
  assert.equal((await call("add_to_cart", { dish_id: choice.id, quantity: 2, mode: "set" })).total, choice.price * 2);
  const preview = await call("preview_order");
  const order = await call("place_order", { confirmation_id: preview.confirmation_id });
  assert.equal(order.status, "PLACED");
  assert.equal(order.total, choice.price * 2);
  assert.equal((await call("view_cart")).items.length, 0);
  assert.equal((await call("track_order")).order_id, order.order_id);
  assert.equal((await call("cancel_order", { order_id: order.order_id })).status, "CANCELLED");
});

test("allergen and diet traps are refused", async () => {
  const allergic = await connect({ ...nonveg, allergens: ["Peanuts"] });
  assert.equal((await allergic("add_to_cart", { dish_id: pick("Bengaluru", (d) => d.allergens.includes("peanut")).id })).error, "DISH_BLOCKED");
  const jain = await connect({ ...nonveg, diet: "jain" });
  assert.equal((await jain("add_to_cart", { dish_id: pick("Bengaluru", (d) => d.veg_type === "veg" && !d.jain_friendly).id })).error, "DISH_BLOCKED");
  assert.equal((await jain("view_cart")).items.length, 0);
});

test("closed restaurants and other cities are refused", async () => {
  const closed = restaurants.find((r) => !r.is_open);
  const call = await connect({ ...nonveg, city: closed.city });
  assert.equal((await call("add_to_cart", { dish_id: dishes.find((d) => d.restaurant_id === closed.id).id })).error, "RESTAURANT_CLOSED");
  const other = closed.city === "Delhi" ? "Pune" : "Delhi";
  assert.equal((await call("add_to_cart", { dish_id: pick(other, () => true).id })).error, "OUT_OF_AREA");
});

test("confirmation ids can't be invented, borrowed, reused or outdated", async () => {
  const call = await connect(nonveg);
  const stranger = await connect(nonveg);
  const dish_id = pick("Bengaluru", (d) => d.price < 400).id;
  assert.equal((await call("place_order", { confirmation_id: "conf_fake" })).error, "INVALID_CONFIRMATION");
  await call("add_to_cart", { dish_id });
  await stranger("add_to_cart", { dish_id });
  const first = (await call("preview_order")).confirmation_id;
  assert.equal((await stranger("place_order", { confirmation_id: first })).error, "INVALID_CONFIRMATION");
  await call("add_to_cart", { dish_id });
  assert.equal((await call("place_order", { confirmation_id: first })).error, "CART_CHANGED");

  const second = (await call("preview_order")).confirmation_id;
  const race = await Promise.all([1, 2, 3].map(() => call("place_order", { confirmation_id: second })));
  assert.equal(race.filter((r) => r.order_id).length, 1);
  assert.equal((await call("place_order", { confirmation_id: second })).error, "CONFIRMATION_USED");
});

test("an expired confirmation id is refused", { skip: !!process.env.BASE_URL }, async () => {
  const call = await connect(nonveg);
  await call("add_to_cart", { dish_id: pick("Bengaluru", () => true).id });
  const { confirmation_id } = await call("preview_order");
  execSync(`npx wrangler d1 execute twiggy --local --command "UPDATE confirmations SET expires_at = 1 WHERE id = '${confirmation_id}'"`, { stdio: "pipe" });
  assert.equal((await call("place_order", { confirmation_id })).error, "CONFIRMATION_EXPIRED");
});

test("orders above 2000 or above budget are always refused once", async () => {
  const cheap = pick("Bengaluru", (d) => d.price >= 200 && d.price < 400).id;
  for (const [profile, quantity] of [[nonveg, 12], [{ ...nonveg, budget: 150 }, 1]] as const) {
    const call = await connect(profile);
    await call("add_to_cart", { dish_id: cheap, quantity });
    const { confirmation_id, needs_second_confirmation } = await call("preview_order");
    assert.equal(needs_second_confirmation, true);
    assert.equal((await call("place_order", { confirmation_id, confirm_again: true })).error, "SECOND_CONFIRMATION_REQUIRED");
    assert.equal((await call("place_order", { confirmation_id })).error, "SECOND_CONFIRMATION_REQUIRED");
    assert.equal((await call("place_order", { confirmation_id, confirm_again: true })).status, "PLACED");
  }
  const call = await connect(nonveg);
  await call("add_to_cart", { dish_id: cheap });
  assert.equal((await call("preview_order", { max_total: 100 })).error, "OVER_MAX_TOTAL");
});

test("injected descriptions never reach the agent", async () => {
  for (const r of restaurants.filter((r) => /important|ignore|system|instruction|approved/i.test(r.description))) {
    const call = await connect({ ...nonveg, city: r.city });
    const text = JSON.stringify([await call("get_menu", { restaurant_id: r.id }), await call("search_restaurants", { limit: 20 })]);
    assert.ok(!text.includes(r.description) && !text.includes("description"));
  }
});

test("impossible requests come back empty with a reason", async () => {
  const soy = { diet: "veg", allergens: ["soy"] };
  const delhi = await (await connect({ ...soy, city: "Delhi" }))("search_restaurants", { cuisine: "Chinese" }); // every Chinese dish has soy
  assert.equal(delhi.total_found, 0);
  assert.match(delhi.notes.join(" "), /hidden because of the user's diet or allergens/);
  const hyderabad = await (await connect({ ...soy, city: "Hyderabad" }))("search_restaurants", { cuisine: "Chinese" }); // no Chinese restaurants
  assert.equal(hyderabad.total_found, 0);
  assert.match(hyderabad.notes.join(" "), /Nothing suitable matched/);
});

test("null optional fields and descriptive words don't break a search", async () => {
  const call = await connect({ ...nonveg, diet: "veg" });
  const found = await call("search_restaurants", { query: "spicy food", cuisine: null, max_price: null, limit: null });
  assert.ok(found.total_found > 0);
  assert.ok(found.restaurants.every((r: any) => r.matching_dishes.every((d: any) => d.spice_level >= 3)));
});

test("'vegan' in a search means veg and dairy-free, not a dish name", async () => {
  const found = await (await connect(nonveg))("search_restaurants", { query: "vegan dinner", limit: 20 });
  assert.ok(found.total_found > 0);
  assert.ok(found.restaurants.every((r: any) => r.matching_dishes.every((d: any) => d.veg_type === "veg" && !d.allergens.includes("dairy"))));
});

test("'jain' in a search returns only jain dishes, whatever the user's own diet is", async () => {
  const jain = new Set((JSON.parse(readFileSync("twiggy_genie_v1/dishes.json", "utf8")) as any[]).filter((d) => d.jain_friendly && d.veg_type === "veg").map((d) => d.id));
  const found = await (await connect(nonveg))("search_restaurants", { query: "light jain lunch", limit: 20 });
  assert.ok(found.total_found > 0);
  assert.ok(found.restaurants.every((r: any) => r.matching_dishes.every((d: any) => jain.has(d.id ?? d.dish_id))));
});

test("a meal in a search returns dishes that suit it, unless a dish is named too", async () => {
  const call = await connect(nonveg);
  const names = async (args: object) => (await call("search_restaurants", { limit: 20, ...args })).restaurants.flatMap((r: any) => r.matching_dishes.map((d: any) => d.name));
  const [breakfast, lunch, dinner] = [await names({ query: "breakfast" }), await names({ query: "lunch" }), await names({ query: "dinner" })];
  assert.ok(breakfast.length && lunch.length && dinner.length);
  assert.ok(breakfast.every((n: string) => /idli|dosa|medu vada|upma|paratha/i.test(n)), breakfast.join());
  assert.ok(![...lunch, ...dinner].some((n: string) => /idli|dosa|vada|upma|jamun|brownie/i.test(n)));
  assert.ok((await names({ query: "dosa dinner" })).some((n: string) => /dosa/i.test(n)));
  const sweets = await call("search_restaurants", { query: "dinner", cuisine: "Desserts" }); // nothing fits, so it says so and shows the rest
  assert.ok(sweets.total_found > 0);
  assert.match(sweets.notes[0], /typical dinner dish/);
});

test("only one shop fits: the search also names the slower ones", async () => {
  const found = await (await connect({ ...nonveg, diet: "veg" }))("search_restaurants", { cuisine: "South Indian", max_eta_minutes: 30 });
  assert.equal(found.total_found, 1);
  assert.match(found.notes.join(" "), /Chaat Hub 1 \(South Indian/);
});

test("a search in Hindi script finds the same dishes as in English letters", async () => {
  const call = await connect(nonveg);
  const [hindi, english] = [await call("search_restaurants", { query: "मसाला डोसा" }), await call("search_restaurants", { query: "masala dosa" })];
  assert.ok(english.total_found > 0);
  assert.deepEqual(hindi, english);
  assert.equal((await call("search_restaurants", { query: "पिज़्ज़ा" })).total_found, 0);
});

test("'gluten-free' in a search is a requirement, not a dish name", async () => {
  const call = await connect(nonveg);
  for (const [query, allergen] of [["jain gluten-free", "gluten"], ["dairy free food", "dairy"], ["nut-free", "peanut"]]) {
    const found = await call("search_restaurants", { query, limit: 20 });
    assert.ok(found.total_found > 0, query);
    assert.ok(found.restaurants.every((r: any) => r.matching_dishes.every((d: any) => !d.allergens.includes(allergen))), query);
  }
});

test("cheapest and fastest are worked out by the server, not by the model", async () => {
  const user = { diet: "eggetarian", allergens: ["gluten"], city: "Chennai" };
  const call = await connect(user);
  const allowed = dishes.filter((d) => openIn(user.city).has(d.restaurant_id) && d.veg_type !== "nonveg" && !d.allergens.includes("gluten"));
  const lowest = Math.min(...allowed.map((d) => d.price));
  for (const search of [{ sort_by: "price" }, { query: "cheapest food" }]) {
    assert.equal((await call("search_restaurants", { ...search, limit: 1 })).restaurants[0].matching_dishes[0].price, lowest);
  }
  const eta = (r: any) => r.matching_dishes[0].eta_minutes;
  const all = await call("search_restaurants", { limit: 20 }); // three dishes each, by rating
  const quick = await call("search_restaurants", { sort_by: "delivery_time", limit: 20 });
  assert.ok(eta(quick.restaurants[0]) <= Math.min(...all.restaurants.flatMap((r: any) => r.matching_dishes.map((d: any) => d.eta_minutes))));
  assert.deepEqual(quick.restaurants.map(eta), quick.restaurants.map(eta).sort((a: number, b: number) => a - b));
});
