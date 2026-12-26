// Pictures of dishes: a photo if we have one, otherwise a drawing built from a few shapes.
import { PHOTOS } from "./photos.js";

const plate = '<ellipse cx="60" cy="66" rx="50" ry="34" fill="#fff"/><ellipse cx="60" cy="64" rx="42" ry="27" fill="#eef1ec"/>';
const bowl = (fill, inside) => `<path d="M14 52h92c0 30-20 46-46 46S14 82 14 52z" fill="${fill}"/><ellipse cx="60" cy="52" rx="46" ry="17" fill="${inside}"/>`;
const dots = (points, r, fill) => points.map(([x, y]) => `<circle cx="${x}" cy="${y}" r="${r}" fill="${fill}"/>`).join("");
const leaf = (x, y) => `<path d="M${x} ${y}q8-9 15-2-7 9-15 2z" fill="#3b8a3f"/>`;

const SHAPES = {
  dosa: () => `${plate}<path d="M16 66 92 38c9 0 12 10 6 15L32 82c-10 3-18-8-16-16z" fill="#d9943a"/><path d="M22 68 93 42" stroke="#f1bd6b" stroke-width="5" stroke-linecap="round"/><circle cx="86" cy="76" r="10" fill="#f7f3e4"/><circle cx="66" cy="84" r="8" fill="#c8452a"/>`,
  idli: () => `${plate}<ellipse cx="42" cy="60" rx="18" ry="12" fill="#fffdf6" stroke="#dcd6c2"/><ellipse cx="66" cy="70" rx="18" ry="12" fill="#fffdf6" stroke="#dcd6c2"/><circle cx="86" cy="52" r="13" fill="#b5541c"/><circle cx="86" cy="52" r="9" fill="#e08a2e"/>${leaf(80, 52)}`,
  vada: () => `${plate}${[[42, 58], [70, 52], [60, 74]].map(([x, y]) => `<circle cx="${x}" cy="${y}" r="15" fill="#b8702a"/><circle cx="${x}" cy="${y}" r="5" fill="#eef1ec"/>`).join("")}`,
  rice: (top) => `${bowl("#8a4a24", "#f6d98b")}<path d="M20 50q12-30 40-30t40 30q-40 14-80 0z" fill="#f3c65b"/>${dots([[42, 40], [60, 32], [78, 42], [54, 48]], 5, top)}${leaf(62, 40)}${leaf(34, 46)}`,
  curry: (sauce) => `${bowl("#34403a", sauce)}<rect x="36" y="44" width="14" height="11" rx="3" fill="#fbeecb"/><rect x="58" y="50" width="14" height="11" rx="3" fill="#fbeecb"/><rect x="68" y="40" width="13" height="10" rx="3" fill="#fbeecb"/><path d="M34 58q22 8 50-4" stroke="#ffffff99" stroke-width="3" fill="none"/>${leaf(50, 44)}`,
  noodles: () => `${bowl("#b83216", "#f1cf7a")}${[0, 7, 14, 21].map((y) => `<path d="M22 ${42 + y / 2}q12-14 24 0t24 0 26 0" stroke="#e0a83e" stroke-width="4" fill="none"/>`).join("")}${dots([[44, 42], [74, 46]], 5, "#c8452a")}${leaf(56, 40)}`,
  roll: () => `${plate}<rect x="20" y="44" width="80" height="24" rx="12" fill="#e2b06a" transform="rotate(-14 60 56)"/><circle cx="96" cy="47" r="11" fill="#7d3b1c"/>${dots([[93, 44], [99, 49]], 3, "#6fae4b")}`,
  salad: () => `${bowl("#d8dfd3", "#7cb35a")}${dots([[38, 48], [70, 44], [84, 54]], 7, "#d6492f")}${dots([[54, 54], [60, 42]], 6, "#fbeecb")}${leaf(42, 56)}${leaf(72, 56)}`,
  sweet: (fill) => `${bowl("#c9973c", "#f7e6b8")}${dots([[42, 48], [62, 54], [80, 46]], 12, fill)}${dots([[40, 44], [60, 50], [78, 42]], 3, "#ffffffaa")}`,
  brownie: () => `${plate}<path d="M32 52l28-12 28 12-28 13z" fill="#6b3a20"/><path d="M32 52v16l28 13V65z" fill="#4a2513"/><path d="M88 52v16L60 81V65z" fill="#59301a"/>${dots([[56, 50], [68, 53]], 3, "#e9c58d")}`,
  chaat: () => `${plate}${[[40, 56], [62, 50], [82, 60], [54, 74]].map(([x, y]) => `<circle cx="${x}" cy="${y}" r="13" fill="#dca24a"/><circle cx="${x}" cy="${y - 2}" r="6" fill="#5b8c34"/>`).join("")}`,
  bun: () => `${plate}<path d="M26 58c0-22 68-22 68 0z" fill="#d18a3c"/><rect x="26" y="58" width="68" height="8" fill="#5b8c34"/><rect x="30" y="64" width="60" height="7" fill="#e8b23c"/><path d="M26 70h68c0 14-68 14-68 0z" fill="#d9a05a"/>`,
  bread: () => `${plate}<ellipse cx="50" cy="60" rx="26" ry="20" fill="#e0ac62"/>${dots([[40, 54], [54, 66], [58, 52]], 4, "#b8762f")}<circle cx="86" cy="62" r="15" fill="#8a3c1a"/><circle cx="86" cy="62" r="11" fill="#c4622a"/>`,
  fish: () => `${plate}<path d="M24 62q26-26 56 0l14-11v24L80 64q-30 24-56-2z" fill="#cf7a2c"/><circle cx="37" cy="59" r="3" fill="#3a1c0c"/><path d="M50 52q6 10 0 20M62 52q6 10 0 20" stroke="#8f4a16" stroke-width="3" fill="none"/>${leaf(82, 82)}`,
};
const RULES = [ // first match wins
  [/dosa/, "dosa", "#fbe3b4"], [/idli/, "idli", "#d9ead8"], [/medu vada/, "vada", "#fbe3b4"], [/noodle/, "noodles", "#fbd9cd"],
  [/lemon rice|jeera|khichdi|upma/, "rice", "#fdeeb8", "#5b8c34"], [/biryani|fried rice/, "rice", "#fbdcc0", "#a8451f"],
  [/roll/, "roll", "#f7dfc3"], [/salad|bowl|sprouts/, "salad", "#dcefd2"], [/brownie|chikki/, "brownie", "#f3dccb"],
  [/gulab/, "sweet", "#fbe0d0", "#8c3d17"], [/rasmalai|custard/, "sweet", "#fdf0c8", "#f8dc82"], [/pani puri|bhel/, "chaat", "#e4eecb"],
  [/pav|dabeli/, "bun", "#fbe3b4"], [/bhature|paratha|thali/, "bread", "#f9e2c4"], [/fish/, "fish", "#d3e8ea"], [/prawn|crab/, "curry", "#d3e8ea", "#d9572b"],
  [/dal/, "curry", "#fbe0d0", "#8f4524"], [/./, "curry", "#fbdccb", "#d9632b"],
];
const CUISINES = {
  "South Indian": "Masala Dosa", "North Indian": "Kadai Paneer", Chinese: "Veg Hakka Noodles", "Street Food": "Pav Bhaji",
  Healthy: "Quinoa Salad", Seafood: "Fish Fry", Biryani: "Veg Dum Biryani", Desserts: "Gulab Jamun",
};
export const CUISINE_NAMES = Object.keys(CUISINES);

function drawing(name) {
  const [, shape, background, colour] = RULES.find(([pattern]) => pattern.test(name.toLowerCase()));
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 112"><rect width="120" height="112" fill="${background}"/>${SHAPES[shape](colour)}</svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

/** An <img> of the dish. Decorative, so it has no alt text: the dish name is always next to it. */
export function dishArt(name) {
  const slug = name.replace(/ \((Regular|Combo|Large|Special)\)$/, "").toLowerCase().replace(/[^a-z]+/g, "-").replace(/^-|-$/g, "");
  const image = Object.assign(document.createElement("img"), { alt: "", loading: "lazy" });
  image.onerror = () => { image.onerror = null; image.src = drawing(name); }; // for example on a bad connection
  image.src = PHOTOS.has(slug) ? `photos/${slug}.webp` : drawing(name);
  return image;
}
/** Small photos of what is in an order, one per dish. */
export function orderPhotos(items) {
  const row = document.createElement("div");
  row.className = "photos";
  row.append(...[...new Set(items.map((i) => i.name))].map(dishArt));
  return row;
}
export const cuisineArt = (cuisine) => dishArt(CUISINES[cuisine]);
