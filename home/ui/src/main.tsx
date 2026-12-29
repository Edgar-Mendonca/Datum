// Datum Home's window: one card per Datum app with one main button (Install, Update or Open),
// Uninstall, the release notes and the app's web page. It checks everything when it opens; "Check again" repeats it.
import { render } from "solid-js/web";
import { For, Show, createSignal, onMount } from "solid-js";
import { createStore } from "solid-js/store";
import "@fontsource/ibm-plex-sans/400.css";
import "@fontsource/ibm-plex-sans/600.css";
import "@fontsource/ibm-plex-mono/500.css";
import "./styles.css";
import { desktop, invoke, listen, type App, type CardInfo, type Progress, type Release } from "./api";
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
const SITE = "https://edgar-mendonca.github.io/Datum/";
const mb = (b: number) => (b ? `${(b / 1048576).toFixed(b > 10485760 ? 0 : 1)} MB` : "");
// Exact sizes for the progress line: 12.4 MB of 52.0 MB, 3.1 MB/s, about 13 s left.
const mb1 = (b = 0) => `${(b / 1048576).toFixed(1)} MB`;
const secs = (s: number) => (s < 60 ? `${Math.max(1, Math.round(s))} s` : `${Math.floor(s / 60)} min ${Math.round(s % 60)} s`);
/** One plain line for each step of an install or update. */
const say = (p: Progress | undefined, label: string) => {
  if (!p) return `${label}…`;
  const f = p.file ? ` ${p.file}` : "";
  switch (p.stage) {
    case "checksums": return `Fetching the checksum list for${f}${p.total ? ` (${mb1(p.total)})` : ""}…`;
    case "download": {
      const d = p.done ?? 0, t = p.total ?? 0, r = p.rate ?? 0;
      const of = t ? `${mb1(d)} of ${mb1(t)} · ${Math.min(100, Math.floor((d / t) * 100))}%` : mb1(d);
      const speed = r > 0 ? ` · ${mb1(r)}/s` : "";
      const left = t && r > 0 && d < t ? ` · about ${secs((t - d) / r)} left` : "";
      return `Downloading${f}: ${of}${speed}${left}`;
    }
    case "retry": return `Could not get ${p.file}: ${p.reason}. Trying again in ${p.wait} s (try ${p.attempt} of ${p.of})…`;
    case "verify": return `Downloaded ${mb1(p.done)}. Checking its SHA-256 against the release's checksum list…`;
    case "verified": return `Checksum matches (SHA-256 ${p.sha}…). Starting the installer…`;
    case "waiting": return "Downloaded and checked. Waiting for another installer to finish…";
    case "install": return "Installing for your user account (no administrator rights)…";
    case "validate": return "Checking that Windows lists the new version…";
  }
};
// Waiting stages (checksum list, a retry, another installer) show an empty, moving bar, never a full one.
const pct = (p?: Progress) => (p?.stage === "download" && p.total ? Math.min(100, (100 * (p.done ?? 0)) / p.total) : p && !["checksums", "retry", "waiting"].includes(p.stage) ? 100 : 0);
const IND = ["install", "verify", "checksums", "retry", "waiting", "validate"];
const day = (d: string) => (d ? new Date(`${d}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }) : "");

type Row = { app: App; info?: CardInfo; busy?: string; prog?: Progress; error?: string; notes?: boolean; confirm?: boolean };

function Home() {
  const [rows, setRows] = createStore<Row[]>([]);
  const [online, setOnline] = createSignal(true);
  const [checking, setChecking] = createSignal(false);
  const [checked, setChecked] = createSignal("");
  const [version, setVersion] = createSignal("");
  const [self, setSelf] = createSignal<Release | null>(null);
  const [selfBusy, setSelfBusy] = createSignal("");
  const [selfProg, setSelfProg] = createSignal<Progress | undefined>();
  const [source, setSource] = createSignal<{ source: string; saved?: number | null }>({ source: "site" });
  const [notice, setNotice] = createSignal("");
  const [updatingAll, setUpdatingAll] = createSignal(false);

  const idx = (id: string) => rows.findIndex(r => r.app.id === id);
  const refresh = async (id: string) => {
    const i = idx(id);
    if (i < 0) return;
    try { setRows(i, "info", await invoke<CardInfo>("card", { app: rows[i].app })); }
    catch (e) { setRows(i, "error", String(e)); }
  };
  const check = async () => {
    if (checking()) return;
    setChecking(true);
    try {
      const c = await invoke<{ online: boolean; source: string; saved?: number | null; apps: App[]; home: Release | null }>("catalog");
      setOnline(c.online);
      setSource({ source: c.source, saved: c.saved });
      // Keep what each card is doing (a download, an error, an open dialog) and only refresh the rest.
      setRows(c.apps.map(app => {
        const old = rows.find(r => r.app.id === app.id);
        return old ? { ...old, app: old.busy ? old.app : app } : { app };
      }));
      await Promise.all(c.apps.filter(a => !rows[idx(a.id)]?.busy).map(a => refresh(a.id)));
      setChecked(new Date().toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" }));
      invoke<Release | null>("home_update", { site: c.home }).then(setSelf).catch(() => {});
    } catch (e) {
      // Keep the cards already shown.
      setOnline(false);
      console.error(e);
    } finally { setChecking(false); }
  };

  // Install, Update, Uninstall: one at a time per app; the card shows progress and any error.
  const run = async (id: string, label: string, cmd: string, args: object) => {
    const i = idx(id);
    if (i < 0 || rows[i].busy) return;
    setRows(i, { busy: label, prog: undefined, error: undefined, confirm: false });
    try { await invoke(cmd, args); }
    catch (e) { setRows(idx(id), "error", String(e)); }
    finally { setRows(idx(id), { busy: undefined, prog: undefined }); await refresh(id); }
  };
  const main = (r: Row) => {
    const c = r.info?.card;
    if (!c || r.busy) return;
    if (c.action === "open") return openApp(r);
    if (c.action === "install" || c.action === "update") return run(r.app.id, c.action === "install" ? "Installing" : "Updating", "install", { app: r.app, release: c.release });
  };
  const updates = () => rows.filter(r => r.info?.card.action === "update" && !r.info.running && !r.busy);
  const updateAll = async () => {
    if (updatingAll()) return;
    setUpdatingAll(true);
    try { for (const r of updates()) await main(r); } finally { setUpdatingAll(false); }
  };
  const anyBusy = () => rows.some(r => r.busy);
  const openApp = (r: Row) => invoke("open", { app: r.app }).then(() => setTimeout(() => recheckRunning(r.app.id), 2000)).catch(e => setRows(idx(r.app.id), "error", String(e)));
  // Whether apps are open changes outside Datum Home: ask again when the window comes back to the front.
  const recheckRunning = async (id: string) => {
    const i = idx(id);
    if (i < 0 || rows[i].busy || !rows[i].info?.card.installed) return;
    try { const on = await invoke<boolean>("running", { app: rows[i].app }); const j = idx(id); if (j >= 0 && rows[j].info) setRows(j, "info", "running", on); } catch { /* keep the last state */ }
  };
  let lastFocus = 0;
  const onFocus = () => {
    if (Date.now() - lastFocus < 3000) return;
    lastFocus = Date.now();
    rows.forEach(r => recheckRunning(r.app.id));
  };
  const web = (url: string) => invoke("open_url", { url }).catch(() => {});

  onMount(() => {
    listen("progress", (p: Progress) => {
      if (p.id === "home") { setSelfProg(p); return; }
      const i = idx(p.id);
      if (i >= 0) setRows(i, { prog: p });
    });
    invoke<string>("version").then(v => {
      setVersion(v);
      // How the last update of Datum Home itself ended (written by the update helper).
      invoke<string | null>("last_update").then(s => {
        if (!s) return;
        setNotice(s === "ok" ? `Datum Home was updated to ${v}.` : `The last update of Datum Home did not finish: ${s.replace(/^failed\s*/, "")}`);
      }).catch(() => {});
    }).catch(() => {});
    window.addEventListener("focus", onFocus);
    if (desktop) check();
  });

  return (
    <div class="app">
      <header class="top">
        <img class="logo" src={family} alt="" />
        <span class="brand">Datum <b>Home</b></span>
        <span class="grow" />
        <span class="mono muted">{checked() ? `Checked ${checked()}` : checking() ? "Checking…" : ""}</span>
        <button class="btn line" disabled={checking()} onClick={check}>{checking() ? "Checking…" : "Check again"}</button>
      </header>

      <Show when={notice()}>
        <div class="banner"><span class="grow">{notice()}</span><button class="btn line" onClick={() => setNotice("")}>OK</button></div>
      </Show>

      <Show when={self()}>{s => (
        <div class="banner">
          <span class="grow">{selfBusy() ? say(selfProg(), "Downloading") : `Datum Home ${s().version} is ready${s().date ? ` (${day(s().date)})` : ""}${s().size ? `: a ${mb1(s().size)} download from GitHub, checked with SHA-256 before it runs` : ""}.`}</span>
          <Show when={anyBusy() && !selfBusy()}><span class="mono muted">After the apps being installed are done</span></Show>
          <button class="btn solid" disabled={!!selfBusy() || anyBusy()} onClick={async () => {
            setSelfBusy("Updating…");
            try { await invoke("update_home", { release: s() }); } catch (e) { setSelfBusy(""); setSelfProg(undefined); alert(String(e)); }
          }}>{selfBusy() || `Update and restart${s().size ? ` · ${mb(s().size)}` : ""}`}</button>
        </div>
      )}</Show>

      <main class="body">
        <section class="intro">
          <div>
            <h1>Your Datum apps</h1>
            <p class="muted">Install, update, open or remove each app. Apps install for your user account, with no administrator rights, and your files are never touched.</p>
          </div>
          <Show when={updates().length > 1 || updatingAll()}><button class="btn solid" disabled={updatingAll()} onClick={updateAll}>{updatingAll() ? "Updating all…" : `Update all (${updates().length})`}</button></Show>
        </section>

        <Show when={!desktop}><p class="note">Datum Home must run inside its desktop window.</p></Show>
        <Show when={desktop && !online() && rows.length > 0}><p class="note">{source().source === "saved"
          ? `The Datum site could not be reached, so this is the list of apps from the last check${source().saved ? ` (${new Date(source().saved! * 1000).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })})` : ""}. Installed apps open as usual.`
          : "The Datum site could not be reached, so this is the built-in list of apps. Installed apps open as usual."}</p></Show>

        <div class="grid">
          <For each={rows}>{r => {
            const c = () => r.info?.card;
            const inst = () => c()?.installed;
            const rel = () => c()?.release;
            const state = () => r.busy ? r.busy : !c() ? "Checking" : c()!.action === "update" ? "Update ready" : inst() ? "Installed" : c()!.action === "install" ? "Not installed" : "Coming soon";
            const label = () => {
              const a = c()?.action;
              if (a === "install") return `Install${rel()?.size ? ` · ${mb(rel()!.size)}` : ""}`;
              if (a === "update") return `Update to ${rel()!.version}${rel()?.size ? ` · ${mb(rel()!.size)}` : ""}`;
              if (a === "open") return r.info?.running ? "Running" : "Open";
              return "Not available yet";
            };
            return (
              <article class="card" classList={{ busy: !!r.busy }} style={{ "--c": r.app.accent || "#0B5CAD" }}>
                <div class="c-top">
                  <img src={r.app.logo || ICONS[r.app.id] || family} alt="" />
                  <div class="c-name">
                    <h2>{r.app.name}</h2>
                    <p class="muted">{r.app.tagline}</p>
                  </div>
                  <span class="badge mono" classList={{ upd: c()?.action === "update", on: !!inst() && c()?.action !== "update" }}>{state()}</span>
                </div>

                <dl class="vers mono">
                  <div><dt>Installed</dt><dd>{inst() ? inst()!.version || "?" : "—"}</dd></div>
                  <div><dt>Newest</dt><dd>{rel() ? `${rel()!.version}${rel()!.date ? ` · ${day(rel()!.date)}` : ""}` : r.info?.error ? "Unknown" : r.info ? "No release yet" : "…"}</dd></div>
                </dl>

                <Show when={!r.busy && (c()?.action === "install" || c()?.action === "update") && rel()?.setup}>
                  <p class="src">Downloads <b>{rel()!.setup!.split("/").pop()}</b>{rel()!.size ? <> ({mb1(rel()!.size)})</> : null} from {r.app.repo.split("/")[1]}'s GitHub releases; checked with SHA-256 before it runs.</p>
                </Show>
                <Show when={r.busy}>
                  <div class="prog"><span style={{ width: `${pct(r.prog)}%` }} classList={{ ind: r.busy === "Removing" || IND.includes(r.prog?.stage ?? "") }} /></div>
                  <p class="step" aria-live="polite">{r.busy === "Removing" ? "Removing with the app's own uninstaller; your files and documents are kept…" : say(r.prog, r.busy!)}</p>
                </Show>
                <Show when={r.error || r.info?.error}><p class="err">{r.error || r.info?.error}</p></Show>

                <Show when={r.confirm} fallback={
                  <div class="acts">
                    <button class="btn solid" disabled={!c() || !!r.busy || c()!.action === "unavailable" || (c()!.action === "open" && r.info!.running) || (c()!.action === "update" && r.info!.running)} onClick={() => main(r)}>{label()}</button>
                    <Show when={c()?.action === "update" && !r.busy}><button class="btn line" disabled={r.info!.running} onClick={() => openApp(r)}>Open {inst()!.version}</button></Show>
                    <Show when={inst() && !r.busy}><button class="btn line" onClick={() => setRows(idx(r.app.id), "confirm", true)}>Uninstall</button></Show>
                    <span class="grow" />
                    <Show when={rel()?.notes}><button class="link mono" onClick={() => setRows(idx(r.app.id), "notes", !r.notes)}>{r.notes ? "Hide notes" : "What's new"}</button></Show>
                    <button class="link mono" onClick={() => web(`${SITE}apps/${r.app.id}`)}>About ↗</button>
                  </div>
                }>
                  <div class="confirm">
                    <span>Remove {r.app.name}{inst()?.version ? ` ${inst()!.version}` : ""}? Your files and documents are kept.</span>
                    <button class="btn solid danger" onClick={() => run(r.app.id, "Removing", "uninstall", { app: r.app })}>Uninstall</button>
                    <button class="btn line" onClick={() => setRows(idx(r.app.id), "confirm", false)}>Cancel</button>
                  </div>
                </Show>
                <Show when={r.notes && rel()?.notes}><pre class="notes">{rel()!.notes}</pre></Show>
              </article>
            );
          }}</For>
        </div>
      </main>

      <footer class="foot mono">
        <span>Datum Home {version()}</span>
        <span class="grow" />
        <span>Downloads come only from each app's GitHub releases and are checked before they run.</span>
        <button class="link" onClick={() => web(SITE)}>Datum site ↗</button>
      </footer>
    </div>
  );
}

render(() => <Home />, document.getElementById("app")!);
