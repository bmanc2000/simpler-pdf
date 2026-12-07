import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { middleButtonPan, PANNING_CLASS, type PanScroller } from "../../src/plugins/grab-pan";

// Unit tests run without a DOM: a scroll container with the few element members
// panning touches, and pointer events as plain Events.
class FakeScroller {
  scrollLeft = 100;
  scrollTop = 500;
  isConnected = true;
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

  const send = (type: string, init: PointerInit) => {
    const event = pointer(type, init);
    win.dispatchEvent(event);
    return event;
  };
  const press = (init: PointerInit = {}) => {
    const down = pointer("pointerdown", { button: 1, buttons: 4, ...init });
    root.dispatchEvent(down);
    return down;
  };
  const move = (x: number, y: number, buttons = 4, pointerId = 1) => send("pointermove", { buttons, x, y, pointerId });
  const release = (x: number, y: number, button = 1) => send("pointerup", { button, x, y });
  const auxclick = () => send("auxclick", { button: 1 });
  const panning = () => scroller.classes.has(PANNING_CLASS);

  it("suppresses autoscroll and moves the page with the pointer", () => {
    const down = press({ x: 50, y: 50 });
    expect(down.defaultPrevented).toBe(true);

    move(70, 20); // pointer right and up: content follows, so we scroll left and down
    expect([scroller.scrollLeft, scroller.scrollTop]).toEqual([80, 530]);
    expect(scroller.captured.has(1)).toBe(true);
    expect(panning()).toBe(true);

    release(70, 20);
    expect(panning()).toBe(false);
    expect(scroller.captured.size).toBe(0);
    move(0, 0);
    expect(scroller.scrollLeft).toBe(80); // no longer panning
  });

  it("pans sideways only when the pointer moves sideways", () => {
    press({ x: 50, y: 50 });
    move(20, 50);
    expect([scroller.scrollLeft, scroller.scrollTop]).toEqual([130, 500]);
  });

  it("keeps scrolling done by other means during a pan (e.g. a zoom or Page Down)", () => {
    press({ x: 0, y: 0 });
    move(0, -10);
    expect(scroller.scrollTop).toBe(510);
    scroller.scrollTop = 2000;
    move(0, -15);
    expect(scroller.scrollTop).toBe(2005);
  });

  it("lets a plain middle click through untouched (e.g. on a link)", () => {
    press({ x: 10, y: 10 });
    move(12, 11); // jitter under the threshold
    expect([scroller.scrollLeft, scroller.scrollTop]).toEqual([100, 500]);
    expect(scroller.captured.size).toBe(0);
    expect(panning()).toBe(false);
    release(12, 11);
    expect(scroller.captured.size).toBe(0);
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

  it("ends when the middle button is let go while the left one stays down, and swallows its auxclick", () => {
    press();
    move(0, 20);
    move(0, 30, 1); // middle released, left still held
    expect(panning()).toBe(false);
    expect(scroller.scrollTop).toBe(480);
    expect(auxclick().defaultPrevented).toBe(true);
  });

  it("keeps panning when another button is released", () => {
    press();
    move(0, 20);
    release(0, 20, 0);
    expect(panning()).toBe(true);
    move(0, 30);
    expect(scroller.scrollTop).toBe(470);
  });

  it("ignores other pointers", () => {
    press();
    move(0, 40, 4, 2);
    send("pointerup", { button: 1, pointerId: 2 });
    send("pointercancel", { pointerId: 2 });
    expect(scroller.scrollTop).toBe(500);
    move(0, 40);
    expect(panning()).toBe(true);
  });

  it("starts over on a second press", () => {
    press({ x: 0, y: 0 });
    move(0, 10);
    press({ x: 100, y: 100 });
    expect(panning()).toBe(false);
    move(100, 90);
    expect(scroller.scrollTop).toBe(500); // one pan's listeners, not two
  });

  it("ends on cancel, on lost capture, or when the tab leaves the page", () => {
    for (const type of ["pointercancel", "lostpointercapture"]) {
      press();
      move(0, 10);
      send(type, {});
      expect(panning()).toBe(false);
    }
    expect(auxclick().defaultPrevented).toBe(true); // after lostpointercapture, not cancel

    vi.runAllTimers();
    press();
    move(0, 10);
    scroller.isConnected = false;
    const top = scroller.scrollTop;
    move(0, 20);
    expect(panning()).toBe(false);
    expect(scroller.scrollTop).toBe(top);
  });

  it("leaves other buttons, editable targets and areas outside a document alone", () => {
    expect(press({ button: 0, buttons: 1 }).defaultPrevented).toBe(false);
    expect(press({ target: { closest: () => ({}) } }).defaultPrevented).toBe(false);
    move(0, 40);
    expect(scroller.scrollTop).toBe(500);

    const noDocument = new EventTarget();
    const pan = middleButtonPan(noDocument, win, () => undefined);
    const down = pointer("pointerdown", { button: 1, buttons: 4 });
    noDocument.dispatchEvent(down);
    expect(down.defaultPrevented).toBe(false);
    pan.dispose();
  });

  it("cancels the mousedown fallback only for a middle press over a document", () => {
    const middle = pointer("mousedown", { button: 1 });
    root.dispatchEvent(middle);
    expect(middle.defaultPrevented).toBe(true);
    const left = pointer("mousedown", { button: 0 });
    root.dispatchEvent(left);
    expect(left.defaultPrevented).toBe(false);

    const noDocument = new EventTarget();
    const pan = middleButtonPan(noDocument, win, () => undefined);
    const outside = pointer("mousedown", { button: 1 });
    noDocument.dispatchEvent(outside);
    expect(outside.defaultPrevented).toBe(false);
    pan.dispose();
  });

  it("stops listening once disposed", () => {
    press();
    move(0, 10);
    disposable.dispose();
    expect(panning()).toBe(false);
    expect(press().defaultPrevented).toBe(false);
  });
});
