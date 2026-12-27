//! Files the OS asks the app to open: on the command line of this process, and from
//! later launches that the single-instance plugin forwards here.
//!
//! Opening several PDFs from Explorer starts one process per file, nearly at once.
//! The first becomes the app; the others hand their paths over (WM_COPYDATA on
//! Windows) and exit. That message can arrive at any point where the main thread
//! pumps messages, including inside WebView2's own wait while the first window is
//! still being built (in setup). The handler therefore must not touch windows: it
//! only queues the paths. A task on the async runtime then opens them, and window
//! work from there goes through the event loop, never re-entrantly.

use std::path::PathBuf;
use std::sync::Mutex;
use tauri::{AppHandle, Manager};

#[derive(Default)]
struct State {
    /// Setup has created the first window, so queued paths can be opened.
    started: bool,
    /// An update is being installed: files wait until it is called off (or the app has restarted).
    held: bool,
    paths: Vec<PathBuf>,
}

/// Paths waiting to be opened, in the order they arrived.
#[derive(Default)]
pub struct LaunchQueue {
    state: Mutex<State>,
}

impl LaunchQueue {
    /// Queues `paths`. Returns whether the queue should be flushed now (the app has
    /// started); before that, setup flushes it once the first window exists, and while it
    /// is held, whoever holds it.
    pub fn push(&self, paths: Vec<PathBuf>) -> bool {
        let mut state = self.state.lock().unwrap();
        state.paths.extend(paths);
        state.started && !state.held
    }

    /// Marks the app as started (its first window exists).
    pub fn start(&self) {
        self.state.lock().unwrap().started = true;
    }

    /// Everything queued so far; nothing while held.
    pub fn take(&self) -> Vec<PathBuf> {
        let mut state = self.state.lock().unwrap();
        if state.held { Vec::new() } else { std::mem::take(&mut state.paths) }
    }

    pub fn hold(&self) {
        self.state.lock().unwrap().held = true;
    }

    /// Ends `hold`. Returns whether files arrived meanwhile, so the queue should be flushed.
    pub fn release(&self) -> bool {
        let mut state = self.state.lock().unwrap();
        state.held = false;
        !state.paths.is_empty()
    }

    /// What is queued, which stays queued.
    pub fn waiting(&self) -> Vec<PathBuf> {
        self.state.lock().unwrap().paths.clone()
    }
}

/// The single-instance callback: another launch's files (possibly none, e.g. the app
/// was started again from the Start menu). Safe to call re-entrantly on the main thread.
pub fn forwarded(app: &AppHandle, paths: Vec<PathBuf>) {
    let Some(queue) = app.try_state::<LaunchQueue>() else {
        log::warn!("a second launch's files arrived before the launch queue exists; not opening {paths:?}");
        return;
    };
    if queue.push(paths) {
        tauri::async_runtime::spawn(flush(app.clone()));
    } else {
        crate::updates::file_arrived(app);
    }
}

/// Opens this process's own files, `own` (called from setup, after the first window
/// exists), or what was open before an update restarted the app (see reopen.rs). Launches
/// forwarded while the window was being built come after them.
pub fn start(app: &AppHandle, own: Vec<PathBuf>) {
    app.state::<LaunchQueue>().start();
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let take = || {
            let mut paths = crate::reopen::at_startup(&app, own);
            paths.extend(app.state::<LaunchQueue>().take());
            paths
        };
        crate::windows::open_queued(&app, take).await;
    });
}

/// Files stay in the queue from now on; resolves once those taken before are on their way
/// to their window.
pub async fn hold(app: &AppHandle) {
    app.state::<LaunchQueue>().hold();
    crate::windows::opening_done(app).await;
}

/// Opens what arrived since `hold`.
pub fn release(app: &AppHandle) {
    if app.state::<LaunchQueue>().release() {
        tauri::async_runtime::spawn(flush(app.clone()));
    }
}

/// Brings the target window to the front and opens everything queued in it as tabs.
/// Every flush raises the window, even when another flush already took the paths.
async fn flush(app: AppHandle) {
    crate::windows::open_queued(&app, || app.state::<LaunchQueue>().take()).await;
}

#[cfg(test)]
mod tests {
    use super::*;

    fn p(name: &str) -> PathBuf {
        PathBuf::from(name)
    }

    #[test]
    fn paths_wait_until_the_app_has_started() {
        let queue = LaunchQueue::default();
        assert!(!queue.push(vec![p("own.pdf")]));
        // Forwarded by other launches while the first window is still being built.
        assert!(!queue.push(vec![p("b.pdf")]));
        assert!(!queue.push(vec![p("c.pdf"), p("d.pdf")]));
        queue.start();
        assert_eq!(queue.take(), vec![p("own.pdf"), p("b.pdf"), p("c.pdf"), p("d.pdf")]);
        assert!(queue.take().is_empty());
    }

    #[test]
    fn after_start_each_launch_asks_for_a_flush() {
        let queue = LaunchQueue::default();
        queue.start();
        assert!(queue.push(vec![p("a.pdf")]));
        // A launch without files still flushes, to bring the window to the front.
        assert!(queue.push(Vec::new()));
        assert_eq!(queue.take(), vec![p("a.pdf")]);
    }

    #[test]
    fn files_wait_while_an_update_is_installed() {
        let queue = LaunchQueue::default();
        queue.start();
        queue.hold();
        assert!(!queue.push(vec![p("a.pdf")]));
        assert!(queue.take().is_empty(), "a flush that was under way doesn't take them either");
        assert_eq!(queue.waiting(), vec![p("a.pdf")]);
        // The update was refused.
        assert!(queue.release());
        assert_eq!(queue.take(), vec![p("a.pdf")]);
        queue.hold();
        assert!(!queue.release(), "nothing to open");
        assert!(queue.push(vec![p("b.pdf")]));
    }

    #[test]
    fn simultaneous_launches_lose_no_paths() {
        let queue = std::sync::Arc::new(LaunchQueue::default());
        let threads: Vec<_> = (0..16)
            .map(|i| {
                let queue = queue.clone();
                std::thread::spawn(move || queue.push(vec![p(&format!("{i}.pdf"))]))
            })
            .collect();
        for thread in threads {
            thread.join().unwrap();
        }
        queue.start();
        let mut taken = queue.take();
        taken.sort();
        let mut expected: Vec<_> = (0..16).map(|i| p(&format!("{i}.pdf"))).collect();
        expected.sort();
        assert_eq!(taken, expected);
    }

    /// Setup's start() races launches forwarded from other threads. As in the app, a push
    /// that returns true flushes (takes) afterwards, and start() is followed by a flush.
    /// Every path must be taken by exactly one flush, and none left behind.
    #[test]
    fn start_racing_launches_loses_and_duplicates_nothing() {
        use std::sync::{Arc, Barrier};
        for _ in 0..200 {
            let queue = Arc::new(LaunchQueue::default());
            let barrier = Arc::new(Barrier::new(9));
            let launches: Vec<_> = (0..8)
                .map(|i| {
                    let (queue, barrier) = (queue.clone(), barrier.clone());
                    std::thread::spawn(move || {
                        barrier.wait();
                        let mut flushed = Vec::new();
                        for j in 0..4 {
                            if queue.push(vec![p(&format!("{i}-{j}.pdf"))]) {
                                flushed.extend(queue.take());
                            }
                        }
                        flushed
                    })
                })
                .collect();
            let setup = {
                let (queue, barrier) = (queue.clone(), barrier.clone());
                std::thread::spawn(move || {
                    barrier.wait();
                    queue.start();
                    queue.take()
                })
            };
            let mut taken = setup.join().unwrap();
            for launch in launches {
                taken.extend(launch.join().unwrap());
            }
            assert!(queue.take().is_empty(), "a path was left in the queue");
            let count = taken.len();
            taken.sort();
            taken.dedup();
            assert_eq!(taken.len(), count, "a path was opened twice");
            assert_eq!(count, 32, "a path was lost");
        }
    }
}
