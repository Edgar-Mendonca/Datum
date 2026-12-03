// Saves today's public numbers for every Datum app (and Datum Home) to stats/history.json: stars, forks,
// installer downloads, releases and open issues. Run once a day by .github/workflows/stats.yml; the site can
// later draw growth from this history (GitHub itself only gives today's totals). Needs Node 20+; no packages.
import { readFileSync, writeFileSync, existsSync } from "node:fs";

const token = process.env.GITHUB_TOKEN;
const get = async url => {
  const r = await fetch(url, { headers: { "User-Agent": "datum-stats", Accept: "application/vnd.github+json", ...(token ? { Authorization: `Bearer ${token}` } : {}) } });
  if (!r.ok) throw new Error(`${r.status} ${url}`);
  return r.json();
};
const installer = a => /\.(exe|msi|dmg|appimage|deb|rpm)$/i.test(a.name);

// Every release: GitHub gives at most 100 per page, so read pages until one comes back short.
async function allReleases(repo) {
  const all = [];
  for (let page = 1; page <= 20; page++) {
    const r = await get(`https://api.github.com/repos/${repo}/releases?per_page=100&page=${page}`);
    all.push(...r);
    if (r.length < 100) break;
  }
  return all;
}

function perRelease(list) {
  const dl = list.map(r => ({ tag: r.tag_name, date: String(r.published_at).slice(0, 10), n: r.assets.filter(installer).reduce((m, a) => m + a.download_count, 0) }));
  if (!dl.length) return {};
  const byDate = [...dl].sort((a, b) => a.date.localeCompare(b.date));
  const peak = dl.reduce((p, r) => (r.n > p.n ? r : p));
  return { first: byDate[0].n, newest: byDate[byDate.length - 1].n, peak: peak.n, peakTag: peak.tag };
}

async function numbers(repo, tagPrefix) {
  const [info, rels] = await Promise.all([get(`https://api.github.com/repos/${repo}`), allReleases(repo)]);
  const list = rels.filter(r => !r.draft && !r.prerelease && (tagPrefix ? r.tag_name.startsWith(tagPrefix) : true));
  return {
    stars: info.stargazers_count, forks: info.forks_count, openIssues: info.open_issues_count,
    downloads: list.reduce((n, r) => n + r.assets.filter(installer).reduce((m, a) => m + a.download_count, 0), 0),
    releases: list.length,
    // Downloads are not people: updates and re-downloads count again. These help estimate real installs:
    // the first release (before any update existed), the newest one, and the busiest single release.
    ...perRelease(list),
  };
}

const root = new URL("../", import.meta.url);
const apps = JSON.parse(readFileSync(new URL("apps.json", root), "utf8")).apps;
const today = new Date().toISOString().slice(0, 10);
const entry = { date: today, apps: {} };
for (const a of apps) {
  try { entry.apps[a.id] = await numbers(a.repo); } catch (e) { console.warn(`${a.id}: ${e.message}`); }
}
try { entry.apps.home = await numbers("Edgar-Mendonca/Datum", "home-v"); } catch (e) { console.warn(`home: ${e.message}`); }

const file = new URL("stats/history.json", root);
const history = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : { $schema: "Daily public numbers per Datum app (stats/snapshot.mjs): stars, forks, open issues, installer downloads and releases. One entry per day; a later run on the same day replaces it.", days: [] };
history.days = history.days.filter(d => d.date !== today).concat(entry).sort((x, y) => x.date.localeCompare(y.date));
writeFileSync(file, JSON.stringify(history, null, 1) + "\n");
console.log(`${today}: ${Object.keys(entry.apps).length} apps`, JSON.stringify(entry.apps));
