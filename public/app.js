// Genie's web page. All text from the server is added with textContent, never as HTML.
const $ = (selector) => document.querySelector(selector);
const STEPS = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"];
const STEP_LABELS = ["Placed", "Accepted", "Preparing", "On the way", "Delivered"];
const DIETS = { veg: "Vegetarian", jain: "Jain", eggetarian: "Eggetarian", nonveg: "Non-veg" };
let token = localStorage.getItem("twiggy_token");
let profile = null;
let busy = false;
let spoken = false; // true when the last message came from the microphone, so the reply is read aloud

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter((c) => c != null));
  return node;
}

async function api(path, method = "GET", body) {
  const response = await fetch(path, {
    method, headers: { ...(token && { Authorization: `Bearer ${token}` }) }, body: body && JSON.stringify(body),
  });
  if (response.status === 401 && token) { logout(); throw new Error("Please log in again."); }
  if (!response.ok) throw new Error((await response.json()).message);
  return response;
}
const json = async (...args) => (await api(...args)).json();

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
  token = newToken;
  localStorage.setItem("twiggy_token", token);
  await openApp();
}

function logout() {
  token = null;
  localStorage.removeItem("twiggy_token");
  $("#app").hidden = true;
  $("#welcome").hidden = false;
}

async function openApp() {
  profile = await json("/api/profile");
  $("#welcome").hidden = true;
  $("#app").hidden = false;
  const allergies = profile.allergens.length ? `, no ${profile.allergens.join(", ").replaceAll("_", " ")}` : "";
  $("#open-profile").textContent = `${DIETS[profile.diet]}${allergies} · ${profile.city}`;
  if (!$("#log").children.length) showStarters();
  showCart(await json("/api/cart"));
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
  await start((await json("/api/eval/token", "POST", { diet: "veg", allergens: ["peanut"], city: "Bengaluru" })).token);
});
$("#logout").addEventListener("click", () => { $("#log").replaceChildren(); logout(); });

$("#open-profile").addEventListener("click", () => {
  const fields = $("#fields").content.cloneNode(true);
  fields.querySelector("[name=city]").value = profile.city;
  fields.querySelector("[name=diet]").value = profile.diet;
  fields.querySelector("[name=address]").value = profile.address;
  fields.querySelector("[name=budget]").value = profile.budget ?? "";
  fields.querySelectorAll("[name=allergens]").forEach((box) => { box.checked = profile.allergens.includes(box.value); });
  $("#profile-fields").replaceChildren(fields);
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
  $("#mcp-token").value = token;
  $("#copy-token").textContent = "Copy token";
  $("#connect").showModal();
});
$("#copy-token").addEventListener("click", async () => { await navigator.clipboard.writeText(token); $("#copy-token").textContent = "Token copied"; });

// ---------- Cart ----------

function showCart(cart) {
  const bill = $("#bill");
  bill.classList.toggle("empty", !cart.items.length);
  if (!cart.items.length) {
    bill.replaceChildren(el("h2", { textContent: "Your cart is empty" }), el("p", { className: "muted", textContent: "Tell Genie what you want and the bill builds up here." }));
    return;
  }
  const change = (item, by) => async () => {
    if (busy) return;
    showCart(await json("/api/cart", "POST", { dish_id: item.dish_id, quantity: item.quantity + by, mode: "set" }));
    disableConfirm(); // the old preview no longer matches the cart
  };
  bill.replaceChildren(
    el("h2", { textContent: cart.restaurant.name }),
    el("ul", {}, ...cart.items.map((item) => el("li", {},
      el("span", { className: `mark ${item.veg_type}`, title: item.veg_type }),
      el("span", { textContent: item.name }), el("span", { textContent: `₹${item.line_total}` }),
      el("span", { className: "steps" },
        el("button", { textContent: "−", ariaLabel: `One less ${item.name}`, onclick: change(item, -1) }), item.quantity,
        el("button", { textContent: "+", ariaLabel: `One more ${item.name}`, onclick: change(item, 1) }))))),
    el("p", { className: "total" }, el("span", { textContent: "Total" }), el("span", { textContent: `₹${cart.total}` })),
    el("p", { className: "muted", textContent: `Arrives in about ${cart.eta_minutes} minutes` }));
}

// ---------- Chat ----------

const STARTERS = ["Something spicy under ₹300 in 30 minutes", "Light lunch for two", "Kuch meetha mangwa do, 200 ke andar", "My usual"];
function showStarters() {
  $("#log").replaceChildren(el("section", { className: "starters" },
    el("h2", { textContent: "What are you in the mood for?" }),
    el("div", {}, ...STARTERS.map((text) => el("button", { textContent: text, onclick: () => send(text) })))));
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
    el("strong", { textContent: `${preview.items.map((i) => `${i.quantity} × ${i.name}`).join(", ")} for ₹${preview.total}` }),
    el("span", { className: "muted", textContent: `From ${preview.restaurant.name} to ${preview.address}, about ${preview.eta_minutes} minutes` }),
    ...[...preview.second_confirmation_reasons.map((r) => `You'll be asked twice, because ${r}.`), ...preview.warnings].map((text) => el("span", { className: "note", textContent: text })),
    el("div", { className: "row" },
      el("button", { className: "primary", textContent: "Yes, order it", onclick: () => send("Yes, order it") }),
      el("button", { className: "quiet", textContent: "Not yet", onclick: () => send("No, not yet") })));
}

async function trackCard(orderId) {
  const items = STEP_LABELS.map((label) => el("li", { textContent: label }));
  const title = el("strong", { textContent: "Order placed" });
  const cancel = el("button", { className: "quiet", textContent: "Cancel order", onclick: async () => {
    try { update(await json(`/api/orders/${orderId}/cancel`, "POST")); } catch (e) { title.textContent = e.message; cancel.remove(); }
  } });
  function update(order) {
    const step = STEPS.indexOf(order.status);
    title.textContent = order.status === "CANCELLED" ? "Order cancelled" : `${order.restaurant.name}: ${STEP_LABELS[step]}`;
    items.forEach((item, i) => { item.classList.toggle("done", i <= step); item.classList.toggle("now", i === step); });
    if (step === -1 || step >= 2) cancel.remove();
  }
  $("#log").append(el("div", { className: "track" }, title, el("ol", {}, ...items), el("div", {}, cancel)));
  scrollDown();
  await readEvents(await api(`/api/orders/${orderId}/events`), update);
}

const scrollDown = () => { $("#log").scrollTop = $("#log").scrollHeight; };

async function send(text) {
  if (busy || !text.trim()) return;
  busy = true;
  $("#send").disabled = true;
  disableConfirm();
  $(".starters")?.remove();
  const trace = el("div", { className: "trace" });
  const say = el("p", { className: "say" });
  const reply = el("div", { className: "genie waiting" }, trace, say);
  $("#log").append(el("div", { className: "me" }, el("p", { textContent: text })), reply);
  scrollDown();

  const running = new Map();
  let preview = null;
  let order = null;
  let askAgain = false;
  try {
    await readEvents(await api("/api/chat", "POST", { message: text }), (event) => {
      if (event.type === "text") say.textContent = (say.textContent + event.text).replaceAll("**", "");
      if (event.type === "tool_start") {
        const row = el("details", {}, el("summary", { textContent: describeTool(event.name, event.args) }));
        running.set(event.id, { row, args: event.args });
        trace.append(row);
      }
      if (event.type === "tool_end") {
        const { row, args } = running.get(event.id);
        row.classList.toggle("refused", !event.ok);
        row.replaceChildren(el("summary", { textContent: `${describeTool(event.name, args, event.result)} (${event.ms} ms)` }), el("pre", { textContent: JSON.stringify(event.result, null, 2) }));
        if (event.name === "add_to_cart") preview = null;
        if (event.name === "preview_order" && event.ok) preview = event.result;
        if (event.result.error === "SECOND_CONFIRMATION_REQUIRED") askAgain = true;
        if (event.name === "place_order" && event.ok) { order = event.result; preview = null; }
      }
      if (event.type === "cart") showCart(event.cart);
      if (event.type === "error") say.textContent = event.message;
      scrollDown();
    });
  } catch (e) { say.textContent = e.message; }
  reply.classList.remove("waiting");
  if (preview) reply.append(confirmCard(preview));
  if (askAgain) reply.append(el("div", { className: "confirm" }, el("div", { className: "row" },
    el("button", { className: "primary", textContent: "Yes, I'm sure", onclick: () => send("Yes, I'm sure") }),
    el("button", { className: "quiet", textContent: "Not yet", onclick: () => send("No, not yet") }))));
  if (order) trackCard(order.order_id).catch(() => {});
  if (spoken) speak(say.textContent);
  spoken = false;
  busy = false;
  $("#send").disabled = false;
  scrollDown();
}

$("#composer").addEventListener("submit", (event) => {
  event.preventDefault();
  const text = $("#message").value;
  if (busy) return;
  $("#message").value = "";
  send(text);
});
$("#new-chat").addEventListener("click", async () => {
  if (busy) return;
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

if (token) openApp().catch(logout); else $("#welcome").hidden = false;
