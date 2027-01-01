// Build-time data: reads each app's docs/site.json, CHANGELOG.md, logo and releases from GitHub.
// Nothing here runs in the browser. One missing file or a failed request never fails the build:
// the app shows "Coming soon" (or the values from apps.json) instead.
import { readFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import sharp from "sharp";
import { marked } from "marked";

export type Step = { title: string; text: string };
export type Stage = { v: string; title: string; when: string; items: string[] };
export type Shot = { path: string; raw: string; file: string; alt: string; bytes?: Uint8Array };
export type Section = { version: string; date: string; summary: string; html: string };
export type Release = { app: string; name: string; accent: string; version: string; date: string; url: string; summary: string };
/** Public numbers from GitHub: stars, forks, every release's installer downloads, issues closed. */
export type Stats = { stars: number; forks: number; downloads: number; releases: number; closedIssues?: number };
/** An app's issues from GitHub (pull requests left out): totals, the median days to close, and opened and closed per week for the last 12 weeks (oldest first). */
export type Issues = { opened: number; closed: number; open: number; medianDays?: number; weeks: { start: string; opened: number; closed: number }[] };
export type Latest = { version: string; date: string; url: string; download: string; size?: number; sums?: string; sha?: string; fromChangelog?: boolean };

/** The installer's SHA-256: GitHub's own digest of the asset, else its line in the release's SHA256SUMS.txt. */
async function shaOf(exe: any, sums: any): Promise<string | undefined> {
  const d = /^sha256:([0-9a-f]{64})$/i.exec(String(exe?.digest ?? ""));
  if (d) return d[1].toLowerCase();
  if (!exe || !sums) return undefined;
  const text: string | null = await get(sums.browser_download_url);
  const line = (text ?? "").split(/\r?\n/).find(l => l.trim().replace(/^[0-9a-f]{64}\s+\*?/i, "") === exe.name);
  return line ? line.slice(0, 64).toLowerCase() : undefined;
}
export type App = {
  id: string; repo: string; branch: string; name: string; accent: string; tagline: string; for: string;
  logo: string; about: string[]; steps: Step[]; highlights: string[]; shots: Shot[]; roadmap: Stage[]; changelog: Section[];
  latest?: Latest; releases: Release[]; hasSite: boolean; statusSet?: string; stats?: Stats; issues?: Issues;
};

// The repo root (the build runs in site/; import.meta.url moves when Astro bundles this file).
const ROOT = new URL("../", pathToFileURL(`${process.cwd()}/`));
const read = (p: string) => readFileSync(new URL(p, ROOT), "utf8");
const TOKEN = process.env.GITHUB_TOKEN;
// Offline and preview builds: DATUM_FIXTURE names a JSON file of { "<url>": <answer> } that stands in for GitHub's API.
const FIXTURE: Record<string, any> | null = process.env.DATUM_FIXTURE ? JSON.parse(readFileSync(process.env.DATUM_FIXTURE, "utf8")) : null;

async function get(url: string, kind: "text" | "json" | "bytes" = "text"): Promise<any> {
  if (FIXTURE && url in FIXTURE) return kind === "json" ? FIXTURE[url] : typeof FIXTURE[url] === "string" ? FIXTURE[url] : JSON.stringify(FIXTURE[url]);
  try {
    const api = url.startsWith("https://api.github.com/");
    const headers: Record<string, string> = { "User-Agent": "datum-site" };
    if (api) headers.Accept = "application/vnd.github+json";
    if (api && TOKEN) headers.Authorization = `Bearer ${TOKEN}`;
    const r = await fetch(url, { headers, signal: AbortSignal.timeout(20000) });
    if (!r.ok) { console.warn(`[datum] ${r.status} ${url}`); return null; }
    return kind === "json" ? await r.json() : kind === "bytes" ? new Uint8Array(await r.arrayBuffer()) : await r.text();
  } catch (e) { console.warn(`[datum] ${url}: ${(e as Error).message}`); return null; }
}

// Public text never names other products (FAMILY.md, "How we talk about Datum"). Lines in an app's
// CHANGELOG or site.json that do are left out of the site and listed in the build log for rewording.
export const NAMES = /\b(MS Project|Microsoft Project|MSP|Primavera|P6|GraphPad|Prism|OriginPro|Origin(?=[- ](power|style|like|look))|Granta|Ansys|SolidCraft|FieldCraft|solidcore|tangency[- ]?labs)\b/i;
export const flagged: string[] = [];
const plain = (text: string, where: string) => {
  if (!NAMES.test(text)) return true;
  flagged.push(`${where}: ${text.trim().slice(0, 140)}`);
  return false;
};

const svgUri = (svg: string) => `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;
const localSvg = (name: string) => existsSync(new URL(`brand/${name}`, ROOT)) ? read(`brand/${name}`) : null;
export const familyLogo = svgUri(read("brand/datum-icon.svg"));

// Release notes come from each app's CHANGELOG (Markdown). Any HTML written in it is shown as text, never run, and
// links go only to web pages (https or http), mail addresses or other parts of the site.
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const safeHref = (h: string) => /^(https?:|mailto:|#|\/(?!\/))/i.test(h.trim()) ? h.trim() : null;
marked.use({
  renderer: {
    html: (t: any) => esc(String(t.text ?? t.raw ?? "")),
    link(this: any, t: any) {
      const text = this.parser.parseInline(t.tokens);
      const href = safeHref(String(t.href ?? ""));
      return href ? `<a href="${esc(href)}"${t.title ? ` title="${esc(String(t.title))}"` : ""}>${text}</a>` : text;
    },
    image: (t: any) => esc(String(t.text ?? "")),
  },
});

/** Splits a CHANGELOG on "## X.Y.Z — date" headings; the first plain paragraph is the summary. */
export function parseChangelog(md: string, where = "CHANGELOG"): Section[] {
  const out: Section[] = [];
  for (let part of md.split(/^## /m).slice(1)) {
    const lines = part.split("\n");
    part = [lines[0], ...lines.slice(1).filter(l => plain(l, `${where} ${lines[0]}`))].join("\n");
    const nl = part.indexOf("\n"), head = part.slice(0, nl < 0 ? undefined : nl), body = nl < 0 ? "" : part.slice(nl + 1).trim();
    const m = head.match(/^v?(\d+\.\d+\.\d+)\s*[—–-]\s*(\d{4}-\d{2}-\d{2})/);
    if (!m) continue;
    const first = body.split(/\n\s*\n/)[0] ?? "";
    // The summary is the first plain paragraph, else the first bullet, as plain text.
    const bullet = body.match(/^[-*] (.+)$/m)?.[1] ?? "";
    // A paragraph that opens with a bold title ("**Checked on a real plan.** …") is summed up by that title.
    const lead = /^\*\*(.+?)\*\*/.exec(first)?.[1];
    let summary = (lead ?? (first && !/^([-*] |#)/.test(first) ? first : bullet)).replace(/\s+/g, " ").replace(/\*\*|`/g, "").trim();
    if (summary.length > 240) summary = `${summary.slice(0, 240).replace(/\s+\S*$/, "")}…`;
    out.push({ version: m[1], date: m[2], summary, html: marked.parse(body, { async: false }) as string });
  }
  return out;
}

/** The Monday (UTC) that starts each of the last `n` weeks, oldest first, as YYYY-MM-DD. */
export function weekStarts(n = 12, now = new Date()) {
  const d = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const monday = d - ((new Date(d).getUTCDay() + 6) % 7) * 86400000;
  return Array.from({ length: n }, (_, i) => new Date(monday - (n - 1 - i) * 7 * 86400000).toISOString().slice(0, 10));
}

/** Every issue of a repository (open and closed, pull requests left out), page by page; null when GitHub did not answer. */
async function issuesOf(repo: string): Promise<Issues | null> {
  const all: any[] = [];
  for (let page = 1; page <= 10; page++) {
    const r = await get(`https://api.github.com/repos/${repo}/issues?state=all&per_page=100&page=${page}`, "json");
    if (!Array.isArray(r)) { if (page === 1) return null; break; }
    all.push(...r.filter((i: any) => !i.pull_request));
    if (r.length < 100) break;
  }
  const starts = weekStarts(12), t0 = Date.parse(`${starts[0]}T00:00:00Z`);
  const week = (iso?: string) => { if (!iso) return -1; const t = Date.parse(iso); return t < t0 ? -1 : Math.min(11, Math.floor((t - t0) / (7 * 86400000))); };
  const weeks = starts.map(start => ({ start, opened: 0, closed: 0 }));
  const days: number[] = [];
  for (const i of all) {
    const o = week(i.created_at); if (o >= 0) weeks[o].opened++;
    if (i.closed_at) { const c = week(i.closed_at); if (c >= 0) weeks[c].closed++; days.push((Date.parse(i.closed_at) - Date.parse(i.created_at)) / 86400000); }
  }
  days.sort((a, b) => a - b);
  const medianDays = days.length ? Math.round((days.length % 2 ? days[(days.length - 1) / 2] : (days[days.length / 2 - 1] + days[days.length / 2]) / 2) * 10) / 10 : undefined;
  const closed = all.filter(i => i.state === "closed").length;
  return { opened: all.length, closed, open: all.length - closed, medianDays, weeks };
}

/** Every release of a repository: GitHub gives at most 100 per page, so the pages are read until one comes back short. */
async function releasesOf(repo: string): Promise<any[] | null> {
  const all: any[] = [];
  for (let page = 1; page <= 20; page++) {
    const r = await get(`https://api.github.com/repos/${repo}/releases?per_page=100&page=${page}`, "json");
    if (!Array.isArray(r)) return page === 1 ? null : all;
    all.push(...r);
    if (r.length < 100) break;
  }
  return all;
}

async function loadApp(e: any): Promise<App> {
  const raw = (p: string) => `https://raw.githubusercontent.com/${e.repo}/${e.branch ?? "HEAD"}/${p}`;
  // A missing, empty or broken site.json never drops the app: its details then come from apps.json, and its releases,
  // downloads, stars and issues are still read and counted.
  const siteText: string | null = await get(raw("docs/site.json"));
  let site: any = null;
  try { site = siteText?.trim() ? JSON.parse(siteText) : null; } catch { site = null; }
  if (siteText !== null && !site) console.warn(`[datum] ${e.id}: docs/site.json is empty or not valid JSON; using apps.json for its details`);
  const [md, rels, repo, closed, issues] = await Promise.all([get(raw("CHANGELOG.md")), releasesOf(e.repo),
    get(`https://api.github.com/repos/${e.repo}`, "json"), get(`https://api.github.com/search/issues?q=repo:${e.repo}+is:issue+is:closed&per_page=1`, "json"), issuesOf(e.repo)]);
  const s = site ?? {};
  const svg = await get(raw(s.logo ?? `docs/brand/datum-${e.id}-icon.svg`));
  const logo = svgUri(svg?.trimStart().startsWith("<svg") ? svg : localSvg(`datum-${e.id}-icon.svg`) ?? read("brand/datum-icon.svg"));
  const changelog = md ? parseChangelog(md, `${e.id} CHANGELOG`) : [];
  const app: App = {
    id: e.id, repo: e.repo, branch: e.branch ?? "HEAD", hasSite: !!site, statusSet: e.status ?? s.status,
    name: s.name ?? e.name, accent: s.accent ?? e.accent, tagline: s.tagline ?? e.tagline, for: s.for ?? e.for,
    logo, about: [s.about ?? e.about ?? []].flat().filter((p: string) => plain(p, `${e.id} about`)), steps: s.steps ?? e.steps ?? [],
    highlights: (s.highlights ?? []).filter((h: string) => plain(h, `${e.id} site.json`)),
    roadmap: (s.roadmap ?? []).map((r: Stage) => ({ ...r, items: r.items.filter(i => plain(i, `${e.id} roadmap ${r.v}`)) })), changelog, releases: [],
    shots: [],
  };
  // The screenshots (up to four; apps.json may override the app's list) are downloaded now and written into dist after the build; one that fails is left out.
  const shots = await Promise.all((e.screenshots ?? s.screenshots ?? (e.shot ? [e.shot] : [])).slice(0, 4).map(async (p: string): Promise<Shot> => {
    const base = p.split("/").pop()!.replace(/\.\w+$/, "");
    const png = await get(raw(p), "bytes");
    const bytes = png ? new Uint8Array(await sharp(png).resize({ width: 1440, withoutEnlargement: true }).webp({ quality: 82 }).toBuffer().catch(() => png)) : null;
    return { path: p, raw: raw(p), file: `apps/${e.id}/${base}.webp`, alt: `${app.name}: ${base.replace(/[-_]/g, " ")}`, bytes: bytes ?? undefined };
  }));
  app.shots = shots.filter(x => x.bytes);
  const gh = `https://github.com/${e.repo}`;
  const summary = (v: string) => changelog.find(c => c.version === v)?.summary ?? "";
  const list = Array.isArray(rels) ? rels.filter((r: any) => !r.draft && !r.prerelease) : [];
  if (list.length) {
    const r = list[0], v = String(r.tag_name).replace(/^v/, "");
    const exe = (r.assets ?? []).find((a: any) => /setup\.exe$/i.test(a.name));
    const sums = (r.assets ?? []).find((a: any) => /sha256sums\.txt$/i.test(a.name));
    app.latest = { version: v, date: String(r.published_at).slice(0, 10), url: r.html_url, download: exe?.browser_download_url ?? `${gh}/releases/latest`, size: exe?.size, sums: sums?.browser_download_url, sha: await shaOf(exe, sums) };
    app.releases = list.map((r: any) => {
      const v = String(r.tag_name).replace(/^v/, "");
      return { app: app.id, name: app.name, accent: app.accent, version: v, date: String(r.published_at).slice(0, 10), url: r.html_url, summary: summary(v) };
    });
  } else if (changelog.length) {
    // No release API (no token, rate limit, or no release yet): use the CHANGELOG, link to the releases page.
    const c = changelog[0];
    app.latest = { version: c.version, date: c.date, url: `${gh}/releases/tag/v${c.version}`, download: `${gh}/releases/latest`, fromChangelog: true };
    app.releases = changelog.map(c => ({ app: app.id, name: app.name, accent: app.accent, version: c.version, date: c.date, url: `${gh}/releases/tag/v${c.version}`, summary: c.summary }));
  }
  // Public numbers (only when GitHub answered; without a token the site simply leaves them out).
  if (repo && typeof repo.stargazers_count === "number") {
    const downloads = list.reduce((n: number, r: any) => n + (r.assets ?? []).filter((a: any) => /\.(exe|msi|dmg|appimage|deb|rpm)$/i.test(a.name)).reduce((m: number, a: any) => m + (a.download_count ?? 0), 0), 0);
    app.stats = { stars: repo.stargazers_count, forks: repo.forks_count ?? 0, downloads, releases: list.length,
      closedIssues: issues ? issues.closed : typeof closed?.total_count === "number" ? closed.total_count : undefined };
    if (issues) app.issues = issues;
  }
  return app;
}

/** Every app in apps.json, in order. Loaded once per build. */
export function loadAll(): Promise<App[]> {
  const g = globalThis as any;
  return g.__datumApps ??= (async () => {
    const entries = JSON.parse(read("apps.json")).apps;
    const apps = await Promise.all(entries.map((e: any) => loadApp(e).catch(err => {
      console.warn(`[datum] ${e.id}: ${err.message}`);
      return { ...e, branch: e.branch ?? "HEAD", logo: familyLogo, about: [e.about ?? []].flat(), steps: e.steps ?? [], highlights: [], shots: [], roadmap: [], changelog: [], releases: [], hasSite: false } as App;
    })));
    // One line per app in the build log: the version the site shows, where it came from, and the CHANGELOG's newest.
    for (const a of apps) console.log(`[datum] ${a.id}: ${a.latest ? `v${a.latest.version} (${a.latest.fromChangelog ? "from CHANGELOG, no release API" : "GitHub release"})` : "no release"}; CHANGELOG ${a.changelog[0]?.version ?? "none"}${a.stats ? `; ★${a.stats.stars} ⑂${a.stats.forks} ${a.stats.downloads} downloads, ${a.stats.releases} releases, ${a.stats.closedIssues ?? "?"} issues closed${a.issues ? ` (${a.issues.open} open, median ${a.issues.medianDays ?? "?"} days)` : ""}` : "; no GitHub numbers"}`);
    if (flagged.length) console.warn(`[datum] ${flagged.length} lines name another product and are left out:\n  ${flagged.join("\n  ")}`);
    return apps;
  })();
}

/** The newest releases across the family, newest first. */
/** Stable, Beta or Alpha: from apps.json ("status", the hub decides) or the app's site.json, else from the version (1.x stable; every 0.x is Alpha). */
export const statusOf = (a: App) => {
  if (a.statusSet) return a.statusSet;
  const v = a.latest?.version; if (!v) return "Coming soon";
  const [maj] = v.split(".").map(Number);
  return maj >= 1 ? "Stable" : "Alpha";
};

/** The newest release of each app, newest first. */
export const latestPerApp = (apps: App[]) => apps.map(a => a.releases[0]).filter(Boolean).sort((a, b) => b.date.localeCompare(a.date) || a.name.localeCompare(b.name));

export const latestReleases = (apps: App[], n = 6) =>
  apps.flatMap(a => a.releases).sort((a, b) => b.date.localeCompare(a.date) || cmpVer(b.version, a.version)).slice(0, n);
const cmpVer = (a: string, b: string) => { const x = a.split(".").map(Number), y = b.split(".").map(Number); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return (x[i] ?? 0) - (y[i] ?? 0); return 0; };

/** Writes the downloaded screenshots into the built site (called after the build), so pages never hotlink,
 *  and home.json: the list of apps Datum Home reads when it opens (with each app's newest release, for when GitHub is busy). */
export async function copyShots(dist: URL) {
  const apps = await loadAll();
  for (const a of apps) for (const s of a.shots) {
    const to = new URL(s.file, dist);
    mkdirSync(new URL(".", to), { recursive: true });
    writeFileSync(to, s.bytes!);
  }
  // Release notes as plain text (the CHANGELOG section of that version).
  const text = (html = "") => html.replace(/<li>/g, "- ").replace(/<\/(p|li|h\d)>/g, "\n").replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\n{3,}/g, "\n\n").trim();
  const latest = (a: App) => a.latest && !a.latest.fromChangelog && /setup\.exe$/i.test(a.latest.download)
    ? { version: a.latest.version, date: a.latest.date, notes: text(a.changelog.find(c => c.version === a.latest!.version)?.html), setup: a.latest.download,
        sums: a.latest.sums ?? null, size: a.latest.size ?? 0, page: a.latest.url } : null;
  const h = await loadHome();
  const home = { $schema: "Datum Home's list of apps and its own newest release, written by the Datum site at every build (site/src/lib/github.ts). Datum Home reads this instead of asking GitHub.",
    updated: new Date().toISOString(),
    home: h && h.sums ? { version: h.version, date: h.date, notes: h.notes, setup: h.download, sums: h.sums, size: h.size ?? 0, page: h.url } : null,
    apps: apps.map(a => ({ id: a.id, name: a.name, repo: a.repo, accent: a.accent, tagline: a.tagline, logo: a.logo, latest: latest(a) })) };
  writeFileSync(new URL("home.json", dist), JSON.stringify(home, null, 1));
  // The sitemap: every page of the site, for search engines.
  const site = "https://edgar-mendonca.github.io/Datum";
  const pages = ["", "download", "verification", "network", ...apps.map(a => `apps/${a.id}`)];
  writeFileSync(new URL("sitemap.xml", dist), `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${pages.map(p => `  <url><loc>${site}/${p}</loc></url>`).join("\n")}\n</urlset>\n`);
}

/** Datum Home, the app that installs and updates the others: its newest release in this repository (tags home-vX.Y.Z). */
export type HomeApp = { version: string; date: string; url: string; download: string; size?: number; sums?: string; sha?: string; notes: string };
export function loadHome(): Promise<HomeApp | null> {
  const g = globalThis as any;
  return g.__datumHome ??= (async () => {
    const rels = await releasesOf("Edgar-Mendonca/Datum");
    const r = (Array.isArray(rels) ? rels : []).find((r: any) => !r.draft && !r.prerelease && /^home-v\d/.test(r.tag_name));
    if (!r) return null;
    const exe = (r.assets ?? []).find((a: any) => /setup\.exe$/i.test(a.name));
    const sums = (r.assets ?? []).find((a: any) => /sha256sums\.txt$/i.test(a.name));
    return { version: String(r.tag_name).replace(/^home-v/, ""), date: String(r.published_at).slice(0, 10), url: r.html_url,
      download: exe?.browser_download_url ?? r.html_url, size: exe?.size, sums: sums?.browser_download_url, sha: await shaOf(exe, sums), notes: String(r.body ?? "").replace(/\r\n/g, "\n").trim() };
  })();
}

/** The accent, darkened until white text on it passes WCAG AA (4.5:1); for filled buttons. */
export function inkOf(hex: string) {
  let [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
  const lum = () => [r, g, b].map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }).reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0);
  while (1.05 / (lum() + 0.05) < 4.6) [r, g, b] = [r, g, b].map(v => Math.round(v * 0.94));
  return `#${[r, g, b].map(v => v.toString(16).padStart(2, "0")).join("")}`;
}

export const fmtDate = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
export const fmtSize = (b?: number) => b ? `${(b / 1048576).toFixed(b > 10485760 ? 0 : 1)} MB` : "";
export const app = async (id: string) => (await loadAll()).find(a => a.id === id);

/** The family's totals, when GitHub answered for at least one app. */
/** The hub repository's own numbers (Edgar-Mendonca/Datum: the website, the family memory and Datum Home), so the family
 * totals cover every Datum repository: its stars and forks, its closed issues, and Datum Home's releases and installer downloads. */
export type Hub = { stars: number; forks: number; closedIssues?: number; downloads: number; releases: number };
export function loadHub(): Promise<Hub | null> {
  const g = globalThis as any;
  return g.__datumHub ??= (async () => {
    const [repo, rels, closed] = await Promise.all([get("https://api.github.com/repos/Edgar-Mendonca/Datum", "json"), releasesOf("Edgar-Mendonca/Datum"),
      get("https://api.github.com/search/issues?q=repo:Edgar-Mendonca/Datum+is:issue+is:closed&per_page=1", "json")]);
    if (!repo || typeof repo.stargazers_count !== "number") return null;
    const home = (rels ?? []).filter((r: any) => !r.draft && !r.prerelease && /^home-v\d/.test(r.tag_name));
    const downloads = home.reduce((n: number, r: any) => n + (r.assets ?? []).filter((a: any) => /\.(exe|msi)$/i.test(a.name)).reduce((m: number, a: any) => m + (a.download_count ?? 0), 0), 0);
    console.log(`[datum] hub: ★${repo.stargazers_count} ⑂${repo.forks_count ?? 0}; Datum Home ${downloads} downloads, ${home.length} releases`);
    return { stars: repo.stargazers_count, forks: repo.forks_count ?? 0, closedIssues: typeof closed?.total_count === "number" ? closed.total_count : undefined, downloads, releases: home.length };
  })();
}

/** The family totals: every app, plus the hub repository and Datum Home when GitHub answered for them. */
export const totals = (apps: App[], hub: Hub | null = null) => {
  const st = apps.map(a => a.stats).filter(Boolean) as Stats[];
  if (!st.length) return null;
  const sum = (k: keyof Stats) => st.reduce((n, s) => n + (s[k] ?? 0), 0);
  const h = hub ?? { stars: 0, forks: 0, downloads: 0, releases: 0, closedIssues: undefined };
  const closed = st.some(s => s.closedIssues !== undefined) ? sum("closedIssues") + (h.closedIssues ?? 0) : undefined;
  return { downloads: sum("downloads") + h.downloads, stars: sum("stars") + h.stars, forks: sum("forks") + h.forks,
    releases: apps.reduce((n, a) => n + a.releases.length, 0) + h.releases, closedIssues: closed, home: hub ? hub.downloads : undefined };
};

/** Releases per day (or per week once the history is longer than eight weeks), stacked by app, for the In use chart. */
export function cadence(apps: App[]) {
  const all = apps.flatMap(a => a.releases.map(r => ({ id: a.id, date: r.date })));
  if (!all.length) return null;
  const day = (d: string) => Date.parse(`${d}T00:00:00Z`) / 86400000;
  const first = Math.min(...all.map(r => day(r.date))), last = Math.max(day(new Date().toISOString().slice(0, 10)), ...all.map(r => day(r.date)));
  const weekly = last - first > 56;
  const size = weekly ? 7 : 1, start = weekly ? first - ((first + 3) % 7) : first; // weeks start on Monday
  const n = Math.floor((last - start) / size) + 1;
  const bins = Array.from({ length: n }, (_, i) => ({ date: new Date((start + i * size) * 86400000).toISOString().slice(0, 10), by: {} as Record<string, number>, total: 0 }));
  for (const r of all) { const b = bins[Math.floor((day(r.date) - start) / size)]; b.by[r.id] = (b.by[r.id] ?? 0) + 1; b.total++; }
  return { weekly, bins, max: Math.max(...bins.map(b => b.total)) };
}

export const fmtNum = (n: number) => n.toLocaleString("en-GB");

/** One day of the family's public numbers (every app, plus the hub repository's stars and Datum Home), from stats/history.json. */
export type Day = { date: string; downloads: number; releases: number; stars: number };
/** The daily history for the In use section. A day on which an app could not be read carries its last numbers forward;
 * otherwise the numbers are shown as read, so a real fall (a star taken back, a release deleted) shows too. Empty when the file is missing. */
export function history(): Day[] {
  let days: any[] = [];
  try { days = JSON.parse(read("stats/history.json")).days ?? []; } catch { return []; }
  const last: Record<string, { downloads: number; releases: number; stars: number }> = {};
  return days.map(d => {
    for (const [id, v] of Object.entries<any>(d.apps ?? {})) {
      const p = last[id];
      last[id] = { downloads: v.downloads ?? p?.downloads ?? 0, releases: v.releases ?? p?.releases ?? 0, stars: v.stars ?? p?.stars ?? 0 };
    }
    const s = (k: "downloads" | "releases" | "stars") => Object.values(last).reduce((n, x) => n + x[k], 0);
    return { date: d.date, downloads: s("downloads"), releases: s("releases"), stars: s("stars") };
  });
}

/** One app's daily history (a missing day carried forward, like the family's), for its own page; empty when the app is not in the file. */
export function appHistory(id: string): Day[] {
  let days: any[] = [];
  try { days = JSON.parse(read("stats/history.json")).days ?? []; } catch { return []; }
  let p: Day | null = null;
  const out: Day[] = [];
  for (const d of days) {
    const v = d.apps?.[id]; if (!v && !p) continue;
    const day = { date: d.date, downloads: v?.downloads ?? p?.downloads ?? 0, releases: v?.releases ?? p?.releases ?? 0, stars: v?.stars ?? p?.stars ?? 0 };
    out.push(day); p = day;
  }
  return out;
}

/** Releases in each of the last 12 weeks (Monday to Sunday, UTC), from the release dates. */
export function releaseWeeks(rels: { date: string }[]) {
  const starts = weekStarts(12), t0 = Date.parse(`${starts[0]}T00:00:00Z`);
  const n = starts.map(start => ({ start, n: 0 }));
  for (const r of rels) { const t = Date.parse(`${r.date}T00:00:00Z`); if (t >= t0) n[Math.min(11, Math.floor((t - t0) / (7 * 86400000)))].n++; }
  return n;
}

/** The change over the last `n` days of the history (or over all of it when shorter), and how many days that covers. */
export function change(h: Day[], k: "downloads" | "releases" | "stars", n = 7) {
  if (h.length < 2) return null;
  const end = h[h.length - 1], from = h[Math.max(0, h.length - 1 - n)];
  const days = Math.round((Date.parse(end.date) - Date.parse(from.date)) / 86400000);
  return { by: end[k] - from[k], days };
}

/** A sparkline path in a 100 × 30 box for the last `n` days of one number. */
export function spark(h: Day[], k: "downloads" | "releases" | "stars", n = 30) {
  const s = h.slice(-n).map(d => d[k]);
  if (s.length < 2) return "";
  const lo = Math.min(...s), hi = Math.max(...s), r = hi - lo || 1;
  return s.map((v, i) => `${i ? "L" : "M"}${(i / (s.length - 1) * 100).toFixed(2)} ${(28 - (v - lo) / r * 26).toFixed(2)}`).join("");
}

/** The family's issues: every app's weeks added up, and the totals. Null when no app's issues were read. */
export function familyIssues(apps: App[]) {
  const with_ = apps.filter(a => a.issues);
  if (!with_.length) return null;
  const weeks = with_[0].issues!.weeks.map((w, k) => ({ start: w.start, opened: with_.reduce((n, a) => n + a.issues!.weeks[k].opened, 0), closed: with_.reduce((n, a) => n + a.issues!.weeks[k].closed, 0) }));
  return { weeks, opened: with_.reduce((n, a) => n + a.issues!.opened, 0), closed: with_.reduce((n, a) => n + a.issues!.closed, 0), open: with_.reduce((n, a) => n + a.issues!.open, 0) };
}
