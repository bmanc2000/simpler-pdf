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
  "scrollLeft" | "scrollTop" | "classList" | "addEventListener" | "removeEventListener" | "setPointerCapture" | "releasePointerCapture" | "hasPointerCapture"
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
 * `scrollerFor` picks the scroll container under a pointerdown target (or none).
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
    const start = { x: event.clientX, y: event.clientY, left: scroller.scrollLeft, top: scroller.scrollTop };
    let dragged = false;
    try {
      scroller.setPointerCapture(pointerId);
    } catch {
      // Not a live pointer (e.g. a synthetic event): moves still reach the container.
    }
    scroller.classList.add(PANNING_CLASS);

    const onMove = (e: PointerEvent) => {
      if (e.pointerId !== pointerId) return;
      // Middle released while another button stays down: no pointerup for it.
      if (!(e.buttons & MIDDLE_HELD)) return end(e);
      const dx = e.clientX - start.x;
      const dy = e.clientY - start.y;
      if (!dragged && Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
      dragged = true;
      scroller.scrollLeft = start.left - dx;
      scroller.scrollTop = start.top - dy;
    };
    const swallowClick = (e: Event) => {
      if ((e as MouseEvent).button !== MIDDLE) return;
      e.preventDefault();
      e.stopPropagation();
    };
    const stop = () => {
      stopPan = null;
      scroller.classList.remove(PANNING_CLASS);
      scroller.removeEventListener("pointermove", onMove as EventListener);
      scroller.removeEventListener("pointerup", end as EventListener);
      scroller.removeEventListener("pointercancel", end as EventListener);
      scroller.removeEventListener("lostpointercapture", end as EventListener);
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

    scroller.addEventListener("pointermove", onMove as EventListener);
    scroller.addEventListener("pointerup", end as EventListener);
    scroller.addEventListener("pointercancel", end as EventListener);
    scroller.addEventListener("lostpointercapture", end as EventListener);
    stopPan = stop;
  };
  // Browsers that still send mousedown after a cancelled pointerdown: no autoscroll there either.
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
