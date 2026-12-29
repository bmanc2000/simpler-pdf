import { toDisposable, type Disposable } from "./disposable";

export interface Command {
  id: string;
  title: string;
  run(): void | Promise<void>;
  /** Return false to disable the command (e.g. no document open). Defaults to enabled. */
  isEnabled?(): boolean;
  /** Keybindings such as "Mod+O", "F4", "Shift+Mod+G". "Mod" is Cmd on macOS, Ctrl elsewhere. */
  keybindings?: string[];
  /** Allow the keybinding to fire while focus is in a text field. Defaults to true for bindings with a modifier. */
  allowInInput?: boolean;
}

export class CommandRegistry {
  private commands = new Map<string, Command>();
  /** While set, every command counts as disabled (the window is about to close for an update). */
  suspended = false;

  register(command: Command): Disposable {
    if (this.commands.has(command.id)) {
      throw new Error(`Command "${command.id}" is already registered`);
    }
    this.commands.set(command.id, command);
    return toDisposable(() => {
      if (this.commands.get(command.id) === command) this.commands.delete(command.id);
    });
  }

  get(id: string): Command | undefined {
    return this.commands.get(id);
  }

  all(): Command[] {
    return [...this.commands.values()];
  }

  isEnabled(id: string): boolean {
    const command = this.commands.get(id);
    return !this.suspended && !!command && (command.isEnabled?.() ?? true);
  }

  async execute(id: string): Promise<boolean> {
    const command = this.commands.get(id);
    if (!command || !this.isEnabled(id)) return false;
    await command.run();
    return true;
  }
}

export interface ParsedKeybinding {
  key: string;
  mod: boolean;
  shift: boolean;
  alt: boolean;
}

export function parseKeybinding(binding: string): ParsedKeybinding {
  // A trailing "++" means the key itself is "+".
  const parts = binding.endsWith("++") ? [...binding.slice(0, -2).split("+").filter(Boolean), "+"] : binding.split("+");
  const key = parts.pop() ?? "";
  const modifiers = new Set(parts.map((part) => part.toLowerCase()));
  return {
    key: key.length === 1 ? key.toLowerCase() : key,
    mod: modifiers.has("mod") || modifiers.has("ctrl") || modifiers.has("cmd"),
    shift: modifiers.has("shift"),
    alt: modifiers.has("alt"),
  };
}

export function matchesKeybinding(event: KeyboardEvent, binding: ParsedKeybinding, isMac: boolean): boolean {
  const mod = isMac ? event.metaKey : event.ctrlKey;
  const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
  if (key !== binding.key || mod !== binding.mod || event.altKey !== binding.alt) return false;
  // Shift is implied for symbols like "+" on most layouts, so only enforce it for letters and named keys.
  const shiftMatters = /^[a-z0-9]$/.test(binding.key) || binding.key.length > 1;
  return !shiftMatters || event.shiftKey === binding.shift;
}

function isTextInput(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || target.matches("input, textarea, select");
}

/** Dispatches window keydown events to the matching registered command. */
export class KeybindingService implements Disposable {
  private readonly listener = (event: KeyboardEvent) => this.onKeyDown(event);

  constructor(
    private readonly commands: CommandRegistry,
    private readonly isMac: boolean,
    private readonly target: Window = window,
  ) {
    target.addEventListener("keydown", this.listener);
  }

  private onKeyDown(event: KeyboardEvent): void {
    if (event.defaultPrevented || event.isComposing) return;
    for (const command of this.commands.all()) {
      for (const raw of command.keybindings ?? []) {
        const binding = parseKeybinding(raw);
        if (!matchesKeybinding(event, binding, this.isMac)) continue;
        const allowInInput = command.allowInInput ?? (binding.mod || binding.alt);
        if (!allowInInput && isTextInput(event.target)) continue;
        if (!this.commands.isEnabled(command.id)) continue;
        event.preventDefault();
        void this.commands.execute(command.id);
        return;
      }
    }
  }

  dispose(): void {
    this.target.removeEventListener("keydown", this.listener);
  }
}

export function formatKeybinding(binding: string, isMac: boolean): string {
  const { key, mod, shift, alt } = parseKeybinding(binding);
  const parts: string[] = [];
  if (mod) parts.push(isMac ? "⌘" : "Ctrl");
  if (alt) parts.push(isMac ? "⌥" : "Alt");
  if (shift) parts.push(isMac ? "⇧" : "Shift");
  parts.push(key.length === 1 ? key.toUpperCase() : key);
  return parts.join(isMac ? "" : "+");
}
