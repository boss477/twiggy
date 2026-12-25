/**
 * Finds the dishes that Genie named in a reply, in the same order, so each can get a button.
 * Name, restaurant and price must belong together, so the text is read one price at a time: "Idli Sambar from Sweet Corner 85 for ₹409".
 */
export function dishesNamed(reply, dishes) {
  const text = reply.toLowerCase();
  const picked = [];
  let start = 0;
  let from = ""; // a restaurant is sometimes named once for several dishes
  for (const price of text.matchAll(/₹\s?([\d,]+)/g)) {
    const part = text.slice(start, price.index);
    start = price.index + price[0].length;
    from = dishes.map((d) => d.from.toLowerCase()).filter((name) => part.includes(name)).sort((a, b) => b.length - a.length)[0] ?? from;
    const score = (d) => {
      const [, name, size = ""] = d.name.toLowerCase().match(/^(.*?)(?: \((.*)\))?$/);
      if (!part.includes(name) || d.from.toLowerCase() !== from || d.price !== Number(price[1].replaceAll(",", ""))) return 0;
      return name.length + (size && part.includes(size) ? 0.5 : 0); // the longest name wins: "Mysore Masala Dosa" is not "Masala Dosa"
    };
    const best = dishes.reduce((a, b) => (score(b) > (a ? score(a) : 0) ? b : a), null);
    if (best && !picked.some((d) => d.id === best.id)) picked.push(best);
  }
  return picked;
}
