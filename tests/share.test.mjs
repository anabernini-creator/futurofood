// Share links: the Directory's messages and utm tags; articles stay as they were.
//   node --test tests/share.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (f) => readFileSync(join(ROOT, f), "utf8");
const CHANNELS = ["whatsapp", "x", "linkedin", "facebook"];

// Runs share.js on a page with one button per channel; returns their links
function linksOn(pathname, lang, title = "Título") {
  const buttons = CHANNELS.map((c) => ({ getAttribute: () => c, addEventListener() {} }));
  const document = {
    readyState: "complete", title, documentElement: { lang }, addEventListener() {},
    querySelector: () => null,
    querySelectorAll: (q) => (q === "[data-share]" ? buttons : []),
  };
  vm.runInNewContext(read("share.js"), { document, location: { origin: "https://futurofood.com", pathname }, URL, window: {}, navigator: {} });
  return Object.fromEntries(buttons.map((b, i) => [CHANNELS[i], new URL(b.href)]));
}
const tagged = (page, source, campaign) => `https://futurofood.com${page}?utm_source=${source}&utm_medium=share&utm_campaign=${campaign}`;
const ES = "🌱 Mira el Directorio FuturoFood: startups de alimentos y agricultura de todo el mundo, con foco en América Latina. Inscribirse es gratis:";

test("Directory: each channel has its utm and the page's language", () => {
  for (const [path, lang] of [["/startups", "en"], ["/es/startups", "es"], ["/es/startups.html", "es"]]) {
    const clean = path.replace(".html", "");
    const l = linksOn(path, lang);
    assert.equal(l.whatsapp.searchParams.get("text"), `${ES} ${tagged("/es/startups", "whatsapp", "directorio")}`);
    assert.equal(l.x.searchParams.get("url"), tagged(clean, "x", "directorio"));
    assert.equal(l.linkedin.searchParams.get("url"), tagged(clean, "linkedin", "directorio"));
    assert.equal(l.facebook.searchParams.get("u"), tagged(clean, "facebook", "directorio"));
    if (lang === "es") assert.equal(l.x.searchParams.get("text"), ES);
    else assert.match(l.x.searchParams.get("text"), /FuturoFood Directory.*Listing is free:$/);
  }
});

test("articles keep their message and utm_campaign=article", () => {
  const l = linksOn("/futurofood-article-x", "en", "Title");
  assert.equal(l.whatsapp.searchParams.get("text"), `Mira este artículo de FuturoFood: Title ${tagged("/es/futurofood-article-x", "whatsapp", "article")}`);
  assert.equal(l.x.searchParams.get("text"), "Title");
});

test("both Directory pages have the buttons twice and their own image", () => {
  for (const [file, image] of [["startups.html", "og/en/directorio.jpg"], ["es/startups.html", "og/directorio.jpg"]]) {
    const html = read(file);
    for (const c of [...CHANNELS, "copy"]) assert.equal(html.split(`data-share="${c}"`).length - 1, 2, `${file} ${c}`);
    assert.equal(html.split('data-share-context="directorio"').length - 1, 2);
    assert.ok(html.includes(`property="og:image" content="https://futurofood.com/${image}"`));
    assert.ok(html.includes(`name="twitter:image" content="https://futurofood.com/${image}"`));
    assert.ok(existsSync(join(ROOT, image)));
  }
});
