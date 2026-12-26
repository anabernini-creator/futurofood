#!/usr/bin/env node
// Company directory (startups.html → /startups and /es/startups), written from
// data/directorio.json. To add a company, add one entry to that file:
//   name            company name
//   website         https://…
//   country         key of COUNTRIES in directory-options.mjs ("costa-rica")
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
import { COUNTRIES, CATEGORIES } from "./directory-options.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const MAX_DESCRIPTION = 85;
const FIELDS = ["name", "website", "country", "category", "description_en", "description_es", "article", "verified"];

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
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
    if (!Object.hasOwn(COUNTRIES, c.country)) bad(`país desconocido "${c.country}" (opciones: ${Object.keys(COUNTRIES).join(", ")})`);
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
  const country = COUNTRIES[c.country], cat = CATEGORIES[c.category];
  const host = new URL(c.website).hostname.replace(/^www\./, "");
  const article = c.article
    ? `\n        <a href="${c.article}" data-es="Leer en FuturoFood →">Read on FuturoFood →</a>` : "";
  return `    <li class="dir-card" data-country="${c.country}" data-category="${c.category}">
      <div class="dir-tags"><span class="dir-tag" data-es="${cat.emoji} ${esc(cat.es)}">${cat.emoji} ${esc(cat.en)}</span><span class="dir-country" data-es="${esc(country.es)}">${esc(country.en)}</span></div>
      <h3>${esc(c.name)}</h3>
      <p class="dir-desc" data-es="${esc(c.description_es)}">${esc(c.description_en)}</p>
      <div class="dir-links">
        <a href="${esc(c.website)}" target="_blank" rel="noopener">${esc(host)} ↗</a>${article}
      </div>
      <p class="dir-verified" data-es="✓ Verificado: ${month(c.verified, "es")}">✓ Verified: ${month(c.verified, "en-US")}</p>
    </li>`;
}

export function buildDirectory({ root = ROOT, log = console.log } = {}) {
  const companies = JSON.parse(readFileSync(join(root, "data/directorio.json"), "utf8"));
  checkCompanies(companies, root);
  companies.sort((a, b) => a.name.localeCompare(b.name, "es"));

  // Filters offer only what the directory has; the form offers everything
  const used = (map, key) => Object.entries(map).filter(([k]) => companies.some((c) => c[key] === k));
  const countries = (list) => list.sort(byLabel).map(option).join("\n");
  const parts = {
    COUNTRY_FILTER: countries(used(COUNTRIES, "country")),
    CATEGORY_FILTER: used(CATEGORIES, "category").map(option).join("\n"),
    CARDS: companies.map(renderCard).join("\n"),
    COUNTRY_FORM: countries(Object.entries(COUNTRIES)),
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
  log(`[directory] ${companies.length} companies in startups.html (${after !== before ? "updated" : "unchanged"})`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) buildDirectory();
