// Accounts, and keeping one user's data away from another. Needs a running server, like mcp.test.ts.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const BASE = process.env.BASE_URL ?? "http://127.0.0.1:8787";
const load = (name: string) => JSON.parse(readFileSync(`twiggy_genie_v1/${name}.json`, "utf8")) as any[];
const open = new Set(load("restaurants").filter((r) => r.city === "Pune" && r.is_open).map((r) => r.id));
const dish = load("dishes").find((d) => open.has(d.restaurant_id) && d.veg_type === "veg" && d.price < 500);

async function api(path: string, { token, method = "GET", body }: { token?: string; method?: string; body?: object } = {}) {
  const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
  const response = await fetch(BASE + path, { method, headers, body: body && JSON.stringify(body) });
  return { status: response.status, data: (await response.json()) as any };
}
const profile = { diet: "veg", allergens: [], city: "Pune" };
const newUser = async () => (await api("/api/eval/token", { method: "POST", body: profile })).data.token as string;

test("sign up, log in, and refuse a wrong password or a repeated email", async () => {
  const account = { email: `test-${crypto.randomUUID()}@example.com`, password: "correct horse" };
  assert.equal((await api("/api/signup", { method: "POST", body: { ...account, ...profile } })).status, 201);
  assert.equal((await api("/api/signup", { method: "POST", body: { ...account, ...profile } })).data.error, "EMAIL_TAKEN");
  assert.equal((await api("/api/login", { method: "POST", body: { ...account, password: "wrong" } })).status, 401);
  const { data } = await api("/api/login", { method: "POST", body: { ...account, email: account.email.toUpperCase() } });
  const me = await api("/api/profile", { token: data.token });
  assert.equal(me.data.email, account.email);
  assert.ok(!JSON.stringify(me.data).includes("password"));
});

test("every private route needs a token", async () => {
  for (const path of ["/api/profile", "/api/cart", "/api/restaurants", "/api/chat", "/api/weather", "/api/orders/ord_x"]) {
    assert.equal((await api(path)).status, 401, path);
  }
});

test("one user can't see, cancel or follow another user's cart or order", async () => {
  const [owner, stranger] = [await newUser(), await newUser()];
  await api("/api/cart", { token: owner, method: "POST", body: { dish_id: dish.id } });
  assert.equal((await api("/api/cart", { token: stranger })).data.items.length, 0);
  const preview = await api("/api/orders/preview", { token: owner, method: "POST", body: {} });
  const order = await api("/api/orders", { token: owner, method: "POST", body: { confirmation_id: preview.data.confirmation_id } });
  assert.equal(order.status, 201);
  const path = `/api/orders/${order.data.order_id}`;
  assert.equal((await api(path, { token: stranger })).status, 404);
  assert.equal((await api(`${path}/events`, { token: stranger })).status, 404);
  assert.equal((await api(`${path}/cancel`, { token: stranger, method: "POST" })).status, 404);
  assert.equal((await api(path, { token: owner })).data.status, "PLACED");
});

test("a new allergy blocks a dish that is already in the cart", async () => {
  const token = await newUser();
  const risky = load("dishes").find((d) => open.has(d.restaurant_id) && d.veg_type === "veg" && d.allergens.length);
  await api("/api/cart", { token, method: "POST", body: { dish_id: risky.id } });
  await api("/api/profile", { token, method: "PUT", body: { ...profile, allergens: risky.allergens } });
  assert.equal((await api("/api/orders/preview", { token, method: "POST", body: {} })).data.error, "DISH_BLOCKED");
});

test("an order only goes to the address in the preview", async () => {
  const token = await newUser();
  const moveTo = (address: string) => api("/api/profile", { token, method: "PUT", body: { ...profile, address } });
  const preview = async () => (await api("/api/orders/preview", { token, method: "POST", body: {} })).data;
  const place = (confirmation_id: string) => api("/api/orders", { token, method: "POST", body: { confirmation_id } });
  await moveTo("Address A");
  await api("/api/cart", { token, method: "POST", body: { dish_id: dish.id } });
  const old = await preview();
  assert.equal(old.address, "Address A");
  await moveTo("Address B");
  assert.equal((await place(old.confirmation_id)).data.error, "CART_CHANGED");
  const fresh = await preview();
  assert.equal(fresh.address, "Address B");
  assert.equal((await place(fresh.confirmation_id)).data.address, "Address B");
});

test("the profile learns a taste from the user's own orders, not cancelled ones", async () => {
  const [regular, stranger] = [await newUser(), await newUser()];
  const order = async () => {
    await api("/api/cart", { token: regular, method: "POST", body: { dish_id: dish.id } });
    const { data } = await api("/api/orders/preview", { token: regular, method: "POST", body: {} });
    return (await api("/api/orders", { token: regular, method: "POST", body: { confirmation_id: data.confirmation_id } })).data.order_id;
  };
  const taste = async (token: string) => (await api("/api/profile", { token })).data.taste;
  await order();
  await order();
  await api(`/api/orders/${await order()}/cancel`, { token: regular, method: "POST" });
  assert.equal(await taste(regular), null);
  await order();
  const cuisine = load("restaurants").find((r) => r.id === dish.restaurant_id).cuisine;
  assert.deepEqual(await taste(regular), { orders: 3, cuisine, spend: dish.price, spice: dish.spice_level });
  assert.equal(await taste(stranger), null);
});

test("the speech route needs a token and refuses an empty or huge recording", async () => {
  const send = (bytes: number, token?: string) => fetch(`${BASE}/api/speech`, {
    method: "POST", headers: token ? { Authorization: `Bearer ${token}` } : {}, body: new Uint8Array(bytes),
  });
  assert.equal((await send(10)).status, 401);
  const token = await newUser();
  for (const bytes of [0, 2_000_001]) assert.equal(((await (await send(bytes, token)).json()) as any).error, "BAD_AUDIO");
});
