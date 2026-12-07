import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { middleButtonPan, PANNING_CLASS, type PanScroller } from "../../src/plugins/grab-pan";

// Unit tests run without a DOM: a scroll container made of an EventTarget plus the
// few element members panning touches, and pointer events as plain Events.
class FakeScroller extends EventTarget {
  scrollLeft = 100;
  scrollTop = 500;
  readonly classes = new Set<string>();
  readonly classList = { add: (c: string) => this.classes.add(c), remove: (c: string) => this.classes.delete(c) } as unknown as DOMTokenList;
  readonly captured = new Set<number>();
  setPointerCapture(id: number) {
    this.captured.add(id);
  }
  releasePointerCapture(id: number) {
    this.captured.delete(id);
  }
  hasPointerCapture(id: number) {
    return this.captured.has(id);
  }
}

type PointerInit = { button?: number; buttons?: number; x?: number; y?: number; pointerId?: number; target?: unknown };
function pointer(type: string, { button = -1, buttons = 0, x = 0, y = 0, pointerId = 1, target = null }: PointerInit = {}): Event {
  const event = new Event(type, { cancelable: true });
  Object.assign(event, { button, buttons, clientX: x, clientY: y, pointerId });
  if (target) Object.defineProperty(event, "target", { value: target });
  return event;
}

describe("middle-button grab to pan", () => {
  let root: EventTarget;
  let win: EventTarget;
  let scroller: FakeScroller;
  let disposable: { dispose(): void };

  beforeEach(() => {
    vi.useFakeTimers();
    root = new EventTarget();
    win = new EventTarget();
    scroller = new FakeScroller();
    disposable = middleButtonPan(root, win, () => scroller as unknown as PanScroller);
  });
  afterEach(() => {
    disposable.dispose();
    vi.useRealTimers();
  });

  const press = (init: PointerInit = {}) => {
    const down = pointer("pointerdown", { button: 1, buttons: 4, ...init });
    root.dispatchEvent(down);
    return down;
  };
  const move = (x: number, y: number, buttons = 4) => scroller.dispatchEvent(pointer("pointermove", { buttons, x, y }));
  const release = (x: number, y: number) => scroller.dispatchEvent(pointer("pointerup", { button: 1, x, y }));
  const auxclick = () => {
    const click = pointer("auxclick", { button: 1 });
    win.dispatchEvent(click);
    return click;
  };

  it("suppresses autoscroll and moves the page with the pointer", () => {
    const down = press({ x: 50, y: 50 });
    expect(down.defaultPrevented).toBe(true);
    expect(scroller.captured.has(1)).toBe(true);
    expect(scroller.classes.has(PANNING_CLASS)).toBe(true);

    move(70, 20); // pointer right and up: content follows, so we scroll left and down
    expect(scroller.scrollLeft).toBe(80);
    expect(scroller.scrollTop).toBe(530);

    release(70, 20);
    expect(scroller.classes.has(PANNING_CLASS)).toBe(false);
    expect(scroller.captured.size).toBe(0);
    move(0, 0);
    expect(scroller.scrollLeft).toBe(80); // no longer panning
  });

  it("ignores tiny jitter and lets a plain middle click through (e.g. on a link)", () => {
    press({ x: 10, y: 10 });
    move(12, 11);
    expect([scroller.scrollLeft, scroller.scrollTop]).toEqual([100, 500]);
    release(12, 11);
    expect(auxclick().defaultPrevented).toBe(false);
  });

  it("swallows the auxclick that follows a drag, but only that one", () => {
    press();
    move(0, 40);
    release(0, 40);
    expect(auxclick().defaultPrevented).toBe(true);
    vi.runAllTimers();
    expect(auxclick().defaultPrevented).toBe(false);
  });

  it("leaves other buttons, editable targets and areas outside a document alone", () => {
    expect(press({ button: 0, buttons: 1 }).defaultPrevented).toBe(false);
    expect(press({ target: { closest: () => ({}) } }).defaultPrevented).toBe(false);
    expect(scroller.classes.size).toBe(0);

    const noDocument = new EventTarget();
    const pan = middleButtonPan(noDocument, win, () => undefined);
    const down = pointer("pointerdown", { button: 1, buttons: 4 });
    noDocument.dispatchEvent(down);
    expect(down.defaultPrevented).toBe(false);
    pan.dispose();
  });

  it("ends when the middle button is no longer held, on cancel, or on lost capture", () => {
    press();
    move(0, 20, 1); // middle released while the left button is down
    expect(scroller.classes.has(PANNING_CLASS)).toBe(false);
    expect(scroller.scrollTop).toBe(500);

    for (const type of ["pointercancel", "lostpointercapture"]) {
      press();
      scroller.dispatchEvent(pointer(type));
      expect(scroller.classes.has(PANNING_CLASS)).toBe(false);
    }
  });

  it("stops listening once disposed", () => {
    press();
    disposable.dispose();
    expect(scroller.classes.has(PANNING_CLASS)).toBe(false);
    expect(press().defaultPrevented).toBe(false);
  });
});
