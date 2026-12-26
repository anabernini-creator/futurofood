#!/usr/bin/env node
// Tells search engines about new pages through IndexNow (Bing and the other
// participating engines; Google doesn't use it).
//
//   node scripts/indexnow.mjs         articles added since BASE_REGISTRY_REF
//   node scripts/indexnow.mjs --all   every page in sitemap.xml
//
// Each article is sent in English and Spanish, once it is live. The key is
// public by design: search engines read it at /<key>.txt to check that the
// notice comes from the site's owner. Optional env: DRY_RUN (send nothing).

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const KEY = "80fccfe1306bb9040c1beca3889e23fc";
const HOST = "futurofood.com";
const SITE = `https://${HOST}`;
const ENDPOINT = "https://api.indexnow.org/indexnow";
const REGISTRY = "scripts/articles-registry.json";
const WAIT_MS = 10 * 60 * 1000; // Cloudflare deploys main in ~2 minutes

function newArticleUrls() {
  const git = execFileSync("git", ["show", `${process.env.BASE_REGISTRY_REF || "HEAD~1"}:${REGISTRY}`], { encoding: "utf8" });
  const before = new Set(JSON.parse(git).map((e) => e.filename));
  return JSON.parse(readFileSync(REGISTRY, "utf8"))
    .filter((e) => !before.has(e.filename))
    .map((e) => e.filename.replace(/\.html$/, ""))
    .flatMap((page) => [`${SITE}/${page}`, `${SITE}/es/${page}`]);
}
const sitemapUrls = () => [...readFileSync("sitemap.xml", "utf8").matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);

async function waitUntilLive(url, deadline) {
  while (!(await fetch(url, { method: "HEAD" }).catch(() => null))?.ok) {
    if (Date.now() > deadline) throw new Error(`${url} todavía no está publicada; no se avisó a los buscadores`);
    await new Promise((r) => setTimeout(r, 15000));
  }
}

async function main() {
  const urls = process.argv.includes("--all") ? sitemapUrls() : newArticleUrls();
  console.log(`[indexnow] ${urls.length} page(s)`, ...urls.map((u) => `\n  ${u}`));
  if (!urls.length || process.env.DRY_RUN) return;

  const deadline = Date.now() + WAIT_MS;
  await Promise.all([`${SITE}/${KEY}.txt`, ...urls].map((u) => waitUntilLive(u, deadline)));
  const res = await fetch(ENDPOINT, {
    method: "POST",
    headers: { "content-type": "application/json; charset=utf-8" },
    body: JSON.stringify({ host: HOST, key: KEY, keyLocation: `${SITE}/${KEY}.txt`, urlList: urls }),
  });
  // 200: received. 202: received, the key will be checked later.
  if (!res.ok) throw new Error(`IndexNow respondió ${res.status}: ${(await res.text()).slice(0, 300)}`);
  console.log(`[indexnow] accepted (${res.status})`);
}

main().catch((e) => {
  console.log(`::error::${e.message}`);
  process.exitCode = 1;
});
