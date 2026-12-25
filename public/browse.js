// The food-app side of the page: cuisines, filters, restaurant cards, menus and a normal checkout. No AI involved.
import { CUISINE_NAMES, cuisineArt, dishArt } from "./art.js";
import { $, el, foodMark, json, keepFocus, state } from "./core.js";
import { dishLabel } from "./group.js";

const QUICK = [["Under 30 min", "max_eta_minutes", 30], ["Rated 4+", "min_rating", 4], ["Dishes under ₹200", "max_price", 200], ["Spicy", "min_spice", 3]];
const filters = { cuisine: null, query: "", quick: new Set() };
let openMenuId = null;
let onCart = () => {};
let onOrder = () => {};

export function setUpBrowse(handlers) {
  ({ onCart, onOrder } = handlers);
  $("#find").addEventListener("submit", (event) => { event.preventDefault(); filters.query = $("#query").value.trim(); showHome(); });
}

export function toast(message, action) {
  $("#toast")?.remove();
  const box = el("div", { id: "toast", role: "status" }, el("span", { textContent: message }));
  if (action) box.append(el("button", { textContent: action.label, onclick: () => { box.remove(); action.run(); } }));
  document.body.append(box);
  setTimeout(() => box.remove(), 7000);
}

// ---------- Home ----------

export async function showHome() {
  openMenuId = null;
  const toggle = (run) => () => { run(); showHome(); };
  const list = el("div", { className: "cards" }, el("p", { className: "muted", textContent: "Finding food near you…" }));
  keepFocus($("#browse"), () => $("#browse").replaceChildren(
    el("h2", { textContent: "What's on your mind?" }),
    el("div", { className: "cuisines" }, ...CUISINE_NAMES.map((name) => {
      const button = el("button", { onclick: toggle(() => { filters.cuisine = filters.cuisine === name ? null : name; }) }, cuisineArt(name), el("span", { textContent: name }));
      button.setAttribute("aria-pressed", filters.cuisine === name);
      return button;
    })),
    el("div", { className: "chips" }, ...QUICK.map(([label, key]) => {
      const button = el("button", { textContent: label, onclick: toggle(() => { if (!filters.quick.delete(key)) filters.quick.add(key); }) });
      button.setAttribute("aria-pressed", filters.quick.has(key));
      return button;
    })),
    list, el("a", { className: "muted", href: "credits.html", textContent: "Photo credits" })), "h2");

  const params = new URLSearchParams({ limit: 20 });
  if (filters.cuisine) params.set("cuisine", filters.cuisine);
  if (filters.query) params.set("query", filters.query);
  for (const [, key, value] of QUICK) if (filters.quick.has(key)) params.set(key, value);
  const found = await json(`/api/restaurants?${params}`);
  const what = filters.query ? `for “${filters.query}”` : "with food you can eat";
  list.before(el("h2", { textContent: `${found.total_found} ${found.total_found === 1 ? "place" : "places"} in ${found.city} ${what}` }));
  list.replaceChildren(...found.restaurants.map(card));
  if (!found.restaurants.length) {
    list.append(el("div", { className: "nothing" },
      el("p", { textContent: found.notes[0]?.startsWith("Nothing") ? "Nothing matches these filters." : found.notes[0] }),
      el("button", { className: "primary", textContent: "Clear filters", onclick: toggle(() => { filters.cuisine = null; filters.query = ""; filters.quick.clear(); $("#query").value = ""; }) })));
  }
}

const rating = (value) => el("span", { className: "rating", textContent: `★ ${value.toFixed(1)}` });

function card(r) {
  const fastest = Math.min(...r.matching_dishes.map((d) => d.eta_minutes));
  return el("button", { className: "card-r", onclick: () => showMenu(r.id) },
    el("span", { className: "photo" }, dishArt(r.matching_dishes[0].name),
      el("span", { className: "from", textContent: `Dishes from ₹${Math.min(...r.matching_dishes.map((d) => d.price))}` })),
    el("strong", { textContent: r.name }),
    el("span", { className: "facts" }, rating(r.rating), `${fastest} min`),
    el("span", { className: "muted", textContent: r.cuisine }),
    r.within_open_hours ? null : el("span", { className: "late", textContent: `Usually open ${r.open_hours}` }));
}

// ---------- Menu ----------

export async function showMenu(id) {
  const { restaurant: r, dishes } = await json(`/api/restaurants/${id}/menu`);
  openMenuId = id;
  const safe = dishes.filter((d) => d.allowed);
  const blocked = dishes.filter((d) => !d.allowed);
  keepFocus($("#browse"), () => $("#browse").replaceChildren(
    el("button", { className: "quiet back", textContent: "← All restaurants", onclick: showHome }),
    el("div", { className: "place" }, el("h2", { textContent: r.name }), el("p", { className: "facts" }, rating(r.rating), `${r.cuisine} · open ${r.open_hours}`),
      r.is_open ? null : el("p", { className: "late", textContent: "Closed. Not taking orders." })),
    el("div", { className: "menu" }, ...safe.map((d) => dishRow(d, r))),
    blocked.length ? el("details", { className: "blocked" },
      el("summary", { textContent: `${blocked.length} dishes hidden because of your diet or allergies` }),
      ...blocked.map((d) => el("p", {}, el("strong", { textContent: d.name }), ` ${d.blocked_reason.replace("the user is", "you are").replace("the user's", "your").replaceAll("_", " ")}`))) : ""), ".back");
  $("#browse").scrollTop = 0;
  refreshSteppers();
}

function dishRow(d, r) {
  return el("article", { className: "dish" },
    el("div", {}, foodMark(d.veg_type), el("h3", { textContent: d.name }),
      el("p", { className: "price", textContent: `₹${d.price}` }),
      el("p", { className: "muted", textContent: `★ ${d.rating.toFixed(1)} · ${d.eta_minutes} min · ${["No spice", "Mild", "Mild", "Medium", "Hot", "Very hot"][d.spice_level]}` }),
      d.allergens.length ? el("p", { className: "muted", textContent: `Contains ${d.allergens.join(", ").replaceAll("_", " ")}` }) : null),
    el("div", { className: "buy" }, dishArt(d.name), r.is_open ? Object.assign(el("div", { className: "add" }), { dish: d }) : null));
}

/** Shows ADD, or − 2 + when the dish is in the cart. Runs whenever the cart changes, also when Genie changes it. */
export function refreshSteppers() {
  document.querySelectorAll(".add").forEach((box) => {
    const quantity = state.cart?.items.find((i) => i.dish_id === box.dish.id && !i.person)?.quantity ?? 0;
    const set = (n) => () => setQuantity(box.dish.id, n);
    box.classList.toggle("active", quantity > 0);
    keepFocus(box, () => box.replaceChildren(...(quantity
      ? [el("button", { textContent: "−", ariaLabel: `One less ${box.dish.name}`, onclick: set(quantity - 1) }), el("span", { textContent: quantity }),
        el("button", { textContent: "+", ariaLabel: `One more ${box.dish.name}`, onclick: set(quantity + 1) })]
      : [el("button", { textContent: "ADD", ariaLabel: `Add ${box.dish.name}`, onclick: set(1) })])), "button:last-child");
  });
}

export async function setQuantity(dish_id, quantity) {
  if (state.busy) return toast("Genie is working on your cart. Try again in a moment.");
  try {
    onCart(await json("/api/cart", "POST", { dish_id, quantity, mode: "set" }));
  } catch (error) {
    const shared = state.cart.items.some((i) => i.person); // friends' dishes can't be cleared from here
    if (error.code !== "DIFFERENT_RESTAURANT" || shared) return toast(error.message);
    toast(`Your cart has dishes from ${state.cart.restaurant.name}. An order can only have one restaurant.`, { label: "Start a new cart", run: async () => {
      for (const item of state.cart.items) await json("/api/cart", "POST", { dish_id: item.dish_id, quantity: 0, mode: "set" });
      await setQuantity(dish_id, quantity);
    } });
  }
}

// ---------- Checkout: the same preview and confirmation rules as the MCP tools ----------

export async function checkout() {
  let preview;
  try { preview = await json("/api/orders/preview", "POST", {}); } catch (error) { return toast(error.message); }
  const dialog = $("#checkout");
  const note = el("p", { className: "form-error", role: "alert" });
  const button = el("button", { type: "button", className: "primary", textContent: `Place order for ₹${preview.total}` });
  let sure = false;
  button.onclick = async () => {
    button.disabled = true;
    try {
      const order = await json("/api/orders", "POST", { confirmation_id: preview.confirmation_id, confirm_again: sure });
      dialog.close();
      onOrder(order);
    } catch (error) {
      button.disabled = false;
      if (error.code === "SECOND_CONFIRMATION_REQUIRED") {
        sure = true;
        note.textContent = `Please check: ${preview.second_confirmation_reasons.join(", and ")}.`;
        button.textContent = `Yes, I'm sure. Pay ₹${preview.total}`;
      } else note.textContent = error.message;
    }
  };
  dialog.replaceChildren(el("form", { method: "dialog" }, el("h2", { textContent: "Check your order" }),
    el("p", { textContent: `${preview.items.map(dishLabel).join(", ")} from ${preview.restaurant.name}` }),
    el("p", { className: "muted", textContent: `To ${preview.address}, in about ${preview.eta_minutes} minutes` }),
    ...preview.warnings.map((w) => el("p", { className: "late", textContent: w })), note,
    el("div", { className: "row" }, el("button", { className: "quiet", textContent: "Go back" }), button)));
  dialog.showModal();
}
