// Cloudflare Pages Function — POST /api/directory-inquiry
// Emails the submissions of the form in /startups to FuturoFood's inbox: a
// startup listing itself ("listing") or someone recommending one ("nomination"),
// through the same futurofood-mailer Worker (MAILER_TOKEN) as the sponsor form
// (sponsor-inquiry.js). Reply-To is the sender. Nothing is stored or
// published: a startup is listed only when someone adds it by hand to
// data/directorio.json.

import { REGIONS, COUNTRIES, CATEGORIES, regionOf } from "../../scripts/directory-options.mjs";

const MAILER_URL = "https://futurofood-mailer.anabernini.workers.dev";
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MIN_FILL_MS = 3000;

function json(data, status) {
  return new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
}
// Trimmed single-line text; "" when missing, null when too long
function field(body, key, max) {
  const v = typeof body?.[key] === "string" ? body[key].replace(/\s+/g, " ").trim() : "";
  return v.length > max ? null : v;
}
function websiteUrl(value) {
  if (!value) return null;
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(value) ? value : `https://${value}`);
    return /^https?:$/.test(url.protocol) && url.hostname.includes(".") ? url.href : null;
  } catch {
    return null;
  }
}

export async function onRequestPost({ request, env }) {
  // Browsers send Origin on every POST: only our own pages may use the form
  const origin = request.headers.get("origin");
  if (origin !== new URL(request.url).origin) return json({ ok: false, error: "forbidden" }, 403);

  let body;
  try {
    body = await request.json();
  } catch {
    return json({ ok: false, error: "invalid_body" }, 400);
  }

  // Bots: a hidden field humans never fill, or a form filled in under 3
  // seconds (measured by the page, so the visitor's clock doesn't matter).
  // Answer "ok" so they don't retry, but send nothing.
  if (body?.fax || !(Number(body?.elapsed_ms) >= MIN_FILL_MS)) return json({ ok: true }, 200);

  const nomination = body.type === "nomination";
  const company = field(body, "company", 120);
  const description = field(body, "description", 600);
  const name = field(body, "name", 100);
  const email = field(body, "email", 200);
  const website = websiteUrl(field(body, "website", 200));
  const country = Object.hasOwn(COUNTRIES, body?.country) ? COUNTRIES[body.country] : null;
  const category = Object.hasOwn(CATEGORIES, body?.category) ? CATEGORIES[body.category] : null;

  if (!company || !name) return json({ ok: false, error: "missing_fields" }, 400);
  if (!nomination && (!country || !category)) return json({ ok: false, error: "missing_fields" }, 400);
  if (!nomination && (!description || description.length < 10)) return json({ ok: false, error: "missing_description" }, 400);
  if (!website) return json({ ok: false, error: "invalid_website" }, 400);
  if (!email || !EMAIL_RE.test(email)) return json({ ok: false, error: "invalid_email" }, 400);
  if (!nomination && body.consent !== true) return json({ ok: false, error: "missing_consent" }, 400);

  const token = env.MAILER_TOKEN?.trim();
  if (!token) return json({ ok: false, error: "not_configured" }, 503);

  const siteLang = `Idioma del sitio: ${body.lang === "es" ? "español" : "inglés"}`;
  const closing = [
    "",
    "— No se ha publicado nada. Para incluirla, verifica los datos y agrega una entrada en data/directorio.json.",
    "— Responde a este correo para contestarle directamente a quien lo envió.",
  ];
  const subject = nomination ? `Directorio, recomendación: ${company}` : `Directorio, inscripción: ${company} (${country.es})`;
  const text = (nomination ? [
    "Alguien recomienda una startup para el Directorio FuturoFood (futurofood.com/startups)",
    "",
    `Startup:   ${company}`,
    `Sitio web: ${website}`,
    "",
    `La recomienda: ${name}`,
    `Correo:        ${email}`,
    siteLang,
    ...closing,
  ] : [
    "Una startup quiere inscribirse en el Directorio FuturoFood (futurofood.com/startups)",
    "",
    `Startup:   ${company}`,
    `Sitio web: ${website}`,
    `País:      ${country.es}`,
    `Región:    ${REGIONS[regionOf(body.country)].es}`,
    `Categoría: ${category.es}`,
    `Contacto:  ${name}`,
    `Correo:    ${email}`,
    siteLang,
    "Acepta que FuturoFood verifique la información: sí",
    "",
    "Descripción:",
    description,
    ...closing,
  ]).join("\n");

  try {
    const res = await fetch(MAILER_URL, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ subject, text, reply_to: email, from_name: "FuturoFood Directorio" }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data.ok) return json({ ok: true }, 200);
    console.error("directory_inquiry_mailer_failed", res.status, JSON.stringify(data));
  } catch (err) {
    console.error("directory_inquiry_mailer_fetch_failed", err?.message);
  }
  return json({ ok: false, error: "send_failed" }, 424);
}

export async function onRequestGet() {
  return json({ ok: false, error: "method_not_allowed" }, 405);
}
