// Genie's web page: accounts, cart, chat and voice. Browsing and checkout are in browse.js.
import { checkout, refreshSteppers, setQuantity, setUpBrowse, showHome, toast } from "./browse.js";
import { routeMap } from "./map.js";
import { $, api, el, icon, foodMark, json, keepFocus, state } from "./core.js";
import { dishLabel, forgetGroup, groupPanel, openInvite, setUpGroups } from "./group.js";

const STEPS = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"];
const STEP_LABELS = ["Placed", "Accepted", "Preparing", "On the way", "Delivered"];
const STEP_ICONS = ["receipt", "shop", "pot", "bike", "home"];
/** The prompt says never to show ids, but the model sometimes reads out the order id. */
const withoutIds = (text) => text.replace(/(your )?(order|confirmation) id( is|:)?\s*(ord|conf)_[\w-]*\.?|\(?\b(ord|conf)_[\w-]*\)?/gi, "");
const DIETS = { veg: "Vegetarian", jain: "Jain", eggetarian: "Eggetarian", nonveg: "Non-veg" };
let spoken = false; // true when the last message came from the microphone, so the reply is read aloud

/** Calls onEvent for each server-sent event. fetch is used because EventSource can't send a token. */
async function readEvents(response, onEvent) {
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  for (let part = await reader.read(); !part.done; part = await reader.read()) {
    buffer += part.value;
    const events = buffer.split("\n\n");
    buffer = events.pop();
    for (const event of events) if (event.startsWith("data:")) onEvent(JSON.parse(event.slice(5)));
  }
}

// ---------- Accounts ----------

function readProfile(form) {
  const data = new FormData(form);
  return {
    city: data.get("city"), diet: data.get("diet"), allergens: data.getAll("allergens"),
    address: data.get("address") || undefined, budget: Number(data.get("budget")) || null,
  };
}

async function start(newToken) {
  state.token = newToken;
  localStorage.setItem("twiggy_token", newToken);
  await openApp();
}

function logout() {
  state.token = null;
  forgetGroup();
  $("#demo").textContent = "Try it without an account";
  localStorage.removeItem("twiggy_token");
  $("#app").hidden = true;
  $("#welcome").hidden = false;
}

async function openApp() {
  state.profile = await json("/api/profile");
  $("#welcome").hidden = true;
  $("#app").hidden = false;
  const allergies = state.profile.allergens.length ? `, no ${state.profile.allergens.join(", ").replaceAll("_", " ")}` : "";
  $("#open-profile").textContent = `${DIETS[state.profile.diet]}${allergies} · ${state.profile.city}`;
  showCart(await json("/api/cart"));
  if (!$("#log").children.length) await restoreChat();
  await showHome();
}

let mode = "login";
document.querySelectorAll("[data-mode]").forEach((button) => button.addEventListener("click", () => {
  mode = button.dataset.mode;
  document.querySelectorAll("[data-mode]").forEach((b) => b.setAttribute("aria-pressed", b === button));
  $("#signup-fields").hidden = mode === "login";
  $("#signup-fields").replaceChildren(...(mode === "signup" ? [$("#fields").content.cloneNode(true)] : []));
  $("#auth-submit").textContent = mode === "login" ? "Log in" : "Create account";
}));

$("#auth").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.target;
  const error = form.querySelector(".form-error");
  error.textContent = "";
  const account = { email: form.email.value, password: form.password.value };
  try {
    await start((await json(`/api/${mode}`, "POST", mode === "signup" ? { ...account, ...readProfile(form) } : account)).token);
    form.reset();
  } catch (e) { error.textContent = e.message; }
});

$("#demo").addEventListener("click", async () => {
  $("#offline").textContent = "";
  $("#demo").disabled = true;
  try {
    await (state.token ? openApp() : start((await json("/api/eval/token", "POST", { diet: "veg", allergens: ["peanut"], city: "Bengaluru" })).token));
  } catch (e) { $("#offline").textContent = e.message; }
  $("#demo").disabled = false;
});
$("#logout").addEventListener("click", () => { $("#log").replaceChildren(); logout(); });
document.addEventListener("logged-out", logout);

$("#open-profile").addEventListener("click", async () => {
  state.profile = await json("/api/profile").catch(() => state.profile); // a new order may have changed the taste
  const fields = $("#fields").content.cloneNode(true);
  fields.querySelector("[name=city]").value = state.profile.city;
  fields.querySelector("[name=diet]").value = state.profile.diet;
  fields.querySelector("[name=address]").value = state.profile.address;
  fields.querySelector("[name=budget]").value = state.profile.budget ?? "";
  fields.querySelectorAll("[name=allergens]").forEach((box) => { box.checked = state.profile.allergens.includes(box.value); });
  const { taste } = state.profile;
  const heat = taste && ["no spice", "mild", "mild", "medium spice", "hot", "very hot"][taste.spice];
  const about = taste && el("p", { className: "muted", textContent: `From your last ${taste.orders} orders: ${taste.cuisine ? `mostly ${taste.cuisine}, ` : ""}about ₹${taste.spend} an order, ${heat}. Genie uses this to choose what to suggest first.` });
  $("#profile-fields").replaceChildren(...(about ? [about] : []), fields);
  $("#profile").showModal();
});
$("#profile form").addEventListener("submit", async (event) => {
  if (event.submitter.value !== "save") return;
  event.preventDefault();
  try {
    await api("/api/profile", "PUT", readProfile(event.target));
    $("#profile").close();
    await openApp();
  } catch (e) { event.target.querySelector(".form-error").textContent = e.message; }
});

$("#open-connect").addEventListener("click", () => {
  $("#mcp-url").value = `${location.origin}/mcp`;
  $("#mcp-token").value = state.token;
  $("#copy-token").textContent = "Copy token";
  $("#connect").showModal();
});
$("#copy-token").addEventListener("click", async () => { await navigator.clipboard.writeText(state.token); $("#copy-token").textContent = "Token copied"; });

// ---------- Cart ----------

function showCart(cart) {
  state.cart = cart;
  refreshSteppers();
  keepFocus($("#bill"), () => drawBill(cart), "h2");
}

function drawBill(cart) {
  const count = cart.items.reduce((n, i) => n + i.quantity, 0);
  $("#cart-count").textContent = count || "";
  const bill = $("#bill");
  if (!count) {
    bill.replaceChildren(el("h2", { textContent: "Your cart is empty" }), el("p", { className: "muted", textContent: "Add a dish, or tell Genie what you want." }), groupPanel(cart));
    return;
  }
  bill.replaceChildren(
    el("h2", { textContent: cart.restaurant.name }),
    el("ul", {}, ...cart.items.map((item) => el("li", {},
      foodMark(item.veg_type),
      el("span", { textContent: item.name }), el("span", { textContent: `₹${item.line_total}` }),
      item.person ? el("span", { className: "steps muted", textContent: `${item.quantity} for ${item.person}` }) : el("span", { className: "steps" },
        el("button", { textContent: "−", ariaLabel: `One less ${item.name}`, onclick: () => setQuantity(item.dish_id, item.quantity - 1) }), item.quantity,
        el("button", { textContent: "+", ariaLabel: `One more ${item.name}`, onclick: () => setQuantity(item.dish_id, item.quantity + 1) }))))),
    el("p", { className: "total" }, el("span", { textContent: "Total" }), el("span", { textContent: `₹${cart.total}` })),
    el("p", { className: "muted", textContent: `Arrives in about ${cart.eta_minutes} minutes` }),
    ...(cart.group?.you_are_host === false ? [] : [el("button", { className: "primary", textContent: "Check out", onclick: checkout })]), // only the host orders
    groupPanel(cart));
}

const onCart = (cart) => { showCart(cart); disableConfirm(); }; // an earlier preview in the chat no longer matches
setUpGroups({ onCart });
setUpBrowse({
  onCart,
  onOrder: async (order) => {
    showCart(await json("/api/cart"));
    disableConfirm();
    showTab("genie");
    $(".starters")?.remove();
    trackCard(order.order_id).catch(() => {});
  },
});

// On a phone only one of Home, Genie and Cart is visible. On a wide screen all three are.
function showTab(name) {
  if (name === "genie") showGenie(true);
  $("#app").dataset.tab = name;
  document.querySelectorAll("[data-go]").forEach((b) => b.setAttribute("aria-pressed", b.dataset.go === name));
}
document.querySelectorAll("[data-go]").forEach((b) => b.addEventListener("click", () => showTab(b.dataset.go)));

/** On a wide screen Genie can be closed, which gives its space to the restaurants. The chat is kept. */
function showGenie(open) {
  $("#app").classList.toggle("no-genie", !open);
  $("#open-genie").hidden = open;
}
$("#close-genie").addEventListener("click", () => { showGenie(false); $("#open-genie").focus(); });
$("#open-genie").addEventListener("click", () => { showGenie(true); scrollDown(); $("#message").focus(); });

// ---------- Chat ----------

const STARTERS = ["Something spicy under ₹300 in 30 minutes", "Light lunch for two", "Kuch meetha mangwa do, 200 ke andar", "My usual"];
const starter = (text) => el("button", { textContent: text, onclick: () => send(text) });
function showStarters() {
  $("#log").replaceChildren(el("section", { className: "starters" },
    el("img", { src: "genie.svg", alt: "", width: 96, height: 96 }), el("h2", { textContent: "Tell Genie what you feel like" }),
    el("div", {}, ...STARTERS.map(starter))));
  // Added when it arrives. On an ordinary day, or if the weather service is down, nothing is added.
  json("/api/weather").then(({ weather }) => {
    if (weather) $(".starters div")?.prepend(starter(weather.ask));
  }).catch(() => {});
}

function describeTool(name, args, result) {
  const details = Object.entries(args).filter(([key, v]) => v != null && key !== "confirmation_id").map(([k, v]) => `${k}=${v}`).join(" ");
  if (!result) return `${name} ${details} …`;
  if (result.error) return `${name} ${details} → refused: ${result.error}`;
  const outcome = {
    search_restaurants: () => `${result.total_found} restaurants`, get_menu: () => `${result.dishes.length} dishes`,
    place_order: () => "order placed", track_order: () => result.status, cancel_order: () => result.status,
  }[name] ?? (() => `₹${result.total}`);
  return `${name} ${details} → ${outcome()}`;
}

function disableConfirm() { document.querySelectorAll(".confirm button").forEach((b) => { b.disabled = true; }); }

function confirmCard(preview) {
  return el("div", { className: "confirm" },
    el("strong", { textContent: `${preview.items.map(dishLabel).join(", ")} for ₹${preview.total}` }),
    el("span", { className: "muted", textContent: `From ${preview.restaurant.name} to ${preview.address}, about ${preview.eta_minutes} minutes` }),
    ...[...preview.second_confirmation_reasons.map((r) => `You'll be asked twice, because ${r}.`), ...preview.warnings].map((text) => el("span", { className: "note", textContent: text })),
    el("div", { className: "row" },
      el("button", { className: "primary", textContent: "Yes, order it", onclick: () => send("Yes, order it") }),
      el("button", { className: "quiet", textContent: "Not yet", onclick: () => send("No, not yet") })));
}

async function trackCard(orderId) {
  const items = STEP_LABELS.map((label, i) => el("li", {}, icon(STEP_ICONS[i]), label));
  const title = el("strong", { textContent: "Order placed" });
  const arrival = el("p", { className: "arrival" });
  const route = el("p", { className: "route" });
  const cancel = el("button", { className: "quiet", textContent: "Cancel order", onclick: async () => {
    try { update(await json(`/api/orders/${orderId}/cancel`, "POST")); } catch (e) { title.textContent = e.message; cancel.remove(); }
  } });
  let map;
  function update(order) {
    const step = STEPS.indexOf(order.status);
    if (order.status === "CANCELLED") map?.box.remove();
    else {
      if (!map) arrival.after((map = routeMap(order.route)).box);
      map.move(order.route.rider_progress);
    }
    title.textContent = order.status === "CANCELLED" ? "Order cancelled" : `${order.restaurant.name}: ${STEP_LABELS[step]}`;
    items.forEach((item, i) => { item.classList.toggle("done", i <= step); item.classList.toggle("now", i === step); });
    const time = new Date(Date.parse(order.placed_at) + order.eta_minutes * 60_000).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" });
    arrival.replaceChildren(...(order.status === "CANCELLED" ? [] : order.status === "DELIVERED" ? [icon("home"), "Delivered. Enjoy your food!"] : [icon("clock"), `Arriving by ${time}`]));
    route.replaceChildren(el("span", {}, icon("shop"), order.restaurant.name), el("span", {}, icon("home"), order.address));
    if (step === -1 || step >= 2) cancel.remove();
  }
  $("#log").append(el("div", { className: "track" }, title, arrival, el("ol", {}, ...items), route,
    el("p", { className: "muted", textContent: "This is a demo: the rider is simulated, and the steps finish in about 5 minutes." }), el("div", {}, cancel)));
  scrollDown();
  let first = true;
  await readEvents(await api(`/api/orders/${orderId}/events`), (order) => { update(order); if (first) scrollDown(); first = false; });
}

const scrollDown = () => { $("#log").scrollTop = $("#log").scrollHeight; };

/** Adds one exchange to the chat. Live replies and saved ones both go through here, so they look the same. */
function addTurn(text) {
  const trace = el("div", { className: "trace" });
  const say = el("p", { className: "say" });
  const reply = el("div", { className: "genie waiting", ariaBusy: "true", tabIndex: -1 }, trace, say);
  $("#log").append(el("div", { className: "me" }, el("p", { textContent: text })), reply);
  const running = new Map();
  let raw = "";
  const turn = { reply, say, preview: null, order: null, askAgain: false, changed: false, dishes: [] };

  turn.show = (event) => {
    if (event.type === "text") say.textContent = withoutIds((raw += event.text).replaceAll("**", ""));
    if (event.type === "retract") say.textContent = raw = "";
    if (event.type === "error") say.textContent = event.message;
    if (event.type === "tool_start") {
      const row = el("details", {}, el("summary", { textContent: describeTool(event.name, event.args) }));
      running.set(event.id, { row, args: event.args });
      trace.append(row);
    }
    if (event.type === "tool_end") {
      const { row, args } = running.get(event.id);
      const time = event.ms === undefined ? "" : ` (${event.ms} ms)`;
      row.classList.toggle("refused", !event.ok);
      row.replaceChildren(el("summary", { textContent: describeTool(event.name, args, event.result) + time }), el("pre", { textContent: JSON.stringify(event.result, null, 2) }));
      if (event.name === "add_to_cart") { turn.preview = null; turn.changed ||= event.ok; }
      if (event.name === "search_restaurants" && event.ok) turn.dishes.push(...event.result.restaurants.flatMap((r) => r.matching_dishes.map((d) => ({ ...d, from: r.name }))));
      if (event.name === "preview_order" && event.ok) turn.preview = event.result;
      if (event.result.error === "SECOND_CONFIRMATION_REQUIRED") turn.askAgain = true;
      if (event.name === "place_order" && event.ok) Object.assign(turn, { order: event.result, preview: null });
    }
  };
  turn.finish = ({ buttons, track }) => {
    reply.classList.remove("waiting");
    reply.ariaBusy = "false"; // screen readers wait for this, so they read the whole reply once
    if (buttons && turn.preview) reply.append(confirmCard(turn.preview));
    if (buttons && !turn.changed && !turn.preview) reply.append(picks(turn));
    if (buttons && turn.askAgain) reply.append(el("div", { className: "confirm" }, el("div", { className: "row" },
      el("button", { className: "primary", textContent: "Yes, I'm sure", onclick: () => send("Yes, I'm sure") }),
      el("button", { className: "quiet", textContent: "Not yet", onclick: () => send("No, not yet") }))));
    if (track && turn.order) trackCard(turn.order.order_id).catch(() => {});
  };
  return turn;
}

/** When Genie recommends dishes and leaves the cart alone, each dish it named gets a button. */
function picks({ dishes, say }) {
  const text = say.textContent.toLowerCase();
  const named = new Map();
  for (const d of dishes) {
    const name = d.name.replace(/ \(.*\)$/, "");
    if (text.includes(name.toLowerCase()) && text.includes(d.from.toLowerCase()) && text.includes(`₹${d.price}`) && !named.has(name)) named.set(name, d);
  }
  const inOrder = [...named].sort(([a], [b]) => text.indexOf(a.toLowerCase()) - text.indexOf(b.toLowerCase())); // so "the first one" means the first button
  return el("div", { className: "picks" }, ...inOrder.slice(0, 4).map(([name, d]) =>
    el("button", { onclick: () => send(`${d.name} from ${d.from}`) }, el("strong", { textContent: name }), el("span", { className: "muted", textContent: `₹${d.price} · ${d.eta_minutes} min · ${d.from}` }))));
}

/** After a page reload, shows the conversation the server remembers. */
async function restoreChat() {
  const { turns } = await json("/api/chat");
  if (!turns.length) return showStarters();
  const shown = turns.map(({ user, events }) => { const turn = addTurn(user); events.forEach(turn.show); return turn; });
  const lastOrder = shown.findLast((turn) => turn.order);
  shown.forEach((turn) => {
    if (!turn.say.textContent) turn.say.textContent = "Genie couldn't answer this one.";
    // Offer "Yes" again only if the server would still accept it: newest turn, not expired, and the same cart.
    const items = (list) => JSON.stringify(list.map((i) => [i.dish_id, i.quantity, i.person]));
    const { preview } = turn;
    const stillValid = preview ? Date.parse(preview.expires_at) > Date.now() && items(preview.items) === items(state.cart.items) : !turn.askAgain || state.cart.items.length > 0;
    turn.finish({ buttons: turn === shown.at(-1) && stillValid, track: false });
  });
  if (lastOrder) trackCard(lastOrder.order.order_id).catch(() => {});
  scrollDown();
}

async function send(text) {
  if (state.busy || !text.trim()) return;
  state.busy = true;
  $("#send").disabled = true;
  const usedButton = document.activeElement.closest(".confirm, .starters, .picks");
  disableConfirm();
  document.querySelectorAll(".starters, .picks").forEach((box) => box.remove());
  const turn = addTurn(text);
  if (usedButton) turn.reply.focus({ preventScroll: true }); // that button is gone now
  scrollDown();
  try {
    await readEvents(await api("/api/chat", "POST", { message: text }), (event) => {
      turn.show(event);
      if (event.type === "cart") showCart(event.cart);
      scrollDown();
    });
  } catch (e) { turn.say.textContent = e.code ? e.message : ""; } // no code: the connection broke halfway
  if (!turn.say.textContent) turn.say.textContent = "That reply was cut off. Your cart is safe, so please try again.";
  turn.finish({ buttons: true, track: true });
  if (spoken) speak(turn.say.textContent);
  spoken = false;
  state.busy = false;
  $("#send").disabled = false;
  scrollDown();
}

$("#composer").addEventListener("submit", (event) => {
  event.preventDefault();
  const text = $("#message").value;
  if (state.busy) return;
  $("#message").value = "";
  send(text);
});
$("#new-chat").addEventListener("click", async () => {
  if (state.busy) return;
  await api("/api/chat", "DELETE");
  showStarters();
});

// ---------- Voice, using the browser's own speech features ----------

const Recognition = window.SpeechRecognition ?? window.webkitSpeechRecognition;
if (Recognition) {
  const mic = $("#mic");
  const recognition = new Recognition();
  recognition.lang = "en-IN";
  mic.hidden = false;
  mic.addEventListener("click", () => (mic.getAttribute("aria-pressed") === "true" ? recognition.stop() : recognition.start()));
  recognition.onstart = () => mic.setAttribute("aria-pressed", "true");
  recognition.onend = () => mic.setAttribute("aria-pressed", "false");
  recognition.onresult = (event) => { spoken = true; send(event.results[0][0].transcript); };
}
function speak(text) {
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = "en-IN";
  speechSynthesis.speak(utterance);
}

/** A friend opened a shared link. Guests give only a diet and allergies: the city comes from the group. */
async function followInvite() {
  const invited = new URLSearchParams(location.search).get("group");
  if (!invited) return;
  history.replaceState(null, "", location.pathname);
  await openInvite(invited, {
    fields: (city) => {
      const fields = el("div", { className: "guest" }, $("#fields").content.cloneNode(true));
      fields.querySelector("[name=city]").value = city;
      for (const name of ["city", "address"]) fields.querySelector(`[name=${name}]`).closest("label").hidden = true;
      return fields;
    },
    signIn: async (form) => { await start((await json("/api/eval/token", "POST", readProfile(form))).token); },
    done: async () => { await openApp(); showTab("home"); },
  }).catch((e) => toast(e.message));
}

// A failed request must not log anyone out: only the server's 401 does that (see "logged-out").
if (state.token) {
  openApp().then(followInvite, (e) => {
    if (!state.token) return;
    $("#offline").textContent = e.message;
    $("#demo").textContent = "Try again";
    $("#welcome").hidden = false;
  });
} else {
  $("#welcome").hidden = false;
  followInvite();
}
