//! Linux: WebKitGTK's print operation, and the printer list from CUPS.

use super::{Duplex, PrintJobOptions, PrinterInfo, run_on_webview};
use gtk::prelude::*;
use gtk::{PageOrientation, PageSetup, PaperSize, PrintDuplex, PrintSettings, Unit};
use std::time::Duration;
use tauri::WebviewWindow;
use webkit2gtk::{PrintError, PrintOperation, PrintOperationExt, PrintOperationResponse};

pub async fn get_printers() -> Result<Vec<PrinterInfo>, String> {
    let (names, default) = tokio::join!(lpstat("-e"), lpstat("-d"));
    Ok(parse_printers(&names.unwrap_or_default(), default.as_deref().and_then(parse_default)))
}

/// lpstat's output, or None without CUPS (then the renderer offers just "default").
async fn lpstat(arg: &str) -> Option<String> {
    let mut command = tokio::process::Command::new("lpstat");
    command.arg(arg).env("LC_ALL", "C").kill_on_drop(true);
    let output = tokio::time::timeout(Duration::from_secs(5), command.output()).await.ok()?.ok()?;
    Some(String::from_utf8_lossy(&output.stdout).into_owned())
}

/// `lpstat -e`: one destination per line. Instances ("queue/instance") are left
/// out, as GTK lists only queues.
fn parse_printers(lpstat_e: &str, default: Option<&str>) -> Vec<PrinterInfo> {
    lpstat_e
        .lines()
        .map(str::trim)
        .filter(|name| !name.is_empty() && !name.contains('/'))
        .map(|name| PrinterInfo { name: name.into(), display_name: name.into(), is_default: Some(name) == default })
        .collect()
}

/// `lpstat -d`: "system default destination: NAME" or "no system default destination".
fn parse_default(lpstat_d: &str) -> Option<&str> {
    lpstat_d.lines().find_map(|line| line.strip_prefix("system default destination:")).map(str::trim).filter(|name| !name.is_empty())
}

pub async fn print(window: WebviewWindow, options: Option<PrintJobOptions>) -> Result<(), String> {
    run_on_webview(&window, move |webview, reply| {
        let webview = webview.inner();
        let operation = PrintOperation::new(&webview);
        let (settings, setup) = options.as_ref().map(gtk_settings).unwrap_or_else(|| (PrintSettings::new(), PageSetup::new()));
        no_margins(&setup);
        operation.set_print_settings(&settings);
        operation.set_page_setup(&setup);

        let printer = options.as_ref().and_then(|o| o.printer().map(str::to_owned));
        let failed = reply.clone();
        operation.connect_failed(move |_, error| failed.send(Err(failure(error, printer.as_deref()))));
        let finished = reply.clone();
        operation.connect_finished(move |_| finished.send(Ok(())));

        if options.as_ref().is_some_and(|o| !o.show_system_dialog) {
            operation.print();
        } else {
            // Modal; on Print, "finished" (or "failed") follows once the job is sent.
            let parent = webview.toplevel().and_then(|w| w.downcast::<gtk::Window>().ok());
            if operation.run_dialog(parent.as_ref()) == PrintOperationResponse::Cancel {
                reply.send(Ok(()));
            }
        }
        Ok(())
    })
    .await
}

/// GTK print settings and page setup for the app's options. Printing without
/// the dialog, GTK's CUPS backend sends only the "cups-" settings as job
/// options, so duplex and grayscale are given that way too (as Chromium does).
fn gtk_settings(options: &PrintJobOptions) -> (PrintSettings, PageSetup) {
    let settings = PrintSettings::new();
    if let Some(printer) = options.printer() {
        settings.set_printer(printer);
    }
    settings.set_n_copies(options.copies() as i32);
    settings.set_collate(options.collate);
    let (duplex, ppd_duplex, sides) = gtk_duplex(options.duplex());
    settings.set_duplex(duplex);
    settings.set("cups-Duplex", Some(ppd_duplex));
    settings.set("cups-sides", Some(sides));
    settings.set_use_color(options.color);
    settings.set("cups-print-color-mode", Some(if options.color { "color" } else { "monochrome" }));
    if !options.color {
        settings.set("cups-ColorModel", Some("Gray"));
    }
    // Always portrait: see paper_size.
    settings.set_orientation(PageOrientation::Portrait);
    let paper = paper_size(options);
    settings.set_paper_size(&paper);
    if let Some((_, ppd)) = paper_names(&options.paper) {
        // GTK passes the sideways paper as media=iso_a4; PPD drivers want PageSize.
        settings.set("cups-PageSize", Some(ppd));
    }

    let setup = PageSetup::new();
    setup.set_paper_size(&paper);
    setup.set_orientation(PageOrientation::Portrait);
    (settings, setup)
}

/// The sheets fill the paper exactly; the renderer leaves margins itself.
fn no_margins(setup: &PageSetup) {
    setup.set_top_margin(0.0, Unit::Points);
    setup.set_bottom_margin(0.0, Unit::Points);
    setup.set_left_margin(0.0, Unit::Points);
    setup.set_right_margin(0.0, Unit::Points);
}

/// GTK's duplex, the PPD Duplex choice and the IPP "sides" value. GTK's
/// "horizontal" is long-edge binding for portrait pages (DuplexNoTumble).
fn gtk_duplex(duplex: Duplex) -> (PrintDuplex, &'static str, &'static str) {
    match duplex {
        Duplex::Simplex => (PrintDuplex::Simplex, "None", "one-sided"),
        Duplex::LongEdge => (PrintDuplex::Horizontal, "DuplexNoTumble", "two-sided-long-edge"),
        Duplex::ShortEdge => (PrintDuplex::Vertical, "DuplexTumble", "two-sided-short-edge"),
    }
}

/// GTK (PWG) and PPD names of the app's papers, so CUPS gets the standard
/// paper (PageSize=A4, not a custom size, which some drivers print one-sided).
/// GTK alone would call 11 × 17 in "Ledger", which PPDs define as landscape.
fn paper_names(paper: &str) -> Option<(&'static str, &'static str)> {
    Some(match paper {
        "letter" => ("na_letter", "Letter"),
        "legal" => ("na_legal", "Legal"),
        "tabloid" => ("na_ledger", "Tabloid"),
        "a3" => ("iso_a3", "A3"),
        "a4" => ("iso_a4", "A4"),
        "a5" => ("iso_a5", "A5"),
        _ => return None,
    })
}

/// The paper, as laid out. Landscape is given as the paper turned sideways,
/// not as a landscape orientation, with which WebKitGTK prints blank pages
/// (it turns the page and also rotates the contents off it). The sideways
/// paper keeps its standard IPP name, so CUPS still selects the standard paper
/// (and turns the pages to fit it).
fn paper_size(options: &PrintJobOptions) -> PaperSize {
    let (width, height) = options.paper_inches();
    let (width, height) = if options.landscape { (height * 72.0, width * 72.0) } else { (width * 72.0, height * 72.0) };
    match paper_names(&options.paper) {
        Some((name, _)) if options.landscape => PaperSize::from_ipp(name, width, height),
        Some((_, ppd)) => PaperSize::from_ppd(ppd, ppd, width, height),
        None => PaperSize::new_custom(&options.paper, &options.paper, width, height, Unit::Points),
    }
}

fn failure(error: &gtk::glib::Error, printer: Option<&str>) -> String {
    if error.matches(PrintError::PrinterNotFound) {
        let printer = printer.map_or_else(|| "The default printer".to_string(), |name| format!("The printer \u{201c}{name}\u{201d}"));
        return format!("{printer} isn't available. Check that it's installed, turned on and connected.");
    }
    format!("Printing failed: {}", error.message())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lists_cups_queues_and_the_default() {
        let printers = parse_printers("Office\nVirtualDuplex\nVirtualDuplex/draft\n\n", parse_default("system default destination: VirtualDuplex\n"));
        let names: Vec<_> = printers.iter().map(|p| (p.name.as_str(), p.is_default)).collect();
        assert_eq!(names, [("Office", false), ("VirtualDuplex", true)]);
        assert_eq!(parse_default("no system default destination\n"), None);
    }

    #[test]
    fn maps_duplex_for_gtk_and_cups() {
        assert_eq!(gtk_duplex(Duplex::Simplex), (PrintDuplex::Simplex, "None", "one-sided"));
        assert_eq!(gtk_duplex(Duplex::LongEdge), (PrintDuplex::Horizontal, "DuplexNoTumble", "two-sided-long-edge"));
        assert_eq!(gtk_duplex(Duplex::ShortEdge), (PrintDuplex::Vertical, "DuplexTumble", "two-sided-short-edge"));
    }

    #[test]
    fn selects_standard_paper_by_name() {
        assert_eq!(paper_names("a4"), Some(("iso_a4", "A4")));
        assert_eq!(paper_names("letter"), Some(("na_letter", "Letter")));
        assert_eq!(paper_names("tabloid"), Some(("na_ledger", "Tabloid")));
        assert_eq!(paper_names("b5"), None);
    }

    /// One test for everything GTK: gtk-rs only allows GTK on the thread that initialized it.
    #[test]
    fn builds_gtk_settings() {
        if gtk::init().is_err() {
            eprintln!("skipped: GTK needs a display");
            return;
        }
        let job = crate::print::tests::job();
        let (settings, setup) = gtk_settings(&job);
        assert_eq!(settings.printer().as_deref(), Some("Brother MFC-L3770CDW series Printer"));
        assert_eq!(settings.n_copies(), 2);
        assert!(settings.is_collate());
        assert_eq!(settings.duplex(), PrintDuplex::Horizontal);
        assert_eq!(settings.get("cups-Duplex").as_deref(), Some("DuplexNoTumble"));
        assert_eq!(settings.get("cups-sides").as_deref(), Some("two-sided-long-edge"));
        assert!(!settings.uses_color());
        assert_eq!(settings.get("cups-ColorModel").as_deref(), Some("Gray"));
        assert_eq!(settings.get("cups-PageSize").as_deref(), Some("A4"));
        let paper = setup.paper_size();
        assert_eq!(paper.ppd_name().as_deref(), Some("A4"));
        assert!((paper.width(Unit::Mm) - 210.0).abs() < 0.5 && (paper.height(Unit::Mm) - 297.0).abs() < 0.5);

        // Landscape is the paper turned sideways.
        let job = PrintJobOptions { landscape: true, ..job };
        let (settings, setup) = gtk_settings(&job);
        assert_eq!(setup.orientation(), PageOrientation::Portrait);
        let paper = setup.paper_size();
        assert!(paper.is_ipp() && paper.name().as_deref() == Some("iso_a4"));
        assert!((paper.width(Unit::Mm) - 297.0).abs() < 0.5 && (paper.height(Unit::Mm) - 210.0).abs() < 0.5);
        assert_eq!(settings.get("cups-PageSize").as_deref(), Some("A4"));

        // Tabloid is the portrait PPD paper (GTK would say Ledger).
        let job = PrintJobOptions { paper: "tabloid".into(), landscape: false, page_size: crate::print::PageSize { width: 279400, height: 431800 }, ..job };
        let paper = paper_size(&job);
        assert_eq!(paper.ppd_name().as_deref(), Some("Tabloid"));
        assert!((paper.width(Unit::Inch) - 11.0).abs() < 0.01 && (paper.height(Unit::Inch) - 17.0).abs() < 0.01);
    }
}
