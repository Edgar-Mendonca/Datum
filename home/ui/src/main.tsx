// Datum Home's window: one card per Datum app (installed first), with its version, its drawing, one main button
// (Install, Update or Open) and a "…" menu; a toolbar to filter, sort, search and update; dialogs for release notes,
// choosing a version, removing an app, reviewing updates and saving installers; and a Settings page.
// It checks for new versions when it opens (unless turned off) and never in the background.
import { render } from "solid-js/web";
import { For, Show, createSignal, onMount, onCleanup, createMemo } from "solid-js";
import { createStore, reconcile } from "solid-js/store";
import "@fontsource/ibm-plex-sans/400.css";
import "@fontsource/ibm-plex-sans/600.css";
import "@fontsource/ibm-plex-mono/500.css";
import "./styles.css";
import "./glyphs.css";
import { GLYPHS } from "./glyphs";
import { desktop, invoke, listen, type App, type CardInfo, type Catalog, type Places, type Progress, type Release, type Settings } from "./api";
import family from "../../../brand/datum-icon.svg";
import plan from "../../../brand/datum-plan-icon.svg";
import plot from "../../../brand/datum-plot-icon.svg";
import atlas from "../../../brand/datum-atlas-icon.svg";
import sim from "../../../brand/datum-sim-icon.svg";
import calc from "../../../brand/datum-calc-icon.svg";
import mesh from "../../../brand/datum-mesh-icon.svg";
import pipe from "../../../brand/datum-pipe-icon.svg";
import schema from "../../../brand/datum-schema-icon.svg";
import layout from "../../../brand/datum-layout-icon.svg";
import flow from "../../../brand/datum-flow-icon.svg";

const ICONS: Record<string, string> = { plan, plot, atlas, sim, calc, mesh, pipe, schema, layout, flow };
// The apps' accents on dark paper (FAMILY §3); a new app uses its own accent until it is added here.
const DARK: Record<string, string> = { plan: "#4C9BEA", plot: "#3FC2B2", atlas: "#A58BEA", sim: "#F08A5D", calc: "#F0B450", mesh: "#63A1B4", pipe: "#A3D65C", schema: "#E07BC9", layout: "#8FB3D9", flow: "#8C9CF0" };
const SITE = "https://edgar-mendonca.github.io/Datum/";
const GH = "https://github.com/";
const mb = (b = 0) => (b ? `${(b / 1048576).toFixed(b > 10485760 ? 0 : 1)} MB` : "");
const mb1 = (b = 0) => `${(b / 1048576).toFixed(1)} MB`;
const secs = (s: number) => (s < 60 ? `${Math.max(1, Math.round(s))} s` : `${Math.floor(s / 60)} min ${Math.round(s % 60)} s`);
const day = (d: string) => (d ? new Date(`${d}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }) : "");
const short = (a: App) => a.name.replace(/^Datum /, "");

/** One plain line for each step of an install or update. */
const say = (p: Progress | undefined, label: string) => {
  if (!p) return `${label}…`;
  const f = p.file ? ` ${p.file}` : "";
  switch (p.stage) {
    case "checksums": return `Fetching the checksum list for${f}${p.total ? ` (${mb1(p.total)})` : ""}…`;
    case "download": {
      const d = p.done ?? 0, t = p.total ?? 0, r = p.rate ?? 0;
      const of = t ? `${mb1(d)} of ${mb1(t)} · ${Math.min(100, Math.floor((d / t) * 100))}%` : mb1(d);
      const left = t && r > 0 && d < t ? ` · about ${secs((t - d) / r)} left` : "";
      return `Downloading${f}: ${of}${r > 0 ? ` · ${mb1(r)}/s` : ""}${left}`;
    }
    case "retry": return `Could not get ${p.file}: ${p.reason}. Trying again in ${p.wait} s (try ${p.attempt} of ${p.of})…`;
    case "verify": return `Downloaded ${mb1(p.done)}. Checking its SHA-256 against the release's checksum list…`;
    case "verified": return `Checksum matches (SHA-256 ${p.sha}…).`;
    case "waiting": return "Downloaded and checked. Waiting for another installer to finish…";
    case "install": return "Installing for your user account (no administrator rights)…";
    case "validate": return "Checking that Windows lists the new version…";
  }
};
const pct = (p?: Progress) => (p?.stage === "download" && p.total ? Math.min(100, (100 * (p.done ?? 0)) / p.total) : p && !["checksums", "retry", "waiting"].includes(p.stage) ? 100 : 0);
const IND = ["install", "verify", "checksums", "retry", "waiting", "validate"];

type Row = { app: App; info?: CardInfo; busy?: string; prog?: Progress; error?: string };
type Dialog =
  | { kind: "notes"; id: string; list?: Release[]; error?: string }
  | { kind: "choose"; id: string; list?: Release[]; error?: string; pick?: string }
  | { kind: "remove"; id: string }
  | { kind: "review"; pick: string[] }
  | { kind: "offline"; pick: string[]; busy?: boolean; prog?: Progress; error?: string }
  | { kind: "system"; text: string }
  | { kind: "home" };
const DEFAULTS: Settings = { group: true, signin: false, check: true, review: true, tests: false, theme: "auto", layout: "cards", drawings: true, keep: false, show_hidden: false, pinned: [], hidden: [] };

function Home() {
  const [rows, setRows] = createStore<Row[]>([]);
  const [set, setSet] = createStore<Settings>({ ...DEFAULTS });
  const [cat, setCat] = createSignal<{ source: string; saved?: number | null }>({ source: "site" });
  const [checking, setChecking] = createSignal(false);
  const [checked, setChecked] = createSignal("");
  const [version, setVersion] = createSignal("");
  const [self, setSelf] = createSignal<Release | null>(null);
  const [selfBusy, setSelfBusy] = createSignal(false);
  const [selfProg, setSelfProg] = createSignal<Progress | undefined>();
  const [notice, setNotice] = createSignal("");
  const [view, setView] = createSignal<"apps" | "settings">("apps");
  const [pane, setPane] = createSignal("general");
  const [filter, setFilter] = createSignal<"all" | "installed" | "updates">("all");
  const [sort, setSort] = createSignal("name");
  const [q, setQ] = createSignal("");
  const [menu, setMenu] = createSignal<{ id: string; x: number; y: number; up: boolean } | null>(null);
  const [dlg, setDlg] = createSignal<Dialog | null>(null);
  const [toast, setToast] = createSignal("");
  const [places, setPlaces] = createSignal<Places | null>(null);
  const [dlSize, setDlSize] = createSignal(0);
  const [updatingAll, setUpdatingAll] = createSignal(false);
  let searchEl: HTMLInputElement | undefined;

  const idx = (id: string) => rows.findIndex(r => r.app.id === id);
  const row = (id: string) => rows[idx(id)];
  const say2 = (msg: string) => { setToast(msg); clearTimeout((say2 as any).t); (say2 as any).t = setTimeout(() => setToast(""), 3600); };
  const web = (url: string) => invoke("open_url", { url }).catch(e => say2(String(e)));

  // Theme: the setting, else Windows.
  const dark = matchMedia("(prefers-color-scheme: dark)");
  const applyTheme = () => { document.documentElement.dataset.theme = set.theme === "auto" ? (dark.matches ? "dark" : "light") : set.theme; };
  dark.addEventListener("change", applyTheme);
  const save = async (patch: Partial<Settings>) => {
    const next = { ...set, ...patch } as Settings;
    setSet(reconcile(next)); applyTheme();
    try { setSet(reconcile(await invoke<Settings>("set_settings", { settings: next }))); } catch (e) { say2(`Could not save the setting: ${e}`); }
  };

  const refresh = async (id: string) => {
    const i = idx(id); if (i < 0) return;
    try { setRows(i, "info", await invoke<CardInfo>("card", { app: rows[i].app })); }
    catch (e) { setRows(i, "error", String(e)); }
  };
  const check = async (fetch = true) => {
    if (checking()) return;
    setChecking(true);
    try {
      const c = await invoke<Catalog>("catalog", { fetch });
      setCat({ source: c.source, saved: c.saved });
      setRows(c.apps.map(app => { const old = rows.find(r => r.app.id === app.id); return old ? { ...old, app: old.busy ? old.app : app } : { app }; }));
      await Promise.all(c.apps.filter(a => !rows[idx(a.id)]?.busy).map(a => refresh(a.id)));
      setChecked(new Date().toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" }));
      if (fetch) invoke<Release | null>("home_update", { site: c.home }).then(setSelf).catch(() => {});
    } catch (e) { console.error(e); }
    finally { setChecking(false); }
  };

  // Install, update, reinstall, remove: one at a time per app; the card shows every step.
  const run = async (id: string, label: string, cmd: string, args: object) => {
    const i = idx(id); if (i < 0 || rows[i].busy) return;
    setRows(i, { busy: label, prog: undefined, error: undefined });
    try { await invoke(cmd, args); if (cmd === "install") say2(`${rows[idx(id)].app.name} is ready.`); }
    catch (e) { setRows(idx(id), "error", String(e)); }
    finally { setRows(idx(id), { busy: undefined, prog: undefined }); await refresh(id); }
  };
  const install = (r: Row, rel?: Release, label?: string) => {
    const c = r.info?.card; const release = rel ?? c?.release; if (!release) return;
    return run(r.app.id, label ?? (c?.action === "update" ? "Updating" : "Installing"), "install", { app: r.app, release });
  };
  const openApp = (r: Row) => invoke("open", { app: r.app }).then(() => setTimeout(() => recheck(r.app.id), 2000)).catch(e => setRows(idx(r.app.id), "error", String(e)));
  const recheck = async (id: string) => {
    const i = idx(id); if (i < 0 || rows[i].busy || !rows[i].info?.card.installed) return;
    try { const on = await invoke<boolean>("running", { app: rows[i].app }); const j = idx(id); if (j >= 0 && rows[j].info) setRows(j, "info", "running", on); } catch { /* keep */ }
  };
  let lastFocus = 0;
  const onFocus = () => { if (Date.now() - lastFocus < 3000) return; lastFocus = Date.now(); rows.forEach(r => recheck(r.app.id)); };

  const hasUpdate = (r: Row) => r.info?.card.action === "update";
  const updates = () => rows.filter(r => hasUpdate(r) && (set.show_hidden || !set.hidden.includes(r.app.id)));
  const anyBusy = () => rows.some(r => r.busy) || selfBusy() || (dlg()?.kind === "offline" && !!(dlg() as any).busy);
  const updateMany = async (ids: string[]) => {
    if (updatingAll()) return;
    setUpdatingAll(true);
    try { for (const id of ids) { const r = row(id); if (r && hasUpdate(r) && !r.info!.running) await install(r); } } finally { setUpdatingAll(false); }
  };
  const updateAll = () => set.review ? setDlg({ kind: "review", pick: updates().filter(r => !r.info!.running).map(r => r.app.id) }) : updateMany(updates().map(r => r.app.id));

  const shown = createMemo(() => {
    const t = q().trim().toLowerCase();
    let list = rows.filter(r => (set.show_hidden || !set.hidden.includes(r.app.id)) && (!t || `${r.app.name} ${r.app.tagline}`.toLowerCase().includes(t)));
    if (filter() === "installed") list = list.filter(r => r.info?.card.installed);
    if (filter() === "updates") list = list.filter(hasUpdate);
    const by: Record<string, (a: Row, b: Row) => number> = {
      name: (a, b) => a.app.name.localeCompare(b.app.name),
      date: (a, b) => (b.info?.card.release?.date ?? "").localeCompare(a.info?.card.release?.date ?? ""),
      size: (a, b) => (b.info?.card.release?.size ?? 0) - (a.info?.card.release?.size ?? 0),
    };
    const pinned = (r: Row) => (set.pinned.includes(r.app.id) ? 1 : 0);
    return [...list].sort((a, b) => pinned(b) - pinned(a) || by[sort()](a, b));
  });
  const groups = createMemo(() => {
    const l = shown();
    if (!set.group || filter() !== "all") return [{ title: "", list: l }];
    const inst = l.filter(r => r.info?.card.installed), not = l.filter(r => !r.info?.card.installed);
    return [{ title: `Installed · ${inst.length}`, list: inst }, { title: `Not installed · ${not.length}`, list: not }].filter(g => g.list.length);
  });
  const hiddenCount = () => set.hidden.filter(id => rows.some(r => r.app.id === id)).length;

  // The "…" menu.
  const openMenu = (id: string, el: HTMLElement) => { const b = el.getBoundingClientRect(); setMenu({ id, x: b.right, y: b.bottom, up: b.bottom > innerHeight - 440 }); };
  const act = async (k: string, r: Row) => {
    setMenu(null);
    const a = r.app, inst = r.info?.card.installed;
    switch (k) {
      case "open": return openApp(r);
      case "notes": setDlg({ kind: "notes", id: a.id }); return loadVersions(a.id, "notes");
      case "choose": setDlg({ kind: "choose", id: a.id }); return loadVersions(a.id, "choose");
      case "pin": return save({ pinned: set.pinned.includes(a.id) ? set.pinned.filter(x => x !== a.id) : [...set.pinned, a.id] });
      case "hide": await save({ hidden: [...set.hidden, a.id] }); return say2(`${a.name} is hidden. Show it again below the apps or in Settings › Advanced.`);
      case "unhide": return save({ hidden: set.hidden.filter(x => x !== a.id) });
      case "explorer": return invoke("reveal", { app: a }).catch(e => say2(String(e)));
      case "shortcut": return invoke<string>("shortcut", { app: a }).then(() => say2(`Added ${a.name} to the desktop.`), e => say2(String(e)));
      case "repair": {
        if (!inst) return;
        const same = r.info?.card.release?.version === inst.version ? r.info.card.release : undefined;
        if (same) return install(r, same, "Repairing");
        setDlg({ kind: "choose", id: a.id, pick: inst.version }); return loadVersions(a.id, "choose");
      }
      case "page": return web(`${SITE}apps/${a.id}`);
      case "gh": return web(`${GH}${a.repo}`);
      case "rels": return web(`${GH}${a.repo}/releases`);
      case "issue": return web(`${GH}${a.repo}/issues/new`);
      case "remove": return setDlg({ kind: "remove", id: a.id });
    }
  };
  const loadVersions = async (id: string, kind: "notes" | "choose") => {
    try {
      const list = await invoke<Release[]>("versions", { app: row(id).app, tests: set.tests });
      const d = dlg(); if (d && d.kind === kind && d.id === id) setDlg({ ...d, list, pick: (d as any).pick ?? list[0]?.version } as Dialog);
    } catch (e) {
      const d = dlg(); if (d && d.kind === kind && d.id === id) setDlg({ ...d, error: String(e), list: kind === "notes" && row(id).info?.card.release ? [row(id).info!.card.release!] : [] } as Dialog);
    }
  };

  const openSettings = async () => {
    setView(view() === "settings" ? "apps" : "settings");
    invoke<Places>("places").then(setPlaces).catch(() => {});
    invoke<number>("downloads_size").then(setDlSize).catch(() => {});
  };
  const systemInfo = async () => setDlg({ kind: "system", text: await invoke<string>("system_info").catch(() => "Datum Home") });

  onMount(async () => {
    listen("progress", (p: Progress) => {
      if (p.id === "home") { setSelfProg(p); return; }
      if (p.id === "offline") { const d = dlg(); if (d?.kind === "offline") setDlg({ ...d, prog: p }); return; }
      const i = idx(p.id); if (i >= 0) setRows(i, { prog: p });
    });
    try { setSet(reconcile(await invoke<Settings>("get_settings"))); } catch { /* defaults */ }
    applyTheme();
    invoke<string>("version").then(v => {
      setVersion(v);
      invoke<string | null>("last_update").then(s => {
        if (s) setNotice(s === "ok" ? `Datum Home was updated to ${v}.` : `The last update of Datum Home did not finish: ${s.replace(/^failed\s*/, "")}`);
      }).catch(() => {});
    }).catch(() => {});
    window.addEventListener("focus", onFocus);
    const keys = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") { e.preventDefault(); setView("apps"); searchEl?.focus(); }
      if (e.key === "Escape") { if (menu()) setMenu(null); else if (dlg() && !(dlg() as any).busy) setDlg(null); }
    };
    window.addEventListener("keydown", keys);
    const away = (e: PointerEvent) => { if (menu() && !(e.target as HTMLElement).closest(".menu")) setMenu(null); };
    window.addEventListener("pointerdown", away, true);
    onCleanup(() => { window.removeEventListener("keydown", keys); window.removeEventListener("pointerdown", away, true); });
    if (desktop) check(set.check);
  });

  const Card = (p: { r: Row }) => {
    const r = p.r;
    const c = () => r.info?.card;
    const inst = () => c()?.installed;
    const rel = () => c()?.release;
    const upd = () => c()?.action === "update";
    const pinned = () => set.pinned.includes(r.app.id);
    const glyph = () => set.drawings && GLYPHS[r.app.id];
    return (
      <article class="card" classList={{ busy: !!r.busy }} style={{ "--c-light": r.app.accent || "#0B5CAD", "--c-dark": DARK[r.app.id] ?? r.app.accent ?? "#6AAEF0" }}>
        <div class="strip">
          <Show when={pinned()}><span class="pin" title="Pinned">◆</span></Show>
          <span>{inst() && upd() ? <>{inst()!.version || "?"} <span>→</span> <span class="to">{rel()!.version}</span></> : inst() ? `v${inst()!.version}` : rel() ? `v${rel()!.version}` : "…"}</span>
          <span class="grow" />
          <button onClick={() => web(`${GH}${r.app.repo}`)}>GITHUB ↗</button>
        </div>
        <div class="cbody" classList={{ plain: !glyph() }}>
          <div>
            <div class="who"><img src={r.app.logo || ICONS[r.app.id] || family} alt="" /><div><h2>{r.app.name}</h2><p>{r.app.tagline}</p></div></div>
            <div class="badges">
              <Show when={!r.busy && c()}>
                {upd() ? <span class="badge upd">Update available</span> : inst() ? <span class="badge ok">Up to date</span> : c()!.action === "install" ? <span class="badge new">Available to install</span> : <span class="badge">Coming soon</span>}
              </Show>
              <Show when={rel()}><span class="badge">{/^0\./.test(rel()!.version) ? "Alpha" : "Stable"}</span></Show>
              <Show when={r.info?.running}><span class="badge run">Running</span></Show>
            </div>
            <Show when={rel()}><p class="meta">{rel()!.size ? `Download ${mb(rel()!.size)} · ` : ""}released {day(rel()!.date)}</p></Show>
            <Show when={rel()?.setup}><p class="trust"><i />SHA-256 checked before it runs · from {short(r.app)}'s GitHub releases</p></Show>
          </div>
          <Show when={glyph()}><div class="draw" innerHTML={glyph() as string} /></Show>
        </div>
        <Show when={r.busy}>
          <div class="prog">
            <div class="bar" classList={{ ind: r.busy === "Removing" || IND.includes(r.prog?.stage ?? "") }}><i style={{ width: `${pct(r.prog)}%` }} /></div>
            <p aria-live="polite">{r.busy === "Removing" ? "Removing with the app's own uninstaller; your files and documents are kept…" : say(r.prog, r.busy!)}</p>
          </div>
        </Show>
        <Show when={r.error || r.info?.error}><p class="err">{r.error || r.info?.error}</p></Show>
        <div class="acts">
          <Show when={!r.busy} fallback={<button class="btn main" disabled>{r.busy}…</button>}>
            <Show when={upd()}>
              <button class="btn" disabled={r.info!.running} onClick={() => openApp(r)}>{r.info!.running ? "Running" : `Open ${inst()!.version}`}</button>
              <button class="btn acc main" disabled={r.info!.running} title={r.info!.running ? "Close the app first" : ""} onClick={() => install(r)}>Update <span class="dim">· {mb(rel()!.size)}</span></button>
            </Show>
            <Show when={!upd() && inst()}><button class="btn acc main" disabled={r.info!.running} onClick={() => openApp(r)}>{r.info!.running ? "Running" : "Open"}</button></Show>
            <Show when={!inst() && c()?.action === "install"}><button class="btn solid main" onClick={() => install(r)}>Install <span class="dim">{rel()!.size ? `· ${mb(rel()!.size)}` : ""}</span></button></Show>
            <Show when={!inst() && c() && c()!.action === "unavailable"}><button class="btn main" disabled>Not available yet</button></Show>
            <Show when={!c()}><button class="btn main" disabled>Checking…</button></Show>
          </Show>
          <button class="btn sq" aria-label={`More for ${r.app.name}`} aria-haspopup="menu" onClick={e => openMenu(r.app.id, e.currentTarget)}>…</button>
        </div>
      </article>
    );
  };

  const Menu = (p: { m: { id: string; x: number; y: number; up: boolean } }) => {
    const m = p.m, r = row(m.id); if (!r) return null;
    const inst = r.info?.card.installed, hidden = set.hidden.includes(r.app.id);
    let el!: HTMLDivElement;
    onMount(() => { const w = el.offsetWidth, h = el.offsetHeight; el.style.left = `${Math.max(8, Math.min(innerWidth - w - 8, m.x - w))}px`; el.style.top = `${m.up ? Math.max(8, m.y - 40 - h) : m.y + 4}px`; el.querySelector("button")?.focus(); });
    const keys = (e: KeyboardEvent) => {
      const b = [...el.querySelectorAll("button")], i = b.indexOf(document.activeElement as HTMLButtonElement);
      if (e.key === "ArrowDown") { e.preventDefault(); b[(i + 1) % b.length].focus(); }
      if (e.key === "ArrowUp") { e.preventDefault(); b[(i - 1 + b.length) % b.length].focus(); }
    };
    const it = (k: string, t: string, extra = "", cls = "") => <button role="menuitem" class={cls} onClick={() => act(k, r)}>{t}{extra && <span>{extra}</span>}</button>;
    return (
      <div class="menu" role="menu" ref={el} onKeyDown={keys}>
        {inst && it("open", r.info?.running ? "Running" : "Open", inst.version)}
        {it("notes", "Release notes")}
        {it("choose", "Choose version…")}
        <hr />
        {it("pin", set.pinned.includes(r.app.id) ? "Unpin" : "Pin to top")}
        {hidden ? it("unhide", "Show this app again") : it("hide", "Hide app")}
        {inst && <hr />}
        {inst && it("explorer", "Show in Explorer")}
        {inst && it("shortcut", "Add desktop shortcut")}
        {inst && it("repair", `Repair (reinstall ${inst.version})`)}
        <hr />
        {it("page", "About on the Datum site", "↗")}
        {it("gh", "GitHub repository", "↗")}
        {it("rels", "All releases", "↗")}
        {it("issue", "Report an issue", "↗")}
        {inst && <hr />}
        {inst && it("remove", "Uninstall…", "", "red")}
      </div>
    );
  };

  const Head = (p: { app?: App; title: string; busy?: boolean }) => (
    <header>{p.app && <img src={p.app.logo || ICONS[p.app.id] || family} alt="" />}<h2>{p.title}</h2><button class="x" disabled={p.busy} aria-label="Close" onClick={() => setDlg(null)}>×</button></header>
  );
  const Dialogs = (p: { d: Dialog }) => {
    const d = p.d;
    const a = "id" in d ? row(d.id)?.app : undefined;
    const accent = a ? { "--c-light": a.accent, "--c-dark": DARK[a.id] ?? a.accent } : {};
    return (
      <div class="scrim" onPointerDown={e => { if (e.target === e.currentTarget && !(d as any).busy) setDlg(null); }}>
        <div class="dlg" role="dialog" aria-modal="true" style={accent as any}>
          {d.kind === "notes" && a && <>
            <Head app={a} title={`What's new in ${a.name}`} />
            <div class="in notes">
              {d.error && <p class="warn">{d.error} Showing the newest release only.</p>}
              {!d.list ? <p class="muted">Reading the releases…</p> : d.list.slice(0, 8).map(rel => <><h4>{rel.version} · {day(rel.date)}{rel.pre ? " · test version" : ""}</h4><div>{rel.notes || "No notes for this release."}</div></>)}
            </div>
            <footer><button class="btn" onClick={() => web(`${GH}${a.repo}/releases`)}>All releases ↗</button><button class="btn solid" onClick={() => setDlg(null)}>Close</button></footer>
          </>}
          {d.kind === "choose" && a && (() => {
            const inst = row(a.id).info?.card.installed?.version;
            return <>
              <Head app={a} title={`Choose a version of ${a.name}`} />
              <div class="in">
                <p class="warn">Older versions are for going back after a problem. A file saved by a newer version may not open in an older one: keep a copy of your files first.</p>
                {d.error && <p class="err" style={{ margin: 0 }}>{d.error}</p>}
                {!d.list ? <p class="muted">Reading the releases…</p> : d.list.length === 0 ? <p class="muted">No installable versions found.</p> :
                  <div class="vlist">{d.list.slice(0, 30).map((rel, k) => (
                    <label><input type="radio" name="ver" checked={d.pick === rel.version} onChange={() => setDlg({ ...d, pick: rel.version })} />
                      <span><b>{rel.version}</b><small>{day(rel.date)}{k === 0 ? " · newest" : ""}{rel.version === inst ? " · installed" : ""}{rel.pre ? " · test" : ""}</small></span>
                      <span>{(rel.notes.split("\n").find(l => l.trim()) ?? "").replace(/^[#*\s-]+/, "").slice(0, 120)}</span></label>))}</div>}
              </div>
              <footer><button class="btn" onClick={() => setDlg(null)}>Cancel</button>
                <button class="btn acc" disabled={!d.list?.length || !d.pick || !!row(a.id).busy} onClick={() => {
                  const rel = d.list!.find(x => x.version === d.pick); setDlg(null);
                  if (rel) install(row(a.id), rel, rel.version === inst ? "Repairing" : d.list!.indexOf(rel) > 0 ? "Installing an older version" : "Installing");
                }}>{d.pick && d.pick === inst ? "Reinstall this version" : "Install this version"}</button></footer>
            </>;
          })()}
          {d.kind === "remove" && a && <>
            <Head app={a} title={`Remove ${a.name} ${row(a.id).info?.card.installed?.version ?? ""}?`} />
            <div class="in"><p>Datum Home runs {a.name}'s own uninstaller. <b>Your files and documents are kept.</b> You can install it again any time.</p></div>
            <footer><button class="btn" onClick={() => setDlg(null)}>Cancel</button><button class="btn danger solid" onClick={() => { setDlg(null); run(a.id, "Removing", "uninstall", { app: a }); }}>Uninstall</button></footer>
          </>}
          {d.kind === "review" && <>
            <Head title={`Update ${updates().length} apps`} />
            <div class="in">
              <div class="vlist">{updates().map(r => (
                <label style={{ "--c": r.app.accent }}><input type="checkbox" disabled={r.info!.running} checked={d.pick.includes(r.app.id)} onChange={e => setDlg({ ...d, pick: e.currentTarget.checked ? [...d.pick, r.app.id] : d.pick.filter(x => x !== r.app.id) })} />
                  <span><b>{short(r.app)}</b><small>{r.info!.card.installed!.version} → {r.info!.card.release!.version} · {mb(r.info!.card.release!.size)}</small></span>
                  <span>{r.info!.running ? "Open now: close it to update." : (r.info!.card.release!.notes.split("\n").find(l => l.trim()) ?? "").replace(/^[#*\s-]+/, "").slice(0, 140)}</span></label>))}</div>
              <p class="meta">One installer runs at a time. Each file is checked with SHA-256 before it runs.</p>
            </div>
            <footer><button class="btn" onClick={() => setDlg(null)}>Cancel</button><button class="btn solid" disabled={!d.pick.length} onClick={() => { const ids = d.pick; setDlg(null); updateMany(ids); }}>Update {d.pick.length} selected</button></footer>
          </>}
          {d.kind === "offline" && <>
            <Head title="Installers for another computer" busy={d.busy} />
            <div class="in">
              <p>Datum Home saves the newest installer of each app you choose, with a SHA256SUMS.txt and a READ ME, into a new folder in your Downloads folder. Copy it to a USB stick for a computer without internet.</p>
              <div class="vlist">{rows.filter(r => r.info?.card.release?.setup).map(r => (
                <label style={{ "--c": r.app.accent }}><input type="checkbox" disabled={d.busy} checked={d.pick.includes(r.app.id)} onChange={e => setDlg({ ...d, pick: e.currentTarget.checked ? [...d.pick, r.app.id] : d.pick.filter(x => x !== r.app.id) })} />
                  <span><b>{short(r.app)}</b><small>{r.info!.card.release!.version} · {mb(r.info!.card.release!.size)}</small></span><span /></label>))}</div>
              {d.busy && <p class="mono" aria-live="polite">{say(d.prog, "Saving")}</p>}
              {d.error && <p class="err" style={{ margin: 0 }}>{d.error}</p>}
            </div>
            <footer><button class="btn" disabled={d.busy} onClick={() => setDlg(null)}>Cancel</button>
              <button class="btn solid" disabled={d.busy || !d.pick.length} onClick={async () => {
                setDlg({ ...d, busy: true, error: undefined });
                try { const path = await invoke<string>("save_installers", { apps: d.pick.map(id => row(id).app) }); setDlg(null); say2(`Saved to ${path}`); }
                catch (e) { const x = dlg(); if (x?.kind === "offline") setDlg({ ...x, busy: false, error: String(e) }); }
              }}>{d.busy ? "Saving…" : `Save ${d.pick.length} installers`}</button></footer>
          </>}
          {d.kind === "system" && <>
            <Head title="System details" />
            <div class="in"><p>Paste these into an issue so a problem can be found faster. Nothing is sent by itself.</p><pre class="sys">{d.text}</pre></div>
            <footer><button class="btn" onClick={() => setDlg(null)}>Close</button>
              <button class="btn" onClick={() => navigator.clipboard?.writeText(d.text).then(() => say2("Copied."), () => say2("Select the text and copy it."))}>Copy</button>
              <button class="btn solid" onClick={() => invoke("report_issue", { details: d.text }).catch(e => say2(String(e)))}>Report on GitHub</button></footer>
          </>}
          {d.kind === "home" && <>
            <Head title={`What's new in Datum Home ${self()?.version ?? ""}`} />
            <div class="in notes">{self()?.notes || "No notes for this release."}</div>
            <footer><button class="btn solid" onClick={() => setDlg(null)}>Close</button></footer>
          </>}
        </div>
      </div>
    );
  };

  const Sw = (p: { k: keyof Settings; t: string; s: string; locked?: boolean }) => (
    <div class="row"><div class="t"><b>{p.t}</b><small>{p.s}</small></div>
      <input type="checkbox" class="sw" aria-label={p.t} disabled={p.locked} checked={!!set[p.k]} onChange={e => save({ [p.k]: e.currentTarget.checked } as Partial<Settings>)} /></div>
  );
  const Line = (p: { t: string; s: string; children: any }) => <div class="row"><div class="t"><b>{p.t}</b><small>{p.s}</small></div>{p.children}</div>;
  const PANES: [string, string, () => any][] = [
    ["general", "General", () => <>
      <Sw k="group" t="Group apps not installed" s="Lists apps you have not installed in their own section below yours." />
      <Sw k="signin" t="Open Datum Home when you sign in" s="Opens the window when you sign in to Windows. It still checks only then, and runs nothing in the background." />
      <Line t="Ask before removing an app" s="Uninstall always asks first. Your files and documents are never removed."><input type="checkbox" class="sw" checked disabled aria-label="Ask before removing an app" /></Line>
      <p class="why"><b>Not in Datum Home:</b> keeping it running in the tray. Datum checks for new versions only when you open it, so nothing needs to stay running.</p>
    </>],
    ["updates", "Updates", () => <>
      <Sw k="check" t="Check for new versions when Datum Home opens" s="One request to the Datum site. When off, Datum Home shows the list from its last check until you press Check again." />
      <Sw k="review" t="Show what's new before updating" s="Update all first lists every update with its size and notes, and you choose which ones." />
      <Sw k="tests" t="Show test versions" s="Versions marked as previews on GitHub, in Choose version. For testers; they may have rough edges." />
      <Line t="Datum Home itself" s="When a new Datum Home is ready, a strip at the top says so. It updates only when you press Update and restart."><span class="badge">Ask me</span></Line>
    </>],
    ["appearance", "Appearance", () => <>
      <Line t="Theme" s="Follow Windows, or always light or dark."><div class="seg" role="group" aria-label="Theme">{(["auto", "light", "dark"] as const).map(t => <button aria-pressed={set.theme === t} onClick={() => save({ theme: t })}>{t === "auto" ? "Auto" : t[0].toUpperCase() + t.slice(1)}</button>)}</div></Line>
      <Line t="Layout" s="Cards with each app's drawing, or a compact list."><div class="seg" role="group" aria-label="Layout">{(["cards", "list"] as const).map(l => <button aria-pressed={set.layout === l} onClick={() => save({ layout: l })}>{l === "cards" ? "Cards" : "List"}</button>)}</div></Line>
      <Sw k="drawings" t="Show each app's drawing" s="The small animated drawing of what each app does, as on the Datum site. Still when Windows asks for less motion." />
    </>],
    ["downloads", "Downloads", () => <>
      <Line t="Where downloads go" s="Each installer goes into its own new folder here and is checked before it runs; the folder is removed afterwards."><span class="path">{places()?.downloads ?? "%TEMP%\\DatumHome"}</span></Line>
      <Sw k="keep" t="Keep installers after installing" s="Lets you reinstall without downloading again. They are kept in Datum Home's data folder." />
      <Line t="Installers for another computer" s="Save chosen apps' installers with a SHA256SUMS.txt to your Downloads folder, for a PC without internet."><button class="btn" disabled={anyBusy()} onClick={() => setDlg({ kind: "offline", pick: rows.filter(r => r.info?.card.installed && r.info.card.release?.setup).map(r => r.app.id) })}>Save installers…</button></Line>
      <Line t="Clear downloads" s={`Removes kept installers and leftover downloads (${mb1(dlSize())}). Installed apps are not affected.`}>
        <button class="btn" disabled={anyBusy() || !dlSize()} onClick={() => invoke<number>("clear_downloads").then(n => { say2(`Cleared ${mb1(n)}.`); invoke<number>("downloads_size").then(setDlSize); }, e => say2(String(e)))}>Clear</button></Line>
    </>],
    ["advanced", "Advanced", () => <>
      <Sw k="show_hidden" t="Show hidden apps" s="Apps you hid with … › Hide app." />
      <Line t="System details" s="Windows and the version of each Datum app, to paste into an issue. Nothing is sent by itself."><button class="btn" onClick={systemInfo}>Show details</button></Line>
      <Line t="Reset Datum Home" s="Forgets pins, hidden apps and these settings. Apps and files stay."><button class="btn danger" onClick={() => save({ ...DEFAULTS }).then(() => say2("Datum Home's settings were reset."))}>Reset</button></Line>
    </>],
    ["about", "About", () => <>
      <Line t={`Datum Home ${version()}`} s="Installs, updates, opens and removes the Datum apps. Free and open source (MIT)."><button class="btn" onClick={() => web(`${GH}Edgar-Mendonca/Datum/releases`)}>Release notes</button></Line>
      <Line t="Source" s="Built in public by GitHub Actions from the Datum repository, with build provenance."><button class="btn" onClick={() => web(`${GH}Edgar-Mendonca/Datum/tree/HEAD/home`)}>GitHub</button></Line>
    </>],
  ];

  const status = () => checking() ? "Checking…" : cat().source === "site" ? `Checked ${checked() || "just now"} · from the Datum site`
    : cat().source === "saved" ? `List from the last check${cat().saved ? ` (${new Date(cat().saved! * 1000).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })})` : ""} · press ↻ to check` : "Built-in list · the Datum site could not be reached";

  return (
    <div class="app" classList={{ still: !set.drawings }}>
      <header class="top">
        <div class="brand"><img src={family} alt="" />Datum Home <span>Install · update · open</span></div>
        <div class="search"><label><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="11" cy="11" r="6.5" /><path d="M16 16l4.5 4.5" /></svg>
          <input ref={searchEl} type="search" placeholder="Search apps" autocomplete="off" aria-label="Search apps" value={q()} onInput={e => { setQ(e.currentTarget.value); setView("apps"); }} /><kbd>Ctrl+K</kbd></label></div>
        <button class="icon-btn" aria-pressed={view() === "settings"} aria-label="Settings" title="Settings" onClick={openSettings}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" /></svg>
        </button>
      </header>

      <Show when={notice()}><div class="banner amber"><span class="tag">NOTE</span><span class="grow">{notice()}</span><button class="btn" onClick={() => setNotice("")}>OK</button></div></Show>
      <Show when={self()}>{s => (
        <div class="banner">
          <span class="tag">UPDATE</span>
          <span class="grow">{selfBusy() ? say(selfProg(), "Downloading") : `Datum Home ${s().version} is ready${s().size ? `: a ${mb1(s().size)} download, checked with SHA-256 before it runs` : ""}.`}</span>
          <Show when={selfBusy()} fallback={<>
            <Show when={anyBusy()}><span class="mono muted">After the apps being installed are done</span></Show>
            <button class="btn" onClick={() => setDlg({ kind: "home" })}>What's new</button>
            <button class="btn solid" disabled={anyBusy()} onClick={async () => {
              setSelfBusy(true);
              try { await invoke("update_home", { release: s() }); } catch (e) { setSelfBusy(false); setSelfProg(undefined); say2(String(e)); }
            }}>Update and restart</button></>}>
            <div class="bar"><i style={{ width: `${pct(selfProg())}%` }} /></div>
          </Show>
        </div>
      )}</Show>

      <Show when={view() === "apps"}>
        <main class="view">
          <Show when={!desktop}><p class="note">Datum Home must run inside its desktop window.</p></Show>
          <div class="tools">
            <div class="seg" role="group" aria-label="Show">
              <button aria-pressed={filter() === "all"} onClick={() => setFilter("all")}>All</button>
              <button aria-pressed={filter() === "installed"} onClick={() => setFilter("installed")}>Installed</button>
              <button aria-pressed={filter() === "updates"} onClick={() => setFilter("updates")}>{updates().length ? `Updates (${updates().length})` : "Updates"}</button>
            </div>
            <label class="sort">Sort <select value={sort()} onChange={e => setSort(e.currentTarget.value)}><option value="name">Name (A–Z)</option><option value="date">Newest release</option><option value="size">Download size</option></select></label>
            <span class="grow" />
            <button class="btn solid" disabled={!updates().length || updatingAll()} onClick={updateAll}>{updatingAll() ? "Updating…" : updates().length ? `Update all (${updates().length})` : "Update all"}</button>
            <button class="btn sq" disabled={checking()} title="Check again" aria-label="Check again" onClick={() => check(true)}><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M20 12a8 8 0 1 1-2.3-5.7M20 4v5h-5" /></svg></button>
            <div class="seg" role="group" aria-label="Layout">
              <button aria-pressed={set.layout === "cards"} title="Cards" onClick={() => save({ layout: "cards" })}>▦</button>
              <button aria-pressed={set.layout === "list"} title="List" onClick={() => save({ layout: "list" })}>☰</button>
            </div>
          </div>
          <Show when={desktop && cat().source !== "site" && rows.length > 0}><p class="note">{cat().source === "saved" ? "The Datum site was not asked or could not be reached, so this is the list of apps from the last check. Installed apps open as usual." : "The Datum site could not be reached, so this is the built-in list of apps. Installed apps open as usual."}</p></Show>
          <Show when={shown().length} fallback={<Show when={rows.length}><p class="empty" style={{ "margin-top": "18px" }}>No app matches{q() ? ` “${q()}”` : ""}.</p></Show>}>
            <For each={groups()}>{g => <>
              {g.title ? <p class="sec">{g.title}</p> : <div style={{ height: "16px" }} />}
              <div class="grid" classList={{ list: set.layout === "list" }}><For each={g.list}>{r => <Card r={r} />}</For></div>
            </>}</For>
          </Show>
          <Show when={hiddenCount() && !set.show_hidden}><p class="sec">{hiddenCount()} hidden <button onClick={() => save({ show_hidden: true })}>Show</button></p></Show>
        </main>
      </Show>

      <Show when={view() === "settings"}>
        <main class="view">
          <button class="back" onClick={() => setView("apps")}>← Back to apps</button>
          <div class="set">
            <nav class="snav">{PANES.map(([k, t]) => <button aria-current={pane() === k} onClick={() => setPane(k)}>{t}</button>)}</nav>
            <div class="panel"><h3>{PANES.find(p => p[0] === pane())![1]}</h3>{PANES.find(p => p[0] === pane())![2]()}</div>
            <aside class="side">
              <div class="panel"><h3>Folders and status</h3>
                <dl>
                  <div><dt>Installs for</dt><dd>This user only (no administrator rights)</dd></div>
                  <div><dt>Apps go to</dt><dd>%LOCALAPPDATA%\Programs\</dd></div>
                  <div><dt>Datum Home's data</dt><dd>{places()?.data ?? "…"}</dd></div>
                  <div><dt>Log</dt><dd>{places()?.log ?? "…"}</dd></div>
                  <div><dt>Last check</dt><dd>{status()}</dd></div>
                </dl>
                <div class="two"><button class="btn" onClick={() => invoke("open_place", { which: "data" }).catch(e => say2(String(e)))}>Open data folder</button><button class="btn" onClick={() => invoke("open_place", { which: "logs" }).catch(e => say2(String(e)))}>Open log</button></div>
              </div>
              <div class="panel"><h3>Datum's promise</h3>
                <div class="promise"><span><i />No account, no sign-in</span><span><i />No tracking, no telemetry</span><span><i />Nothing runs in the background</span><span><i />Checks only when you open it</span><span><i />Your files are never touched</span></div>
              </div>
              <div class="panel"><h3>Help and feedback</h3>
                <Line t="Report a problem" s="Opens a new GitHub issue with your system details filled in. You read everything before you send it."><button class="btn" onClick={systemInfo}>Report</button></Line>
                <Line t="The Datum site" s="Apps, downloads and how each app is checked."><button class="btn" onClick={() => web(SITE)}>Open</button></Line>
              </div>
            </aside>
          </div>
        </main>
      </Show>

      <footer class="status"><span><i classList={{ off: cat().source !== "site" }} />{status()}</span><span>Downloads checked with SHA-256</span><span class="grow" /><span>Datum Home {version()}</span></footer>

      <Show when={menu()} keyed>{m => <Menu m={m} />}</Show>
      <Show when={dlg()} keyed>{d => <Dialogs d={d} />}</Show>
      <Show when={toast()}><div class="toast" role="status">{toast()}</div></Show>
    </div>
  );
}

render(() => <Home />, document.getElementById("app")!);
