// Ground elevation from the public "terrarium" terrain tiles on AWS. No key needed.
const TILES = "https://elevation-tiles-prod.s3.amazonaws.com/terrarium";
const cache = new Map();

const tileX = (lon, z) => ((lon + 180) / 360) * 2 ** z;
const tileY = (lat, z) => {
  const r = (Math.max(-85, Math.min(85, lat)) * Math.PI) / 180;
  return ((1 - Math.asinh(Math.tan(r)) / Math.PI) / 2) * 2 ** z;
};

/** The zoom (8 is about 450 m per pixel at 44° N) and tiles that cover [west, south, east, north]. */
export function tilesFor([west, south, east, north], limit = 36) {
  for (let z = 8; ; z--) {
    const x0 = Math.floor(tileX(west, z)), x1 = Math.floor(tileX(east, z));
    const y0 = Math.floor(tileY(north, z)), y1 = Math.floor(tileY(south, z));
    if ((x1 - x0 + 1) * (y1 - y0 + 1) > limit && z > 3) continue;
    const list = [];
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) list.push([x, y]);
    return { z, list };
  }
}

/** Metres from one terrarium pixel. */
export const metres = (r, g, b) => r * 256 + g + b / 256 - 32768;

async function load(z, x, y, signal) {
  const n = 2 ** z, wrapped = ((x % n) + n) % n, url = `${TILES}/${z}/${wrapped}/${y}.png`;
  if (!cache.has(url)) {
    const response = await fetch(url, { signal });
    if (!response.ok) throw new Error(`the elevation server answered ${response.status}`);
    const image = await createImageBitmap(await response.blob(), { colorSpaceConversion: "none" });
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 256;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(image, 0, 0);
    const rgba = ctx.getImageData(0, 0, 256, 256).data;
    const heights = new Int16Array(256 * 256);
    // sea floor counts as sea level
    for (let i = 0; i < heights.length; i++) {
      heights[i] = Math.max(0, Math.round(metres(rgba[4 * i], rgba[4 * i + 1], rgba[4 * i + 2])));
    }
    cache.set(url, heights);
  }
  return cache.get(url);
}

/** Resolves to {at(lat, lon) -> metres} covering the box. Longitudes may run past -180. */
export async function loadTerrain(box, signal) {
  const { z, list } = tilesFor(box);
  const tiles = new Map();
  await Promise.all(list.map(async ([x, y]) => tiles.set(`${x},${y}`, await load(z, x, y, signal))));
  return {
    at(lat, lon) {
      const fx = tileX(lon, z), fy = tileY(lat, z), x = Math.floor(fx), y = Math.floor(fy);
      const tile = tiles.get(`${x},${y}`);
      return tile ? tile[Math.floor((fy - y) * 256) * 256 + Math.floor((fx - x) * 256)] : 0;
    },
  };
}
