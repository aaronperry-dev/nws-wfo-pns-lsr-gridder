import test from "node:test";
import assert from "node:assert/strict";
import { maxZoom, moveWindow, windowOf, zoomOf } from "../js/viewport.js";

// a flat frame 900 units wide showing 450 km, with "longitude" and "latitude" equal to km
const f = { wide: 450, tall: 300, scale: 2, height: 600, km: (x, y) => [x, y], lonlat: (x, y) => [x, y] };

test("the full map is the window with no zoom, and cannot be dragged", () => {
  const full = windowOf(f, null);
  assert.deepEqual(full, { k: 1, x0: 0, y0: 0 });
  assert.deepEqual(moveWindow(f, full, { dx: 200, dy: -100 }), full);
  assert.equal(zoomOf(f, full), null);
});

test("zooming keeps the point under the pointer still", () => {
  const next = moveWindow(f, windowOf(f, null), { factor: 4, x: 300, y: 200 });
  assert.equal(next.k, 4);
  // 300 units was 150 km before, and still is
  assert.ok(Math.abs(next.x0 + 300 / (f.scale * 4) - 150) < 1e-9);
  assert.ok(Math.abs(next.y0 + 200 / (f.scale * 4) - 100) < 1e-9);
});

test("a window never leaves the full map and zoom stays in range", () => {
  let w = moveWindow(f, windowOf(f, null), { factor: 1000, x: 450, y: 300 });
  assert.equal(w.k, maxZoom(f));
  w = moveWindow(f, w, { dx: -1e6, dy: 1e6 });
  assert.ok(Math.abs(w.x0 - (f.wide - f.wide / w.k)) < 1e-9);
  assert.equal(w.y0, 0);
  assert.deepEqual(moveWindow(f, w, { factor: 1e-6 }), { k: 1, x0: 0, y0: 0 });
});

test("a zoom survives the round trip through its centre", () => {
  const w = moveWindow(f, windowOf(f, null), { factor: 3, x: 600, y: 450 });
  const back = windowOf(f, zoomOf(f, w));
  for (const key of ["k", "x0", "y0"]) assert.ok(Math.abs(back[key] - w[key]) < 1e-9, key);
});
