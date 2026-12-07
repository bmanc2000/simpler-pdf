# Working on this repository

## Workflow for new features and bug fixes

Work in "advisor mode": the main session plans and coordinates, and subagents do
the work.

1. **One PR per feature or fix.** If a request covers several features or bugs,
   split them into separate branches and separate draft PRs. Each starts from
   `main`, and they can run in parallel; give each implementer its own git
   worktree so they don't share a working tree.
2. **An implementer subagent per PR.** It finds the cause or the right place in
   the code, makes the change, adds tests, runs the checks below, commits and
   pushes. It does not touch the docs yet.
3. **A separate reviewer subagent per PR.** A fresh subagent, not the
   implementer, reviews the diff and reports findings ranked blocking /
   should-fix / nit, with file:line and a concrete failure scenario. It also lists
   the docs that need to change. It reviews only: no commits, pushes or GitHub
   comments.
4. **Back to the same implementer.** Once the review is done, the subagent that
   wrote the code fixes the findings (or says why it skips one), then updates
   README.md, docs/ and code comments so they match the final behaviour.
5. The main session keeps each PR's description up to date and watches CI.

The draft PR is opened as soon as the implementer pushes, so CI runs while the
review happens. It stays a draft until the review findings and the docs are
done; only then is it marked ready and merged.

Small changes that are not features or fixes (a lockfile bump for a security
advisory, a typo, this file) don't need the full workflow.

## Checks to run before pushing

- `npm test` and `npm run typecheck`
- In `src-tauri/`, when Rust changed: `cargo test --locked`,
  `cargo clippy --all-targets --locked -- -D warnings` and
  `cargo deny --locked check`. Building on Linux needs `libwebkit2gtk-4.1-dev`,
  `libgtk-3-dev` and `libsoup-3.0-dev`.
- `npm audit --audit-level=moderate` (CI's `security` job runs it).
- e2e (`npm run test:e2e`) needs a Tauri debug build and `tauri-driver`; CI runs
  it on Linux and Windows.

## Notes

- When updating `package-lock.json`, make sure your npm didn't strip the `libc`
  fields; keep only the intended version changes.
- `windows`, `webview2-com`, `gtk` and `webkit2gtk` must stay on the versions
  Tauri/wry use (their types are shared), so they move together with a Tauri
  update. Dependabot ignores their minor and major updates.
- The minimum Rust version is 1.94 (tauri-plugin-dialog 2.9, tauri-plugin-fs 2.8).
- The e2e jobs have known flaky failures on `main`: WebDriver session-start
  timeouts on Linux, and new windows that don't render in time in
  `tabs.e2e.mjs` on Windows. Compare with `main` before blaming a PR.
