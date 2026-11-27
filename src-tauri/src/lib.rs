mod ai;
mod annotate;
mod default_app;
mod files;
mod menu;
mod print;
mod saving;
mod windows;

use files::{Staging, pdf_paths_from_args};
use std::path::PathBuf;
use windows::Windows;

pub fn run() {
    tauri::Builder::default()
        // First: a second launch (e.g. "Open with") hands its files to this instance.
        .plugin(tauri_plugin_single_instance::init(|app, argv, cwd| {
            let paths = pdf_paths_from_args(argv.into_iter().skip(1), &PathBuf::from(cwd));
            let handle = app.clone();
            tauri::async_runtime::spawn(windows::open_paths(handle, paths));
            windows::focus(app);
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(Staging::default())
        .manage(Windows::default())
        .menu(menu::build)
        .on_menu_event(|app, event| menu::on_event(app, event.id().as_ref()))
        .setup(|app| {
            ai::setup(app.handle())?;
            let handle = app.handle().clone();
            windows::create_window(&handle, None, None)?;
            let cwd = std::env::current_dir().unwrap_or_default();
            let paths = pdf_paths_from_args(std::env::args().skip(1), &cwd);
            tauri::async_runtime::spawn(windows::open_paths(handle, paths));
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
