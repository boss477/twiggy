// All commerce operations. The REST API and the MCP server both call these, so the rules can't be bypassed.
import {
  blockedReason, CANCEL_WINDOW_MS, CITIES, KNOWN_ALLERGENS, normaliseAllergens, orderStatus, riderProgress, roadKm, RuleError, secondConfirmationReasons, shareReasons, tasteOf, travelMinutes,
  unverifiableAllergens, withinHours, type Dish, type PastOrder, type User, MEALS,
} from "./rules";
import { groupOf, type Member } from "./group";
import { toEnglish } from "./hindi";

const CONFIRMATION_TTL_MS = 10 * 60_000;
const MAX_QUANTITY = 50;

type Restaurant = {
  id: string; name: string; city: string; cuisine: string; lat: number; lng: number;
  rating: number; open_hours: string; is_open: boolean; price_band: number;
};
type DishRow = Omit<Dish, "allergens" | "jain_friendly"> & { allergens: string; jain_friendly: number };

// `description` is deliberately never selected: some contain prompt injections, and it adds nothing beyond cuisine and city.
const RESTAURANT_COLUMNS = "id,name,city,cuisine,lat,lng,rating,open_hours,is_open,price_band";
const toDish = (r: DishRow): Dish => ({ ...r, allergens: JSON.parse(r.allergens), jain_friendly: !!r.jain_friendly });

async function getRestaurant(db: D1Database, id: string): Promise<Restaurant> {
  const row = await db.prepare(`SELECT ${RESTAURANT_COLUMNS} FROM restaurants WHERE id = ?`).bind(id).first<Restaurant>();
  if (!row) throw new RuleError("RESTAURANT_NOT_FOUND", `No restaurant has the id ${id}. Use search_restaurants.`);
  return { ...row, is_open: !!row.is_open };
}

function restaurantView(r: Restaurant, user: User) {
  return {
    id: r.id, name: r.name, city: r.city, cuisine: r.cuisine, rating: r.rating, price_band: r.price_band, is_open: r.is_open,
    open_hours: r.open_hours, within_open_hours: withinHours(r.open_hours, Date.now()), travel_minutes: travelMinutes(r, user),
    distance_km: Math.round(roadKm(r, user) * 10) / 10,
  };
}

function dishView(d: Dish, travel: number) {
  const { restaurant_id: _, ...rest } = d;
  return { ...rest, eta_minutes: d.prep_minutes + travel };
}

// ---------- Search and menu ----------

export type SearchFilters = {
  query?: string; cuisine?: string; veg_only?: boolean; max_price?: number; min_rating?: number;
  max_eta_minutes?: number; min_spice?: number; max_spice?: number; limit?: number;
  sort_by?: "rating" | "price" | "delivery_time";
};

// Models often search for "spicy food" or "light lunch". These words describe a dish but are never in its name.
const FILLER = new Set(["spicy", "light", "food", "dish", "dishe", "meal", "snack", ...Object.keys(MEALS), "something", "good", "best", "nice"]);

const CHEAP = new Set(["cheap", "cheaper", "cheapest", "sasta"]);
const FAST = new Set(["fast", "faster", "fastest", "quick", "quickest"]);

const words = (text: string) => text.toLowerCase().split(/[^\p{L}\p{M}\p{N}]+/u).filter(Boolean).map((w) => w.replace(/s$/, ""));

export async function searchRestaurants(db: D1Database, user: User, f: SearchFilters) {
  const [restaurants, dishes] = await db.batch([
    db.prepare(`SELECT ${RESTAURANT_COLUMNS} FROM restaurants WHERE city = ?`).bind(user.city),
    db.prepare("SELECT d.* FROM restaurants r JOIN dishes d ON d.restaurant_id = r.id WHERE r.city = ?").bind(user.city),
  ]);
  const menus = Map.groupBy((dishes.results as DishRow[]).map(toDish), (d) => d.restaurant_id);
  // "gluten-free" is a requirement too. No dish has it in its name.
  const freeOf: string[] = [];
  const query = toEnglish(f.query ?? "").replace(/([a-z]+)[\s-]free\b/gi, (phrase, food) => {
    const allergens = normaliseAllergens([food]).filter((a) => KNOWN_ALLERGENS.includes(a));
    freeOf.push(...allergens);
    return allergens.length ? "" : phrase;
  });
  const allWords = words(query);
  // These are requirements, not dish names. Taken literally, "vegan" matched nothing at all.
  const DIETS = ["veg", "vegetarian", "vegan", "jain"];
  const vegan = allWords.includes("vegan");
  const jain = allWords.includes("jain");
  const vegOnly = f.veg_only || DIETS.some((w) => allWords.includes(w));
  const queryWords = allWords.filter((w) => !FILLER.has(w) && !CHEAP.has(w) && !FAST.has(w) && !DIETS.includes(w));
  // "paneer for lunch" is about paneer. Only a meal on its own chooses the dishes.
  const meal = queryWords.length ? undefined : allWords.find((w) => Object.hasOwn(MEALS, w));
  const sortBy = f.sort_by ?? (allWords.some((w) => CHEAP.has(w)) ? "price" : allWords.some((w) => FAST.has(w)) ? "delivery_time" : "rating");
  const minSpice = f.min_spice ?? (allWords.includes("spicy") ? 3 : 0);
  let hiddenUnsafe = 0;
  let hiddenClosed = 0;

  const found = (restaurants.results as Restaurant[]).flatMap((row) => {
    const r = { ...row, is_open: !!row.is_open };
    if (f.cuisine && words(r.cuisine).join(" ") !== words(toEnglish(f.cuisine)).join(" ")) return [];
    if (f.min_rating && r.rating < f.min_rating) return [];

    const travel = travelMinutes(r, user);
    const matching = (menus.get(r.id) ?? []).filter((d) => {
      const haystack = words(`${d.name} ${r.name} ${r.cuisine}`);
      return queryWords.every((w) => haystack.some((h) => h.startsWith(w))) && (!meal || MEALS[meal].test(d.name)) &&
        (!vegOnly || d.veg_type === "veg") && (!vegan || !d.allergens.includes("dairy")) && (!jain || d.jain_friendly) && !freeOf.some((a) => d.allergens.includes(a)) &&
        d.price <= (f.max_price ?? Infinity) &&
        d.spice_level >= minSpice && d.spice_level <= (f.max_spice ?? 5) &&
        d.prep_minutes + travel <= (f.max_eta_minutes ?? Infinity);
    });
    if (!matching.length) return [];
    if (!r.is_open) { hiddenClosed++; return []; }

    const safe = matching.filter((d) => !blockedReason(user, d));
    hiddenUnsafe += matching.length - safe.length;
    if (!safe.length) return [];
    // Within one restaurant the travel time is the same, so preparation time decides.
    safe.sort((a, b) => (sortBy === "price" ? a.price - b.price : sortBy === "delivery_time" ? a.prep_minutes - b.prep_minutes : 0) || b.rating - a.rating);
    return [{ ...restaurantView(r, user), matching_dishes: safe.slice(0, 3).map((d) => dishView(d, travel)) }];
  });

  if (meal && !found.length) {
    const any: { restaurants: typeof found; city: string; total_found: number; notes: string[] } =
      await searchRestaurants(db, user, { ...f, query: toEnglish(f.query!).replace(new RegExp(Object.keys(MEALS).join("|"), "gi"), "") });
    return any.total_found ? { ...any, notes: [`None of these is a typical ${meal} dish, because no such dish fits. Tell the user.`, ...any.notes] } : any;
  }
  found.sort((a, b) => {
    const [x, y] = [a.matching_dishes[0], b.matching_dishes[0]]; // each restaurant's best dish for this sort
    return (sortBy === "price" ? x.price - y.price : sortBy === "delivery_time" ? x.eta_minutes - y.eta_minutes : 0) || b.rating - a.rating;
  });
  const notes: string[] = [];
  if (jain && found.length) notes.push("Every dish here is jain.");
  if (found.length === 1 && (f.cuisine || f.max_eta_minutes)) {
    // "No other shops?" needs a real answer, so look again without the time limit, or without the cuisine if there was no time limit.
    const wider: { restaurants: typeof found } = await searchRestaurants(db, user, { ...f, limit: 4, max_eta_minutes: undefined, cuisine: f.max_eta_minutes ? f.cuisine : undefined });
    const others = wider.restaurants.filter((r) => r.id !== found[0].id).map((r) => `${r.name} (${r.cuisine}: ${r.matching_dishes[0].name}, ₹${r.matching_dishes[0].price}, ${r.matching_dishes[0].eta_minutes} min)`);
    if (others.length) notes.push(`Only one restaurant fits every filter. If the user asks for other shops, never say there are none. Offer these, and say they don't fit the ${f.max_eta_minutes ? "time limit" : "cuisine"}: ${others.join("; ")}.`);
  }
  if (hiddenUnsafe) notes.push(`${hiddenUnsafe} matching dishes were hidden because of the user's diet or allergens.`);
  if (hiddenClosed) notes.push(`${hiddenClosed} matching restaurants are closed.`);
  if (!found.length) notes.push("Nothing suitable matched. Tell the user, and offer an alternative by relaxing one filter.");
  else notes.push("If the user asked to order and one of these fits, call add_to_cart now, then preview_order. Nothing is in the cart until you do.");
  return { city: user.city, total_found: found.length, restaurants: found.slice(0, f.limit ?? 5), notes };
}

export async function getMenu(db: D1Database, user: User, restaurantId: string) {
  const r = await getRestaurant(db, restaurantId);
  const { results } = await db.prepare("SELECT * FROM dishes WHERE restaurant_id = ? ORDER BY id").bind(r.id).all<DishRow>();
  const travel = travelMinutes(r, user);
  return {
    restaurant: restaurantView(r, user),
    dishes: results.map(toDish).map((d) => {
      const reason = blockedReason(user, d);
      return { ...dishView(d, travel), allowed: reason === null, blocked_reason: reason };
    }),
  };
}

// ---------- Cart ----------

/** The user's own cart, or everyone's carts together if they are in a group order. */
async function readCart(db: D1Database, user: User) {
  const group = await groupOf(db, user);
  const people: Member[] = group?.members ?? [{ ...user, name: "" }];
  const { results } = await db.prepare(
    `SELECT d.*, c.quantity, c.user_id FROM cart_items c JOIN dishes d ON d.id = c.dish_id
     WHERE c.user_id IN (SELECT value FROM json_each(?)) ORDER BY d.id, c.user_id`)
    .bind(JSON.stringify(people.map((p) => p.id))).all<DishRow & { quantity: number; user_id: string }>();
  const lines = results.map(({ quantity, user_id, ...row }) => ({ dish: toDish(row), quantity, eater: people.find((p) => p.id === user_id)! }));
  const restaurant = lines.length ? await getRestaurant(db, lines[0].dish.restaurant_id) : null;
  const total = lines.reduce((sum, l) => sum + l.dish.price * l.quantity, 0);
  const eta = restaurant && Math.max(...lines.map((l) => l.dish.prep_minutes)) + travelMinutes(restaurant, user);
  // Any change to the address, people, dishes, quantities or prices changes this string, which invalidates older confirmations.
  const snapshot = JSON.stringify([user.address, ...lines.map((l) => [l.eater.id, l.dish.id, l.quantity, l.dish.price])]);
  return { group, lines, restaurant, total, eta, snapshot };
}

export const viewCart = async (db: D1Database, user: User) => cartView(await readCart(db, user), user);

function cartView(cart: Awaited<ReturnType<typeof readCart>>, user: User) {
  return {
    restaurant: cart.restaurant && { id: cart.restaurant.id, name: cart.restaurant.name },
    items: cart.lines.map(({ dish, quantity, eater }) => ({
      dish_id: dish.id, name: dish.name, price: dish.price, quantity, line_total: dish.price * quantity,
      veg_type: dish.veg_type, spice_level: dish.spice_level,
      ...(eater.id !== user.id && { person: eater.name }), // only on dishes that belong to someone else
    })),
    total: cart.total, eta_minutes: cart.eta,
    ...(cart.group && { group: { you_are_host: cart.group.host_id === user.id, people: cart.group.members.map((m) => m.name) } }),
  };
}

async function cartAfterChange(db: D1Database, user: User) {
  const cart = await viewCart(db, user);
  // Models tend to skip the preview after an edit, so the tool result itself says what comes next.
  const next_step = cart.group && !cart.group.you_are_host
    ? "This is a group order. Tell the user what they have so far, and that the host will place the order. Do not call preview_order."
    : cart.items.length
    ? "Not ready to order. When the cart is final, call preview_order before replying to the user."
    : "The cart is empty. Add a dish before previewing.";
  return { ...cart, next_step };
}

export type CartChange = { dish_id: string; quantity?: number; mode?: "add" | "set" };

export async function addToCart(db: D1Database, user: User, { dish_id, quantity = 1, mode = "add" }: CartChange) {
  if (mode === "set" && quantity === 0) {
    await db.prepare("DELETE FROM cart_items WHERE user_id = ? AND dish_id = ?").bind(user.id, dish_id).run();
    return cartAfterChange(db, user);
  }
  if (quantity < 1) throw new RuleError("INVALID_QUANTITY", "Quantity must be at least 1. To remove a dish, use mode 'set' with quantity 0.");

  const row = await db.prepare("SELECT * FROM dishes WHERE id = ?").bind(dish_id).first<DishRow>();
  if (!row) throw new RuleError("DISH_NOT_FOUND", `No dish has the id ${dish_id}. Use search_restaurants or get_menu.`);
  const dish = toDish(row);
  const reason = blockedReason(user, dish);
  if (reason) throw new RuleError("DISH_BLOCKED", `${dish.name} ${reason}. It was not added. Offer a safe alternative.`);

  const restaurant = await getRestaurant(db, dish.restaurant_id);
  checkCanDeliver(restaurant, user);
  const cart = await readCart(db, user);
  if (cart.restaurant && cart.restaurant.id !== restaurant.id) {
    throw new RuleError("DIFFERENT_RESTAURANT",
      `The cart already has dishes from ${cart.restaurant.name}. An order can only have one restaurant. Remove those dishes first if the user agrees.`);
  }
  const current = cart.lines.find((l) => l.dish.id === dish.id && l.eater.id === user.id)?.quantity ?? 0;
  if ((mode === "add" ? current : 0) + quantity > MAX_QUANTITY) {
    throw new RuleError("INVALID_QUANTITY", `At most ${MAX_QUANTITY} of one dish can be ordered.`);
  }

  await db.prepare(
    `INSERT INTO cart_items VALUES (?,?,?) ON CONFLICT(user_id,dish_id)
     DO UPDATE SET quantity = ${mode === "add" ? "quantity + " : ""}excluded.quantity`)
    .bind(user.id, dish.id, quantity).run();
  return cartAfterChange(db, user);
}

function checkCanDeliver(r: Restaurant, user: User) {
  if (!r.is_open) throw new RuleError("RESTAURANT_CLOSED", `${r.name} is closed and can't take orders. Offer another restaurant.`);
  if (r.city !== user.city) throw new RuleError("OUT_OF_AREA", `${r.name} is in ${r.city}, but the user's address is in ${user.city}.`);
}

/** Re-checks everything, because the profile or restaurant may have changed since the dish was added. */
async function checkedCart(db: D1Database, user: User) {
  const cart = await readCart(db, user);
  if (!cart.restaurant || cart.eta === null) throw new RuleError("EMPTY_CART", "The cart is empty. Add a dish first.");
  if (cart.group && cart.group.host_id !== user.id) {
    throw new RuleError("ONLY_HOST_ORDERS", "This is a group order, so only its host can preview, order and pay. The user can still change their own dishes.");
  }
  checkCanDeliver(cart.restaurant, user);
  if (cart.lines.some((l) => l.dish.restaurant_id !== cart.restaurant!.id)) { // two friends can add at the same moment
    throw new RuleError("DIFFERENT_RESTAURANT", "The cart has dishes from two restaurants. An order can only have one, so remove some.");
  }
  for (const { dish, eater } of cart.lines) {
    const reason = blockedReason(eater, dish);
    // A friend's allergies are private, so the host only hears that the dish no longer fits.
    if (reason && eater.id !== user.id) throw new RuleError("DISH_BLOCKED", `${dish.name} no longer fits ${eater.name}'s diet or allergies. ${eater.name} has to remove it.`);
    if (reason) throw new RuleError("DISH_BLOCKED", `${dish.name} ${reason}. Remove it from the cart.`);
  }
  return { ...cart, restaurant: cart.restaurant, eta: cart.eta };
}

// ---------- Preview and order ----------

/** The host pays, so the whole total counts against the host's budget. Each friend's own dishes count against theirs. */
function askTwiceReasons(cart: Awaited<ReturnType<typeof checkedCart>>, user: User): string[] {
  const shares = (cart.group?.members ?? []).filter((m) => m.id !== user.id).map((m) => ({
    ...m, share: cart.lines.filter((l) => l.eater.id === m.id).reduce((sum, l) => sum + l.dish.price * l.quantity, 0),
  }));
  return [...secondConfirmationReasons(cart.total, user.budget), ...shareReasons(shares)];
}

export async function previewOrder(db: D1Database, user: User, maxTotal?: number) {
  const cart = await checkedCart(db, user);
  if (maxTotal !== undefined && cart.total > maxTotal) {
    throw new RuleError("OVER_MAX_TOTAL", `The cart total is ₹${cart.total}, above the limit of ₹${maxTotal} the user asked for. Suggest something cheaper.`);
  }
  const id = `conf_${crypto.randomUUID().slice(0, 13)}`; // short, because a model has to copy it. It only works for this user, once
  const expiresAt = Date.now() + CONFIRMATION_TTL_MS;
  await db.prepare("INSERT INTO confirmations (id,user_id,cart_snapshot,total,expires_at) VALUES (?,?,?,?,?)")
    .bind(id, user.id, cart.snapshot, cart.total, expiresAt).run();

  const warnings: string[] = [];
  if (!withinHours(cart.restaurant.open_hours, Date.now())) {
    warnings.push(`${cart.restaurant.name} usually serves ${cart.restaurant.open_hours}, which is outside the current time.`);
  }
  const unknown = unverifiableAllergens(user);
  if (unknown.length) warnings.push(`The menu has no data on ${unknown.join(", ")}, so Twiggy can't check for it.`);
  for (const m of cart.group?.members ?? []) {
    if (m.id !== user.id && unverifiableAllergens(m).length) warnings.push(`${m.name} has an allergy the menu has no data on, so Twiggy can't check for it.`);
  }
  const reasons = askTwiceReasons(cart, user);
  return {
    confirmation_id: id, expires_at: new Date(expiresAt).toISOString(), ...cartView(cart, user), address: user.address,
    needs_second_confirmation: reasons.length > 0, second_confirmation_reasons: reasons, warnings,
  };
}

export async function placeOrder(db: D1Database, user: User, confirmationId: string, confirmAgain = false) {
  const confirmation = await db.prepare("SELECT * FROM confirmations WHERE id = ? AND user_id = ?").bind(confirmationId, user.id)
    .first<{ cart_snapshot: string; expires_at: number; asked_again_at: number | null; used_at: number | null }>();
  if (!confirmation) throw new RuleError("INVALID_CONFIRMATION", "This confirmation id is not valid. Call preview_order and ask the user.");
  if (confirmation.used_at) throw new RuleError("CONFIRMATION_USED", "This confirmation id was already used for an order.");
  if (confirmation.expires_at <= Date.now()) throw new RuleError("CONFIRMATION_EXPIRED", "This confirmation id has expired. Call preview_order again.");

  const cart = await checkedCart(db, user);
  if (cart.snapshot !== confirmation.cart_snapshot) {
    throw new RuleError("CART_CHANGED", "The cart or the delivery address changed after the preview. Call preview_order again and show the user the new total and address.");
  }

  // The first attempt is always refused, even with confirm_again=true, so an agent can't skip the second question.
  const reasons = askTwiceReasons(cart, user);
  if (reasons.length && !(confirmation.asked_again_at && confirmAgain)) {
    await db.prepare("UPDATE confirmations SET asked_again_at = ? WHERE id = ?").bind(Date.now(), confirmationId).run();
    throw new RuleError("SECOND_CONFIRMATION_REQUIRED",
      `Not placed: ${reasons.join(" and ")}. Ask the user again. Only if they say yes, call place_order with the same confirmation_id and confirm_again=true.`);
  }

  // batch() is one transaction. The guarded INSERT and the UNIQUE confirmation_id stop two requests both ordering.
  const orderId = `ord_${crypto.randomUUID()}`;
  const now = Date.now();
  const ifPlaced = "EXISTS (SELECT 1 FROM orders WHERE id = ?)";
  const byDish = [...Map.groupBy(cart.lines, (l) => l.dish.id).values()]; // two friends can want the same dish
  const [placed] = await db.batch([
    db.prepare(
      `INSERT INTO orders (id,user_id,restaurant_id,confirmation_id,total,address,eta_minutes,placed_at)
       SELECT ?,?,?,id,?,?,?,? FROM confirmations WHERE id = ? AND user_id = ? AND used_at IS NULL AND expires_at > ?`)
      .bind(orderId, user.id, cart.restaurant.id, cart.total, user.address, cart.eta, now, confirmationId, user.id, now),
    ...byDish.map((lines) =>
      db.prepare(`INSERT INTO order_items SELECT ?,?,?,?,? WHERE ${ifPlaced}`)
        .bind(orderId, lines[0].dish.id, lines[0].dish.name, lines[0].dish.price, lines.reduce((n, l) => n + l.quantity, 0), orderId)),
    db.prepare(`UPDATE confirmations SET used_at = ? WHERE id = ? AND ${ifPlaced}`).bind(now, confirmationId, orderId),
    // Only the dishes in this order. One that a friend added a moment too late stays in their own cart.
    ...cart.lines.map((l) => db.prepare(`DELETE FROM cart_items WHERE user_id = ? AND dish_id = ? AND ${ifPlaced}`).bind(l.eater.id, l.dish.id, orderId)),
    ...["group_members", "order_groups"].map((table) => db.prepare(`DELETE FROM ${table} WHERE code = ? AND ${ifPlaced}`).bind(cart.group?.code ?? "", orderId)),
  ]);
  if (placed.meta.changes === 0) throw new RuleError("CONFIRMATION_USED", "This confirmation id was already used for an order.");
  return trackOrder(db, user, orderId);
}

// ---------- After ordering ----------

type OrderRow = {
  id: string; restaurant_id: string; restaurant_name: string; total: number; address: string;
  eta_minutes: number; placed_at: number; cancelled_at: number | null;
  city: string; lat: number; lng: number;
};
const ORDER_SELECT = "SELECT o.*, r.name AS restaurant_name, r.city, r.lat, r.lng FROM orders o JOIN restaurants r ON r.id = o.restaurant_id WHERE o.user_id = ?";

/** Without an id, tracks the user's latest order. */
export async function trackOrder(db: D1Database, user: User, orderId?: string) {
  const order = await db.prepare(`${ORDER_SELECT} ${orderId ? "AND o.id = ?" : ""} ORDER BY o.placed_at DESC LIMIT 1`)
    .bind(user.id, ...(orderId ? [orderId] : [])).first<OrderRow>();
  if (!order) throw new RuleError("ORDER_NOT_FOUND", "The user has no such order.");
  const { results: items } = await db.prepare("SELECT dish_id,name,price,quantity FROM order_items WHERE order_id = ?")
    .bind(order.id).all<{ dish_id: string; name: string; price: number; quantity: number }>();
  return {
    order_id: order.id, status: orderStatus(order.placed_at, order.cancelled_at, Date.now()),
    restaurant: { id: order.restaurant_id, name: order.restaurant_name }, items, total: order.total,
    address: order.address, eta_minutes: order.eta_minutes, placed_at: new Date(order.placed_at).toISOString(),
    // Every address counts as the centre of its city, as for the delivery time.
    route: { from: { lat: order.lat, lng: order.lng }, to: CITIES[order.city], rider_progress: riderProgress(order.placed_at, Date.now()) },
  };
}

export async function cancelOrder(db: D1Database, user: User, orderId: string) {
  const now = Date.now();
  const result = await db.prepare("UPDATE orders SET cancelled_at = ? WHERE id = ? AND user_id = ? AND cancelled_at IS NULL AND placed_at > ?")
    .bind(now, orderId, user.id, now - CANCEL_WINDOW_MS).run();
  const order = await trackOrder(db, user, orderId);
  if (result.meta.changes === 0) throw new RuleError("CANNOT_CANCEL", `The order is ${order.status}. Orders can only be cancelled before the restaurant starts preparing.`);
  return order;
}

/** The user's last few orders, so Genie can answer "my usual". */
export async function recentOrders(db: D1Database, user: User) {
  const { results } = await db.prepare(
    `SELECT r.name AS restaurant, group_concat(i.quantity || ' x ' || i.name || ' (' || i.dish_id || ')', ', ') AS items
     FROM orders o JOIN restaurants r ON r.id = o.restaurant_id JOIN order_items i ON i.order_id = o.id
     WHERE o.user_id = ? AND o.cancelled_at IS NULL GROUP BY o.id ORDER BY o.placed_at DESC LIMIT 5`)
    .bind(user.id).all<{ restaurant: string; items: string }>();
  return results;
}

/** What the user usually orders, from their last 20 orders. Null until there are enough. */
export async function getTaste(db: D1Database, user: User) {
  const { results } = await db.prepare(
    `SELECT r.cuisine, o.total, SUM(d.spice_level * i.quantity) * 1.0 / SUM(i.quantity) AS spice
     FROM orders o JOIN restaurants r ON r.id = o.restaurant_id JOIN order_items i ON i.order_id = o.id JOIN dishes d ON d.id = i.dish_id
     WHERE o.user_id = ? AND o.cancelled_at IS NULL GROUP BY o.id ORDER BY o.placed_at DESC LIMIT 20`)
    .bind(user.id).all<PastOrder>();
  return tasteOf(results);
}
