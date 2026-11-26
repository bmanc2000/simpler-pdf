import { invoke } from "@tauri-apps/api/core";

/** Invokes a command with raw bytes as the body and JSON metadata in the `x-meta` header. */
export function invokeRaw<T>(command: string, meta: unknown, bytes?: Uint8Array): Promise<T> {
  return invoke<T>(command, bytes ?? new Uint8Array(), { headers: { "x-meta": encodeURIComponent(JSON.stringify(meta)) } });
}
