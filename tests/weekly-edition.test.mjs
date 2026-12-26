// Weekly agent, with simulated data: a fake GitHub API, fake news feeds and a
// fake Anthropic API. Nothing here uses the network or the real AI.
//   node --test tests/weekly-edition.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { branchWeek, editionWeek, sourcesIn, EXPIRED_COMMENT } from "../scripts/weekly-edition.mjs";
import { draftFailureReason } from "../scripts/weekly-content-agent.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const REPO = "anabernini-creator/futurofood";
const WORKFLOW = readFileSync(join(ROOT, ".github/workflows/weekly-content-agent.yml"), "utf8");
const MONGABAY = "https://es.mongabay.com/2026/11/plantas-nativas-corredores-biologicos-claves-para-regreso-animales-insectos-beneficos-campo-argentina/";
const AGFEED = "https://agfeed.com.br/videos/agfeed-cnn-money/a-estrategia-da-aurora-na-producao-de-pescados/";
const bodyWith = (...urls) => urls.map((u, i) => `### ${i + 1}. Título\n\n- **Fuente:** [Medio](${u})\n- **Video:** ninguno`).join("\n\n");
const NOV_2_PR = { number: 4, ref: "content/weekly-2026-11-02", body: bodyWith(MONGABAY, AGFEED) };

// ---------- fake GitHub ----------
async function fakeGitHub(prs = [], issues = []) {
  const db = { prs: [], issues: [], comments: [], next: 100, labels: new Set() };
  const addPR = ({ number = db.next++, ref, body = "", state = "open", merged = false, repo = REPO }) => {
    const pr = { number, state: merged ? "closed" : state, merged_at: merged ? "2026-11-01T00:00:00Z" : null, body, html_url: `https://github.com/${REPO}/pull/${number}`, head: { ref, repo: { full_name: repo } } };
    db.prs.push(pr);
    return pr;
  };
  prs.forEach(addPR);
  db.issues.push(...issues);
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const c of req) raw += c;
    const body = raw ? JSON.parse(raw) : null;
    const url = new URL(req.url, "http://x");
    const path = url.pathname.replace(`/repos/${REPO}`, "");
    const send = (code, data) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(data)); };
    const page = (all) => { const n = +url.searchParams.get("page"), size = +url.searchParams.get("per_page"); return send(200, all.slice((n - 1) * size, n * size)); };
    const id = +path.match(/\d+/)?.[0];
    if (db.down) return send(503, { message: "unavailable" });
    if (req.method === "GET" && path === "/pulls") return page(db.prs);
    if (req.method === "POST" && path === "/pulls") return send(201, addPR(body));
    if (req.method === "PATCH" && /^\/pulls\/\d+$/.test(path)) return send(200, Object.assign(db.prs.find((p) => p.number === id), body));
    if (req.method === "GET" && path === "/issues") return page(db.issues.filter((i) => i.labels.includes(url.searchParams.get("labels"))));
    if (req.method === "POST" && path === "/labels") return db.labels.has(body.name) ? send(422, {}) : (db.labels.add(body.name), send(201, {}));
    if (req.method === "POST" && path === "/issues") { const i = { number: db.next++, state: "open", ...body }; db.issues.push(i); return send(201, i); }
    if (req.method === "PATCH" && /^\/issues\/\d+$/.test(path)) return send(200, Object.assign(db.issues.find((i) => i.number === id), body));
    if (req.method === "POST" && /\/comments$/.test(path)) { db.comments.push({ on: id, body: body.body }); return send(201, {}); }
    send(404, { message: `unexpected ${req.method} ${path}` });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return Object.assign(db, { addPR, url: `http://127.0.0.1:${server.address().port}`, close: () => server.close() });
}

// ---------- running the real scripts ----------
const tmp = (t) => { const d = mkdtempSync(join(tmpdir(), "ff-week-")); t.after(() => rmSync(d, { recursive: true, force: true })); return d; };
async function exec(cmd, args, { cwd = ROOT, env = {}, dir }) {
  const out = join(dir, `out-${Math.random().toString(36).slice(2)}`);
  writeFileSync(out, "");
  const p = spawn(cmd, args, { cwd, env: { PATH: process.env.PATH, HOME: dir, GITHUB_OUTPUT: out, ...env } });
  let log = "";
  p.stdout.on("data", (d) => (log += d));
  p.stderr.on("data", (d) => (log += d));
  const code = await new Promise((r) => p.on("close", r));
  const outputs = Object.fromEntries(readFileSync(out, "utf8").split("\n").filter(Boolean).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
  return { code, log, outputs };
}
const edition = (dir, gh, command, env) => exec("node", [join(ROOT, "scripts/weekly-edition.mjs"), command], {
  dir, env: { GITHUB_API_URL: gh.url, GITHUB_REPOSITORY: REPO, GH_TOKEN: "fake", GITHUB_RUN_ID: "1", SKIP_URLS_PATH: join(dir, "skip-urls.txt"), ...env },
});
const skipped = (dir) => readFileSync(join(dir, "skip-urls.txt"), "utf8").split("\n").filter(Boolean);

// A copy of the site where the agent can write, with fake feeds and fake AI
function siteCopy(dir) {
  const site = join(dir, "site");
  cpSync(ROOT, site, { recursive: true, filter: (p) => ![".git", "node_modules", ".wrangler", ".claude"].includes(basename(p)) });
  writeFileSync(join(dir, "fake-web.mjs"), `
const { NEWS = "[]", AI = "ok" } = process.env;
const news = JSON.parse(NEWS);
const draft = (n) => ({ title_en: "Simulated growers test story " + n, title_es: "Productores simulados prueban la historia " + n, deck_en: "Deck.", deck_es: "Bajada.", tag_slug: "regen", emoji: "🌱",
  takeaways: [1, 2, 3].map((i) => ({ en: "Point " + i, es: "Punto " + i })), body: [{ type: "p", en: "Text.", es: "Texto." }, { type: "h2", en: "Head", es: "Título" }, { type: "p", en: "Text.", es: "Texto." }] });
let n = 0;
globalThis.fetch = async (url) => {
  url = String(url);
  if (url.startsWith("https://api.anthropic.com/")) {
    if (AI !== "ok") return new Response(JSON.stringify({ type: "error", error: { message: AI } }), { status: 400 });
    return Response.json({ stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(draft(++n)) }] });
  }
  if (url === "https://bichosdecampo.com/feed/") return new Response(news.map((u, i) => "<item><title>Noticia " + i + " del agro argentino</title><link>" + u + "</link><pubDate>" + new Date().toUTCString() + "</pubDate><description>" + "Productores de Argentina siembran. ".repeat(10) + "</description></item>").join(""));
  if (news.includes(url)) return new Response("<p>ok</p>");
  return new Response("", { status: url.includes("catie") ? 500 : 200 });
};`);
  return site;
}
const agent = (dir, site, env) => exec("node", ["--import", pathToFileURL(join(dir, "fake-web.mjs")).href, "scripts/weekly-content-agent.mjs"], {
  dir, cwd: site, env: { ANTHROPIC_API_KEY: "fake", SKIP_URLS_PATH: join(dir, "skip-urls.txt"), REVIEW_SUMMARY_PATH: join(dir, "review-summary.md"), CHROME_PATH: "/nonexistent", ...env },
});

// Runs the workflow's own "Open review pull request" script, with a fake gh
async function openPR(dir, site, gh, env) {
  const script = WORKFLOW.match(/name: Open review pull request[\s\S]*?run: \|\n([\s\S]*?)\n\n/)[1].replace(/^ {10}/gm, "");
  const { mkdirSync } = await import("node:fs");
  mkdirSync(join(dir, "bin"));
  writeFileSync(join(dir, "bin/gh"), `#!/usr/bin/env node
const a = process.argv, v = (k) => a[a.indexOf(k) + 1];
const body = require("fs").readFileSync(v("--body-file"), "utf8");
fetch(process.env.GITHUB_API_URL + "/repos/${REPO}/pulls", { method: "POST", body: JSON.stringify({ ref: v("--head"), body }) }).then((r) => process.exit(r.ok ? 0 : 1));`, { mode: 0o755 });
  writeFileSync(join(dir, "step.sh"), script);
  return exec("bash", ["-e", join(dir, "step.sh")], { dir, cwd: site, env: { PATH: `${join(dir, "bin")}:${process.env.PATH}`, GITHUB_API_URL: gh.url, SUMMARY: join(dir, "review-summary.md"), ...env } });
}
async function gitInit(dir, site) {
  const r = await exec("bash", ["-ec", `git init -q --bare ../origin.git; git init -q -b main; git add -A; git -c user.name=t -c user.email=t@t commit -qm base; git remote add origin ../origin.git`], { dir, cwd: site });
  assert.equal(r.code, 0, r.log);
}

// ---------- tests ----------
const opts = { concurrency: true };

test("week: Monday in Costa Rica, even when GitHub runs late", () => {
  assert.equal(editionWeek(new Date("2026-12-14T13:00:00Z")), "2026-12-14");
  assert.equal(editionWeek(new Date("2026-12-15T10:38:20Z")), "2026-12-14"); // real delayed run
  assert.equal(editionWeek(new Date("2026-12-14T05:59:00Z")), "2026-12-07"); // still Sunday in Costa Rica
  assert.equal(editionWeek(new Date("2026-12-14T06:00:00Z")), "2026-12-14");
  assert.equal(editionWeek(new Date("2027-01-01T12:00:00Z")), "2026-12-28");
  assert.equal(branchWeek("content/weekly-2026-12-15"), "2026-12-14");
  for (const ref of ["fix/x", "feature/content/weekly-2026-12-14", "content/videos-2026-12-14", "content/weekly-hola", "content/weekly-2026-99-99"]) assert.equal(branchWeek(ref), null);
});

test("sources are read from PR descriptions, also with Windows line ends and parentheses", () => {
  assert.deepEqual(sourcesIn(bodyWith(MONGABAY, "https://x.org/a_(b)").replace(/\n/g, "\r\n")), [MONGABAY, "https://x.org/a_(b)"]);
});

test("reasons a person can act on", () => {
  assert.match(draftFailureReason(["anthropic_error 400: Your credit balance is too low"]), /no tiene saldo/);
  assert.match(draftFailureReason(["anthropic_error 401: invalid x-api-key"]), /rechazó la clave/);
  assert.match(draftFailureReason(["not_latam_foodtech: no", "not_latam_foodtech: no"]), /ninguna encaja/);
  assert.match(draftFailureReason([]), /ninguna trata/);
});

test("the real case: Nov 2 PR left open → closed, new edition with other sources, notice", opts, async (t) => {
  const dir = tmp(t), gh = await fakeGitHub([NOV_2_PR]);
  t.after(gh.close);
  const NOW = "2026-11-09T22:54:11Z";
  const prep = await edition(dir, gh, "prepare", { NOW });
  assert.equal(prep.code, 0, prep.log);
  assert.deepEqual([prep.outputs.generate, prep.outputs.branch], ["true", "content/weekly-2026-11-09"]);
  assert.deepEqual([gh.prs[0].state, gh.prs[0].merged_at], ["closed", null]);
  assert.deepEqual(gh.comments, [{ on: 4, body: EXPIRED_COMMENT }]);
  assert.deepEqual(skipped(dir), [AGFEED, MONGABAY]);

  const site = siteCopy(dir);
  await gitInit(dir, site);
  const fresh = ["https://bichosdecampo.com/nueva-1/", "https://bichosdecampo.com/nueva-2/"];
  // The expired story comes first in the feed; it must not be proposed again
  const run = await agent(dir, site, { NEWS: JSON.stringify([MONGABAY, ...fresh]) });
  assert.equal(run.code, 0, run.log);
  const pr = await openPR(dir, site, gh, { BRANCH: prep.outputs.branch, WEEK: prep.outputs.week });
  assert.equal(pr.code, 0, pr.log);
  const created = gh.prs.find((p) => p.head.ref === "content/weekly-2026-11-09");
  assert.ok(created && created.state === "open");
  assert.ok(sourcesIn(created.body).length > 0 && sourcesIn(created.body).every((u) => fresh.includes(u)), created.body);

  const n = await edition(dir, gh, "notify", { NOW, WEEK: prep.outputs.week });
  assert.equal(n.code, 0, n.log);
  const count = sourcesIn(created.body).length;
  assert.equal(gh.issues.length, 1);
  assert.deepEqual(gh.issues[0].assignees, ["anabernini-creator"]);
  assert.match(gh.issues[0].title, new RegExp(`9 de noviembre de 2026 lista para revisar: ${count} artículo`));
  assert.ok(gh.issues[0].body.includes(created.html_url));
  assert.match(created.body, new RegExp(`Closes #${gh.issues[0].number}\\n$`));
});

test("eight weeks without any review: an edition and one open notice every week", opts, async (t) => {
  const dir = tmp(t), gh = await fakeGitHub([NOV_2_PR]);
  t.after(gh.close);
  for (let i = 1; i <= 8; i++) {
    const NOW = new Date(Date.UTC(2026, 10, 2 + 7 * i, 20)).toISOString();
    const prep = await edition(dir, gh, "prepare", { NOW });
    assert.equal(prep.outputs.generate, "true", `week ${i}: ${prep.log}`);
    gh.addPR({ ref: prep.outputs.branch, body: bodyWith(`https://x.org/${i}`) });
    await edition(dir, gh, "notify", { NOW, WEEK: prep.outputs.week });
    assert.equal(gh.prs.filter((p) => p.state === "open").length, 1);
    assert.equal(gh.issues.filter((x) => x.state === "open").length, 1);
  }
  assert.equal(gh.issues.length, 8);
  assert.ok(gh.prs.every((p) => !p.merged_at));
});

test("agent failure: red, clear reason, no PR; the retry updates the same notice", opts, async (t) => {
  const dir = tmp(t), gh = await fakeGitHub();
  t.after(gh.close);
  const NOW = "2026-11-09T14:00:00Z", WEEK = "2026-11-09", site = siteCopy(dir);
  const run = await agent(dir, site, { NEWS: '["https://bichosdecampo.com/a/"]', AI: "Your credit balance is too low" });
  assert.equal(run.code, 1);
  assert.match(run.log, /::error::No se pudo escribir ningún artículo\. La cuenta de Anthropic no tiene saldo/);
  assert.deepEqual(readdirSync(site).sort(), readdirSync(ROOT).filter((f) => ![".git", "node_modules", ".wrangler", ".claude"].includes(f)).sort());

  await edition(dir, gh, "notify", { NOW, WEEK, REASON: run.outputs.reason });
  assert.equal(gh.prs.length, 0);
  const [notice] = gh.issues;
  assert.match(notice.title, /No se pudo preparar la edición del 9 de noviembre/);
  assert.match(notice.body, /no tiene saldo[\s\S]*Cómo reintentar[\s\S]*Run workflow/);

  await edition(dir, gh, "notify", { NOW, WEEK, REASON: "Otra falla" }); // failed again
  gh.addPR({ ref: "content/weekly-2026-11-09", body: bodyWith("https://x.org/1") }); // then it worked
  await edition(dir, gh, "notify", { NOW, WEEK });
  await edition(dir, gh, "notify", { NOW, WEEK }); // and running again changes nothing
  assert.equal(gh.issues.length, 1);
  assert.match(notice.title, /lista para revisar: 1 artículo$/);
  assert.equal(gh.comments.length, 2);
  assert.match(gh.comments[1].body, /pull\/\d+/);
});

test("missing key: red with the reason", opts, async (t) => {
  const dir = tmp(t);
  const run = await exec("node", ["scripts/weekly-content-agent.mjs"], { dir });
  assert.equal(run.code, 1);
  assert.match(run.outputs.reason, /Falta la clave ANTHROPIC_API_KEY/);
});

test("zero articles: red with the reason, and the PR step never opens an empty PR", opts, async (t) => {
  const dir = tmp(t), gh = await fakeGitHub(), site = siteCopy(dir);
  t.after(gh.close);
  const run = await agent(dir, site, {});
  assert.equal(run.code, 1);
  assert.match(run.outputs.reason, /No se encontró ninguna noticia nueva y verificable.*no respondieron: 1/);
  await gitInit(dir, site);
  const pr = await openPR(dir, site, gh, { BRANCH: "content/weekly-2026-11-09", WEEK: "2026-11-09" });
  assert.equal(pr.code, 1);
  assert.match(pr.outputs.reason, /no hay artículos/);
  assert.equal(gh.prs.length, 0);
});

test("PR step: a failed push is explained", opts, async (t) => {
  const dir = tmp(t), gh = await fakeGitHub(), site = siteCopy(dir);
  t.after(gh.close);
  await gitInit(dir, site);
  writeFileSync(join(site, "index.html"), "changed");
  rmSync(join(dir, "origin.git"), { recursive: true });
  const pr = await openPR(dir, site, gh, { BRANCH: "content/weekly-2026-11-09", WEEK: "2026-11-09" });
  assert.notEqual(pr.code, 0);
  assert.match(pr.outputs.reason, /no se pudo subir la rama content\/weekly-2026-11-09/);
});

test("technical PRs and forks are not editions", opts, async (t) => {
  const others = [
    { number: 5, ref: "feature/directorio" }, { number: 6, ref: "fix/tbdc-nova-mutum" }, { number: 7, ref: "content/videos-2026-11-02" },
    { number: 8, ref: "content/weekly-2026-11-02", repo: "stranger/futurofood", body: bodyWith("https://x.org/spam") },
    { number: 9, ref: "content/weekly-2026-11-09", repo: "stranger/futurofood" },
  ];
  const dir = tmp(t), gh = await fakeGitHub(others);
  t.after(gh.close);
  const prep = await edition(dir, gh, "prepare", { NOW: "2026-11-09T14:00:00Z" });
  assert.equal(prep.outputs.generate, "true");
  assert.ok(gh.prs.every((p) => p.state === "open"));
  assert.deepEqual([gh.comments, skipped(dir)], [[], []]);
});

test("no duplicates: open or merged edition of the week; a discarded one can be redone", opts, async (t) => {
  // Tuesday in UTC, still that week in Costa Rica
  for (const [pr, generate] of [[{ state: "open" }, "false"], [{ merged: true }, "false"], [{ state: "closed" }, "true"]]) {
    const dir = tmp(t), gh = await fakeGitHub([{ number: 9, ref: "content/weekly-2026-11-09", body: bodyWith("https://x.org/1"), ...pr }]);
    t.after(gh.close);
    const prep = await edition(dir, gh, "prepare", { NOW: "2026-11-10T10:38:00Z" });
    assert.deepEqual([prep.code, prep.outputs.generate], [0, generate], JSON.stringify(pr));
    assert.equal(gh.comments.length, 0);
    assert.deepEqual(skipped(dir), ["https://x.org/1"]);
    if (pr.merged) {
      await edition(dir, gh, "notify", { WEEK: "2026-11-09" });
      assert.equal(gh.issues.length, 0);
    }
  }
});

test("editorial PRs beyond the first page of 100 still count", opts, async (t) => {
  const many = Array.from({ length: 130 }, (_, i) => ({ number: 1000 + i, ref: `fix/${i}` }));
  const dir = tmp(t), gh = await fakeGitHub([...many, NOV_2_PR]);
  t.after(gh.close);
  await edition(dir, gh, "prepare", { NOW: "2026-11-09T14:00:00Z" });
  assert.equal(gh.prs.at(-1).state, "closed");
});

test("GitHub down: red with a reason", opts, async (t) => {
  const dir = tmp(t), gh = await fakeGitHub();
  t.after(gh.close);
  gh.down = true;
  const prep = await edition(dir, gh, "prepare", {});
  assert.equal(prep.code, 1);
  assert.match(prep.outputs.reason, /No se pudo consultar o actualizar GitHub/);
});
