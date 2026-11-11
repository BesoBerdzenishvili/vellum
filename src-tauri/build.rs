fn main() {
    // Only run the Tauri build step for the desktop app (needs icons, config, platform libs).
    if std::env::var("CARGO_FEATURE_DESKTOP").is_ok() {
        tauri_build::build()
    }
}
