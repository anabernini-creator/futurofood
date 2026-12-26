#!/usr/bin/env node
// Startup directory (startups.html → /startups and /es/startups), written from
// data/directorio.json. To add a startup, add one entry to that file:
//   name            startup name
//   website         https://…
//   region          "America Latina" | "Internacional"
//   pais            country in Spanish, as in directory-options.mjs ("Costa Rica")
//   category        lab | regen | insects | tech | water | ancestral
//   description_en  factual, up to MAX_DESCRIPTION characters (two lines)
//   description_es  the same in Spanish
//   article         file of its FuturoFood article, or null
//   verified        "YYYY-MM", month FuturoFood checked the information
// data/directorio.json is public: never put contact names or emails in it.
// A mistake in an entry stops the build with a message, so it isn't published.
// build-i18n.mjs runs this before writing /es/.

import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { REGIONS, COUNTRIES, CATEGORIES, regionOf } from "./directory-options.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const MAX_DESCRIPTION = 85;
const FIELDS = ["name", "website", "region", "pais", "category", "description_en", "description_es", "article", "verified"];

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const countryCode = (name) => Object.keys(COUNTRIES).find((k) => COUNTRIES[k].es === name);
const month = (ym, lang) => new Date(`${ym}-15T12:00:00Z`).toLocaleDateString(lang, { month: "long", year: "numeric", timeZone: "UTC" });

export function checkCompanies(companies, root = ROOT) {
  if (!Array.isArray(companies)) throw new Error("data/directorio.json: debe ser una lista [ … ]");
  const problems = [];
  const names = new Set();
  companies.forEach((c, i) => {
    const bad = (msg) => problems.push(`${c?.name || `entrada ${i + 1}`}: ${msg}`);
    for (const k of ["name", "description_en", "description_es"]) if (typeof c[k] !== "string" || !c[k].trim()) bad(`falta "${k}"`);
    for (const k of Object.keys(c)) if (!FIELDS.includes(k)) bad(`campo desconocido "${k}" (el archivo es público)`);
    for (const k of ["description_en", "description_es"]) if (c[k]?.length > MAX_DESCRIPTION) bad(`"${k}" tiene ${c[k].length} caracteres (máximo ${MAX_DESCRIPTION})`);
    if (!/^https?:\/\/[^\s"<>]+\.[^\s"<>]+$/.test(c.website || "")) bad(`"website" no es un enlace válido`);
    const code = countryCode(c.pais);
    const regions = Object.values(REGIONS).map((r) => r.data);
    if (!code) bad(`país desconocido "${c.pais}" (va en español y con tildes, como en scripts/directory-options.mjs)`);
    if (!regions.includes(c.region)) bad(`región desconocida "${c.region}" (opciones: ${regions.join(", ")})`);
    else if (code && REGIONS[regionOf(code)].data !== c.region) bad(`${c.pais} va en la región "${REGIONS[regionOf(code)].data}"`);
    if (!Object.hasOwn(CATEGORIES, c.category)) bad(`categoría desconocida "${c.category}" (opciones: ${Object.keys(CATEGORIES).join(", ")})`);
    if (!/^20\d\d-(0[1-9]|1[0-2])$/.test(c.verified || "")) bad(`"verified" debe ser AAAA-MM, por ejemplo 2026-12`);
    if (c.article != null && !(/^futurofood-article[\w-]*\.html$/.test(c.article) && existsSync(join(root, c.article)))) bad(`no existe el artículo "${c.article}"`);
    const key = String(c.name).trim().toLowerCase();
    if (names.has(key)) bad("está repetida");
    names.add(key);
  });
  if (problems.length) throw new Error(`data/directorio.json:\n  - ${problems.join("\n  - ")}`);
}

const byLabel = ([, a], [, b]) => a.en.localeCompare(b.en, "en");
const option = ([value, l]) => `<option value="${value}" data-es="${esc(l.es)}">${esc(l.en)}</option>`;

function renderCard(c) {
  const code = countryCode(c.pais), country = COUNTRIES[code], cat = CATEGORIES[c.category];
  const host = new URL(c.website).hostname.replace(/^www\./, "");
  const article = c.article
    ? `\n        <a href="${c.article}" data-es="Leer en FuturoFood →">Read on FuturoFood →</a>` : "";
  return `    <li class="dir-card" data-country="${code}" data-category="${c.category}">
      <div class="dir-tags"><span class="dir-tag" data-es="${cat.emoji} ${esc(cat.es)}">${cat.emoji} ${esc(cat.en)}</span><span class="dir-country" data-es="${esc(country.es)}">${esc(country.en)}</span></div>
      <h4>${esc(c.name)}</h4>
      <p class="dir-desc" data-es="${esc(c.description_es)}">${esc(c.description_en)}</p>
      <div class="dir-links">
        <a href="${esc(c.website)}" target="_blank" rel="noopener">${esc(host)} ↗</a>${article}
      </div>
      <p class="dir-verified" data-es="✓ Verificado: ${month(c.verified, "es")}">✓ Verified: ${month(c.verified, "en-US")}</p>
    </li>`;
}

// Shown while a region has no startups yet
const invite = (es, en) => `    <li class="dir-invite"><p data-es="${es}">${en}</p><a href="#inscribir" data-es="Inscribirla gratis →">List it for free →</a></li>`;
const EMPTY = {
  latam: invite("Todavía no hay startups de América Latina en el directorio. ¿Tienes una o conoces alguna? Nos encantaría que fuera la primera.", "There are no Latin American startups in the directory yet. Do you run one, or know one? We'd love it to be the first."),
  intl: invite("Todavía no hay startups de otras regiones. ¿Tienes una o conoces alguna? Nos encantaría que fuera la primera.", "There are no startups from other regions yet. Do you run one, or know one? We'd love it to be the first."),
};

export function buildDirectory({ root = ROOT, log = console.log } = {}) {
  const companies = JSON.parse(readFileSync(join(root, "data/directorio.json"), "utf8"));
  checkCompanies(companies, root);
  companies.sort((a, b) => a.name.localeCompare(b.name, "es"));

  // Filters offer only what the directory has; the form offers everything
  const countries = (list) => list.sort(byLabel).map(option).join("\n");
  const inRegion = (region) => Object.entries(COUNTRIES).filter(([code]) => regionOf(code) === region);
  const cards = (region) => companies.filter((c) => c.region === REGIONS[region].data).map(renderCard).join("\n") || EMPTY[region];
  const parts = {
    COUNTRY_FILTER: countries(Object.entries(COUNTRIES).filter(([code]) => companies.some((c) => countryCode(c.pais) === code))),
    CATEGORY_FILTER: Object.entries(CATEGORIES).filter(([k]) => companies.some((c) => c.category === k)).map(option).join("\n"),
    REGION_FILTER: Object.entries(REGIONS).map(option).join("\n"),
    CARDS_LATAM: cards("latam"),
    CARDS_INTL: cards("intl"),
    COUNTRY_FORM: `<optgroup label="Latin America" data-es-label="América Latina">\n${countries(inRegion("latam"))}\n</optgroup>
<optgroup label="Rest of the world" data-es-label="Resto del mundo">\n${countries(inRegion("intl"))}\n</optgroup>`,
    CATEGORY_FORM: Object.entries(CATEGORIES).map(option).join("\n"),
  };
  const path = join(root, "startups.html");
  const before = readFileSync(path, "utf8");
  let after = before;
  for (const [name, html] of Object.entries(parts)) {
    const re = new RegExp(`(<!-- ${name}:START -->)[\\s\\S]*?(<!-- ${name}:END -->)`);
    if (!re.test(after)) throw new Error(`${name} markers missing in startups.html`);
    after = after.replace(re, (_, a, b) => `${a}\n${html}\n${b}`);
  }
  if (after !== before) writeFileSync(path, after);
  log(`[directory] ${companies.length} startups in startups.html (${after !== before ? "updated" : "unchanged"})`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) buildDirectory();
