import { invoke } from "@tauri-apps/api/core";
import type { Disposable } from "../core/disposable";
import type { PendingWork } from "../core/pending-work";
import type { UpdateBridge } from "./types";

type Listen = <T>(event: string, handler: (payload: T) => void) => Disposable;

/** In-app updates over Tauri commands (see src-tauri/src/updates.rs). */
export function createTauriUpdateBridge(listen: Listen, arrivals: PendingWork): UpdateBridge {
  let released: () => void = () => {};
  /** The request this window prepares for, or is ready for. */
  let current: AbortController | null = null;
  const release = () => {
    current?.abort();
    current = null;
    released();
  };
  // Resolves to whether the backend still waits for this request's answer.
  const answer = (requestId: number, reply: object) => invoke<boolean>("update_prepare_reply", { requestId, reply });

  return {
    status: () => invoke("update_status"),
    checkAtStartup: () => invoke("update_check", { startup: true }),
    check: () => invoke("update_check", { startup: false }),
    install: (version) => invoke("update_install", { version }),
    cancel: () => void invoke("update_cancel"),
    onFound: (callback) => listen("update-found", callback),
    onProgress: (callback) => listen("update-progress", callback),
    onPrepare: (handler) => {
      const prepare = listen<number>("update-prepare", async (requestId) => {
        current?.abort();
        const request = (current = new AbortController());
        // A window that was busy for long gets the request after the backend gave up on it:
        // the answer says so, and nothing else would unfreeze the window then.
        const reply = async (reply: object) => {
          if (request.signal.aborted) return false;
          const waiting = await answer(requestId, reply);
          if (!waiting && current === request) release();
          return waiting && !request.signal.aborted;
        };
        try {
          const result = await handler({ signal: request.signal, started: (unsaved) => reply({ type: "started", unsaved }) });
          if (result) await reply(result.ready ? { type: "ready", paths: result.paths } : { type: "declined", reason: result.reason });
        } catch (error) {
          console.error("Could not answer the update request", error);
          if (current === request) release();
        }
      });
      const ping = listen<number>("update-ping", (requestId) => void answer(requestId, { type: "alive" }));
      return {
        dispose() {
          prepare.dispose();
          ping.dispose();
        },
      };
    },
    onRelease: (callback) => {
      released = callback;
      return listen("update-release", release);
    },
    arrivals: () => arrivals.settled(),
  };
}
