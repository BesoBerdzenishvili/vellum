//! Vellum: a local-first PDF workbench with on-device AI.
//! Architecture overview: docs/ARCHITECTURE.md
pub mod ai;
pub mod chats;
pub mod context;
pub mod error;
pub mod events;
pub mod launch;
pub mod pdf;
pub mod rag;
pub mod settings;
pub mod state;
pub mod tools;
pub mod tts;

#[cfg(any(feature = "desktop", feature = "check-commands"))]
pub mod commands;

#[cfg(feature = "desktop")]
pub fn run() {
    use commands::{ai as c_ai, chats as c_chats, context as c_ctx, models, pdf as c_pdf, tts as c_tts};
    use tauri::{Emitter, Manager};

    tauri::Builder::default()
        // Must be the first plugin. Opening a PDF from Explorer while Vellum is running lands here (in the
        // running copy) instead of starting a second app; the file goes to the window as an event.
        .plugin(tauri_plugin_single_instance::init(|app, args, cwd| {
            let files = launch::pdf_paths_from_args(&args, Some(std::path::Path::new(&cwd)));
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.show();
                let _ = w.set_focus();
            }
            if !files.is_empty() {
                let _ = app.emit(events::names::OPEN_FILES, files);
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let config_dir = app.path().app_config_dir()?;
            let data_dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&config_dir)?;
            std::fs::create_dir_all(&data_dir)?;
            let cache_dir = app.path().app_cache_dir()?;
            std::fs::create_dir_all(&cache_dir)?;
            // Point the built-in voice engine at the speech data shipped with the app, before anything can synthesize.
            // A missing folder is reported when speech is first used, with the places that were searched.
            let _ = tts::espeak_data::prepare_espeak(app.path().resource_dir().ok());
            let app_state = state::AppState::new(config_dir, data_dir.clone(), cache_dir);
            // Saved search indexes: drop the ones unused for 30 days, then the least used if over 1.5 GB.
            let _ = rag::store::prune_default(&app_state.index_cache_dir());
            // Auto-delete: old unpinned chats go at start-up (0 days means keep forever).
            let _ = chats::prune(&chats::dir(&data_dir), app_state.settings().chat_retention_days, chats::now_ms());
            // A PDF opened with Vellum (double-click, "Open with", or the default-app setting) arrives as a
            // command-line argument. The window may not be listening yet, so keep it until the UI asks.
            let cwd = std::env::current_dir().ok();
            let args: Vec<String> = std::env::args().collect();
            *app_state.launch_files.lock().expect("launch files lock") = launch::pdf_paths_from_args(&args, cwd.as_deref());
            app.manage(app_state);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            app_version,
            take_launch_files,
            // models
            models::get_settings,
            models::list_models,
            models::add_server,
            models::link_folder,
            models::update_server,
            models::remove_source,
            models::import_model,
            models::set_active_models,
            models::set_runtime_paths,
            models::runtime_status,
            // chat + retrieval
            c_ai::chat_send,
            c_ai::ai_complete,
            c_ai::chat_cancel,
            c_ai::ui_tool_result,
            c_ai::rag_index,
            c_ai::rag_drop,
            c_ai::rag_search,
            c_ai::rag_status,
            c_ai::index_cache_stats,
            c_ai::index_cache_clear,
            // saved chats + files in a chat
            c_chats::chat_list,
            c_chats::chat_load,
            c_chats::chat_save,
            c_chats::chat_delete,
            c_chats::chat_delete_all,
            c_chats::chat_count_older,
            c_chats::set_chat_retention,
            c_ctx::path_info,
            c_ctx::folder_scan,
            c_ctx::rag_index_file,
            // speech
            c_tts::tts_voices,
            c_tts::tts_split,
            c_tts::tts_chunk,
            c_tts::tts_coverage,
            c_tts::tts_prerender,
            c_tts::tts_cancel,
            c_tts::tts_cache_stats,
            c_tts::tts_cache_clear,
            // documents
            c_pdf::pdf_stat,
            c_pdf::pdf_read_range,
            c_pdf::pdf_fingerprint,
            c_pdf::pdf_session_base,
            c_pdf::pdf_session_drop,
            c_pdf::sibling_path,
            c_pdf::pdf_save_annotations,
            c_pdf::pdf_organize,
            c_pdf::pdf_flatten_pages,
            c_pdf::compare_texts,
            c_pdf::run_tool,
            c_pdf::write_text_file,
            c_pdf::open_url,
            c_pdf::ocr_start,
            c_pdf::ocr_page,
            c_pdf::ocr_finish,
            c_pdf::ocr_cancel,
            c_pdf::ocr_available,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Vellum");
}

/// Shown in About and the footer. Comes from `version` in src-tauri/tauri.conf.json, the single source of
/// truth (see docs/VERSIONING.md); package.json and Cargo.toml are synced copies.
#[cfg(feature = "desktop")]
#[tauri::command]
fn app_version(app: tauri::AppHandle) -> String {
    app.package_info().version.to_string()
}

/// PDFs the app was started with. Handing them over empties the list, so each file opens once.
#[cfg(feature = "desktop")]
#[tauri::command]
fn take_launch_files(state: tauri::State<'_, state::AppState>) -> Vec<String> {
    std::mem::take(&mut *state.launch_files.lock().expect("launch files lock"))
}
