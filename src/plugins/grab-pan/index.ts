import type { Disposable } from "../../core/disposable";
import type { Plugin } from "../../core/plugin";

/** How far (px) the pointer must move before a middle press counts as a drag, not a click. */
export const DRAG_THRESHOLD = 4;
/** Class on the scroll container while panning (shows the grabbing cursor). */
export const PANNING_CLASS = "spdf-panning";

const MIDDLE = 1;
const MIDDLE_HELD = 4; // PointerEvent.buttons bit for the middle button

/** The parts of an element panning uses (so it can be tested without a DOM). */
export type PanScroller = Pick<
  HTMLElement,
  "scrollLeft" | "scrollTop" | "isConnected" | "classList" | "setPointerCapture" | "releasePointerCapture" | "hasPointerCapture"
>;

/** Leave the middle button alone on form fields and editable text (e.g. paste on Linux). */
function isEditable(target: EventTarget | null): boolean {
  const element = target as Element | null;
  if (typeof element?.closest !== "function") return false;
  return !!element.closest("input, textarea, select, [contenteditable]:not([contenteditable='false'])");
}

/**
 * Middle-button "grab to pan": instead of the browser's autoscroll, dragging with the
 * middle button held moves the page along with the pointer, like a hand tool.
 * `scrollerFor` picks the scroll container under a pointerdown target (or none);
 * `win` is the window, which gets the moves and the release.
 * A middle click without a drag still reaches the page as usual (e.g. on a link);
 * after a drag, the trailing auxclick is swallowed.
 */
export function middleButtonPan(root: EventTarget, win: EventTarget, scrollerFor: (target: EventTarget | null) => PanScroller | undefined): Disposable {
  let stopPan: (() => void) | null = null;

  const onDown = (event: PointerEvent) => {
    if (event.button !== MIDDLE || isEditable(event.target)) return;
    const scroller = scrollerFor(event.target);
    if (!scroller) return;
    event.preventDefault(); // no autoscroll
    stopPan?.();

    const { pointerId } = event;
    const start = { x: event.clientX, y: event.clientY };
    const last = { ...start };
    let dragged = false;

    const onMove = (e: PointerEvent) => {
      if (e.pointerId !== pointerId) return;
      // Middle released while another button stays down (no pointerup for it), or the
      // tab was closed or moved to another group mid-pan.
      if (!(e.buttons & MIDDLE_HELD) || !scroller.isConnected) return end(e);
      if (!dragged) {
        if (Math.hypot(e.clientX - start.x, e.clientY - start.y) < DRAG_THRESHOLD) return;
        // Only now: capturing on press would send a plain middle click (e.g. on a link) to
        // the container instead, and flash the grabbing cursor.
        dragged = true;
        try {
          scroller.setPointerCapture(pointerId);
        } catch {
          // Not a live pointer (e.g. a synthetic event): moves still reach the window.
        }
        scroller.classList.add(PANNING_CLASS);
      }
      // Relative to the last move, so scrolling by other means mid-pan (zoom, keys) sticks.
      scroller.scrollLeft -= e.clientX - last.x;
      scroller.scrollTop -= e.clientY - last.y;
      last.x = e.clientX;
      last.y = e.clientY;
    };
    const swallowClick = (e: Event) => {
      if ((e as MouseEvent).button !== MIDDLE) return;
      e.preventDefault();
      e.stopPropagation();
    };
    // On the window: moves before the capture starts may leave the container, and
    // lostpointercapture goes to the document once the container leaves the DOM.
    const events = ["pointermove", "pointerup", "pointercancel", "lostpointercapture"] as const;
    const handlers = { pointermove: onMove, pointerup: end, pointercancel: end, lostpointercapture: end };
    const stop = () => {
      stopPan = null;
      scroller.classList.remove(PANNING_CLASS);
      for (const type of events) win.removeEventListener(type, handlers[type] as EventListener);
      try {
        if (scroller.hasPointerCapture(pointerId)) scroller.releasePointerCapture(pointerId);
      } catch {
        // The pointer is already gone.
      }
    };
    function end(e: PointerEvent) {
      if (e.pointerId !== pointerId) return;
      if (e.type === "pointerup" && e.button !== MIDDLE) return; // another button let go
      stop();
      if (dragged && e.type !== "pointercancel") {
        // The release still fires auxclick (opening a link, closing a tab...): not after a drag.
        win.addEventListener("auxclick", swallowClick, { capture: true });
        setTimeout(() => win.removeEventListener("auxclick", swallowClick, { capture: true }), 0);
      }
    }

    for (const type of events) win.addEventListener(type, handlers[type] as EventListener);
    stopPan = stop;
  };
  // Cancelling pointerdown normally stops the mousedown that would follow it (and with it
  // autoscroll). Engines that send mousedown anyway, or send only mouse events, are
  // covered here: cancel it over a document as well.
  const onMouseDown = (event: MouseEvent) => {
    if (event.button === MIDDLE && !isEditable(event.target) && scrollerFor(event.target)) event.preventDefault();
  };

  root.addEventListener("pointerdown", onDown as EventListener);
  root.addEventListener("mousedown", onMouseDown as EventListener);
  let disposed = false;
  return {
    dispose() {
      if (disposed) return;
      disposed = true;
      root.removeEventListener("pointerdown", onDown as EventListener);
      root.removeEventListener("mousedown", onMouseDown as EventListener);
      stopPan?.();
    },
  };
}

/** Hold the middle mouse button and drag to move the document, as if grabbing the page. */
export const grabPanPlugin: Plugin = {
  id: "simple-pdf.grab-pan",
  name: "Grab to pan",
  activate({ workspace, subscriptions }) {
    subscriptions.add(middleButtonPan(workspace.element, window, (target) => workspace.tabFromElement(target)?.element));
  },
};
