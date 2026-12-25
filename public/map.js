// A small street map for order tracking: OpenStreetMap pictures, the way from the restaurant to the user, and a simulated rider.
import { el, icon } from "./core.js";

const TILE = 256;
const HEIGHT = 200;
const WIDTH = 360; // the pins fit in this width. A wider card shows more streets around them

/** Web Mercator, the projection every street map uses: where a place is, in pixels, on a map of the whole world. */
function pixel({ lat, lng }, zoom) {
  const size = TILE * 2 ** zoom;
  const s = Math.sin((lat * Math.PI) / 180);
  return { x: ((lng + 180) / 360) * size, y: (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * size };
}

/** Draws the map. `move(0)` puts the rider at the restaurant and `move(1)` at the user. */
export function routeMap({ from, to }) {
  let zoom = 15; // the closest zoom where both ends fit
  let a, b;
  do { zoom--; a = pixel(from, zoom); b = pixel(to, zoom); } while (zoom > 3 && (Math.abs(a.x - b.x) > WIDTH - 140 || Math.abs(a.y - b.y) > HEIGHT - 80));
  const middle = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };

  // Everything is placed from the middle of the card, so it stays centred at any width.
  const layer = el("div", { className: "layer" });
  const place = (node, p) => { node.style.left = `${p.x - middle.x}px`; node.style.top = `${p.y - middle.y}px`; return node; };
  const reach = 400; // half of the widest card
  for (let x = Math.floor((middle.x - reach) / TILE); x * TILE < middle.x + reach; x++) {
    for (let y = Math.floor((middle.y - HEIGHT / 2) / TILE); y * TILE < middle.y + HEIGHT / 2; y++) {
      const tile = el("img", { alt: "", src: `https://tile.openstreetmap.org/${zoom}/${x}/${y}.png`, onerror: () => tile.remove() }); // without pictures, the route is still there
      layer.append(place(tile, { x: x * TILE, y: y * TILE }));
    }
  }

  const [p, q] = [a, b].map((e) => ({ x: e.x - middle.x, y: e.y - middle.y }));
  const curve = `M${p.x} ${p.y}Q${-(q.y - p.y) * 0.25} ${(q.x - p.x) * 0.25} ${q.x} ${q.y}`; // a gentle bend. It doesn't follow real roads
  const line = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  line.setAttribute("class", "line");
  path.setAttribute("d", curve);
  line.append(path);
  const rider = el("span", { className: "pin rider" }, icon("bike"));
  rider.style.offsetPath = `path("${curve}")`;
  layer.append(line, place(el("span", { className: "pin" }, icon("shop")), a), place(el("span", { className: "pin" }, icon("home")), b), rider);

  return {
    box: el("div", { className: "map" }, layer, el("a", { href: "https://www.openstreetmap.org/copyright", target: "_blank", rel: "noopener", textContent: "© OpenStreetMap" })),
    move: (progress) => { rider.hidden = progress === 0; rider.style.offsetDistance = `${progress * 100}%`; },
  };
}
