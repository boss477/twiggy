import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { isClearRequest, mustLookFirst, saysYes } from "../src/agent";
import { HINDI_WORDS, toEnglish } from "../src/hindi";

test("dish names in Hindi script become the English words on the menu", () => {
  assert.equal(toEnglish("मसाला डोसा"), "masala dosa");
  assert.equal(toEnglish("वेज बिरयानी under 300"), "veg biryani under 300");
  assert.equal(toEnglish("कड़ाही पनीर"), toEnglish("कडाही पनीर")); // with and without the dot
  assert.equal(toEnglish("masala dosa"), "masala dosa");
  assert.equal(toEnglish("पिज़्ज़ा").includes("प"), true); // not on any menu: kept, so the search finds nothing
});

test("every word in every dish name can be written in Hindi", () => {
  const dishes = JSON.parse(readFileSync("twiggy_genie_v1/dishes.json", "utf8")) as { name: string }[];
  const known = new Set(HINDI_WORDS.values());
  const missing = new Set(dishes.flatMap((d) => d.name.toLowerCase().split(/[^a-z]+/)).filter((w) => w && !known.has(w)));
  assert.deepEqual([...missing], []);
});

test("a Hindi yes is a whole word, and every Hindi no wins", () => {
  for (const yes of ["हाँ", "हां", "जी", "ठीक है", "हाँ जी, ऑर्डर करो"]) assert.ok(saysYes(yes), yes);
  for (const not of ["सब्जी चाहिए", "जीरा राइस", "ठीक नहीं", "ठीक नही", "हाँ रुको", "जी मत करो", "ठीक है, रद्द करो"]) assert.ok(!saysYes(not), not);
});

test("an order in Hindi is a clear request, and a question isn't", () => {
  assert.ok(isClearRequest("मसाला डोसा चाहिए"));
  for (const other of ["क्या चाहिए?", "मुझे नहीं चाहिए", "नमस्ते"]) assert.ok(!isClearRequest(other), other);
});

test("a question in Hindi about what is in a dish needs a look at the menu", () => {
  assert.ok(mustLookFirst("क्या इसमें दूध है?", "नहीं"));
  assert.ok(mustLookFirst("इसमें मूंगफली है क्या?", "नहीं"));
  assert.ok(!mustLookFirst("कितने का है?", "₹115"));
});
