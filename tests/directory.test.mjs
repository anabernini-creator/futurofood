// Startup directory: data checks, page build and form emails (nothing is sent).
//   node --test tests/directory.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildDirectory, checkCompanies } from "../scripts/build-directory.mjs";
import { COUNTRIES, regionOf } from "../scripts/directory-options.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
// The site's package has no "type": load the Pages Function as a module
const source = readFileSync(join(ROOT, "functions/api/directory-inquiry.js"), "utf8").replace("../../scripts/directory-options.mjs", new URL("../scripts/directory-options.mjs", import.meta.url).href);
const { onRequestPost } = await import(`data:text/javascript,${encodeURIComponent(source)}`);
const entry = { name: "Demo", website: "https://demo.org", region: "Internacional", pais: "Japón", category: "tech", description_en: "Test.", description_es: "Prueba.", article: null, verified: "2026-12" };

// ---------- data ----------
test("published data is valid, with the regions and countries Ana set", () => {
  const data = JSON.parse(readFileSync(join(ROOT, "data/directorio.json"), "utf8"));
  checkCompanies(data);
  const of = (name) => { const c = data.find((x) => x.name === name); return [c.region, c.pais]; };
  assert.deepEqual(of("Enthos"), ["America Latina", "Colombia"]);
  assert.deepEqual(of("Solinftec"), ["America Latina", "Brasil"]);
});

test("mistakes in an entry are explained", () => {
  checkCompanies([entry]);
  assert.throws(() => checkCompanies([{ ...entry, pais: "Japan" }]), /país desconocido "Japan"/);
  assert.throws(() => checkCompanies([{ ...entry, region: "Asia" }]), /región desconocida "Asia"/);
  assert.throws(() => checkCompanies([{ ...entry, pais: "México" }]), /México va en la región "America Latina"/);
  assert.throws(() => checkCompanies([{ ...entry, region: "America Latina" }]), /Japón va en la región "Internacional"/);
});

test("the country list covers the world, without repeated names", () => {
  for (const name of ["Estados Unidos", "España", "India", "Nigeria", "Australia", "Costa Rica", "Kosovo"]) assert.ok(Object.values(COUNTRIES).some((c) => c.es === name), name);
  for (const lang of ["en", "es"]) assert.equal(new Set(Object.values(COUNTRIES).map((c) => c[lang])).size, Object.keys(COUNTRIES).length);
  assert.deepEqual(["CO", "BR", "HT", "ES", "US"].map(regionOf), ["latam", "latam", "latam", "intl", "intl"]);
});

// ---------- page ----------
function build(t, companies) {
  const root = mkdtempSync(join(tmpdir(), "ff-dir-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  cpSync(join(ROOT, "startups.html"), join(root, "startups.html"));
  mkdirSync(join(root, "data"));
  writeFileSync(join(root, "data/directorio.json"), JSON.stringify(companies));
  buildDirectory({ root, log() {} });
  const html = readFileSync(join(root, "startups.html"), "utf8");
  return (region) => html.match(new RegExp(`data-region="${region}"[\\s\\S]*?</section>`))[0];
}
test("each startup goes to its section; an empty section invites to join", (t) => {
  const one = build(t, [{ ...entry, name: "Tica", region: "America Latina", pais: "Costa Rica" }]);
  assert.match(one("latam"), /data-country="CR"[\s\S]*Tica/);
  assert.doesNotMatch(one("latam"), /dir-invite/);
  assert.match(one("intl"), /dir-invite[\s\S]*href="#inscribir"/);
  const both = build(t, [entry]);
  assert.match(both("intl"), /data-country="JP"[\s\S]*Demo/);
  assert.match(both("latam"), /dir-invite/);
});

// ---------- form ----------
const listing = { type: "listing", company: "Demo", website: "demo.org", country: "JP", category: "tech", description: "Hacemos algo útil", name: "Aiko", email: "a@demo.org", consent: true, elapsed_ms: 9000, lang: "es" };
const nomination = { type: "nomination", company: "Demo", website: "demo.org", name: "Luis", email: "luis@x.org", elapsed_ms: 9000, lang: "en" };
async function send(body, { origin = "https://futurofood.com", token = "t" } = {}) {
  const sent = [], real = globalThis.fetch;
  globalThis.fetch = async (url, o) => { sent.push(JSON.parse(o.body)); return Response.json({ ok: true }); };
  try {
    const request = new Request("https://futurofood.com/api/directory-inquiry", { method: "POST", headers: { origin }, body: JSON.stringify(body) });
    const res = await onRequestPost({ request, env: { MAILER_TOKEN: token } });
    return { status: res.status, error: (await res.json()).error, sent };
  } finally { globalThis.fetch = real; }
}
test("a startup from any country can list itself", async () => {
  const { status, sent: [mail] } = await send(listing);
  assert.equal(status, 200);
  assert.equal(mail.subject, "Directorio, inscripción: Demo (Japón)");
  assert.equal(mail.reply_to, "a@demo.org");
  assert.equal(mail.from_name, "FuturoFood Directorio");
  assert.match(mail.text, /Región: +Internacional[\s\S]*No se ha publicado nada/);
});
test("a recommendation needs only the startup and who sends it", async () => {
  const { status, sent: [mail] } = await send(nomination);
  assert.equal(status, 200);
  assert.equal(mail.subject, "Directorio, recomendación: Demo");
  assert.equal(mail.reply_to, "luis@x.org");
  assert.match(mail.text, /https:\/\/demo\.org\/[\s\S]*La recomienda: Luis[\s\S]*luis@x\.org[\s\S]*No se ha publicado nada/);
});
test("the mailer shows the Directory's name; sponsor emails keep theirs", async () => {
  const worker = (await import(`data:text/javascript,${encodeURIComponent(readFileSync(join(ROOT, "workers/mailer/index.js"), "utf8"))}`)).default;
  const from = async (extra) => {
    let message;
    const request = new Request("https://m.dev", { method: "POST", headers: { authorization: "Bearer t" }, body: JSON.stringify({ subject: "s", text: "t", ...extra }) });
    const res = await worker.fetch(request, { MAILER_TOKEN: "t", EMAIL: { send: async (m) => { message = m; return {}; } } });
    assert.equal(res.status, 200);
    return message.from;
  };
  assert.deepEqual(await from({ from_name: "FuturoFood Directorio" }), { email: "patrocinadores@futurofood.com", name: "FuturoFood Directorio" });
  assert.equal(await from({}), "patrocinadores@futurofood.com");
});
test("incomplete or spam submissions send nothing", async () => {
  const cases = [
    [{ ...listing, country: "" }, 400, "missing_fields"], [{ ...listing, description: "corta" }, 400, "missing_description"],
    [{ ...listing, consent: false }, 400, "missing_consent"], [{ ...listing, country: "constructor" }, 400, "missing_fields"],
    [{ ...nomination, company: "" }, 400, "missing_fields"], [{ ...nomination, name: " " }, 400, "missing_fields"],
    [{ ...nomination, website: "no" }, 400, "invalid_website"], [{ ...nomination, email: "luis" }, 400, "invalid_email"],
    [{ ...nomination, fax: "x" }, 200, undefined], [{ ...nomination, elapsed_ms: 500 }, 200, undefined],
  ];
  for (const [body, status, error] of cases) {
    const r = await send(body);
    assert.deepEqual([r.status, r.error, r.sent.length], [status, error, 0], JSON.stringify(body));
  }
  assert.equal((await send(nomination, { origin: "https://otro.org" })).status, 403);
});
