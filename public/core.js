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

export async function api(path, method = "GET", body) {
  const request = fetch(path, {
    method, headers: { ...(state.token && { Authorization: `Bearer ${state.token}` }) }, body: body && JSON.stringify(body),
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
