// Hide the console window on Windows release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[cfg(feature = "desktop")]
fn main() {
    vellum_lib::run()
}

#[cfg(not(feature = "desktop"))]
fn main() {
    eprintln!("Vellum was built without the `desktop` feature. Build the app with `npm run tauri:build`.");
}
