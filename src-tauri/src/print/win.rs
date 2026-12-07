//! Windows: WebView2's print API (ICoreWebView2_16) and the spooler's printer list.

use super::{Duplex, PrintJobOptions, PrinterInfo, Reply, run_on_webview};
use tauri::WebviewWindow;
use webview2_com::Microsoft::Web::WebView2::Win32::*;
use webview2_com::{ExecuteScriptCompletedHandler, PrintCompletedHandler};
use windows::Win32::Foundation::E_ABORT;
use windows::Win32::Graphics::Gdi::{DEVMODEW, DM_IN_BUFFER, DM_OUT_BUFFER, DM_PAPERLENGTH, DM_PAPERSIZE, DM_PAPERWIDTH};
use windows::Win32::Graphics::Printing::{
    ClosePrinter, DocumentPropertiesW, EnumPrintersW, GetDefaultPrinterW, GetPrinterW, OpenPrinterW, PRINTER_ENUM_CONNECTIONS,
    PRINTER_ENUM_LOCAL, PRINTER_HANDLE, PRINTER_INFO_4W, PRINTER_INFO_9W, SetPrinterW,
};
use windows::core::{HSTRING, PCWSTR, PWSTR};
// WebView2's COM interfaces come from webview2-com, built on windows-core 0.62, so
// calls into them take and return that version's types (Error, HSTRING, PCWSTR),
// not the `windows` crate's above, which is only used for the spooler API.
use windows_core::Interface;

/// E_ABORT as the HRESULT WebView2's errors carry.
const ABORTED: windows_core::HRESULT = windows_core::HRESULT(E_ABORT.0);

pub async fn get_printers() -> Result<Vec<PrinterInfo>, String> {
    tauri::async_runtime::spawn_blocking(list_printers).await.map_err(|e| e.to_string())?
}

/// Local printers and network connections, like the system print dialog lists.
fn list_printers() -> Result<Vec<PrinterInfo>, String> {
    let default = default_printer();
    let flags = PRINTER_ENUM_LOCAL | PRINTER_ENUM_CONNECTIONS;
    let (mut needed, mut count) = (0u32, 0u32);
    // Sizing call: fails with ERROR_INSUFFICIENT_BUFFER, or succeeds when there are none.
    let _ = unsafe { EnumPrintersW(flags, PCWSTR::null(), 4, None, &mut needed, &mut count) };
    if needed == 0 {
        return Ok(Vec::new());
    }
    // u64s so the PRINTER_INFO_4W records at the start of the buffer are aligned.
    let mut buffer = vec![0u64; (needed as usize).div_ceil(8)];
    let bytes = unsafe { std::slice::from_raw_parts_mut(buffer.as_mut_ptr().cast::<u8>(), needed as usize) };
    unsafe { EnumPrintersW(flags, PCWSTR::null(), 4, Some(bytes), &mut needed, &mut count) }
        .map_err(|e| format!("Couldn't list printers: {}", e.message()))?;
    let infos = unsafe { std::slice::from_raw_parts(buffer.as_ptr().cast::<PRINTER_INFO_4W>(), count as usize) };
    Ok(infos
        .iter()
        .filter_map(|info| unsafe { info.pPrinterName.to_string() }.ok())
        .map(|name| PrinterInfo { is_default: default.as_deref() == Some(name.as_str()), display_name: name.clone(), name })
        .collect())
}

fn default_printer() -> Option<String> {
    let mut len = 0u32;
    let _ = unsafe { GetDefaultPrinterW(None, &mut len) };
    if len == 0 {
        return None;
    }
    let mut name = vec![0u16; len as usize];
    if !unsafe { GetDefaultPrinterW(Some(PWSTR(name.as_mut_ptr())), &mut len) }.as_bool() {
        return None;
    }
    String::from_utf16(&name[..name.iter().position(|&c| c == 0).unwrap_or(name.len())]).ok()
}

pub async fn print(window: WebviewWindow, options: Option<PrintJobOptions>) -> Result<(), String> {
    run_on_webview(&window, move |webview, reply| {
        let com = |e: windows_core::Error| format!("Printing failed: {}", e.message());
        let core = unsafe { webview.controller().CoreWebView2() }.map_err(com)?;
        let core: ICoreWebView2_16 = core.cast().map_err(|_| "Printing needs a newer WebView2 Runtime.".to_string())?;
        match options.filter(|o| !o.show_system_dialog) {
            Some(options) => print_directly(&core, &webview.environment(), &options, reply).map_err(com),
            None => system_dialog(&core, reply).map_err(com),
        }
    })
    .await
}

/// Straight to the printer with the app's settings.
fn print_directly(
    core: &ICoreWebView2_16,
    environment: &ICoreWebView2Environment,
    options: &PrintJobOptions,
    reply: Reply,
) -> windows_core::Result<()> {
    let environment: ICoreWebView2Environment6 = environment.cast()?;
    let settings: ICoreWebView2PrintSettings2 = unsafe { environment.CreatePrintSettings()? }.cast()?;
    let (width, height) = options.paper_inches();
    unsafe {
        if let Some(printer) = options.printer() {
            settings.SetPrinterName(&windows_core::HSTRING::from(printer))?;
        }
        settings.SetCopies(options.copies() as i32)?;
        settings.SetCollation(if options.collate { COREWEBVIEW2_PRINT_COLLATION_COLLATED } else { COREWEBVIEW2_PRINT_COLLATION_UNCOLLATED })?;
        settings.SetColorMode(if options.color { COREWEBVIEW2_PRINT_COLOR_MODE_COLOR } else { COREWEBVIEW2_PRINT_COLOR_MODE_GRAYSCALE })?;
        settings.SetDuplex(duplex(options.duplex()))?;
        settings.SetOrientation(if options.landscape { COREWEBVIEW2_PRINT_ORIENTATION_LANDSCAPE } else { COREWEBVIEW2_PRINT_ORIENTATION_PORTRAIT })?;
        settings.SetMediaSize(COREWEBVIEW2_PRINT_MEDIA_SIZE_CUSTOM)?;
        settings.SetPageWidth(width)?;
        settings.SetPageHeight(height)?;
        // The sheets fill the paper exactly; the renderer leaves margins itself.
        settings.SetMarginTop(0.0)?;
        settings.SetMarginBottom(0.0)?;
        settings.SetMarginLeft(0.0)?;
        settings.SetMarginRight(0.0)?;
        settings.SetScaleFactor(1.0)?;
        settings.SetShouldPrintHeaderAndFooter(false)?;
        settings.SetShouldPrintBackgrounds(true)?;
    }
    let printer = options.printer().map(str::to_owned);
    let paper = paper_id(&options.paper)
        .and_then(|id| PaperDefault::select(printer.clone().or_else(default_printer)?.as_str(), id));
    let handler = PrintCompletedHandler::create(Box::new(move |result, status| {
        drop(paper);
        reply.send(outcome(result, status, printer.as_deref()));
        Ok(())
    }));
    unsafe { core.Print(&settings, &handler) }
}

/// The system print dialog. ShowPrintUI returns as soon as the dialog is
/// requested; the page then stays blocked in Chromium's print code until the
/// dialog closes and the pages are rendered. A script run after it completes
/// only once the page is free again, so its completion tells when the renderer
/// may clear the print layout.
fn system_dialog(core: &ICoreWebView2_16, reply: Reply) -> windows_core::Result<()> {
    unsafe { core.ShowPrintUI(COREWEBVIEW2_PRINT_DIALOG_KIND_SYSTEM)? };
    let handler = ExecuteScriptCompletedHandler::create(Box::new(move |_, _| {
        reply.send(Ok(()));
        Ok(())
    }));
    unsafe { core.ExecuteScript(windows_core::w!("0"), &handler) }
}

/// Windows DEVMODE paper IDs (DMPAPER_*) for the app's paper sizes.
fn paper_id(paper: &str) -> Option<i16> {
    Some(match paper {
        "letter" => 1,  // DMPAPER_LETTER
        "tabloid" => 3, // DMPAPER_TABLOID
        "legal" => 5,   // DMPAPER_LEGAL
        "a3" => 8,      // DMPAPER_A3
        "a4" => 9,      // DMPAPER_A4
        "a5" => 11,     // DMPAPER_A5
        _ => return None,
    })
}

/// WebView2 can only ask for a custom paper size (width and height). Many
/// drivers (e.g. Brother's) ignore that and use the printer's default paper,
/// and some drop two-sided printing for custom sizes. They need the standard
/// paper selected by its DEVMODE id, which WebView2 can't pass, but it starts
/// each job from the user's default settings for the printer. So while the job
/// is prepared, the chosen paper is made the user's default for that printer
/// (per-user, PRINTER_INFO_9, no admin rights needed); dropping this restores
/// the previous default.
struct PaperDefault {
    printer: PRINTER_HANDLE,
    /// The user's own default before, if they had one.
    previous: Option<Vec<u64>>,
}

impl PaperDefault {
    /// None when nothing needs to change, or the printer can't do this paper.
    fn select(printer_name: &str, paper: i16) -> Option<Self> {
        let name = HSTRING::from(printer_name);
        let mut printer = PRINTER_HANDLE::default();
        unsafe { OpenPrinterW(&name, &mut printer, None) }.ok()?;
        let guard = Self { printer, previous: user_default(printer) };
        let mut devmode = document_properties(printer, &name, None)?;
        let fields = unsafe { &mut (*devmode_ptr(&mut devmode)).dmFields };
        let size = unsafe { &mut (*devmode_ptr(&mut devmode)).Anonymous1.Anonymous1.dmPaperSize };
        if *size == paper && (fields.0 & (DM_PAPERLENGTH.0 | DM_PAPERWIDTH.0)) == 0 {
            return guard.unchanged();
        }
        *size = paper;
        *fields = (*fields | DM_PAPERSIZE) & !(DM_PAPERLENGTH | DM_PAPERWIDTH);
        let mut merged = document_properties(printer, &name, Some(&devmode))?;
        if unsafe { (*devmode_ptr(&mut merged)).Anonymous1.Anonymous1.dmPaperSize } != paper {
            return guard.unchanged(); // the driver doesn't offer this paper
        }
        let info = PRINTER_INFO_9W { pDevMode: devmode_ptr(&mut merged) };
        unsafe { SetPrinterW(printer, 9, Some(std::ptr::from_ref(&info).cast()), 0) }.ok()?;
        Some(guard)
    }

    fn unchanged(self) -> Option<Self> {
        unsafe {
            let _ = ClosePrinter(self.printer);
        }
        std::mem::forget(self);
        None
    }
}

impl Drop for PaperDefault {
    fn drop(&mut self) {
        // A null DEVMODE removes the per-user default, back to the printer's own.
        let pdevmode = self.previous.as_mut().map_or(std::ptr::null_mut(), devmode_ptr);
        let info = PRINTER_INFO_9W { pDevMode: pdevmode };
        unsafe {
            if let Err(e) = SetPrinterW(self.printer, 9, Some(std::ptr::from_ref(&info).cast()), 0) {
                log::warn!("Couldn't restore the printer's default paper: {e}");
            }
            let _ = ClosePrinter(self.printer);
        }
    }
}

/// DEVMODEs live in u64 buffers, for alignment.
fn devmode_ptr(buffer: &mut Vec<u64>) -> *mut DEVMODEW {
    buffer.as_mut_ptr().cast()
}

/// A copy of the user's own default DEVMODE for the printer, if they have one.
fn user_default(printer: PRINTER_HANDLE) -> Option<Vec<u64>> {
    let mut needed = 0u32;
    let _ = unsafe { GetPrinterW(printer, 9, None, &mut needed) };
    let mut buffer = vec![0u64; (needed as usize).div_ceil(8).max(1)];
    let bytes = unsafe { std::slice::from_raw_parts_mut(buffer.as_mut_ptr().cast::<u8>(), needed as usize) };
    unsafe { GetPrinterW(printer, 9, Some(bytes), &mut needed) }.ok()?;
    let devmode = unsafe { (*buffer.as_ptr().cast::<PRINTER_INFO_9W>()).pDevMode };
    if devmode.is_null() {
        return None;
    }
    let len = unsafe { usize::from((*devmode).dmSize) + usize::from((*devmode).dmDriverExtra) };
    let mut copy = vec![0u64; len.div_ceil(8)];
    unsafe { std::ptr::copy_nonoverlapping(devmode.cast::<u8>(), copy.as_mut_ptr().cast::<u8>(), len) };
    Some(copy)
}

/// The printer's settings for this user, merged with `input` when given.
fn document_properties(printer: PRINTER_HANDLE, name: &HSTRING, input: Option<&Vec<u64>>) -> Option<Vec<u64>> {
    let len = unsafe { DocumentPropertiesW(None, printer, name, None, None, 0) };
    if len <= 0 {
        return None;
    }
    let mut output = vec![0u64; (len as usize).div_ceil(8)];
    let mode = DM_OUT_BUFFER.0 | if input.is_some() { DM_IN_BUFFER.0 } else { 0 };
    let input = input.map(|buffer| buffer.as_ptr().cast::<DEVMODEW>());
    let result = unsafe { DocumentPropertiesW(None, printer, name, Some(devmode_ptr(&mut output)), input, mode) };
    (result >= 0).then_some(output)
}

fn duplex(duplex: Duplex) -> COREWEBVIEW2_PRINT_DUPLEX {
    match duplex {
        Duplex::Simplex => COREWEBVIEW2_PRINT_DUPLEX_ONE_SIDED,
        Duplex::LongEdge => COREWEBVIEW2_PRINT_DUPLEX_TWO_SIDED_LONG_EDGE,
        Duplex::ShortEdge => COREWEBVIEW2_PRINT_DUPLEX_TWO_SIDED_SHORT_EDGE,
    }
}

fn outcome(result: windows_core::Result<()>, status: COREWEBVIEW2_PRINT_STATUS, printer: Option<&str>) -> Result<(), String> {
    let printer = printer.map_or_else(|| "The default printer".to_string(), |name| format!("The printer \u{201c}{name}\u{201d}"));
    match result {
        Err(e) if e.code() == ABORTED => Err("Another print job is still being prepared. Try again in a moment.".into()),
        Err(e) => Err(format!("Printing failed: {}", e.message())),
        Ok(()) if status == COREWEBVIEW2_PRINT_STATUS_SUCCEEDED => Ok(()),
        Ok(()) if status == COREWEBVIEW2_PRINT_STATUS_PRINTER_UNAVAILABLE => {
            Err(format!("{printer} isn't available. Check that it's installed, turned on and connected."))
        }
        Ok(()) => Err(format!("{printer} couldn't print the document.")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maps_duplex_to_webview2() {
        assert_eq!(duplex(Duplex::Simplex), COREWEBVIEW2_PRINT_DUPLEX_ONE_SIDED);
        assert_eq!(duplex(Duplex::LongEdge), COREWEBVIEW2_PRINT_DUPLEX_TWO_SIDED_LONG_EDGE);
        assert_eq!(duplex(Duplex::ShortEdge), COREWEBVIEW2_PRINT_DUPLEX_TWO_SIDED_SHORT_EDGE);
    }

    #[test]
    fn selects_standard_paper_by_devmode_id() {
        assert_eq!(paper_id("a4"), Some(9));
        assert_eq!(paper_id("letter"), Some(1));
        assert_eq!(paper_id("tabloid"), Some(3));
        assert_eq!(paper_id("legal"), Some(5));
        assert_eq!(paper_id("a3"), Some(8));
        assert_eq!(paper_id("a5"), Some(11));
        assert_eq!(paper_id("b5"), None);
    }

    #[test]
    fn explains_failures() {
        assert_eq!(outcome(Ok(()), COREWEBVIEW2_PRINT_STATUS_SUCCEEDED, None), Ok(()));
        let unavailable = outcome(Ok(()), COREWEBVIEW2_PRINT_STATUS_PRINTER_UNAVAILABLE, Some("Office")).unwrap_err();
        assert!(unavailable.contains("\u{201c}Office\u{201d} isn't available"), "{unavailable}");
        assert!(outcome(Ok(()), COREWEBVIEW2_PRINT_STATUS_OTHER_ERROR, None).unwrap_err().starts_with("The default printer"));
        assert!(outcome(Err(ABORTED.into()), COREWEBVIEW2_PRINT_STATUS_OTHER_ERROR, None).unwrap_err().contains("Another print job"));
    }

    #[test]
    fn lists_printers() {
        // Every machine has some (e.g. Microsoft Print to PDF); just check the call works.
        let printers = list_printers().unwrap();
        assert!(printers.iter().filter(|p| p.is_default).count() <= 1);
    }
}
