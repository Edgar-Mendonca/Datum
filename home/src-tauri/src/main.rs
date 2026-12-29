//! Datum Home: one small window to install, update, open and remove the Datum apps.
//! The rules live in `datum-home-core`; this file does the I/O: the site's app list, GitHub releases,
//! downloads checked against SHA256SUMS.txt, Windows' list of installed programs, and running installers.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod sys;

use datum_home_core::{self as core, App, Card, Installed, Release, Settings};
use serde_json::json;
use sha2::{Digest, Sha256};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use tauri::{AppHandle, Emitter, Manager};

type R<T> = Result<T, String>;

fn agent() -> ureq::Agent {
    ureq::AgentBuilder::new()
        .timeout_connect(std::time::Duration::from_secs(10))
        .timeout_read(std::time::Duration::from_secs(30))
        .try_proxy_from_env(true)
        .user_agent(concat!("DatumHome/", env!("CARGO_PKG_VERSION")))
        .build()
}

/// Runs blocking work (network, installers) off the window's thread.
async fn blocking<T: Send + 'static>(f: impl FnOnce() -> R<T> + Send + 'static) -> R<T> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| e.to_string())?
}

/// The apps with an install, update or removal under way. One job per app at a time, whatever the window asks.
static BUSY: Mutex<Vec<String>> = Mutex::new(Vec::new());
/// Only one installer or uninstaller runs at a time (downloads can still run side by side).
static INSTALLER: Mutex<()> = Mutex::new(());

/// A job on one app; the app is free again when the job ends, however it ends.
struct Job(String);

impl Job {
    fn start(id: &str, name: &str) -> R<Job> {
        let mut busy = BUSY.lock().unwrap_or_else(|e| e.into_inner());
        if busy.iter().any(|b| b == id) {
            return Err(format!("Datum Home is already working on {name}."));
        }
        busy.push(id.to_string());
        Ok(Job(id.to_string()))
    }
}

impl Drop for Job {
    fn drop(&mut self) {
        BUSY.lock().unwrap_or_else(|e| e.into_inner()).retain(|b| b != &self.0);
    }
}

fn any_busy() -> bool {
    !BUSY.lock().unwrap_or_else(|e| e.into_inner()).is_empty()
}

/// Datum Home's own folder (%LOCALAPPDATA%\com.edgarmendonca.datumhome): settings, the log, kept installers.
static DATA: OnceLock<PathBuf> = OnceLock::new();

fn data_dir() -> PathBuf {
    DATA.get().cloned().unwrap_or_else(|| std::env::temp_dir().join("DatumHome-data"))
}

fn now() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

/// One line in the log (logs\home.log, on this computer only): every install, update, removal and error. Kept to about 1 MB.
fn log(line: &str) {
    let dir = data_dir().join("logs");
    if std::fs::create_dir_all(&dir).is_err() {
        return;
    }
    let path = dir.join("home.log");
    if std::fs::metadata(&path).is_ok_and(|m| m.len() > 1 << 20) {
        let _ = std::fs::rename(&path, dir.join("home.old.log"));
    }
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(&path) {
        let _ = writeln!(f, "{}  {line}", core::utc(now()).0);
    }
}

fn settings_path() -> PathBuf {
    data_dir().join("settings.json")
}

fn load_settings() -> Settings {
    std::fs::read_to_string(settings_path()).map(|t| Settings::parse(&t)).unwrap_or_default()
}

/// Datum Home's settings.
#[tauri::command]
fn get_settings() -> Settings {
    load_settings()
}

/// Saves the settings (written beside, then moved into place) and applies "open when you sign in".
#[tauri::command]
fn set_settings(settings: Settings) -> R<Settings> {
    let s = Settings::parse(&serde_json::to_string(&settings).map_err(|e| e.to_string())?);
    let before = load_settings();
    if s.signin != before.signin {
        sys::set_signin(s.signin)?;
    }
    let path = settings_path();
    std::fs::create_dir_all(data_dir()).map_err(|e| e.to_string())?;
    let tmp = path.with_extension("json.part");
    std::fs::write(&tmp, serde_json::to_string_pretty(&s).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, &path).map_err(|e| e.to_string())?;
    Ok(s)
}

/// Every version of an app that can be installed, newest first (Choose version). Asks GitHub.
#[tauri::command]
async fn versions(app: App, tests: bool) -> R<Vec<Release>> {
    blocking(move || {
        if !core::repo_ok(&app.repo) {
            return Err("Unknown repository.".into());
        }
        let url = format!("https://api.github.com/repos/{}/releases?per_page=60", app.repo);
        let list: serde_json::Value = match agent().get(&url).set("Accept", "application/vnd.github+json").call() {
            Ok(r) => r.into_json().map_err(|e| e.to_string())?,
            Err(ureq::Error::Status(403 | 429, _)) => return Err("GitHub is busy (rate limit). Try again in a few minutes.".into()),
            Err(ureq::Error::Status(c, _)) => return Err(format!("GitHub answered {c}. Try again later.")),
            Err(_) => return Err("Could not reach GitHub. Check your internet connection.".into()),
        };
        Ok(core::installable_releases(&list, &app.repo, tests))
    })
    .await
}

/// Shows an installed app's program in Explorer.
#[tauri::command]
fn reveal(app: App) -> R<()> {
    let i = core::find_installed(&app, &sys::installed()).cloned().ok_or(format!("{} is not installed.", app.name))?;
    sys::reveal(Path::new(&i.exe))
}

/// Adds a shortcut to an installed app on the desktop.
#[tauri::command]
fn shortcut(app: App) -> R<String> {
    let i = core::find_installed(&app, &sys::installed()).cloned().ok_or(format!("{} is not installed.", app.name))?;
    let lnk = sys::shortcut(&app.name, &i.exe)?;
    log(&format!("shortcut {} -> {}", app.name, lnk.display()));
    Ok(lnk.display().to_string())
}

/// Where Datum Home keeps things, for the Settings page.
#[tauri::command]
fn places() -> serde_json::Value {
    let d = data_dir();
    json!({ "data": d.display().to_string(), "log": d.join("logs").join("home.log").display().to_string(),
            "kept": d.join("installers").display().to_string(), "downloads": std::env::temp_dir().join("DatumHome").display().to_string() })
}

/// Opens Datum Home's data folder or its log folder in Explorer.
#[tauri::command]
fn open_place(which: String) -> R<()> {
    let d = data_dir();
    sys::open_folder(&match which.as_str() {
        "logs" => d.join("logs"),
        "kept" => d.join("installers"),
        _ => d,
    })
}

fn folder_size(p: &Path) -> u64 {
    std::fs::read_dir(p).into_iter().flatten().flatten().map(|e| match e.metadata() {
        Ok(m) if m.is_dir() => folder_size(&e.path()),
        Ok(m) => m.len(),
        Err(_) => 0,
    }).sum()
}

/// How much space kept installers and leftover downloads take.
#[tauri::command]
fn downloads_size() -> u64 {
    folder_size(&data_dir().join("installers")) + folder_size(&std::env::temp_dir().join("DatumHome"))
}

/// Removes kept installers and leftover downloads (not while anything is being installed). Returns the bytes freed.
#[tauri::command]
fn clear_downloads() -> R<u64> {
    if any_busy() {
        return Err("Wait until the apps being installed are done.".into());
    }
    let before = downloads_size();
    let _ = std::fs::remove_dir_all(data_dir().join("installers"));
    if let Ok(list) = std::fs::read_dir(std::env::temp_dir().join("DatumHome")) {
        for e in list.flatten().filter(|e| e.path().is_dir()) {
            let _ = std::fs::remove_dir_all(e.path());
        }
    }
    let freed = before.saturating_sub(downloads_size());
    log(&format!("cleared downloads: {freed} bytes"));
    Ok(freed)
}

/// Windows and every installed Datum app's version, to paste into an issue. Nothing is sent.
#[tauri::command]
fn system_info() -> String {
    let mut lines = vec![format!("Datum Home {}", env!("CARGO_PKG_VERSION")), sys::windows_version()];
    let mut apps: Vec<Installed> = sys::installed();
    apps.sort_by(|a, b| a.name.cmp(&b.name));
    lines.extend(apps.iter().map(|a| format!("{} {}", a.name, a.version)));
    lines.join("\n")
}

/// Opens a new GitHub issue in the hub repository with the system details filled in, for the user to read and send.
#[tauri::command]
fn report_issue(details: String) -> R<()> {
    let body = format!("What happened, and what did you expect?\n\n\n---\n{details}");
    let url = core::issue_url(core::HOME_REPO, "Datum Home: ", &body).ok_or("Unknown repository.")?;
    sys::browse(&url)
}

/// Saves the newest installer of each chosen app, with a SHA256SUMS.txt and a READ ME, into a new folder in Downloads,
/// for a computer without internet; then shows the folder. Returns its path.
#[tauri::command]
async fn save_installers(handle: AppHandle, apps: Vec<App>) -> R<String> {
    blocking(move || {
        let _job = Job::start("offline", "the installers")?;
        let (_, date) = core::utc(now());
        let dir = sys::downloads().join(format!("Datum installers {date}"));
        std::fs::create_dir_all(&dir).map_err(|e| format!("Could not make the folder: {e}"))?;
        let mut sums = String::new();
        let mut names = vec![];
        for app in &apps {
            let rel = match app.latest.clone().filter(|r| core::installable(&app.repo, r)) {
                Some(r) => r,
                None => latest(&app.repo)?.ok_or(format!("{} has no installer to save yet.", app.name))?,
            };
            let (file, want) = download(&handle, "offline", &app.repo, &rel, &dir)?;
            let name = file.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
            sums.push_str(&format!("{want}  {name}\n"));
            names.push(format!("{} {}  {name}", app.name, rel.version));
        }
        std::fs::write(dir.join("SHA256SUMS.txt"), &sums).map_err(|e| e.to_string())?;
        let readme = format!(
            "Datum installers, saved by Datum Home on {date}.\r\n\r\n{}\r\n\r\nTo check a file before you run it, in PowerShell in this folder:\r\n  Get-FileHash .\\<file> -Algorithm SHA256\r\nThe hash must match its line in SHA256SUMS.txt.\r\n\r\nEach installer installs for the current user, with no administrator rights.\r\nMore: https://edgar-mendonca.github.io/Datum/download\r\n",
            names.join("\r\n")
        );
        std::fs::write(dir.join("READ ME.txt"), readme).map_err(|e| e.to_string())?;
        log(&format!("saved installers for another computer: {}", names.join(", ")));
        let _ = sys::open_folder(&dir);
        Ok(dir.display().to_string())
    })
    .await
}

/// A new, empty folder for one download, so two jobs never share a file.
fn job_dir(id: &str) -> R<PathBuf> {
    let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
    let dir = std::env::temp_dir().join("DatumHome").join(format!("{id}-{}-{nanos}", std::process::id()));
    std::fs::create_dir_all(&dir).map_err(|e| format!("Could not make a folder for the download: {e}"))?;
    Ok(dir)
}

/// The SHA-256 of a file on disk, in lowercase hex.
fn sha256_file(path: &Path) -> R<String> {
    let mut f = std::fs::File::open(path).map_err(|e| e.to_string())?;
    let (mut hash, mut buf) = (Sha256::new(), vec![0u8; 1 << 16]);
    loop {
        let n = f.read(&mut buf).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        hash.update(&buf[..n]);
    }
    Ok(hash.finalize().iter().map(|b| format!("{b:02x}")).collect())
}

#[tauri::command]
fn version() -> &'static str {
    env!("CARGO_PKG_VERSION")
}

/// The apps: from the Datum site; else the copy saved at the last good check; else the built-in list. `source`
/// says which ("site", "saved" or "builtin"). The site (rebuilt every hour) also carries each app's newest release
/// and Datum Home's own, so a normal check asks GitHub nothing.
#[tauri::command]
async fn catalog(handle: AppHandle, fetch: Option<bool>) -> R<serde_json::Value> {
    let saved = handle.path().app_local_data_dir().ok().map(|d| d.join("home.json"));
    blocking(move || {
        // With "check when Datum Home opens" off, the first look uses the saved list and asks nothing.
        let fresh = fetch.unwrap_or(true).then(|| agent().get(core::CATALOG_URL).call().ok().and_then(|r| r.into_string().ok())).flatten().filter(|t| core::parse_catalog(t).is_some());
        if let (Some(text), Some(path)) = (&fresh, &saved) {
            // Written beside, then moved into place, so a crash never leaves half a file.
            let tmp = path.with_extension("json.part");
            if path.parent().is_some_and(|d| std::fs::create_dir_all(d).is_ok()) && std::fs::write(&tmp, text).is_ok() {
                let _ = std::fs::rename(&tmp, path);
            }
        }
        let (source, text, when) = match fresh {
            Some(t) => ("site", Some(t), None),
            None => {
                let old = saved.as_ref().and_then(|p| std::fs::read_to_string(p).ok()).filter(|t| core::parse_catalog(t).is_some());
                let when = saved
                    .as_ref()
                    .and_then(|p| std::fs::metadata(p).ok()?.modified().ok()?.duration_since(std::time::UNIX_EPOCH).ok())
                    .map(|d| d.as_secs());
                match old {
                    Some(t) => ("saved", Some(t), when),
                    None => ("builtin", None, None),
                }
            }
        };
        let apps = text.as_deref().and_then(core::parse_catalog).unwrap_or_else(core::builtin);
        let home = text.as_deref().and_then(core::parse_home);
        Ok(json!({ "online": source == "site", "source": source, "saved": when, "apps": apps, "home": home }))
    })
    .await
}

/// The newest published release of a repository (Datum Home's own: tags `home-v…`). None when there is none yet.
fn latest(repo: &str) -> R<Option<Release>> {
    if !core::repo_ok(repo) {
        return Err("Unknown repository.".into());
    }
    let url = format!("https://api.github.com/repos/{repo}/releases?per_page=20");
    let list: serde_json::Value = match agent().get(&url).set("Accept", "application/vnd.github+json").call() {
        Ok(r) => r.into_json().map_err(|e| e.to_string())?,
        Err(ureq::Error::Status(404, _)) => return Ok(None),
        Err(ureq::Error::Status(403 | 429, _)) => return Err("GitHub is busy (rate limit). Try again in a few minutes.".into()),
        Err(ureq::Error::Status(c, _)) => return Err(format!("GitHub answered {c}. Try again later.")),
        Err(_) => return Err("Could not reach GitHub. Check your internet connection.".into()),
    };
    let home = repo == core::HOME_REPO;
    Ok(list
        .as_array()
        .into_iter()
        .flatten()
        .filter(|r| !r["prerelease"].as_bool().unwrap_or(false))
        .filter(|r| r["tag_name"].as_str().is_some_and(|t| t.starts_with("home-v") == home))
        .filter_map(core::parse_release)
        .max_by(|a, b| core::version_key(&a.version).cmp(&core::version_key(&b.version))))
}

/// One app's card: what is installed, the newest release, and what the button does. The site's copy of the
/// newest release is used when it can be installed; GitHub is asked only for an app the site does not cover
/// (GitHub allows about 60 questions an hour per network without an account).
#[tauri::command]
async fn card(app: App) -> R<serde_json::Value> {
    blocking(move || {
        let installed = sys::installed();
        let mine = core::find_installed(&app, &installed).cloned();
        let from_site = app.latest.as_ref().is_some_and(|r| core::installable(&app.repo, r));
        let (release, error) = if from_site {
            (None, None)
        } else {
            match latest(&app.repo) {
                Ok(r) => (r, None),
                Err(e) => (None, Some(e)),
            }
        };
        let c: Card = core::card(app, mine, release);
        let running = c.installed.as_ref().is_some_and(|i| sys::running(&i.exe));
        Ok(json!({ "card": c, "running": running, "error": error }))
    })
    .await
}

/// Datum Home's own newest release, if it is newer than this one: the site's copy when it has one, else GitHub.
#[tauri::command]
async fn home_update(site: Option<Release>) -> R<Option<Release>> {
    blocking(move || {
        let r = match site.filter(|r| core::installable(core::HOME_REPO, r)) {
            Some(r) => Some(r),
            None => latest(core::HOME_REPO)?,
        };
        Ok(r.filter(|r| core::newer(&r.version, env!("CARGO_PKG_VERSION")) && core::installable(core::HOME_REPO, r)))
    })
    .await
}

/// Whether an installed app is running now (asked again when the window comes back to the front).
#[tauri::command]
async fn running(app: App) -> R<bool> {
    blocking(move || Ok(core::find_installed(&app, &sys::installed()).is_some_and(|i| sys::running(&i.exe)))).await
}

/// Tells the window exactly what is happening: which file, how many bytes of how many, how fast, and each step
/// (checksum list, download, checksum check, install), so the user always sees what Datum Home is doing.
fn report(app: &AppHandle, id: &str, stage: &str, extra: serde_json::Value) {
    let mut v = json!({ "id": id, "stage": stage });
    if let (Some(o), Some(e)) = (v.as_object_mut(), extra.as_object()) {
        o.extend(e.clone());
    }
    let _ = app.emit("progress", v);
}

/// How long to wait before each new try when GitHub's download servers are slow or busy (they sometimes answer
/// 502/503/504 for a few minutes): 4 tries in all, about 30 s of waiting.
const WAITS: [u64; 3] = [3, 8, 20];

/// Why a request failed, in plain words, and whether trying again may help (busy or unreachable servers).
fn why(e: ureq::Error) -> (String, bool) {
    match e {
        ureq::Error::Status(c @ (429 | 500..=599), _) => (format!("GitHub's download server did not answer in time ({c})"), true),
        ureq::Error::Status(c, _) => (format!("GitHub answered {c}"), false),
        ureq::Error::Transport(t) => (format!("the connection failed ({})", t.kind()), true),
    }
}

/// Runs `step` up to four times, telling the window about each wait, while the failure is one that may pass.
fn retry<T>(app: &AppHandle, id: &str, what: &str, mut step: impl FnMut() -> Result<T, (String, bool)>) -> R<T> {
    let mut n = 0;
    loop {
        match step() {
            Ok(v) => return Ok(v),
            Err((msg, again)) if again && n < WAITS.len() => {
                let wait = WAITS[n];
                n += 1;
                report(app, id, "retry", json!({ "file": what, "reason": msg, "wait": wait, "attempt": n + 1, "of": WAITS.len() + 1 }));
                std::thread::sleep(std::time::Duration::from_secs(wait));
            }
            Err((msg, again)) => {
                let hint = if again { " This is on GitHub's side, not your computer: try again in a few minutes." } else { "" };
                let tries = if n > 0 { format!(" after {} tries", n + 1) } else { String::new() };
                return Err(format!("Could not get {what}: {msg}{tries}.{hint}"));
            }
        }
    }
}

/// The largest installer Datum Home will download (the biggest app is well under this).
const MAX_SIZE: u64 = 1 << 30;

/// Downloads an installer into `dir` (a new folder for this job) and checks it against the SHA256SUMS.txt of the
/// same release. Busy or unreachable servers are tried again (with the wait shown); a download cut off halfway
/// starts again.
fn download(app: &AppHandle, id: &str, repo: &str, rel: &Release, dir: &Path) -> R<(PathBuf, String)> {
    let (Some(url), Some(sums)) = (rel.setup.as_deref(), rel.sums.as_deref()) else {
        return Err("This release has no installer with a checksum. Download it from its releases page.".into());
    };
    if !core::installable(repo, rel) {
        return Err("Installers are only downloaded from the app's own releases page, with the checksum list of the same release.".into());
    }
    let name = core::release_file(repo, url).map(|(_, f)| f.to_string()).ok_or("The installer's address is not one Datum Home accepts.")?;
    if rel.size > MAX_SIZE {
        return Err("This installer is larger than Datum Home accepts.".into());
    }
    report(app, id, "checksums", json!({ "file": name, "total": rel.size }));
    let list = retry(app, id, "the checksum list", || {
        let r = agent().get(sums).call().map_err(why)?;
        r.into_string().map_err(|e| (format!("the download was cut off ({e})"), true))
    })?;
    let want = core::checksum_for(&list, &name).ok_or("The checksum list does not include this installer.")?;
    let dest = dir.join(&name);
    let (done, got) = retry(app, id, &name, || {
        let resp = agent().get(url).call().map_err(why)?;
        let total: u64 = resp.header("Content-Length").and_then(|v| v.parse().ok()).unwrap_or(rel.size);
        if total > MAX_SIZE {
            return Err(("the file is larger than Datum Home accepts".into(), false));
        }
        let (mut src, mut file) = (resp.into_reader(), std::fs::File::create(&dest).map_err(|e| (e.to_string(), false))?);
        let (mut hash, mut buf, mut done) = (Sha256::new(), vec![0u8; 1 << 16], 0u64);
        let start = std::time::Instant::now();
        let mut shown = start;
        let tell = |done: u64| {
            let secs = start.elapsed().as_secs_f64().max(0.001);
            report(app, id, "download", json!({ "file": name, "done": done, "total": total, "rate": (done as f64 / secs) as u64 }));
        };
        tell(0);
        loop {
            let n = src.read(&mut buf).map_err(|e| (format!("the download was cut off ({})", e.kind()), true))?;
            if n == 0 {
                break;
            }
            file.write_all(&buf[..n]).map_err(|e| (e.to_string(), false))?;
            hash.update(&buf[..n]);
            done += n as u64;
            if done > MAX_SIZE {
                return Err(("the file is larger than Datum Home accepts".into(), false));
            }
            if shown.elapsed().as_millis() >= 150 {
                shown = std::time::Instant::now();
                tell(done);
            }
        }
        file.sync_all().map_err(|e| (e.to_string(), false))?;
        tell(done);
        if total > 0 && done < total {
            return Err((format!("the download stopped at {done} of {total} bytes"), true));
        }
        Ok((done, hash.finalize().iter().map(|b| format!("{b:02x}")).collect::<String>()))
    })
    .inspect_err(|_| {
        let _ = std::fs::remove_file(&dest);
    })?;
    report(app, id, "verify", json!({ "file": name, "done": done, "total": done }));
    if got != want {
        let _ = std::fs::remove_file(&dest);
        return Err("The download did not match its checksum and was deleted. Try again.".into());
    }
    report(app, id, "verified", json!({ "file": name, "done": done, "total": done, "sha": &got[..16] }));
    Ok((dest, want))
}

/// Checks the downloaded file once more just before it runs: same SHA-256 as the release's checksum list.
fn still_good(file: &Path, want: &str) -> R<()> {
    if sha256_file(file)? != want {
        let _ = std::fs::remove_file(file);
        return Err("The downloaded installer changed before it could run, so it was deleted. Try again.".into());
    }
    Ok(())
}

/// Installs or updates an app: download into its own folder, check, then run its installer silently for this
/// user, and check that Windows now lists the new version.
#[tauri::command]
async fn install(handle: AppHandle, app: App, release: Release) -> R<()> {
    blocking(move || {
        let _job = Job::start(&app.id, &app.name)?;
        let open_now = || core::find_installed(&app, &sys::installed()).is_some_and(|i| sys::running(&i.exe));
        if open_now() {
            return Err(format!("{} is open. Close it, then try again.", app.name));
        }
        let dir = job_dir(&app.id)?;
        let result = (|| {
            let (file, want) = download(&handle, &app.id, &app.repo, &release, &dir)?;
            let _one = match INSTALLER.try_lock() {
                Ok(g) => g,
                Err(std::sync::TryLockError::Poisoned(e)) => e.into_inner(),
                Err(std::sync::TryLockError::WouldBlock) => {
                    report(&handle, &app.id, "waiting", json!({}));
                    INSTALLER.lock().unwrap_or_else(|e| e.into_inner())
                }
            };
            // The app may have been opened while it downloaded.
            if open_now() {
                return Err(format!("{} was opened while it downloaded. Close it, then press the button again.", app.name));
            }
            still_good(&file, &want)?;
            report(&handle, &app.id, "install", json!({}));
            log(&format!("install {} {} ({})", app.name, release.version, file.display()));
            sys::run_wait(&file, &["/S"])?;
            if load_settings().keep {
                let kept = data_dir().join("installers");
                if std::fs::create_dir_all(&kept).is_ok() {
                    if let Some(n) = file.file_name() {
                        let _ = std::fs::copy(&file, kept.join(n));
                    }
                }
            }
            report(&handle, &app.id, "validate", json!({}));
            let after = core::find_installed(&app, &sys::installed()).cloned();
            match after {
                None => Err(format!("The installer finished but {} was not found afterwards. Try installing it from its releases page.", app.name)),
                Some(i) if !core::same_version(&i.version, &release.version) => Err(format!(
                    "The installer finished, but Windows lists {} {} instead of {}. Try again, or install it from its releases page.",
                    app.name,
                    if i.version.is_empty() { "with no version" } else { &i.version },
                    release.version
                )),
                Some(i) if !Path::new(&i.exe).exists() => Err(format!("{} {} is listed, but its program was not found. Try installing it again.", app.name, i.version)),
                Some(_) => Ok(()),
            }
        })();
        let _ = std::fs::remove_dir_all(&dir);
        match &result {
            Ok(()) => log(&format!("installed {} {}", app.name, release.version)),
            Err(e) => log(&format!("install {} {} failed: {e}", app.name, release.version)),
        }
        result
    })
    .await
}

/// Removes an app with its own uninstaller, silently. The user's documents are never touched.
#[tauri::command]
async fn uninstall(app: App) -> R<()> {
    blocking(move || {
        let _job = Job::start(&app.id, &app.name)?;
        let _one = INSTALLER.lock().unwrap_or_else(|e| e.into_inner());
        let list = sys::installed();
        let i: Installed = core::find_installed(&app, &list).cloned().ok_or(format!("{} is not installed.", app.name))?;
        if sys::running(&i.exe) {
            return Err(format!("{} is open. Close it, then try again.", app.name));
        }
        let (prog, mut args) = core::split_command(&i.uninstall);
        if !args.iter().any(|a| a.eq_ignore_ascii_case("/S")) {
            args.push("/S".into());
        }
        let args: Vec<&str> = args.iter().map(String::as_str).collect();
        log(&format!("uninstall {} {}", app.name, i.version));
        sys::run_wait(std::path::Path::new(&prog), &args)?;
        // The uninstaller hands over to a copy of itself and returns at once: wait until Windows no longer lists the app.
        for _ in 0..240 {
            if core::find_installed(&app, &sys::installed()).is_none() {
                return Ok(());
            }
            std::thread::sleep(std::time::Duration::from_millis(500));
        }
        Err(format!("{} is still listed as installed. Try again, or remove it from Windows Settings › Apps.", app.name))
    })
    .await
}

#[tauri::command]
fn open(app: App) -> R<()> {
    let i = core::find_installed(&app, &sys::installed()).cloned().ok_or(format!("{} is not installed.", app.name))?;
    sys::start(&i.exe)
}

/// Opens a Datum web page in the browser (only our own pages).
#[tauri::command]
fn open_url(url: String) -> R<()> {
    let ok = url.starts_with("https://edgar-mendonca.github.io/Datum/") || url.starts_with(&format!("https://github.com/{}/", core::OWNER));
    if !ok {
        return Err("Only Datum pages open from here.".into());
    }
    sys::browse(&url)
}

/// Updates Datum Home itself: download and check; then a copy of Datum Home in the download's folder waits for
/// this window to close, runs the installer, checks how it ended and starts Datum Home again. Not while an app is
/// being installed, updated or removed.
#[tauri::command]
async fn update_home(handle: AppHandle, release: Release) -> R<()> {
    if any_busy() {
        return Err("Wait until the apps being installed, updated or removed are done, then update Datum Home.".into());
    }
    let h = handle.clone();
    let dir = job_dir("home")?;
    let d = dir.clone();
    let (file, want) = match blocking(move || {
        let _job = Job::start("home", "Datum Home")?;
        download(&h, "home", core::HOME_REPO, &release, &d)
    })
    .await
    {
        Ok(v) => v,
        Err(e) => {
            let _ = std::fs::remove_dir_all(&dir);
            return Err(e);
        }
    };
    if any_busy() {
        let _ = std::fs::remove_dir_all(&dir);
        return Err("An app started installing meanwhile. Update Datum Home when it is done.".into());
    }
    still_good(&file, &want)?;
    report(&handle, "home", "install", json!({}));
    log(&format!("updating Datum Home to {}", file.display()));
    sys::start_self_update(&file, &dir, &status_file())?;
    handle.exit(0);
    Ok(())
}

/// Where the self-update helper writes how the last update of Datum Home ended.
fn status_file() -> PathBuf {
    std::env::temp_dir().join("DatumHome").join("last-update.txt")
}

/// How the last update of Datum Home ended, once: "ok 0.1.9" or "failed <reason>". None when there was none.
#[tauri::command]
fn last_update() -> Option<String> {
    let path = status_file();
    let text = std::fs::read_to_string(&path).ok()?;
    let _ = std::fs::remove_file(&path);
    Some(text.trim().to_string())
}

fn main() {
    // Started as the self-update helper (see update_home): no window, just the update.
    let args: Vec<String> = std::env::args().collect();
    if args.get(1).map(String::as_str) == Some(sys::APPLY_UPDATE) {
        std::process::exit(sys::apply_update(&args[2..]));
    }
    // Download folders left by earlier runs (and the update helper's copy) are removed after a day.
    std::thread::spawn(|| {
        let day = std::time::Duration::from_secs(24 * 3600);
        let Ok(list) = std::fs::read_dir(std::env::temp_dir().join("DatumHome")) else { return };
        for e in list.flatten() {
            let old = e.metadata().ok().and_then(|m| m.modified().ok()).and_then(|m| m.elapsed().ok()).is_some_and(|age| age > day);
            if old && e.path().is_dir() {
                let _ = std::fs::remove_dir_all(e.path());
            }
        }
    });
    tauri::Builder::default()
        .setup(|app| {
            if let Ok(d) = app.path().app_local_data_dir() {
                let _ = DATA.set(d);
            }
            log(&format!("Datum Home {} opened", env!("CARGO_PKG_VERSION")));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            version, catalog, card, running, home_update, install, uninstall, open, open_url, update_home, last_update,
            get_settings, set_settings, versions, reveal, shortcut, places, open_place, downloads_size, clear_downloads,
            system_info, report_issue, save_installers
        ])
        .run(tauri::generate_context!())
        .expect("Datum Home could not start");
}
