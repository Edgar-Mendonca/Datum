//! Datum Home's engine: the list of Datum apps, their newest releases, what is installed on this
//! computer, and what each app's button should do. Pure Rust with no I/O, so every rule is unit-tested;
//! the window (src-tauri) does the downloading, the registry and the processes.
use serde::{Deserialize, Serialize};
use serde_json::Value;

/// Where the list of apps comes from: written by the Datum site at every build.
pub const CATALOG_URL: &str = "https://edgar-mendonca.github.io/Datum/home.json";
/// Datum Home's own releases (tags `home-vX.Y.Z` in the Datum hub repository).
pub const HOME_REPO: &str = "Edgar-Mendonca/Datum";
pub const OWNER: &str = "Edgar-Mendonca";
/// The publisher name the Datum installers give Windows ("Datum"); apps released before 2026-10-29 used the author's name.
pub const PUBLISHER: &str = "Datum";
pub const PUBLISHERS: [&str; 2] = [PUBLISHER, "Edgar Mendonca"];

/// One app in the family, as the site lists it.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct App {
    pub id: String,
    pub name: String,
    pub repo: String,
    #[serde(default)]
    pub accent: String,
    #[serde(default)]
    pub tagline: String,
    /// The app's icon as a data: URI (from the site); empty means the window uses its built-in icon.
    #[serde(default)]
    pub logo: String,
    /// The newest release as the site saw it at its last build; used when GitHub cannot be reached.
    #[serde(default)]
    pub latest: Option<Release>,
}

/// The apps Datum Home knows without the internet, so it still works offline or before the site answers.
pub fn builtin() -> Vec<App> {
    [
        ("plan", "Datum Plan", "#0B5CAD", "Plan, schedule, track and report projects."),
        ("plot", "Datum Plot", "#0E8C7F", "Analyse data and make publication-ready graphs."),
        ("atlas", "Datum Atlas", "#6C4AB6", "Choose materials with property charts and selection indices."),
        ("sim", "Datum Sim", "#C2410C", "Model and simulate dynamic systems: block diagrams, control and motors."),
        ("calc", "Datum Calc", "#A8650F", "Engineering calculations with real units, as readable maths, with checks and a printable calc sheet."),
        ("mesh", "Datum Mesh", "#0F6E8C", "Finite-element analysis on the desktop: stresses, deflections and temperatures in parts and frames."),
        ("pipe", "Datum Pipe", "#4D7C0F", "Pipe stress analysis on the desktop: displacements, support loads, nozzle loads and code stresses, with an automatic isometric."),
        ("schema", "Datum Schema", "#9C1F84", "Intelligent P&IDs and process flow diagrams: draw, check and list."),
        ("layout", "Datum Layout", "#3A5A78", "3D plant layout and piping: place equipment, route lines, check and hand over."),
        ("flow", "Datum Flow", "#2F45B5", "Fluid flow simulation: draw it, set the flow, see and check the results."),
    ]
    .into_iter()
    .map(|(id, name, accent, tagline)| App {
        id: id.into(),
        name: name.into(),
        repo: format!("{OWNER}/{}", name.replace(' ', "-")),
        accent: accent.into(),
        tagline: tagline.into(),
        logo: String::new(),
        latest: None,
    })
    .collect()
}

/// Reads the site's home.json (`{"apps": [...]}`); keeps only apps from our own repositories.
pub fn parse_catalog(json: &str) -> Option<Vec<App>> {
    #[derive(Deserialize)]
    struct Catalog {
        apps: Vec<App>,
    }
    let c: Catalog = serde_json::from_str(json).ok()?;
    let apps: Vec<App> = c.apps.into_iter().filter(|a| repo_ok(&a.repo) && !a.id.is_empty() && !a.name.is_empty()).collect();
    (!apps.is_empty()).then_some(apps)
}

/// Datum Home's own newest release as the site saw it (`{"home": {...}}` in home.json), if it can be installed.
pub fn parse_home(json: &str) -> Option<Release> {
    #[derive(Deserialize)]
    struct Site {
        home: Option<Release>,
    }
    let r = serde_json::from_str::<Site>(json).ok()?.home?;
    installable(HOME_REPO, &r).then_some(r)
}

/// A release Datum Home can install: an installer from the repository's own releases, with its checksum list.
/// Both files must come from the same release (the same tag) of the app's own repository, and the version must be
/// a plain one (1.2.3, or 1.2.3-beta.1).
pub fn installable(repo: &str, r: &Release) -> bool {
    let tag = |u: &Option<String>| u.as_deref().and_then(|u| release_file(repo, u)).map(|(t, _)| t.to_string());
    valid_version(&r.version) && matches!((tag(&r.setup), tag(&r.sums)), (Some(a), Some(b)) if a == b)
}

/// Only `Edgar-Mendonca/Datum` and `Edgar-Mendonca/Datum-<Name>`.
pub fn repo_ok(repo: &str) -> bool {
    let Some(name) = repo.strip_prefix(&format!("{OWNER}/")) else { return false };
    name == "Datum" || name.strip_prefix("Datum-").is_some_and(|n| !n.is_empty() && n.chars().all(|c| c.is_ascii_alphanumeric()))
}

/// 0.3.0-beta.2 → [0, 3, 0, 0, 2]; 0.3.0 → [0, 3, 0, 1, 0], so a release beats its betas. Accepts `v` and `home-v` prefixes.
pub fn version_key(v: &str) -> Vec<u64> {
    let v = v.trim().trim_start_matches("home-").trim_start_matches('v');
    let (main, pre) = v.split_once('-').unwrap_or((v, ""));
    let mut out: Vec<u64> = main.split('.').map(|p| p.parse().unwrap_or(0)).collect();
    out.resize(3, 0);
    out.push(pre.is_empty() as u64);
    out.push(pre.rsplit('.').next().and_then(|n| n.parse().ok()).unwrap_or(0));
    out
}

pub fn newer(a: &str, b: &str) -> bool {
    version_key(a) > version_key(b)
}

/// The newest release of an app, from GitHub's `releases/latest`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
pub struct Release {
    pub version: String,
    #[serde(default)]
    pub date: String,
    #[serde(default)]
    pub notes: String,
    /// The installer (`…-setup.exe`) and its checksum list (`SHA256SUMS.txt`).
    #[serde(default)]
    pub setup: Option<String>,
    #[serde(default)]
    pub sums: Option<String>,
    #[serde(default)]
    pub size: u64,
    #[serde(default)]
    pub page: String,
    /// A test version (a pre-release on GitHub).
    #[serde(default)]
    pub pre: bool,
}

/// Reads one release object from the GitHub API. Drafts and releases without a version are ignored.
pub fn parse_release(rel: &Value) -> Option<Release> {
    if rel["draft"].as_bool().unwrap_or(false) {
        return None;
    }
    let tag = rel["tag_name"].as_str()?;
    let version = tag.trim_start_matches("home-").trim_start_matches('v').to_string();
    if !valid_version(&version) {
        return None;
    }
    let assets = rel["assets"].as_array().cloned().unwrap_or_default();
    let find = |suffix: &str| assets.iter().find(|a| a["name"].as_str().is_some_and(|n| n.to_lowercase().ends_with(suffix)));
    let exe = find("-setup.exe");
    Some(Release {
        version,
        date: rel["published_at"].as_str().unwrap_or("").get(..10).unwrap_or("").into(),
        notes: rel["body"].as_str().unwrap_or("").replace("\r\n", "\n").trim().into(),
        setup: exe.and_then(|a| a["browser_download_url"].as_str()).map(Into::into),
        sums: find("sha256sums.txt").and_then(|a| a["browser_download_url"].as_str()).map(Into::into),
        size: exe.and_then(|a| a["size"].as_u64()).unwrap_or(0),
        page: rel["html_url"].as_str().unwrap_or("").into(),
        pre: rel["prerelease"].as_bool().unwrap_or(false),
    })
}

/// Downloads are accepted only from the app's own GitHub releases.
pub fn download_ok(repo: &str, url: &str) -> bool {
    release_file(repo, url).is_some()
}

/// The tag and file name of a download from the app's own GitHub releases
/// (`https://github.com/<repo>/releases/download/<tag>/<file>`), or None for anything else.
pub fn release_file<'a>(repo: &str, url: &'a str) -> Option<(&'a str, &'a str)> {
    if !repo_ok(repo) {
        return None;
    }
    let rest = url.strip_prefix("https://github.com/")?.strip_prefix(repo)?.strip_prefix("/releases/download/")?;
    let (tag, file) = rest.split_once('/')?;
    let plain = |s: &str| !s.is_empty() && s != "." && s != ".." && !s.contains(['/', '\\', ':', '?', '#']);
    (plain(tag) && plain(file)).then_some((tag, file))
}

/// A plain version: one to three numbers (`1`, `1.2`, `1.2.3`, `v` or `home-v` allowed before), optionally
/// followed by `-` and letters, digits and dots (`-beta.2`).
pub fn valid_version(v: &str) -> bool {
    let v = v.trim().trim_start_matches("home-").trim_start_matches('v');
    let (main, pre) = match v.split_once('-') {
        Some((m, p)) => (m, Some(p)),
        None => (v, None),
    };
    let parts: Vec<&str> = main.split('.').collect();
    (1..=3).contains(&parts.len())
        && parts.iter().all(|p| !p.is_empty() && p.len() <= 9 && p.chars().all(|c| c.is_ascii_digit()))
        && pre.is_none_or(|p| !p.is_empty() && p.chars().all(|c| c.is_ascii_alphanumeric() || c == '.'))
}

/// Whether an installed version is the one an update was meant to install (`0.2` and `0.2.0` are the same).
pub fn same_version(a: &str, b: &str) -> bool {
    valid_version(a) && valid_version(b) && version_key(a) == version_key(b)
}

/// The expected SHA-256 of `file` in a `SHA256SUMS.txt` (lines of `<hash>  <name>`, `*name` allowed).
pub fn checksum_for(list: &str, file: &str) -> Option<String> {
    list.lines().find_map(|l| {
        let mut it = l.split_whitespace();
        let (hash, name) = (it.next()?, it.next()?);
        (name.trim_start_matches('*') == file && hash.len() == 64 && hash.chars().all(|c| c.is_ascii_hexdigit())).then(|| hash.to_lowercase())
    })
}

/// An app installed for this user, from Windows' list of installed programs.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
pub struct Installed {
    pub name: String,
    pub version: String,
    pub publisher: String,
    /// The app's program, from DisplayIcon (`"C:\…\datum-plan.exe",0` → `C:\…\datum-plan.exe`).
    pub exe: String,
    pub uninstall: String,
}

/// Cleans a DisplayIcon value into a program path.
pub fn icon_path(display_icon: &str) -> String {
    let s = display_icon.trim();
    let s = match s.rsplit_once(',') {
        Some((p, n)) if n.trim().parse::<i32>().is_ok() => p,
        _ => s,
    };
    s.trim().trim_matches('"').to_string()
}

/// Splits an UninstallString into the program and its arguments (`"C:\a b\uninstall.exe" /x` → program, ["/x"]).
pub fn split_command(cmd: &str) -> (String, Vec<String>) {
    let cmd = cmd.trim();
    let (prog, rest) = if let Some(r) = cmd.strip_prefix('"') {
        match r.split_once('"') {
            Some((p, rest)) => (p.to_string(), rest),
            None => (r.to_string(), ""),
        }
    } else if let Some(i) = cmd.to_lowercase().find(".exe") {
        (cmd[..i + 4].to_string(), &cmd[i + 4..])
    } else {
        match cmd.split_once(' ') {
            Some((p, rest)) => (p.to_string(), rest),
            None => (cmd.to_string(), ""),
        }
    };
    (prog, rest.split_whitespace().map(Into::into).collect())
}

/// The installed entry for an app: same display name and one of our publisher names (or none given).
pub fn find_installed<'a>(app: &App, list: &'a [Installed]) -> Option<&'a Installed> {
    list.iter().find(|i| i.name.eq_ignore_ascii_case(&app.name) && (i.publisher.is_empty() || PUBLISHERS.contains(&i.publisher.as_str())))
}

/// What the app's main button does.
#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Action {
    /// Not installed and a verified installer exists.
    Install,
    /// Installed and a newer verified installer exists.
    Update,
    /// Installed and up to date (or nothing newer can be checked).
    Open,
    /// Not installed and nothing to install yet (no release, or a release without an installer and checksum).
    Unavailable,
}

#[derive(Debug, Clone, Serialize)]
pub struct Card {
    pub app: App,
    pub installed: Option<Installed>,
    pub release: Option<Release>,
    pub action: Action,
}

/// Works out each app's card from what is installed and the newest release.
pub fn card(app: App, installed: Option<Installed>, release: Option<Release>) -> Card {
    let release = release.or_else(|| app.latest.clone());
    let can_install = release.as_ref().is_some_and(|r| installable(&app.repo, r));
    let action = match (&installed, &release) {
        (Some(i), Some(r)) if can_install && newer(&r.version, &i.version) => Action::Update,
        (Some(_), _) => Action::Open,
        (None, _) if can_install => Action::Install,
        (None, _) => Action::Unavailable,
    };
    Card { app, installed, release, action }
}

/// Every installable release of an app in a GitHub release list, newest first: Datum Home's own (`home-v…`) or an
/// app's; test versions (pre-releases) only when asked for.
pub fn installable_releases(list: &Value, repo: &str, tests: bool) -> Vec<Release> {
    let home = repo == HOME_REPO;
    let mut out: Vec<Release> = list
        .as_array()
        .into_iter()
        .flatten()
        .filter(|r| tests || !r["prerelease"].as_bool().unwrap_or(false))
        .filter(|r| r["tag_name"].as_str().is_some_and(|t| t.starts_with("home-v") == home))
        .filter_map(parse_release)
        .filter(|r| installable(repo, r))
        .collect();
    out.sort_by_key(|r| std::cmp::Reverse(version_key(&r.version)));
    out
}

/// Datum Home's settings, saved as settings.json in its own data folder. Anything missing or unreadable takes its default.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct Settings {
    /// Apps not installed in their own section below the installed ones.
    pub group: bool,
    /// Open Datum Home's window when the user signs in to Windows (it still checks only then).
    pub signin: bool,
    /// Check for new versions when Datum Home opens.
    pub check: bool,
    /// Show the list of updates (sizes, notes) before Update all.
    pub review: bool,
    /// Offer test versions (pre-releases) in Choose version.
    pub tests: bool,
    /// "auto", "light" or "dark".
    pub theme: String,
    /// "cards" or "list".
    pub layout: String,
    /// Show each app's animated drawing on its card.
    pub drawings: bool,
    /// Keep installers after installing, to reinstall without downloading.
    pub keep: bool,
    /// Show the apps the user hid.
    pub show_hidden: bool,
    /// Apps pinned to the top and apps hidden, by id.
    pub pinned: Vec<String>,
    pub hidden: Vec<String>,
}

impl Default for Settings {
    fn default() -> Self {
        Settings {
            group: true,
            signin: false,
            check: true,
            review: true,
            tests: false,
            theme: "auto".into(),
            layout: "cards".into(),
            drawings: true,
            keep: false,
            show_hidden: false,
            pinned: vec![],
            hidden: vec![],
        }
    }
}

impl Settings {
    /// Reads settings.json; a damaged file gives the defaults. Unknown themes and layouts fall back too, and app ids are kept plain.
    pub fn parse(json: &str) -> Settings {
        let mut s: Settings = serde_json::from_str(json).unwrap_or_default();
        if !["auto", "light", "dark"].contains(&s.theme.as_str()) {
            s.theme = "auto".into();
        }
        if !["cards", "list"].contains(&s.layout.as_str()) {
            s.layout = "cards".into();
        }
        let plain = |v: &mut Vec<String>| {
            v.retain(|id| !id.is_empty() && id.len() <= 32 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-'));
            v.dedup();
        };
        plain(&mut s.pinned);
        plain(&mut s.hidden);
        s
    }
}

/// Replaces `%NAME%` in a Windows path (as the registry keeps it) with `lookup(NAME)`; unknown names stay as they are.
pub fn expand_env(s: &str, lookup: impl Fn(&str) -> Option<String>) -> String {
    let mut out = String::new();
    let mut rest = s;
    while let Some(i) = rest.find('%') {
        out.push_str(&rest[..i]);
        let after = &rest[i + 1..];
        match after.find('%') {
            Some(j) if j > 0 && after[..j].chars().all(|c| c.is_ascii_alphanumeric() || c == '_') => {
                match lookup(&after[..j]) {
                    Some(v) => out.push_str(&v),
                    None => out.push_str(&rest[i..i + j + 2]),
                }
                rest = &after[j + 1..];
            }
            _ => {
                out.push('%');
                rest = after;
            }
        }
    }
    out.push_str(rest);
    out
}

/// A UTC time for the log and folder names: (`2026-12-29 08:41:05`, `2026-12-29`), from seconds since 1970.
pub fn utc(secs: u64) -> (String, String) {
    let days = (secs / 86_400) as i64;
    let s = secs % 86_400;
    // Days to a civil date (Howard Hinnant's algorithm).
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    let date = format!("{y:04}-{m:02}-{d:02}");
    (format!("{date} {:02}:{:02}:{:02}", s / 3600, s % 3600 / 60, s % 60), date)
}

/// A link that opens a new GitHub issue in a Datum repository with a title and text filled in (the user reads and sends it).
pub fn issue_url(repo: &str, title: &str, body: &str) -> Option<String> {
    if !repo_ok(repo) {
        return None;
    }
    let enc = |s: &str| {
        s.bytes()
            .map(|b| match b {
                b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => (b as char).to_string(),
                _ => format!("%{b:02X}"),
            })
            .collect::<String>()
    };
    Some(format!("https://github.com/{repo}/issues/new?title={}&body={}", enc(title), enc(body)))
}

/// A file or folder name made safe for Windows (`Datum Plan` stays; `a/b:c` → `a-b-c`).
pub fn safe_name(s: &str) -> String {
    let out: String = s.chars().map(|c| if c.is_control() || "<>:\"/\\|?*".contains(c) { '-' } else { c }).collect();
    let out = out.trim().trim_end_matches('.').to_string();
    if out.is_empty() { "file".into() } else { out }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn rel(tag: &str, repo: &str) -> Value {
        json!({
            "tag_name": tag, "draft": false, "published_at": "2026-10-28T09:00:00Z", "body": "Notes\r\n- one", "html_url": format!("https://github.com/{repo}/releases/tag/{tag}"),
            "assets": [
                { "name": format!("X-{}-setup.exe", tag.trim_start_matches('v')), "size": 12_000_000, "browser_download_url": format!("https://github.com/{repo}/releases/download/{tag}/X-setup.exe") },
                { "name": "SHA256SUMS.txt", "size": 90, "browser_download_url": format!("https://github.com/{repo}/releases/download/{tag}/SHA256SUMS.txt") }
            ]
        })
    }
    fn plan() -> App {
        builtin().into_iter().find(|a| a.id == "plan").unwrap()
    }
    fn inst(v: &str) -> Installed {
        Installed { name: "Datum Plan".into(), version: v.into(), publisher: PUBLISHER.into(), exe: "C:\\x\\datum-plan.exe".into(), uninstall: "\"C:\\x\\uninstall.exe\"".into() }
    }

    #[test]
    fn versions() {
        assert!(newer("0.3.12", "0.3.11"));
        assert!(newer("0.10.0", "0.9.9"));
        assert!(newer("1.0.0", "1.0.0-beta.3"));
        assert!(newer("1.0.0-beta.3", "1.0.0-beta.2"));
        assert!(!newer("v0.3.11", "0.3.11"));
        assert!(!newer("home-v0.1.0", "0.1.0"));
    }

    #[test]
    fn builtin_repos_are_ours() {
        let apps = builtin();
        assert_eq!(apps[0].repo, "Edgar-Mendonca/Datum-Plan");
        assert_eq!(apps.len(), 10);
        assert_eq!(apps[8].repo, "Edgar-Mendonca/Datum-Layout");
        assert_eq!(apps[9].repo, "Edgar-Mendonca/Datum-Flow");
        assert!(apps.iter().all(|a| repo_ok(&a.repo)));
    }

    #[test]
    fn repos_and_downloads() {
        assert!(repo_ok("Edgar-Mendonca/Datum"));
        assert!(repo_ok("Edgar-Mendonca/Datum-Sim"));
        assert!(!repo_ok("Edgar-Mendonca/Other"));
        assert!(!repo_ok("someone/Datum-Plan"));
        assert!(!repo_ok("Edgar-Mendonca/Datum-../x"));
        assert!(download_ok("Edgar-Mendonca/Datum-Plan", "https://github.com/Edgar-Mendonca/Datum-Plan/releases/download/v1/a.exe"));
        assert!(!download_ok("Edgar-Mendonca/Datum-Plan", "http://github.com/Edgar-Mendonca/Datum-Plan/releases/download/v1/a.exe"));
        assert!(!download_ok("Edgar-Mendonca/Datum-Plan", "https://github.com/Edgar-Mendonca/Datum-Plot/releases/download/v1/a.exe"));
        // The hub's own prefix does not cover the app repositories.
        assert!(!download_ok("Edgar-Mendonca/Datum", "https://github.com/Edgar-Mendonca/Datum-Plan/releases/download/v1/a.exe"));
    }

    #[test]
    fn catalog() {
        let json = r##"{"apps":[{"id":"plan","name":"Datum Plan","repo":"Edgar-Mendonca/Datum-Plan","accent":"#0B5CAD"},{"id":"x","name":"Bad","repo":"evil/Datum-X"}]}"##;
        let apps = parse_catalog(json).unwrap();
        assert_eq!(apps.len(), 1);
        assert_eq!(apps[0].tagline, "");
        assert!(parse_catalog("{}").is_none());
        assert!(parse_catalog(r#"{"apps":[]}"#).is_none());
        assert!(parse_catalog("<html>").is_none());
    }

    #[test]
    fn releases() {
        let r = parse_release(&rel("v0.3.12", "Edgar-Mendonca/Datum-Plan")).unwrap();
        assert_eq!(r.version, "0.3.12");
        assert_eq!(r.date, "2026-10-28");
        assert_eq!(r.notes, "Notes\n- one");
        assert_eq!(r.size, 12_000_000);
        assert!(r.setup.unwrap().ends_with("X-setup.exe"));
        assert!(r.sums.unwrap().ends_with("SHA256SUMS.txt"));
        assert_eq!(parse_release(&rel("home-v0.1.0", HOME_REPO)).unwrap().version, "0.1.0");
        let mut d = rel("v1.0.0", "Edgar-Mendonca/Datum-Plan");
        d["draft"] = json!(true);
        assert!(parse_release(&d).is_none());
        assert!(parse_release(&json!({ "tag_name": "nightly" })).is_none());
    }

    #[test]
    fn site_copy_of_releases() {
        let r = parse_release(&rel("home-v0.1.3", HOME_REPO)).unwrap();
        let json = serde_json::to_string(&json!({ "apps": [], "home": r })).unwrap();
        assert_eq!(parse_home(&json).unwrap().version, "0.1.3");
        assert!(parse_home(r#"{"apps":[]}"#).is_none());
        // An installer from another repository is never offered as Datum Home's update.
        let other = parse_release(&rel("v0.1.3", "Edgar-Mendonca/Datum-Plan")).unwrap();
        assert!(parse_home(&serde_json::to_string(&json!({ "home": other })).unwrap()).is_none());
        assert!(installable(HOME_REPO, &r));
        let mut nosums = r.clone();
        nosums.sums = None;
        assert!(!installable(HOME_REPO, &nosums));
    }

    #[test]
    fn checksums() {
        let h = "a".repeat(64);
        let list = format!("{h}  DatumPlan-0.3.12-setup.exe\n{}  *Other.exe\n", "B".repeat(64));
        assert_eq!(checksum_for(&list, "DatumPlan-0.3.12-setup.exe"), Some(h));
        assert_eq!(checksum_for(&list, "Other.exe"), Some("b".repeat(64)));
        assert_eq!(checksum_for(&list, "Missing.exe"), None);
        assert_eq!(checksum_for("short  DatumPlan.exe", "DatumPlan.exe"), None);
    }

    #[test]
    fn registry_values() {
        assert_eq!(icon_path("\"C:\\Users\\a\\AppData\\Local\\Datum Plan\\datum-plan.exe\",0"), "C:\\Users\\a\\AppData\\Local\\Datum Plan\\datum-plan.exe");
        assert_eq!(icon_path("C:\\x\\a.exe"), "C:\\x\\a.exe");
        assert_eq!(split_command("\"C:\\a b\\uninstall.exe\" /x"), ("C:\\a b\\uninstall.exe".into(), vec!["/x".into()]));
        assert_eq!(split_command("C:\\a b\\uninstall.exe /S"), ("C:\\a b\\uninstall.exe".into(), vec!["/S".into()]));
        assert_eq!(split_command("C:\\x\\u.exe"), ("C:\\x\\u.exe".into(), vec![]));
    }

    #[test]
    fn installed_lookup() {
        let mut other = inst("1.0.0");
        other.publisher = "Someone else".into();
        assert!(find_installed(&plan(), &[other]).is_none());
        let list = [inst("0.3.11")];
        assert_eq!(find_installed(&plan(), &list).unwrap().version, "0.3.11");
        // Apps installed before the publisher became "Datum" are still found.
        let mut old = inst("0.3.10");
        old.publisher = "Edgar Mendonca".into();
        assert_eq!(find_installed(&plan(), &[old]).unwrap().version, "0.3.10");
    }

    #[test]
    fn actions() {
        let r = || parse_release(&rel("v0.3.12", "Edgar-Mendonca/Datum-Plan"));
        assert_eq!(card(plan(), None, r()).action, Action::Install);
        assert_eq!(card(plan(), Some(inst("0.3.11")), r()).action, Action::Update);
        assert_eq!(card(plan(), Some(inst("0.3.12")), r()).action, Action::Open);
        assert_eq!(card(plan(), Some(inst("0.3.12")), None).action, Action::Open);
        assert_eq!(card(plan(), None, None).action, Action::Unavailable);
        // No checksum list: never installed automatically.
        let mut nosums = r().unwrap();
        nosums.sums = None;
        assert_eq!(card(plan(), None, Some(nosums.clone())).action, Action::Unavailable);
        assert_eq!(card(plan(), Some(inst("0.1.0")), Some(nosums)).action, Action::Open);
        // An installer from another repository is refused.
        let mut wrong = r().unwrap();
        wrong.setup = Some("https://github.com/Edgar-Mendonca/Datum-Plot/releases/download/v1/x-setup.exe".into());
        assert_eq!(card(plan(), None, Some(wrong)).action, Action::Unavailable);
        // Offline: the site's copy of the newest release is used.
        let mut app = plan();
        app.latest = r();
        assert_eq!(card(app, None, None).action, Action::Install);
    }

    #[test]
    fn same_release_only() {
        let repo = "Edgar-Mendonca/Datum-Plan";
        let base = format!("https://github.com/{repo}/releases/download");
        let r = |setup: &str, sums: &str| Release { version: "0.2.0".into(), setup: Some(setup.into()), sums: Some(sums.into()), ..Default::default() };
        assert!(installable(repo, &r(&format!("{base}/v0.2.0/P-setup.exe"), &format!("{base}/v0.2.0/SHA256SUMS.txt"))));
        // Installer and checksum list from different releases.
        assert!(!installable(repo, &r(&format!("{base}/v0.2.0/P-setup.exe"), &format!("{base}/v0.1.0/SHA256SUMS.txt"))));
        // Odd file names and paths.
        assert!(!installable(repo, &r(&format!("{base}/v0.2.0/a/../P-setup.exe"), &format!("{base}/v0.2.0/SHA256SUMS.txt"))));
        assert!(!installable(repo, &r(&format!("{base}/v0.2.0/"), &format!("{base}/v0.2.0/SHA256SUMS.txt"))));
        assert!(!installable(repo, &r(&format!("{base}/../v0.2.0/P-setup.exe"), &format!("{base}/v0.2.0/SHA256SUMS.txt"))));
        // Another repository.
        assert!(!installable(repo, &r("https://github.com/Edgar-Mendonca/Datum-Plot/releases/download/v0.2.0/P-setup.exe", &format!("{base}/v0.2.0/SHA256SUMS.txt"))));
        // A bad version.
        let mut bad = r(&format!("{base}/v0.2.0/P-setup.exe"), &format!("{base}/v0.2.0/SHA256SUMS.txt"));
        bad.version = "0.2.x".into();
        assert!(!installable(repo, &bad));
        assert_eq!(release_file(repo, &format!("{base}/home-v0.1.9/DatumHome-0.1.9-setup.exe")), Some(("home-v0.1.9", "DatumHome-0.1.9-setup.exe")));
    }

    #[test]
    fn plain_versions() {
        for v in ["1", "0.2", "0.10.3", "v0.4.82", "home-v0.1.9", "1.0.0-beta.2", "2.0.0-rc1"] {
            assert!(valid_version(v), "{v}");
        }
        for v in ["", "v", "0.2.x", "1.2.3.4", "1..2", "0.1.0-", "0.1.0-be ta", "latest", "1.2.3-a/b"] {
            assert!(!valid_version(v), "{v}");
        }
        assert!(same_version("0.2", "0.2.0"));
        assert!(same_version("v0.10.1", "0.10.1"));
        assert!(!same_version("0.10.1", "0.10.0"));
        assert!(!same_version("", "0.1.0"));
        assert!(newer("0.10.0", "0.9.9") && newer("1.0.0", "1.0.0-rc.1") && !newer("0.9.0", "0.10.0"));
    }


    #[test]
    fn release_lists() {
        let repo = "Edgar-Mendonca/Datum-Plan";
        let mut test = rel("v0.3.0", repo);
        test["prerelease"] = json!(true);
        let list = json!([rel("v0.1.0", repo), rel("v0.2.0", repo), test, { "tag_name": "v0.2.5", "draft": false, "assets": [] }]);
        let all = installable_releases(&list, repo, false);
        assert_eq!(all.iter().map(|r| r.version.as_str()).collect::<Vec<_>>(), ["0.2.0", "0.1.0"]);
        let with_tests = installable_releases(&list, repo, true);
        assert_eq!(with_tests[0].version, "0.3.0");
        assert!(with_tests[0].pre);
    }

    #[test]
    fn settings_file() {
        let s = Settings::parse("not json");
        assert_eq!(s, Settings::default());
        let s = Settings::parse(r#"{"theme":"neon","layout":"list","pinned":["plan","plan","../x",""],"keep":true}"#);
        assert_eq!((s.theme.as_str(), s.layout.as_str(), s.keep, s.check), ("auto", "list", true, true));
        assert_eq!(s.pinned, ["plan"]);
    }

    #[test]
    fn paths_and_names() {
        let look = |k: &str| (k == "USERPROFILE").then(|| r"C:\Users\Ed".to_string());
        assert_eq!(expand_env(r"%USERPROFILE%\Desktop", look), r"C:\Users\Ed\Desktop");
        assert_eq!(expand_env(r"%NOPE%\x", look), r"%NOPE%\x");
        assert_eq!(expand_env("100% sure", look), "100% sure");
        assert_eq!(safe_name("Datum Plan"), "Datum Plan");
        assert_eq!(safe_name("a/b:c?"), "a-b-c-");
        assert_eq!(safe_name(" ..."), "file");
    }

    #[test]
    fn times() {
        assert_eq!(utc(0).0, "1970-01-01 00:00:00");
        assert_eq!(utc(1_798_533_665), ("2026-12-29 08:41:05".to_string(), "2026-12-29".to_string()));
        assert_eq!(utc(951_782_400).1, "2000-02-29");
    }

    #[test]
    fn issue_links() {
        let u = issue_url("Edgar-Mendonca/Datum", "Datum Home: a problem", "Windows 11\nPlan 0.14.3").unwrap();
        assert!(u.starts_with("https://github.com/Edgar-Mendonca/Datum/issues/new?title=Datum%20Home%3A%20a%20problem&body=Windows%2011%0APlan"));
        assert!(issue_url("someone/else", "x", "y").is_none());
    }

}
