// Panning and zooming the map. The analysis always covers the full map; this only chooses
// which part of it is drawn, so nothing about the values changes.
//
// A "zoom" is {k, lon, lat} (magnification and centre), or null for the full map. A "window"
// is the same thing in a map frame's kilometres: {k, x0, y0}, its top left corner.

const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

/** The closest zoom: about 40 km across, between 8 and 64 times. */
export const maxZoom = f => clamp(f.wide / 40, 8, 64);

/** A window kept inside the full map. */
function inside(f, k, x0, y0) {
  return { k, x0: clamp(x0, 0, f.wide - f.wide / k), y0: clamp(y0, 0, f.tall - f.tall / k) };
}

export function windowOf(f, zoom) {
  const k = zoom ? clamp(zoom.k, 1, maxZoom(f)) : 1;
  if (k === 1) return { k: 1, x0: 0, y0: 0 };
  const [x, y] = f.km(zoom.lon, zoom.lat);
  return inside(f, k, x - f.wide / k / 2, y - f.tall / k / 2);
}

export function zoomOf(f, { k, x0, y0 }) {
  if (k < 1.001) return null;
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
 * Wires dragging, pinching, Ctrl or ⌘ + scrolling, keys and buttons to the map canvas.
 * `view()` is what drawMap last returned; `show(zoom)` redraws the map at a zoom. While a
 * gesture is under way the last picture is moved about, and the map is redrawn when it ends.
 */
export function zoomControls(canvas, { view, show, zoomIn, zoomOut, reset }) {
  let pending = null;          // {at: view, from, to, picture} while a gesture is under way
  let timer = 0;
  const pointers = new Map();
  let start = null, dragging = false, dragged = false;

  const current = () => pending?.to ?? view()?.window;
  const zoomed = () => (current()?.k ?? 1) > 1;

  function refresh() {
    const now = current(), at = view();
    zoomOut.disabled = reset.disabled = !now || now.k <= 1;
    zoomIn.disabled = !now || now.k >= maxZoom(at.f) - 1e-6;
    canvas.classList.toggle("zoomed", zoomed());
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
    const { at, to } = pending;
    pending = null;
    show(zoomOf(at.f, to));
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
      if (!zoomed()) return;                    // the full map has nowhere to go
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

  // plain scrolling still scrolls the page; a trackpad pinch arrives as Ctrl + scroll
  canvas.addEventListener("wheel", event => {
    if (!view() || !(event.ctrlKey || event.metaKey)) return;
    event.preventDefault();
    const at = place(event), turn = clamp(event.deltaY * (event.deltaMode === 1 ? 16 : 1), -40, 40);
    preview({ factor: Math.exp(-turn / 100), x: at.x, y: clamp(at.y, 0, view().f.height) });
    clearTimeout(timer);
    timer = setTimeout(commit, 180);
  }, { passive: false });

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
