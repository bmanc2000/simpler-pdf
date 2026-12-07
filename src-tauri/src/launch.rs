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
    paths: Vec<PathBuf>,
}

/// Paths waiting to be opened, in the order they arrived.
#[derive(Default)]
pub struct LaunchQueue {
    state: Mutex<State>,
}

impl LaunchQueue {
    /// Queues `paths`. Returns whether the queue should be flushed now (the app has
    /// started); before that, setup flushes it once the first window exists.
    pub fn push(&self, paths: Vec<PathBuf>) -> bool {
        let mut state = self.state.lock().unwrap();
        state.paths.extend(paths);
        state.started
    }

    /// Marks the app as started (its first window exists).
    pub fn start(&self) {
        self.state.lock().unwrap().started = true;
    }

    /// Everything queued so far.
    pub fn take(&self) -> Vec<PathBuf> {
        std::mem::take(&mut self.state.lock().unwrap().paths)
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
    }
}

/// Opens this process's own files (called from setup, after the first window exists).
pub fn start(app: &AppHandle) {
    app.state::<LaunchQueue>().start();
    tauri::async_runtime::spawn(flush(app.clone()));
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
