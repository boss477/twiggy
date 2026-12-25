// Group orders: start one, share its link, join from the link, and keep the shared cart up to date.
import { toast } from "./browse.js";
import { $, api, el, json, state } from "./core.js";

const POLL_MS = 4000;
let onCart = () => {};
let code = null; // only needed to show the link

/** "2 × Masala Dosa (Asha)". Dishes without a person are the user's own. */
export const dishLabel = (item) => `${item.quantity} × ${item.name}${item.person ? ` (${item.person})` : ""}`;

export function setUpGroups(handlers) {
  onCart = handlers.onCart;
  setInterval(refresh, POLL_MS);
}

/** Friends change their dishes on their own phones, so the shared cart is fetched again every few seconds. */
async function refresh() {
  const before = state.cart;
  if (!state.token || !before?.group || state.busy || document.hidden) return;
  const cart = await json("/api/cart").catch(() => before);
  if (state.cart !== before || state.busy || JSON.stringify(cart) === JSON.stringify(before)) return; // the user did something meanwhile
  if (!cart.group) toast("This group order has ended: the host placed it or closed it.");
  onCart(cart);
}

/** Asks for a name, and for anything else in `fields`. Stays open and explains if `run` fails. */
function ask({ title, text, action, fields, run }) {
  const dialog = $("#group");
  const error = el("p", { className: "form-error", role: "alert" });
  const form = el("form", {}, el("h2", { textContent: title }), el("p", { textContent: text }),
    el("label", {}, "Your name", el("input", { name: "name", required: true, maxLength: 20, autocomplete: "given-name" })), fields, error,
    el("div", { className: "row" }, el("button", { type: "button", className: "quiet", textContent: "Cancel", onclick: () => dialog.close() }), el("button", { className: "primary", textContent: action })));
  form.onsubmit = async (event) => {
    event.preventDefault();
    const button = event.submitter;
    Object.assign(button, { disabled: true, textContent: "One moment…" }); // a second tap would try to join twice
    try { await run(form); dialog.close(); } catch (e) { error.textContent = e.message; }
    Object.assign(button, { disabled: false, textContent: action });
  };
  dialog.replaceChildren(form);
  dialog.showModal();
}

function startGroup() {
  ask({ title: "Order with friends", action: "Get the link", text: "Friends add their own dishes from your link. You check the bill, order and pay.", run: async (form) => {
    ({ code } = await json("/api/group", "POST", { name: form.name.value }));
    onCart(await json("/api/cart"));
  } });
}

/** Opened from a shared link. `signIn` makes a guest user from the form when nobody is logged in. */
export async function openInvite(invited, { fields, signIn, done }) {
  const { host, city } = await json(`/api/invite/${encodeURIComponent(invited)}`);
  const cartNote = state.cart?.items.length ? " Joining empties your current cart." : "";
  ask({ title: `Join ${host}'s group order`, action: "Join", fields: state.token ? null : fields(city),
    text: `It will be delivered to ${host} in ${city}. Every dish you add is checked against your own diet and allergies.${cartNote}`,
    run: async (form) => {
      if (!state.token) await signIn(form);
      await api("/api/group/join", "POST", { code: invited, name: form.elements.name.value });
      await done();
    } });
}

/** The part of the cart panel about the group. */
export function groupPanel(cart) {
  if (!cart.group) return el("button", { className: "quiet invite", textContent: "Order with friends", onclick: startGroup });
  const { you_are_host: host, people } = cart.group;
  const leave = el("button", { className: "quiet", textContent: host ? "End group order" : "Leave group order", onclick: async () => {
    await api("/api/group", "DELETE");
    code = null;
    onCart(await json("/api/cart"));
  } });
  const panel = el("div", { className: "group" }, el("strong", { textContent: "Group order" }), el("p", { textContent: people.join(", ") }));
  if (!host) return panel.append(el("p", { className: "muted", textContent: "The host places the order when everyone is ready." }), leave), panel;

  const link = el("input", { readOnly: true, ariaLabel: "Link for your friends" });
  const show = () => { link.value = `${location.origin}/?group=${code}`; };
  if (code) show();
  else json("/api/group").then((group) => { code = group.code; show(); }).catch(() => {});
  const copy = el("button", { className: "primary", textContent: "Copy link", onclick: async () => { await navigator.clipboard.writeText(link.value); copy.textContent = "Link copied"; } });
  panel.append(link, copy, leave);
  return panel;
}

export const forgetGroup = () => { code = null; };
