import assert from "node:assert/strict";
import { test } from "node:test";
// @ts-expect-error plain JavaScript, shared with the page
import { dishesNamed } from "../public/picks.js";
import { mustLookFirst, toTurns } from "../src/agent";
import { blockedReason, normaliseAllergens, orderStatus, riderProgress, roadKm, secondConfirmationReasons, tasteOf, travelMinutes, weatherIdea, withinHours, type Dish } from "../src/rules";

const dish = (d: Partial<Dish>): Dish => ({
  id: "D1", restaurant_id: "R1", name: "Test", veg_type: "veg", jain_friendly: false, spice_level: 1,
  allergens: [], price: 100, prep_minutes: 10, rating: 4, ...d,
});
const ist = (time: string) => Date.parse(`2026-12-25T${time}:00+05:30`);

test("allergen names are normalised", () => {
  assert.deepEqual(normaliseAllergens(["Peanuts", "Tree Nuts", "milk"]), ["peanut", "tree_nut", "dairy"]);
  assert.deepEqual(normaliseAllergens(["nuts"]), ["peanut", "tree_nut"]);
});

test("diet and allergens block dishes", () => {
  assert.ok(blockedReason({ diet: "nonveg", allergens: ["soy"] }, dish({ allergens: ["soy"] })));
  assert.ok(blockedReason({ diet: "veg", allergens: [] }, dish({ veg_type: "egg" })));
  assert.match(blockedReason({ diet: "veg", allergens: ["egg"] }, dish({ veg_type: "egg", allergens: ["egg"] }))!, /allergic.*veg diet/); // both reasons, not just the first
  assert.ok(blockedReason({ diet: "jain", allergens: [] }, dish({ jain_friendly: false })));
  assert.equal(blockedReason({ diet: "jain", allergens: [] }, dish({ jain_friendly: true })), null);
  assert.equal(blockedReason({ diet: "eggetarian", allergens: [] }, dish({ veg_type: "egg" })), null);
});

test("opening hours can cross midnight", () => {
  assert.equal(withinHours("18:00-02:00", ist("01:30")), true);
  assert.equal(withinHours("18:00-02:00", ist("23:00")), true);
  assert.equal(withinHours("18:00-02:00", ist("12:00")), false);
  assert.equal(withinHours("10:00-23:00", ist("23:00")), false);
});

test("a second yes is needed above 2000 or above budget", () => {
  assert.equal(secondConfirmationReasons(2000, null).length, 0);
  assert.equal(secondConfirmationReasons(2001, null).length, 1);
  assert.equal(secondConfirmationReasons(2001, 500).length, 2);
});

test("order status moves with time", () => {
  assert.equal(orderStatus(0, null, 0), "PLACED");
  assert.equal(orderStatus(0, null, 90_000), "PREPARING");
  assert.equal(orderStatus(0, null, 999_000), "DELIVERED");
  assert.equal(orderStatus(0, 5, 999_000), "CANCELLED");
});

test("Genie can't guess what is in a dish, or promise to look and then stop", () => {
  assert.ok(mustLookFirst("does the idli have gluten?", "Idli is made from rice, so no."));
  assert.ok(mustLookFirst("what allergens are in the masala dosa?", "It has none."));
  assert.ok(mustLookFirst("find me a dosa", "Let me search for it first."));
  assert.ok(!mustLookFirst("I'm hungry, no nuts please", "What do you feel like eating?"));
  assert.ok(!mustLookFirst("I'm hungry", "I'll find something good. What do you feel like?"));
  assert.ok(!mustLookFirst("yes", "Your order is placed."));
});

test("taste is counted from past orders, and needs a real habit", () => {
  const dosa = { cuisine: "South Indian", total: 280, spice: 1.6 };
  const party = { cuisine: "Biryani", total: 4000, spice: 5 };
  assert.equal(tasteOf([dosa, dosa]), null);
  assert.deepEqual(tasteOf([party, dosa, dosa]), { orders: 3, cuisine: "South Indian", spend: 280, spice: 2 }); // one party doesn't change it
  assert.equal(tasteOf([dosa, dosa, party, party])!.cuisine, null); // half and half is not a favourite
});

test("weather only suggests something on a rainy, very hot or cold day", () => {
  assert.match(weatherIdea(26, 63)!.ask, /rain/);
  assert.match(weatherIdea(40, 95)!.ask, /rain/); // a storm matters more than the heat
  assert.match(weatherIdea(38, 0)!.ask, /heat/);
  assert.match(weatherIdea(9, 3)!.ask, /cold/);
  assert.equal(weatherIdea(27, 2), null);
  assert.equal(weatherIdea(27, 71), null); // snow codes are not rain
});

test("a saved chat becomes the same events the live page shows", () => {
  const call = (id: string, name: string) => ({ id, type: "function" as const, function: { name, arguments: '{"dish_id":"D1"}' } });
  const turns = toTurns([
    { role: "user", content: "a dosa" },
    { role: "assistant", content: "", tool_calls: [call("1", "add_to_cart")] },
    { role: "tool", tool_call_id: "1", content: '{"error":"DISH_BLOCKED"}' },
    { role: "assistant", content: "Sorry, no." },
    { role: "user", content: "ok" },
  ]);
  assert.deepEqual(turns, [
    { user: "a dosa", events: [
      { type: "tool_start", id: "1", name: "add_to_cart", args: { dish_id: "D1" } },
      { type: "tool_end", id: "1", name: "add_to_cart", ok: false, result: { error: "DISH_BLOCKED" } },
      { type: "text", text: "Sorry, no." },
    ] },
    { user: "ok", events: [] },
  ]);
});

test("the rider moves only while the order is out for delivery", () => {
  for (const seconds of [0, 100, 149]) assert.equal(riderProgress(0, seconds * 1000), 0);
  assert.equal(orderStatus(0, null, 225_000), "OUT_FOR_DELIVERY");
  assert.equal(riderProgress(0, 225_000), 0.5);
  assert.equal(orderStatus(0, null, 300_000), "DELIVERED");
  assert.equal(riderProgress(0, 900_000), 1);
});

test("distance and travel time agree", () => {
  const [here, north] = [{ lat: 12.968, lng: 77.587 }, { lat: 13.058, lng: 77.587 }]; // 0.09 degrees is 10 km in a straight line
  assert.ok(Math.abs(roadKm(here, north) - 13) < 0.1); // x 1.3 for real roads
  assert.equal(travelMinutes(here, north), 32); // at 25 km/h
  assert.equal(roadKm(here, here), 0);
});

test("each button is the dish that Genie named, with its own restaurant and price", () => {
  const d = (id: string, name: string, price: number, from: string) => ({ id, name, price, from });
  const dishes = [d("a", "Idli Sambar (Combo)", 343, "Chaat Hub 1"), d("b", "Masala Dosa (Combo)", 343, "Chaat Hub 1"), d("c", "Idli Sambar", 409, "Sweet Corner 85"),
    d("d", "Masala Dosa (Large)", 272, "Sweet Corner 85"), d("e", "Mysore Masala Dosa (Regular)", 272, "Sweet Corner 85"), d("f", "Mysore Masala Dosa (Combo)", 343, "Chaat Hub 1")];
  const ids = (reply: string) => dishesNamed(reply, dishes).map((x: any) => x.id).join("");
  assert.equal(ids("Here are some lunch options: Idli Sambar from Sweet Corner 85 for ₹409, Masala Dosa Large from Sweet Corner 85 for ₹272, or Idli Sambar Combo from Chaat Hub 1 for ₹343."), "cda");
  assert.equal(ids("Mysore Masala Dosa Regular from Sweet Corner 85 for ₹272 or Mysore Masala Dosa Combo from Chaat Hub 1 for ₹343."), "ef");
  assert.equal(ids("At Sweet Corner 85: Idli Sambar for ₹409, Masala Dosa Large for ₹272."), "cd");
  assert.equal(ids("Masala Dosa from Sweet Corner 85 for ₹999."), ""); // a price that no search returned gets no button
});
