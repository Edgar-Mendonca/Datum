//! Windows specifics: the user's list of installed programs (HKCU … Uninstall), running processes,
//! starting programs and installers. On other systems nothing is installed and nothing runs, so the
//! window can still be developed and tested there.
#[cfg(windows)]
use datum_home_core as core;
use datum_home_core::Installed;
use std::path::{Path, PathBuf};

#[cfg(windows)]
const NO_WINDOW: u32 = 0x0800_0000; // CREATE_NO_WINDOW

/// The Datum programs installed for this user.
#[cfg(windows)]
pub fn installed() -> Vec<Installed> {
    use winreg::{enums::HKEY_CURRENT_USER, RegKey};
    let Ok(root) = RegKey::predef(HKEY_CURRENT_USER).open_subkey(r"Software\Microsoft\Windows\CurrentVersion\Uninstall") else { return vec![] };
    root.enum_keys()
        .flatten()
        .filter_map(|k| root.open_subkey(&k).ok())
        .filter_map(|k| {
            let get = |v: &str| k.get_value::<String, _>(v).unwrap_or_default();
            let name = get("DisplayName");
            if !name.starts_with("Datum") {
                return None;
            }
            let uninstall = get("UninstallString");
            let mut exe = core::icon_path(&get("DisplayIcon"));
            if exe.is_empty() || !exe.to_lowercase().ends_with(".exe") {
                exe = program_beside(&core::split_command(&uninstall).0);
            }
            Some(Installed { name, version: get("DisplayVersion"), publisher: get("Publisher"), exe, uninstall })
        })
        .collect()
}

/// When DisplayIcon is missing: the program in the uninstaller's folder that is not the uninstaller.
#[cfg(windows)]
fn program_beside(uninstaller: &str) -> String {
    let Some(dir) = Path::new(uninstaller).parent() else { return String::new() };
    std::fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.path())
        .find(|p| p.extension().is_some_and(|x| x.eq_ignore_ascii_case("exe")) && !p.file_name().is_some_and(|n| n.to_string_lossy().to_lowercase().starts_with("uninstall")))
        .map(|p| p.display().to_string())
        .unwrap_or_default()
}

#[cfg(not(windows))]
pub fn installed() -> Vec<Installed> {
    vec![]
}

/// Whether a program (by its file name) is running for any user session.
#[cfg(windows)]
pub fn running(exe: &str) -> bool {
    use std::os::windows::process::CommandExt;
    let Some(name) = Path::new(exe).file_name().map(|n| n.to_string_lossy().to_string()) else { return false };
    std::process::Command::new("tasklist")
        .args(["/FO", "CSV", "/NH", "/FI", &format!("IMAGENAME eq {name}")])
        .creation_flags(NO_WINDOW)
        .output()
        .map(|o| String::from_utf8_lossy(&o.stdout).to_lowercase().contains(&format!("\"{}\"", name.to_lowercase())))
        .unwrap_or(false)
}

#[cfg(not(windows))]
pub fn running(_: &str) -> bool {
    false
}

/// Runs a program and waits for it to finish.
pub fn run_wait(prog: &Path, args: &[&str]) -> Result<(), String> {
    if !cfg!(windows) {
        return Err("Installing and removing apps works on Windows.".into());
    }
    let status = std::process::Command::new(prog).args(args).status().map_err(|e| format!("Could not start {}: {e}", prog.display()))?;
    if status.success() {
        Ok(())
    } else {
        Err(format!("The installer stopped with code {}.", status.code().unwrap_or(-1)))
    }
}

pub fn start(exe: &str) -> Result<(), String> {
    let path = Path::new(exe);
    if exe.is_empty() || !path.exists() {
        return Err("The app's program was not found. Install it again.".into());
    }
    std::process::Command::new(path).current_dir(path.parent().unwrap_or(Path::new("."))).spawn().map(|_| ()).map_err(|e| format!("Could not start the app: {e}"))
}

/// Opens a web page in the default browser.
pub fn browse(url: &str) -> Result<(), String> {
    #[cfg(windows)]
    let r = std::process::Command::new("rundll32").args(["url.dll,FileProtocolHandler", url]).spawn();
    #[cfg(target_os = "macos")]
    let r = std::process::Command::new("open").arg(url).spawn();
    #[cfg(all(unix, not(target_os = "macos")))]
    let r = std::process::Command::new("xdg-open").arg(url).spawn();
    r.map(|_| ()).map_err(|e| e.to_string())
}

/// The argument that starts Datum Home as its own update helper (no window).
pub const APPLY_UPDATE: &str = "--apply-update";

/// Datum Home updates itself: a copy of this program, in the download's folder, waits for this window to close,
/// runs the checked installer, writes how it ended to `status`, and starts Datum Home again.
#[cfg(windows)]
pub fn start_self_update(installer: &Path, dir: &Path, status: &Path) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let helper = dir.join("DatumHomeUpdate.exe");
    std::fs::copy(&exe, &helper).map_err(|e| format!("Could not prepare the update: {e}"))?;
    let _ = std::fs::remove_file(status);
    std::process::Command::new(&helper)
        .arg(APPLY_UPDATE)
        .arg(std::process::id().to_string())
        .arg(installer)
        .arg(&exe)
        .arg(status)
        .creation_flags(NO_WINDOW)
        .spawn()
        .map_err(|e| format!("Could not start the update: {e}"))?;
    Ok(())
}

#[cfg(not(windows))]
pub fn start_self_update(_: &Path, _: &Path, _: &Path) -> Result<(), String> {
    Err("Updating Datum Home works on Windows.".into())
}

/// The helper's work: `<pid> <installer> <Datum Home's program> <status file>`. Returns the exit code.
#[cfg(windows)]
pub fn apply_update(args: &[String]) -> i32 {
    let [pid, installer, exe, status] = args else { return 2 };
    let status = Path::new(status);
    let write = |msg: &str| {
        let _ = std::fs::write(status, msg);
    };
    let ours = std::env::temp_dir().join("DatumHome");
    let installer = Path::new(installer);
    if !pid.chars().all(|c| c.is_ascii_digit()) || !installer.starts_with(&ours) || !installer.is_file() || !status.starts_with(&ours) {
        return 2;
    }
    // Wait (up to a minute) until the old window has closed, so its files can be replaced.
    let mut waited = 0;
    while pid_alive(pid) {
        if waited >= 240 {
            write("failed Datum Home did not close in time, so the update did not run. Try again.");
            return 3;
        }
        std::thread::sleep(std::time::Duration::from_millis(250));
        waited += 1;
    }
    let outcome = std::process::Command::new(installer).arg("/S").status();
    let code = match outcome {
        Ok(s) if s.success() && Path::new(exe).is_file() => {
            write("ok");
            0
        }
        Ok(s) if s.success() => {
            write("failed The installer finished but Datum Home's program was not found. Download Datum Home again from the Datum site.");
            4
        }
        Ok(s) => {
            write(&format!("failed The installer stopped with code {}. Datum Home was not updated.", s.code().unwrap_or(-1)));
            5
        }
        Err(e) => {
            write(&format!("failed The installer could not start ({e}). Datum Home was not updated."));
            6
        }
    };
    // Start Datum Home again: the new version, or the old one if the update failed.
    if Path::new(exe).is_file() {
        let _ = start(exe);
    }
    code
}

#[cfg(not(windows))]
pub fn apply_update(_: &[String]) -> i32 {
    1
}

/// Whether a process with this id is still running.
#[cfg(windows)]
fn pid_alive(pid: &str) -> bool {
    use std::os::windows::process::CommandExt;
    std::process::Command::new("tasklist")
        .args(["/FO", "CSV", "/NH", "/FI", &format!("PID eq {pid}")])
        .creation_flags(NO_WINDOW)
        .output()
        .map(|o| String::from_utf8_lossy(&o.stdout).contains(&format!("\"{pid}\"")))
        .unwrap_or(false)
}

/// A folder of the user's from Windows' list (it may be moved, e.g. into OneDrive): "Desktop", or the Downloads folder's id.
#[cfg(windows)]
fn shell_folder(name: &str) -> Option<PathBuf> {
    use winreg::{enums::HKEY_CURRENT_USER, RegKey};
    let key = RegKey::predef(HKEY_CURRENT_USER).open_subkey(r"Software\Microsoft\Windows\CurrentVersion\Explorer\User Shell Folders").ok()?;
    let raw: String = key.get_value(name).ok()?;
    let path = PathBuf::from(core::expand_env(&raw, |k| std::env::var(k).ok()));
    path.is_dir().then_some(path)
}

/// The user's Downloads folder (else their profile folder).
#[cfg(windows)]
pub fn downloads() -> PathBuf {
    shell_folder("{374DE290-123F-4565-9164-39C4925E467B}")
        .or_else(|| std::env::var("USERPROFILE").ok().map(|p| PathBuf::from(p).join("Downloads")))
        .unwrap_or_else(std::env::temp_dir)
}

#[cfg(not(windows))]
pub fn downloads() -> PathBuf {
    std::env::temp_dir()
}

/// Shows a file selected in Explorer.
#[cfg(windows)]
pub fn reveal(path: &Path) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    if !path.exists() {
        return Err("That file is no longer there.".into());
    }
    // Windows paths cannot contain quotes, so the path can be quoted safely.
    std::process::Command::new("explorer").raw_arg(format!("/select,\"{}\"", path.display())).spawn().map(|_| ()).map_err(|e| e.to_string())
}

/// Opens a folder in Explorer.
#[cfg(windows)]
pub fn open_folder(path: &Path) -> Result<(), String> {
    std::fs::create_dir_all(path).map_err(|e| e.to_string())?;
    std::process::Command::new("explorer").arg(path).spawn().map(|_| ()).map_err(|e| e.to_string())
}

/// Puts a shortcut to an app on the user's desktop. Returns where it went.
#[cfg(windows)]
pub fn shortcut(name: &str, exe: &str) -> Result<PathBuf, String> {
    let target = Path::new(exe);
    if !target.is_file() {
        return Err("The app's program was not found. Repair it first.".into());
    }
    let desk = shell_folder("Desktop").ok_or("Your desktop folder was not found.")?;
    let lnk = desk.join(format!("{}.lnk", core::safe_name(name)));
    let mut link = mslnk::ShellLink::new(target).map_err(|e| e.to_string())?;
    link.set_working_dir(target.parent().map(|p| p.display().to_string()));
    link.set_icon_location(Some(exe.to_string()));
    link.set_name(Some(name.to_string()));
    link.create_lnk(&lnk).map_err(|e| format!("Could not add the shortcut: {e}"))?;
    Ok(lnk)
}

/// Opens Datum Home when the user signs in (a value under HKCU\…\Run), or stops doing so.
#[cfg(windows)]
pub fn set_signin(on: bool) -> Result<(), String> {
    use winreg::{enums::HKEY_CURRENT_USER, RegKey};
    let (key, _) = RegKey::predef(HKEY_CURRENT_USER).create_subkey(r"Software\Microsoft\Windows\CurrentVersion\Run").map_err(|e| e.to_string())?;
    if on {
        let exe = std::env::current_exe().map_err(|e| e.to_string())?;
        key.set_value("Datum Home", &format!("\"{}\"", exe.display())).map_err(|e| e.to_string())
    } else {
        match key.delete_value("Datum Home") {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
            _ => Ok(()),
        }
    }
}

/// "Windows 11 Pro 24H2 (build 26100)" for the system details.
#[cfg(windows)]
pub fn windows_version() -> String {
    use winreg::{enums::HKEY_LOCAL_MACHINE, RegKey};
    let Ok(k) = RegKey::predef(HKEY_LOCAL_MACHINE).open_subkey(r"SOFTWARE\Microsoft\Windows NT\CurrentVersion") else { return "Windows".into() };
    let get = |v: &str| k.get_value::<String, _>(v).unwrap_or_default();
    let (mut name, build) = (get("ProductName"), get("CurrentBuild"));
    // Windows 11 still calls itself Windows 10 here; the build number tells them apart.
    if build.parse::<u32>().is_ok_and(|b| b >= 22000) {
        name = name.replace("Windows 10", "Windows 11");
    }
    format!("{name} {} (build {build})", get("DisplayVersion")).trim().to_string()
}

#[cfg(not(windows))]
pub fn reveal(_: &Path) -> Result<(), String> {
    Err("This works on Windows.".into())
}
#[cfg(not(windows))]
pub fn open_folder(_: &Path) -> Result<(), String> {
    Err("This works on Windows.".into())
}
#[cfg(not(windows))]
pub fn shortcut(_: &str, _: &str) -> Result<PathBuf, String> {
    Err("This works on Windows.".into())
}
#[cfg(not(windows))]
pub fn set_signin(_: bool) -> Result<(), String> {
    Ok(())
}
#[cfg(not(windows))]
pub fn windows_version() -> String {
    std::env::consts::OS.to_string()
}
