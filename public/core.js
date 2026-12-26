// Small helpers shared by the page's modules. All text is added with textContent, never as HTML.
export const $ = (selector) => document.querySelector(selector);
export const state = { token: localStorage.getItem("twiggy_token"), profile: null, cart: null, busy: false };

export function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  const { role, ...rest } = props;
  if (role) node.setAttribute("role", role);
  Object.assign(node, rest);
  node.append(...children.filter((c) => c != null));
  return node;
}

const ICONS = {
  receipt: "M6 3h12v18l-3-2-3 2-3-2-3 2zM9 8h6M9 12h6",
  shop: "M4 10v10h16V10M3 10l2-6h14l2 6M3 10a3 3 0 0 0 6 0 3 3 0 0 0 6 0 3 3 0 0 0 6 0M10 20v-5h4v5",
  pot: "M4 11h16v5a4 4 0 0 1-4 4H8a4 4 0 0 1-4-4zM2 11h20M9 7c-1-1.500 1-2 0-4M14 7c-1-1.500 1-2 0-4",
  bike: "M5.5 21a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM18.5 21a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM12 17.5V14l-3-3 4-3 2 3h2M15 5.5a1 1 0 1 0 0-2 1 1 0 0 0 0 2z",
  home: "M3 11l9-8 9 8M5 10v10h14V10M10 20v-6h4v6",
  clock: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3 2",
};
/** A small line drawing in the colour of the text around it. Decorative: the words next to it say the same. */
export function icon(name) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("class", "icon");
  svg.setAttribute("aria-hidden", "true");
  path.setAttribute("d", ICONS[name]);
  svg.append(path);
  return svg;
}

const FOOD_TYPES = { veg: "Vegetarian", egg: "Contains egg", nonveg: "Non-vegetarian" };
/** The green, yellow or red food mark, with a name for people who can't see the colour. */
export const foodMark = (type) => el("span", { className: `mark ${type}`, role: "img", ariaLabel: FOOD_TYPES[type], title: FOOD_TYPES[type] });

/** Redrawing a part of the page removes the button the user just pressed. This moves keyboard focus to its replacement, or to `fallback`. */
export function keepFocus(container, redraw, fallback) {
  const old = document.activeElement;
  const inside = container.contains(old);
  redraw();
  if (!inside || old.isConnected) return;
  const label = (e) => e.ariaLabel || e.textContent;
  const target = [...container.querySelectorAll("button")].find((b) => label(b) === label(old)) ?? container.querySelector(fallback);
  if (target.tabIndex < 0) target.tabIndex = -1; // lets a heading take focus
  target.focus({ preventScroll: true });
}

export async function api(path, method = "GET", body) {
  const request = fetch(path, {
    method, headers: { ...(state.token && { Authorization: `Bearer ${state.token}` }) }, body: body instanceof Blob ? body : body && JSON.stringify(body),
  });
  const response = await request.catch(() => { throw Object.assign(new Error("Can't reach Twiggy. Check your internet and try again."), { code: "OFFLINE" }); });
  if (!response.ok) {
    if (response.status === 401 && state.token) document.dispatchEvent(new Event("logged-out"));
    const { error, message } = await response.json();
    throw Object.assign(new Error(message), { code: error });
  }
  return response;
}
export const json = async (...args) => (await api(...args)).json();
