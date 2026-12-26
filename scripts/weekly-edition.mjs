#!/usr/bin/env node
// Housekeeping around the weekly content agent (weekly-content-agent.yml), so
// one unreviewed edition never blocks the next:
//
//   prepare  Before the agent. Closes, without merging, editorial PRs from
//            earlier weeks. Tells the workflow whether to generate this week's
//            edition or whether it already has an open or merged PR. Writes the
//            sources of every earlier editorial PR (merged, expired, discarded)
//            to SKIP_URLS_PATH so they are never proposed again.
//   notify   After the agent, whatever happened. Keeps ONE issue per week,
//            assigned to Ana: "edition ready" with the PR link, or what failed
//            and how to retry. The PR gets "Closes #issue", so merging it
//            closes the issue. Notices of earlier weeks are closed.
//
// An edition is identified by the Monday of its week in Costa Rica: GitHub can
// start Monday's run many hours late, when it is already Tuesday in UTC.
// Editorial PRs are branches content/weekly-YYYY-MM-DD of this repository.
// Everything else (fix/…, feature/…, content/videos-…, forks) is ignored.
//
// Uses only the GitHub REST API. Tests: node --test tests/weekly-edition.test.mjs

import { appendFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const OWNER_LOGIN = "anabernini-creator";
const LABEL = "edicion-semanal";
const WORKFLOW = "weekly-content-agent.yml";
export const EXPIRED_COMMENT = "Edición vencida: no se revisó a tiempo. Se preparó la edición de esta semana.";

// ---------- weeks ----------

const mondayOf = (date) => {
  const d = new Date(date);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
};
// Costa Rica is UTC-6 all year (no daylight saving time)
export const editionWeek = (now = new Date()) => mondayOf(now.getTime() - 6 * 3600e3);

// The Monday of an editorial branch, or null when the branch isn't editorial.
// Older branches carry the date of their run, which may not be a Monday.
export function branchWeek(ref) {
  const m = /^content\/weekly-(\d{4}-\d{2}-\d{2})$/.exec(ref || "");
  const t = m && Date.parse(`${m[1]}T12:00:00Z`);
  return t ? mondayOf(t) : null;
}

// The "**Fuente:** [name](url)" lines written by renderReviewSummary()
export const sourcesIn = (body) => [...(body || "").matchAll(/\*\*Fuente:\*\* \[[^\]]*\]\((\S+)\)\s*$/gm)].map((m) => m[1]);

// ---------- GitHub ----------

const env = process.env;
const REPO = env.GITHUB_REPOSITORY;

async function api(method, path, body) {
  const res = await fetch(`${env.GITHUB_API_URL || "https://api.github.com"}/repos/${REPO}${path}`, {
    method,
    headers: { authorization: `Bearer ${env.GH_TOKEN}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28" },
    body: body && JSON.stringify(body),
  });
  if (!res.ok) throw Object.assign(new Error(`GitHub ${method} ${path}: ${res.status} ${(await res.text()).slice(0, 200)}`), { status: res.status });
  return res.json();
}
async function list(path) {
  const all = [];
  for (let page = 1; ; page++) {
    const items = await api("GET", `${path}&per_page=100&page=${page}`);
    all.push(...items);
    if (items.length < 100) return all;
  }
}
// This repository's editorial PRs. Anyone can open a PR from a fork with any
// branch name, so forks never count.
async function editorialPRs() {
  return (await list("/pulls?state=all"))
    .filter((p) => p.head.repo?.full_name === REPO)
    .map((p) => ({ number: p.number, url: p.html_url, body: p.body || "", week: branchWeek(p.head.ref), state: p.merged_at ? "merged" : p.state }))
    .filter((p) => p.week);
}

const output = (key, value) => {
  const line = `${key}=${String(value).replace(/\s+/g, " ").trim()}`;
  console.log(line);
  if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, line + "\n");
};
const now = () => (env.NOW ? new Date(env.NOW) : new Date()); // NOW: only for tests

// ---------- prepare ----------

async function prepare() {
  const week = editionWeek(now());
  output("week", week);
  output("branch", `content/weekly-${week}`);
  const prs = await editorialPRs();

  const expired = prs.filter((p) => p.state === "open" && p.week < week);
  for (const p of expired) {
    await api("PATCH", `/pulls/${p.number}`, { state: "closed" });
    await api("POST", `/issues/${p.number}/comments`, { body: EXPIRED_COMMENT });
    console.log(`Closed expired edition #${p.number} (${p.week})`);
  }

  const urls = [...new Set(prs.flatMap((p) => sourcesIn(p.body)))].sort();
  if (env.SKIP_URLS_PATH) writeFileSync(env.SKIP_URLS_PATH, urls.join("\n") + "\n");
  console.log(`${urls.length} source(s) from earlier editorial PRs will be skipped`);

  const current = prs.find((p) => p.week === week && p.state !== "closed");
  output("generate", !current);
  if (current) console.log(`::notice::La edición del ${week} ya tiene un PR (${current.state}): ${current.url}`);
}

// ---------- notify ----------

const marker = (week) => `<!-- edicion:${week} -->`;
const day = (week) => new Date(`${week}T12:00:00Z`).toLocaleDateString("es", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
// Errors can quote outside text (headlines, API answers): shown as plain code
const quote = (s) => "```text\n" + s.replace(/`/g, "'") + "\n```";

function readyNotice(week, pr) {
  const n = sourcesIn(pr.body).length;
  const count = `${n} artículo${n === 1 ? "" : "s"}`;
  return {
    title: `Edición del ${day(week)} lista para revisar: ${count}`,
    comment: `La edición ya está lista: ${count} en ${pr.url}`,
    body: [
      marker(week),
      `La edición semanal está lista para tu revisión.`,
      "",
      `- **Artículos:** ${n}`,
      `- **Pull request:** ${pr.url}`,
      "",
      "Al fusionar el PR se publican los artículos y este aviso se cierra solo. Si no lo fusionas antes del próximo lunes, esa edición se cierra como vencida y se prepara una nueva.",
    ].join("\n"),
  };
}

function failureNotice(week, reason) {
  const server = env.GITHUB_SERVER_URL || "https://github.com";
  const run = `${server}/${REPO}/actions/runs/${env.GITHUB_RUN_ID}`;
  return {
    title: `No se pudo preparar la edición del ${day(week)}`,
    comment: `Otro intento sin éxito ([ver registro](${run})):\n\n${quote(reason)}`,
    body: [
      marker(week),
      "El agente semanal no preparó la edición, así que esta semana no hay PR para revisar.",
      "",
      "**Qué pasó:**",
      quote(reason),
      "",
      "**Cómo reintentar:**",
      `1. Si el problema es la clave o el saldo de Anthropic, corrígelo primero en [console.anthropic.com](https://console.anthropic.com/) o en [los secretos del repositorio](${server}/${REPO}/settings/secrets/actions).`,
      `2. Abre [Weekly content agent](${server}/${REPO}/actions/workflows/${WORKFLOW}), pulsa **Run workflow**, deja la rama \`main\` y confirma.`,
      "3. Si sale bien, este mismo aviso se actualiza con el enlace al PR.",
      "",
      `[Registro completo de la ejecución](${run}). Si no haces nada, el agente lo intenta de nuevo el próximo lunes.`,
    ].join("\n"),
  };
}

async function notify() {
  const week = env.WEEK || editionWeek(now());
  const [prs, found] = [await editorialPRs(), await list(`/issues?state=all&labels=${LABEL}`)];
  const issues = found.filter((i) => !i.pull_request).sort((a, b) => a.number - b.number);

  // Notices of earlier weeks are out of date
  for (const old of issues) {
    const oldWeek = /<!-- edicion:(\d{4}-\d{2}-\d{2}) -->/.exec(old.body || "")?.[1];
    if (old.state !== "open" || !oldWeek || oldWeek >= week) continue;
    await api("PATCH", `/issues/${old.number}`, { state: "closed", state_reason: "not_planned" });
    console.log(`Closed notice #${old.number} (${oldWeek})`);
  }

  const existing = issues.find((i) => (i.body || "").includes(marker(week)));
  const current = prs.filter((p) => p.week === week);
  if (current.some((p) => p.state === "merged")) {
    if (existing?.state === "open") await api("PATCH", `/issues/${existing.number}`, { state: "closed", state_reason: "completed" });
    console.log(`The ${week} edition is already merged: nothing to announce`);
    return;
  }

  const pr = current.find((p) => p.state === "open");
  const notice = pr ? readyNotice(week, pr) : failureNotice(week, env.REASON?.trim() || "La ejecución se interrumpió sin dar un motivo. Revisa el registro.");
  let number = existing?.number;
  if (!existing) {
    await api("POST", "/labels", { name: LABEL, color: "4ADE80", description: "Aviso del agente semanal" })
      .catch((e) => { if (e.status !== 422) throw e; }); // 422: it already exists
    number = (await api("POST", "/issues", { title: notice.title, body: notice.body, labels: [LABEL], assignees: [OWNER_LOGIN] })).number;
    console.log(`Notice #${number}: ${notice.title}`);
  } else if (!pr || existing.state !== "open" || existing.title !== notice.title || !existing.body.includes(`${pr.url}\n`)) {
    // GitHub emails new comments, not edits: the comment is what alerts Ana
    await api("PATCH", `/issues/${number}`, { title: notice.title, body: notice.body, state: "open" });
    await api("POST", `/issues/${number}/comments`, { body: notice.comment });
    console.log(`Notice #${number} updated: ${notice.title}`);
  }
  if (pr && !new RegExp(`Closes #${number}\\b`).test(pr.body)) {
    await api("PATCH", `/pulls/${pr.number}`, { body: `${pr.body.trimEnd()}\n\nCloses #${number}\n` });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const command = { prepare, notify }[process.argv[2]];
  if (!command) throw new Error("usage: weekly-edition.mjs prepare|notify");
  command().catch((e) => {
    output("reason", `No se pudo consultar o actualizar GitHub. ${e.message}`);
    console.error(`::error::${e.message.replace(/\s+/g, " ")}`);
    process.exitCode = 1;
  });
}
