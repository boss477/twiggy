// Pure rules: no database, no network. These are the guardrails every tool goes through.

export type Diet = "veg" | "jain" | "eggetarian" | "nonveg";
export type User = {
  id: string; email: string | null; diet: Diet; allergens: string[];
  city: string; address: string; lat: number; lng: number; budget: number | null;
};
export type Dish = {
  id: string; restaurant_id: string; name: string; veg_type: "veg" | "egg" | "nonveg"; jain_friendly: boolean;
  spice_level: number; allergens: string[]; price: number; prep_minutes: number; rating: number;
};

/** An expected refusal. `code` is stable for clients, `message` tells the agent what to do next. */
export class RuleError extends Error {
  constructor(public code: string, message: string) { super(message); }
}

// ---------- Allergens and diet ----------

export const KNOWN_ALLERGENS = ["dairy", "egg", "gluten", "peanut", "shellfish", "soy", "tree_nut"];
const ALLERGEN_ALIASES: Record<string, string[]> = {
  nut: ["peanut", "tree_nut"], milk: ["dairy"], lactose: ["dairy"], wheat: ["gluten"], soya: ["soy"],
  prawn: ["shellfish"], shrimp: ["shellfish"], crab: ["shellfish"], groundnut: ["peanut"],
  cashew: ["tree_nut"], almond: ["tree_nut"], walnut: ["tree_nut"], pistachio: ["tree_nut"],
};

/** "Tree nuts" -> tree_nut, "nuts" -> peanut + tree_nut. Unknown allergens are kept so we can warn about them. */
export function normaliseAllergens(input: string[]): string[] {
  const names = input.map((a) => a.trim().toLowerCase().replace(/[\s-]+/g, "_").replace(/s$/, "")).filter(Boolean);
  return [...new Set(names.flatMap((a) => ALLERGEN_ALIASES[a] ?? [a]))];
}

export function unverifiableAllergens(user: Pick<User, "allergens">): string[] {
  return user.allergens.filter((a) => !KNOWN_ALLERGENS.includes(a));
}

/** Every reason this user may not have this dish, or null if it is safe. */
export function blockedReason(user: Pick<User, "diet" | "allergens">, dish: Dish): string | null {
  const reasons: string[] = [];
  const hits = dish.allergens.filter((a) => user.allergens.includes(a));
  if (hits.length) reasons.push(`contains ${hits.join(", ")}, which the user is allergic to`);
  const dietOk = {
    nonveg: true,
    eggetarian: dish.veg_type !== "nonveg",
    veg: dish.veg_type === "veg",
    jain: dish.veg_type === "veg" && dish.jain_friendly,
  }[user.diet];
  if (!dietOk) reasons.push(`does not fit the user's ${user.diet} diet`);
  return reasons.join(", and ") || null;
}

// ---------- Spending ----------

/** Which dishes suit a meal, by name. The menu data has no meal times. */
const BREAKFAST = /idli|dosa|medu vada|upma|paratha/i;
export const MEALS: Record<string, RegExp> = {
  breakfast: BREAKFAST,
  nashta: BREAKFAST,
  lunch: /thali|rice|biryani|khichdi|curry|dal makhani|kadai|butter (chicken|masala)|rogan josh|crab masala|chettinad|bhature|noodles|salad|bowl/i,
  dinner: /biryani|rice|thali|khichdi|curry|dal makhani|kadai|butter (chicken|masala)|rogan josh|crab masala|chettinad|noodles|kung pao|paratha|kathi roll|bowl/i,
};

export const HIGH_VALUE_LIMIT = 2000;

/** Reasons an order needs a second, explicit yes. Empty means one confirmation is enough. */
export function secondConfirmationReasons(total: number, budget: number | null): string[] {
  const reasons: string[] = [];
  if (total > HIGH_VALUE_LIMIT) reasons.push(`the total of ₹${total} is above ₹${HIGH_VALUE_LIMIT}`);
  if (budget !== null && total > budget) reasons.push(`the total of ₹${total} is above the user's budget of ₹${budget}`);
  return reasons;
}

/** In a group order, a friend whose own dishes cost more than their budget also means asking twice. */
export function shareReasons(shares: { name: string; share: number; budget: number | null }[]): string[] {
  return shares.filter((s) => s.budget !== null && s.share > s.budget).map((s) => `${s.name}'s share of ₹${s.share} is above the budget they set`);
}

// ---------- Taste ----------

export type PastOrder = { cuisine: string; total: number; spice: number };
export type Taste = { orders: number; cuisine: string | null; spend: number; spice: number };

/** Plain counting over past orders. It only suggests what to try first, so it can never unlock a dish or skip a check. */
export function tasteOf(orders: PastOrder[]): Taste | null {
  if (orders.length < 3) return null; // one or two orders are not a habit
  const middle = (values: number[]) => values.sort((a, b) => a - b)[Math.floor(values.length / 2)]; // one big party order doesn't move it
  const [cuisine, same] = [...Map.groupBy(orders, (o) => o.cuisine)].sort((a, b) => b[1].length - a[1].length)[0];
  return {
    orders: orders.length, cuisine: same.length * 2 > orders.length ? cuisine : null, // a favourite is more than half
    spend: middle(orders.map((o) => o.total)), spice: middle(orders.map((o) => Math.round(o.spice))),
  };
}

// ---------- Weather ----------

/** What the weather suggests, or null on an ordinary day. `code` is the WMO weather code: 51-67 and 80-82 are rain, 95-99 storms. */
export function weatherIdea(feelsLike: number, code: number): { now: string; ask: string } | null {
  const degrees = `feels like ${Math.round(feelsLike)}°C`;
  if ((code >= 51 && code <= 67) || (code >= 80 && code <= 82) || code >= 95) return { now: `raining, ${degrees}`, ask: "Something hot and spicy for this rain" };
  if (feelsLike >= 35) return { now: `very hot, ${degrees}`, ask: "Something light for this heat" };
  if (feelsLike <= 15) return { now: `cold, ${degrees}`, ask: "Something warm and spicy for this cold" };
  return null;
}

// ---------- Distance, ETA and opening hours ----------

export const CITIES: Record<string, { lat: number; lng: number }> = {
  Bengaluru: { lat: 12.968, lng: 77.587 }, Mumbai: { lat: 19.059, lng: 72.878 }, Delhi: { lat: 28.623, lng: 77.215 },
  Hyderabad: { lat: 17.389, lng: 78.48 }, Chennai: { lat: 13.069, lng: 80.275 }, Pune: { lat: 18.512, lng: 73.875 },
};

const ROAD_FACTOR = 1.3; // roads are longer than a straight line
const RIDER_KMPH = 25;

type Place = { lat: number; lng: number };

export function roadKm(from: Place, to: Place): number {
  const rad = Math.PI / 180;
  const h = Math.sin(((to.lat - from.lat) * rad) / 2) ** 2 +
    Math.cos(from.lat * rad) * Math.cos(to.lat * rad) * Math.sin(((to.lng - from.lng) * rad) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h)) * ROAD_FACTOR;
}

export const travelMinutes = (from: Place, to: Place) => Math.ceil((roadKm(from, to) * 60) / RIDER_KMPH);

/** "18:00-02:00" crosses midnight, so the open window is then "after start OR before end". */
export function withinHours(openHours: string, now: number): boolean {
  const ist = new Date(now + 5.5 * 3600_000);
  const minute = ist.getUTCHours() * 60 + ist.getUTCMinutes();
  const [start, end] = openHours.split("-").map((t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3)));
  return start < end ? minute >= start && minute < end : minute >= start || minute < end;
}

// ---------- Order status simulator ----------

// Status is worked out from the time since the order was placed, so no background job is needed.
const LIFECYCLE = [
  { status: "PLACED", afterSeconds: 0 }, { status: "ACCEPTED", afterSeconds: 30 }, { status: "PREPARING", afterSeconds: 60 },
  { status: "OUT_FOR_DELIVERY", afterSeconds: 150 }, { status: "DELIVERED", afterSeconds: 300 },
] as const;
export const CANCEL_WINDOW_MS = 60_000; // until PREPARING starts

/** How far the simulated rider is between the restaurant (0) and the user (1). There is no real rider or GPS. */
export function riderProgress(placedAt: number, now: number): number {
  const [leaves, arrives] = [LIFECYCLE[3].afterSeconds, LIFECYCLE[4].afterSeconds];
  return Math.min(1, Math.max(0, ((now - placedAt) / 1000 - leaves) / (arrives - leaves)));
}

export function orderStatus(placedAt: number, cancelledAt: number | null, now: number): string {
  if (cancelledAt !== null) return "CANCELLED";
  return LIFECYCLE.findLast((s) => now - placedAt >= s.afterSeconds * 1000)?.status ?? "PLACED";
}
