mod ai;
mod annotate;
mod default_app;
mod files;
mod launch;
mod menu;
mod print;
mod reopen;
mod saving;
mod tls;
mod updates;
mod windows;

use files::{Staging, pdf_paths_from_args};
use launch::LaunchQueue;
use std::path::PathBuf;
use windows::Windows;

pub fn run() {
    tauri::Builder::default()
        // First: a second launch (e.g. "Open" on several files in Explorer, which starts one
        // process per file) hands its files to this instance. This can run on the main thread
        // in the middle of building a window, so it only queues them (see launch.rs).
        .plugin(tauri_plugin_single_instance::init(|app, argv, cwd| {
            // The restart after an update found the app running already: those files are old.
            if argv.iter().any(|arg| arg == reopen::AFTER_UPDATE_ARG) {
                return launch::forwarded(app, Vec::new());
            }
            let paths = pdf_paths_from_args(argv.into_iter().skip(1), &PathBuf::from(cwd));
            launch::forwarded(app, paths);
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        // Used from updates.rs only: no window is granted the plugin's own commands.
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(Staging::default())
        .manage(Windows::default())
        .manage(LaunchQueue::default())
        .manage(updates::Updates::default())
        .manage(reopen::Reopen::default())
        .menu(menu::build)
        .on_menu_event(|app, event| menu::on_event(app, event.id().as_ref()))
        .setup(|app| {
            ai::setup(app.handle())?;
            let handle = app.handle().clone();
            let cwd = std::env::current_dir().unwrap_or_default();
            let own = pdf_paths_from_args(std::env::args().skip(1), &cwd);
            windows::create_window(&handle, None, None)?;
            launch::start(&handle, own);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            windows::renderer_ready,
            windows::take_staged,
            windows::open_file_dialog,
            windows::window_id,
            windows::close_window,
            windows::set_title,
            windows::detach_tab,
            windows::request_tab,
            windows::tab_handed_over,
            windows::open_external_url,
            saving::annotate_pdf,
            saving::save_pdf,
            saving::save_pdf_as,
            print::get_printers,
            print::print,
            default_app::default_viewer_status,
            default_app::make_default_viewer,
            updates::update_status,
            updates::update_check,
            updates::update_install,
            updates::update_cancel,
            updates::update_prepare_reply,
            ai::ai_get_settings,
            ai::ai_save_settings,
            ai::ai_set_key,
            ai::ai_detect_claude_code,
            ai::ai_list_models,
            ai::ai_chat,
            ai::ai_cancel,
            ai::ai_reset,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Simpler PDF");
}
