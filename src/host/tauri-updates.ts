import { invoke } from "@tauri-apps/api/core";
import type { Disposable } from "../core/disposable";
import type { PendingWork } from "../core/pending-work";
import type { UpdateBridge } from "./types";

type Listen = <T>(event: string, handler: (payload: T) => void) => Disposable;

/** In-app updates over Tauri commands (see src-tauri/src/updates.rs). */
export function createTauriUpdateBridge(listen: Listen, arrivals: PendingWork): UpdateBridge {
  return {
    status: () => invoke("update_status"),
    checkAtStartup: () => invoke("update_check", { startup: true }),
    check: () => invoke("update_check", { startup: false }),
    install: (version) => invoke("update_install", { version }),
    cancel: () => void invoke("update_cancel"),
    onFound: (callback) => listen("update-found", callback),
    onProgress: (callback) => listen("update-progress", callback),
    onPrepare: (handler) =>
      listen<number>("update-prepare", async (requestId) => {
        const reply = (reply: object) => invoke("update_prepare_reply", { requestId, reply });
        const answer = await handler((unsaved) => void reply({ type: "started", unsaved }));
        await reply(answer.ready ? { type: "ready" } : { type: "declined", reason: answer.reason });
      }),
    onRelease: (callback) => listen("update-release", callback),
    arrivals: () => arrivals.settled(),
  };
}
