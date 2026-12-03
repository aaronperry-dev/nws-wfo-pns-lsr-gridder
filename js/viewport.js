// Panning and zooming the map. The analysis always covers the full map; this only chooses
// which part of it is drawn, so nothing about the values changes.
//
// A "zoom" is {k, lon, lat} (magnification and centre), or null for the full map. A "window"
// is the same thing in a map frame's kilometres: {k, x0, y0}, its top left corner. A frame's
// `reach` ([left, top, right, bottom] km) is how far a window may be moved.

const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

/** The closest zoom: about 40 km across, between 8 and 64 times. */
export const maxZoom = f => clamp(f.wide / 40, 8, 64);

const CUT = 2;           // km kept clear of where the outlines were cut off
const boxes = new WeakMap();

/** [west, south, east, north] around a layer's rings. */
function boxOf(rings) {
  let box = boxes.get(rings);
  if (box) return box;
  box = [Infinity, Infinity, -Infinity, -Infinity];
  for (const ring of rings) {
    for (const [x, y] of ring) {
      box[0] = Math.min(box[0], x); box[1] = Math.min(box[1], y);
      box[2] = Math.max(box[2], x); box[3] = Math.max(box[3], y);
    }
  }
  boxes.set(rings, box);
  return box;
}

/**
 * How far the map may be moved: as far as its outlines go, so that no false coast or cut edge
 * comes into view. `shading` is null when off, "area" when it stops at the selected area and
 * "all" when it fills the frame. Shading that stops at the frame's own edge would show there
 * as a straight line, so then the map stays inside the frame.
 */
export function reachOf(f, base, shading) {
  const full = [0, 0, f.wide, f.tall];
  if (shading) {
    if (shading !== "area") return full;
    const [w, s, e, n] = boxOf(base.area), [west, south, east, north] = f.box;
    if (w < west || s < south || e > east || n > north) return full;
  }
  const a = boxOf(base.states), b = boxOf(base.foreign);
  const [left, top] = f.km(Math.min(a[0], b[0]), Math.max(a[3], b[3]));
  const [right, bottom] = f.km(Math.max(a[2], b[2]), Math.min(a[1], b[1]));
  return [Math.min(0, left + CUT), Math.min(0, top + CUT),
          Math.max(f.wide, right - CUT), Math.max(f.tall, bottom - CUT)];
}

/** A window kept within reach, with its middle never leaving the full map. */
function inside(f, k, x0, y0) {
  const wide = f.wide / k, tall = f.tall / k;
  const [left, top, right, bottom] = f.reach || [0, 0, f.wide, f.tall];
  return {
    k,
    x0: clamp(x0, Math.max(left, -wide / 2), Math.min(right, f.wide + wide / 2) - wide),
    y0: clamp(y0, Math.max(top, -tall / 2), Math.min(bottom, f.tall + tall / 2) - tall),
  };
}

/** Whether a window shows exactly the full map. */
export const atHome = ({ k, x0, y0 }) => k < 1.001 && Math.abs(x0) < 0.01 && Math.abs(y0) < 0.01;

export function windowOf(f, zoom) {
  if (!zoom) return { k: 1, x0: 0, y0: 0 };
  const k = clamp(zoom.k, 1, maxZoom(f)), [x, y] = f.km(zoom.lon, zoom.lat);
  return inside(f, k, x - f.wide / k / 2, y - f.tall / k / 2);
}

export function zoomOf(f, window) {
  if (atHome(window)) return null;
  const { k, x0, y0 } = window;
  const [lon, lat] = f.lonlat(x0 + f.wide / k / 2, y0 + f.tall / k / 2);
  return { k, lon, lat };
}

/**
 * The window after magnifying by `factor` about the map point (x, y), then dragging that point
 * by (dx, dy). Positions are in map drawing units, y measured from the top of the map.
 */
export function moveWindow(f, window, { factor = 1, x = 0, y = 0, dx = 0, dy = 0 }) {
  const k = clamp(window.k * factor, 1, maxZoom(f));
  const before = f.scale * window.k, after = f.scale * k;
  return inside(f, k, window.x0 + x / before - (x + dx) / after, window.y0 + y / before - (y + dy) / after);
}

/**
 * Wires dragging, pinching, scrolling, double-clicking, keys and buttons to the map canvas.
 * `view()` is what drawMap last returned; `show(zoom)` redraws the map at a zoom. While a
 * gesture is under way the last picture is moved about, and the map is redrawn when it ends.
 */
export function zoomControls(canvas, { view, show, zoomIn, zoomOut, reset }) {
  let pending = null;          // {at: view, from, to, picture} while a gesture is under way
  let timer = 0;
  const pointers = new Map();
  let start = null, dragging = false, dragged = false, finger = false;
  let scrolled = -Infinity;    // when the page last scrolled

  const current = () => pending?.to ?? view()?.window;
  const zoomed = () => (current()?.k ?? 1) > 1;
  /** Whether dragging has anywhere to take the map. */
  function movable() {
    const at = view();
    if (!at) return false;
    const { wide, tall, reach } = at.f;
    return zoomed() || Boolean(reach) && (reach[0] < 0 || reach[1] < 0 || reach[2] > wide || reach[3] > tall);
  }

  function refresh() {
    const now = current(), at = view();
    zoomOut.disabled = !now || now.k <= 1;
    reset.disabled = !now || atHome(now);
    zoomIn.disabled = !now || now.k >= maxZoom(at.f) - 1e-6;
    canvas.classList.toggle("zoomed", zoomed());
    canvas.classList.toggle("movable", movable());
    canvas.classList.toggle("dragging", dragging);
  }

  /** Where an event is on the map, in drawing units. */
  function place(event) {
    const at = view(), box = canvas.getBoundingClientRect();
    return {
      x: ((event.clientX - box.left) * at.width) / box.width,
      y: ((event.clientY - box.top) * at.total) / box.height - at.head,
      cx: event.clientX, cy: event.clientY,
    };
  }

  function preview(step) {
    if (!view()) return;
    if (!pending) {
      const at = view(), picture = document.createElement("canvas");
      picture.width = canvas.width;
      picture.height = canvas.height;
      picture.getContext("2d").drawImage(canvas, 0, 0);
      pending = { at, from: at.window, to: at.window, picture };
    }
    const { at, from, picture } = pending, to = moveWindow(at.f, pending.to, step);
    pending.to = to;
    const ctx = canvas.getContext("2d"), r = at.ratio, h = at.f.height;
    const grow = to.k / from.k, scale = at.f.scale * to.k;
    ctx.save();
    ctx.setTransform(r, 0, 0, r, 0, 0);
    ctx.beginPath(); ctx.rect(0, at.head, at.width, h); ctx.clip();
    ctx.fillStyle = "#fff"; ctx.fillRect(0, at.head, at.width, h);       // not yet drawn
    // without the frame line round the edge, which would be dragged along
    ctx.drawImage(picture, r, (at.head + 1) * r, (at.width - 2) * r, (h - 2) * r,
                  (from.x0 - to.x0) * scale + grow, at.head + (from.y0 - to.y0) * scale + grow,
                  (at.width - 2) * grow, (h - 2) * grow);
    ctx.strokeStyle = "#222"; ctx.lineWidth = 1; ctx.strokeRect(0.5, at.head + 0.5, at.width - 1, h - 1);
    ctx.restore();
    refresh();
  }

  /** Redraws properly at wherever the gesture has got to. */
  function commit() {
    clearTimeout(timer);
    if (!pending) return;
    const { at, from, to } = pending;
    pending = null;
    // zooming all the way out goes back to the full map, not beside it
    show(to.k < 1.001 && from.k >= 1.001 ? null : zoomOf(at.f, to));
  }

  /** Forgets a gesture's picture because the map has been drawn afresh. */
  function drawn() {
    clearTimeout(timer);
    pending = null;
    refresh();
  }

  function step(factor, x, y) {
    const at = view();
    if (!at) return;
    preview({ factor, x: x ?? at.width / 2, y: y ?? at.f.height / 2 });
    commit();
  }

  const full = () => { drawn(); show(null); };

  canvas.addEventListener("pointerdown", event => {
    finger = event.pointerType === "touch";
    pointers.delete(event.pointerId);                        // in case its release was missed
    if (!pointers.size) dragged = dragging = false;
    if (!view() || (event.pointerType === "mouse" && event.button !== 0)) return;
    const at = place(event);
    if (at.y < 0 || at.y > view().f.height) return;          // the title and legend stay put
    pointers.set(event.pointerId, at);
    if (pointers.size === 1) start = at;
  });
  canvas.addEventListener("pointermove", event => {
    const before = pointers.get(event.pointerId);
    if (!before || !view()) return;
    if (event.pointerType === "mouse" && !(event.buttons & 1)) return lift(event);
    const now = place(event);
    pointers.set(event.pointerId, now);
    const other = [...pointers].find(([id]) => id !== event.pointerId)?.[1];
    if (other) {                                             // two fingers
      const mid = p => ({ x: (p.x + other.x) / 2, y: (p.y + other.y) / 2 });
      const from = mid(before), to = mid(now);
      const apart = p => Math.max(1, Math.hypot(p.x - other.x, p.y - other.y));
      dragging = dragged = true;
      preview({ factor: apart(now) / apart(before), x: from.x, y: from.y, dx: to.x - from.x, dy: to.y - from.y });
      return;
    }
    let last = before;
    if (!dragging) {
      if (Math.hypot(now.cx - start.cx, now.cy - start.cy) < 6) return;      // a wobble is still a click
      dragged = true;
      // one finger on the full map is left to scroll the page; two move the map
      if (event.pointerType === "touch" ? !zoomed() : !movable()) return;
      dragging = true;
      last = start;
      canvas.setPointerCapture(event.pointerId);
    }
    preview({ x: last.x, y: last.y, dx: now.x - last.x, dy: now.y - last.y });
  });
  function lift(event) {
    if (!pointers.delete(event.pointerId) || pointers.size) return;
    if (!dragging) return;
    dragging = false;
    commit();
    refresh();
  }
  canvas.addEventListener("pointerup", lift);
  canvas.addEventListener("pointercancel", lift);
  canvas.addEventListener("pointerleave", event => { if (!dragging) pointers.delete(event.pointerId); });
  // two fingers, or one on a zoomed map, move the map and not the page
  canvas.addEventListener("touchmove", event => {
    if (event.cancelable && (event.touches.length > 1 || zoomed())) event.preventDefault();
  }, { passive: false });

  // Scrolling over the map zooms it; a trackpad pinch arrives as Ctrl + scroll. The page still
  // scrolls over the title and legend, when the map is as far out as it goes, and when a page
  // scroll already under way brings the map beneath the pointer.
  addEventListener("scroll", () => { scrolled = performance.now(); }, { passive: true });
  canvas.addEventListener("wheel", event => {
    const delta = event.deltaY * (event.deltaMode === 1 ? 16 : 1);
    if (!view() || !delta) return;
    const pinch = event.ctrlKey || event.metaKey, at = place(event);
    if (!pinch && !pending) {
      if (performance.now() - scrolled < 200) return;
      if (delta > 0 && !zoomed()) return;
      if (at.y < 0 || at.y > view().f.height) return;
    }
    event.preventDefault();
    const turn = pinch ? clamp(delta, -40, 40) / 100 : clamp(delta, -100, 100) / 250;
    preview({ factor: Math.exp(-turn), x: at.x, y: clamp(at.y, 0, view().f.height) });
    clearTimeout(timer);
    timer = setTimeout(commit, 180);
  }, { passive: false });

  canvas.addEventListener("mousedown", event => { if (event.detail > 1) event.preventDefault(); });
  canvas.addEventListener("dblclick", event => {
    if (!view() || finger) return;              // taps are for report details
    const at = place(event);
    if (at.y >= 0 && at.y <= view().f.height) step(2, at.x, at.y);
  });

  canvas.addEventListener("keydown", event => {
    if (!view() || event.ctrlKey || event.metaKey || event.altKey) return;
    const move = { ArrowLeft: [80, 0], ArrowRight: [-80, 0], ArrowUp: [0, 80], ArrowDown: [0, -80] }[event.key];
    if (event.key === "+" || event.key === "=") step(1.6);
    else if (event.key === "-") step(1 / 1.6);
    else if (event.key === "0") full();
    else if (move && zoomed()) { preview({ dx: move[0], dy: move[1] }); commit(); }
    else return;
    event.preventDefault();
  });

  zoomIn.onclick = () => step(1.6);
  zoomOut.onclick = () => step(1 / 1.6);
  reset.onclick = full;

  return {
    commit,
    drawn,
    busy: () => dragging || Boolean(pending),
    /** True once after a drag or pinch, so that it is not also taken for a click. */
    wasDrag: () => { const was = dragged; dragged = false; return was; },
  };
}
