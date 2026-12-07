//! Where the eSpeak-ng speech data lives, and pointing the phonemizer at it. See the notes below for why this exists.
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

// ---------------------------------------------------------------------------------------------------------------
//
// The phonemizer needs its data directory (`espeak-ng-data`: phontab, phondata, phonindex, intonations, *_dict ...).
// `espeak-rs` looks in this order: the PIPER_ESPEAKNG_DATA_DIRECTORY variable, `./espeak-ng-data`, the folder of the
// executable, and then (passing no path) the location compiled into the library, which is the build folder of the
// machine that compiled Vellum. That last step is why synthesis worked in `tauri dev` on the developer's machine and
// failed in the installed app. It also reads all of this once, so a failure sticks until the app restarts.
//
// So Vellum ships the data as an installer resource, finds it explicitly at start-up, and points the variable at it,
// replacing whatever the environment held. Nothing is read from the user's environment.

/// Files that must exist for the data folder to be usable.
const REQUIRED: [&str; 4] = ["phontab", "phondata", "phonindex", "intonations"];
const DATA_DIR: &str = "espeak-ng-data";

static ESPEAK: OnceLock<Result<PathBuf, String>> = OnceLock::new();

/// Is `dir` an espeak-ng-data folder with the core files?
pub fn is_espeak_data(dir: &Path) -> bool {
    REQUIRED.iter().all(|f| dir.join(f).is_file()) && dir.join("lang").is_dir()
}

/// Windows can hand out `\\?\C:\...` paths. espeak-ng cannot open those, so drop the prefix.
pub fn strip_verbatim(p: PathBuf) -> PathBuf {
    let s = p.to_string_lossy();
    match s.strip_prefix(r"\\?\") {
        Some(rest) if !rest.starts_with("UNC\\") => PathBuf::from(rest),
        _ => p,
    }
}

/// The first usable espeak-ng-data folder among `candidates`.
pub fn first_data_dir(candidates: &[PathBuf]) -> Option<PathBuf> {
    candidates.iter().find(|c| is_espeak_data(c)).cloned()
}

/// Where to look, best first: the installed resource, then next to the executable, then (development only) the
/// folder the build script generated, found from the executable's `target/<profile>` folder.
pub fn data_candidates(resource_dir: Option<&Path>, exe_dir: Option<&Path>, manifest_dir: Option<&Path>) -> Vec<PathBuf> {
    let mut out = Vec::new();
    if let Some(r) = resource_dir {
        out.push(r.join(DATA_DIR));
        out.push(r.join("resources").join(DATA_DIR));
    }
    if let Some(e) = exe_dir {
        out.push(e.join(DATA_DIR));
        out.push(e.join("resources").join(DATA_DIR));
        // target/<profile>/build/espeak-rs-sys-<hash>/out/{share,build}/espeak-ng-data
        if let Ok(rd) = std::fs::read_dir(e.join("build")) {
            let mut sys: Vec<PathBuf> = rd.flatten().map(|d| d.path()).filter(|p| p.file_name().is_some_and(|n| n.to_string_lossy().starts_with("espeak-rs-sys-"))).collect();
            sys.sort();
            for d in sys {
                out.push(d.join("out").join("share").join(DATA_DIR));
                out.push(d.join("out").join("build").join(DATA_DIR));
            }
        }
    }
    if let Some(m) = manifest_dir {
        out.push(m.join("resources").join(DATA_DIR));
    }
    out
}

/// Find the data and point espeak-ng at it. Call once at start-up, before any synthesis and before other threads start work.
/// The result is remembered: `synthesize` turns a failure here into a clear message instead of espeak's own.
pub fn prepare_espeak(resource_dir: Option<PathBuf>) -> Result<PathBuf, String> {
    ESPEAK
        .get_or_init(|| {
            let exe_dir = std::env::current_exe().ok().and_then(|p| p.parent().map(Path::to_path_buf));
            // Only a development build knows where it was compiled; an installed one must not look there.
            let manifest = if cfg!(debug_assertions) { Some(PathBuf::from(env!("CARGO_MANIFEST_DIR"))) } else { None };
            let candidates = data_candidates(resource_dir.as_deref(), exe_dir.as_deref(), manifest.as_deref());
            match first_data_dir(&candidates) {
                Some(dir) => {
                    let dir = strip_verbatim(dir);
                    // espeak-rs wants the folder that CONTAINS espeak-ng-data.
                    let parent = dir.parent().map(Path::to_path_buf).unwrap_or_else(|| dir.clone());
                    std::env::set_var("PIPER_ESPEAKNG_DATA_DIRECTORY", &parent);
                    tracing::info!("espeak-ng data: {}", dir.display());
                    Ok(dir)
                }
                None => Err(format!(
                    "Vellum's speech data (espeak-ng-data) is missing from this installation. Looked in: {}. Reinstall Vellum; if you build it yourself, run `npm run stage:espeak` before `tauri build`.",
                    candidates.iter().map(|c| c.display().to_string()).collect::<Vec<_>>().join("; ")
                )),
            }
        })
        .clone()
}


#[cfg(test)]
mod tests {
    use super::*;

    fn fake_data(dir: &Path) {
        std::fs::create_dir_all(dir.join("lang")).unwrap();
        for f in REQUIRED {
            std::fs::write(dir.join(f), b"x").unwrap();
        }
    }

    #[test]
    fn installed_resource_folder_comes_first_and_must_be_complete() {
        let tmp = tempfile::tempdir().unwrap();
        let res = tmp.path().join("res");
        fake_data(&res.join(DATA_DIR));
        let exe = tmp.path().join("exe");
        fake_data(&exe.join(DATA_DIR));
        let c = data_candidates(Some(&res), Some(&exe), None);
        assert_eq!(first_data_dir(&c), Some(res.join(DATA_DIR)));
        // an empty placeholder folder (nothing staged) is not accepted
        std::fs::remove_file(res.join(DATA_DIR).join("phontab")).unwrap();
        assert_eq!(first_data_dir(&c), Some(exe.join(DATA_DIR)));
        assert_eq!(first_data_dir(&data_candidates(Some(&res), None, None)), None);
    }

    #[test]
    fn development_finds_the_build_script_output() {
        let tmp = tempfile::tempdir().unwrap();
        let profile = tmp.path().join("debug");
        let built = profile.join("build").join("espeak-rs-sys-abc123").join("out").join("share").join(DATA_DIR);
        fake_data(&built);
        assert_eq!(first_data_dir(&data_candidates(None, Some(&profile), None)), Some(built));
    }

    #[test]
    fn verbatim_prefix_is_removed() {
        assert_eq!(strip_verbatim(PathBuf::from(r"\\?\C:\Program Files\Vellum\espeak-ng-data")), PathBuf::from(r"C:\Program Files\Vellum\espeak-ng-data"));
        assert_eq!(strip_verbatim(PathBuf::from("/usr/share/x")), PathBuf::from("/usr/share/x"));
        let unc = PathBuf::from(r"\\?\UNC\server\share");
        assert_eq!(strip_verbatim(unc.clone()), unc);
    }

}
