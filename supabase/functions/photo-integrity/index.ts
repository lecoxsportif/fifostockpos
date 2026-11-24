// Edge Function photo-integrity (issue #20).
// A sweep: hashes the purchase photos that are still pending (oldest upload first) and then
// runs the pending checks. Safe to call any number of times. Nothing client-supplied is
// trusted: the function takes no hash and no time from the caller, it downloads the stored
// object with the service role key and hashes the bytes itself (Web Crypto).
//
// Besides the SHA-256 it computes a 64-bit near-duplicate hash (a "difference hash", issue #57)
// from the same bytes: a small baseline-JPEG reader (below) takes the brightness of every 8 x 8
// block, reduces it to a 9 x 8 grid, and bit i is set when a cell is brighter than its right
// neighbour. PNG, WebP, progressive JPEG and other formats are recorded as "unsupported"
// (issue #203), files that do not decode as "unreadable", and an image with one brightness
// everywhere (a covered lens) as "flat". None of that stops the SHA-256 check.
//
// No imports and no dependencies: plain fetch to the Storage and PostgREST URLs.
// Only the service role key may call it. How a deployed project calls it is issue #125.

const BUCKET = "purchase-photos";
const BATCH_SIZE = 20;
const MAX_BYTES = 5242880;

// A grid whose brightest and darkest cell differ by less than this (0 to 255) is "flat": it has
// no structure to compare, so it is never reported as a near match.
const MIN_BRIGHTNESS_SPREAD = 8;
const GRID_COLUMNS = 9;
const GRID_ROWS = 8;
// Refuse absurd image sizes before allocating anything (a 5 MB file can claim any size).
const MAX_PIXELS = 150_000_000;

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const serviceHeaders = {
  apikey: SERVICE_KEY,
  Authorization: `Bearer ${SERVICE_KEY}`,
};

async function rpc(name: string, args: Record<string, unknown>) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${name}`, {
    method: "POST",
    headers: { ...serviceHeaders, "content-type": "application/json" },
    body: JSON.stringify(args),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${name} failed (HTTP ${res.status}): ${text}`);
  return text ? JSON.parse(text) : null;
}

// Encode each segment, keep the "/" between them.
const objectUrl = (path: string) =>
  `${SUPABASE_URL}/storage/v1/object/${BUCKET}/${path
    .split("/")
    .map(encodeURIComponent)
    .join("/")}`;

function hex(bytes: ArrayBuffer): string {
  return [...new Uint8Array(bytes)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

// ---------------------------------------------------------------------------------------
// Near-duplicate hash: a small reader for baseline JPEG files
// ---------------------------------------------------------------------------------------
// Only the DC coefficient of the luma (first) component is kept: it is the mean brightness of
// each 8 x 8 block. The Huffman data of the AC coefficients is decoded only to skip over it.
// Supported: 8-bit baseline and extended sequential JPEG with Huffman coding, one scan holding
// every component, 1 or 3 components, any chroma subsampling, restart markers.

class PhashSkip extends Error {
  reason: "unsupported" | "unreadable";
  constructor(reason: "unsupported" | "unreadable", message: string) {
    super(message);
    this.reason = reason;
  }
}

function fail(reason: "unsupported" | "unreadable", message: string): never {
  throw new PhashSkip(reason, message);
}

// Lookup table over the next 16 bits: (code length << 8) | symbol, 0 for no such code.
function buildHuffmanTable(
  counts: Uint8Array,
  symbols: Uint8Array,
): Uint32Array {
  const table = new Uint32Array(65536);
  let code = 0;
  let k = 0;
  for (let length = 1; length <= 16; length++) {
    for (let i = 0; i < counts[length - 1]; i++) {
      const low = code << (16 - length);
      const high = (code + 1) << (16 - length);
      if (k >= symbols.length || high > 65536) {
        fail("unreadable", "bad Huffman table");
      }
      table.fill((length << 8) | symbols[k], low, high);
      code++;
      k++;
    }
    code <<= 1;
  }
  return table;
}

interface FrameComponent {
  id: number;
  h: number;
  v: number;
  quantTable: number;
}

// Returns the 9 x 8 brightness grid (row-major, values 0 to 255) of a baseline JPEG.
function jpegBrightnessGrid(data: Uint8Array): Float64Array {
  const n = data.length;
  if (n < 4) fail("unreadable", "too short");
  if (data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e) {
    fail("unsupported", "PNG");
  }
  if (
    data[0] === 0x52 &&
    data[1] === 0x49 &&
    data[2] === 0x46 &&
    data[3] === 0x46
  ) {
    fail("unsupported", "RIFF container (WebP)");
  }
  if (data[0] !== 0xff || data[1] !== 0xd8) fail("unreadable", "not a JPEG");

  const dcQuant: number[] = []; // the first quantisation value (DC) per table id
  const dcTables: (Uint32Array | undefined)[] = [];
  const acTables: (Uint32Array | undefined)[] = [];
  let width = 0;
  let height = 0;
  let components: FrameComponent[] | null = null;
  let restartInterval = 0;

  let pos = 2;
  while (pos < n) {
    if (data[pos] !== 0xff) fail("unreadable", "expected a marker");
    while (pos < n && data[pos] === 0xff) pos++;
    const marker = data[pos++];
    if (marker === 0 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
      continue; // no length
    }
    if (marker === 0xd9) fail("unreadable", "end of image before the scan");
    if (pos + 2 > n) fail("unreadable", "truncated");
    const length = (data[pos] << 8) | data[pos + 1];
    const end = pos + length;
    if (length < 2 || end > n) fail("unreadable", "bad segment length");

    if (marker === 0xdb) {
      let p = pos + 2;
      while (p < end) {
        const sixteenBit = data[p] >> 4 !== 0;
        const id = data[p] & 15;
        p++;
        if (id > 3) fail("unreadable", "bad quantisation table id");
        dcQuant[id] = sixteenBit ? (data[p] << 8) | data[p + 1] : data[p];
        p += sixteenBit ? 128 : 64;
      }
    } else if (marker === 0xc4) {
      let p = pos + 2;
      while (p + 17 <= end) {
        const isAc = data[p] >> 4 !== 0;
        const id = data[p] & 15;
        if (id > 3) fail("unreadable", "bad Huffman table id");
        const counts = data.subarray(p + 1, p + 17);
        let total = 0;
        for (const c of counts) total += c;
        const symbols = data.subarray(p + 17, p + 17 + total);
        (isAc ? acTables : dcTables)[id] = buildHuffmanTable(counts, symbols);
        p += 17 + total;
      }
    } else if (marker === 0xc0 || marker === 0xc1) {
      if (data[pos + 2] !== 8) fail("unsupported", "not 8-bit samples");
      height = (data[pos + 3] << 8) | data[pos + 4];
      width = (data[pos + 5] << 8) | data[pos + 6];
      const count = data[pos + 7];
      if (width === 0 || height === 0) fail("unreadable", "no image size");
      if (width * height > MAX_PIXELS) fail("unsupported", "image too large");
      if (count !== 1 && count !== 3) {
        fail("unsupported", `${count} colour components`);
      }
      components = [];
      for (let i = 0; i < count; i++) {
        const p = pos + 8 + i * 3;
        const h = count === 1 ? 1 : data[p + 1] >> 4;
        const v = count === 1 ? 1 : data[p + 1] & 15;
        if (h < 1 || h > 4 || v < 1 || v > 4) {
          fail("unreadable", "bad sampling factors");
        }
        components.push({ id: data[p], h, v, quantTable: data[p + 2] });
      }
    } else if (marker === 0xc2) {
      fail("unsupported", "progressive JPEG");
    } else if (
      marker >= 0xc3 &&
      marker <= 0xcf &&
      marker !== 0xc4 &&
      marker !== 0xc8 &&
      marker !== 0xcc
    ) {
      fail("unsupported", `JPEG coding process ${marker.toString(16)}`);
    } else if (marker === 0xdd) {
      restartInterval = (data[pos + 2] << 8) | data[pos + 3];
    } else if (marker === 0xda) {
      if (!components) fail("unreadable", "scan before the frame header");
      return decodeScan(
        data,
        pos,
        end,
        width,
        height,
        components,
        dcQuant,
        dcTables,
        acTables,
        restartInterval,
      );
    }
    pos = end;
  }
  return fail("unreadable", "no scan");
}

// `headerStart` is the start of the scan header (after the marker), `scanStart` the first byte
// of entropy-coded data.
function decodeScan(
  data: Uint8Array,
  headerStart: number,
  scanStart: number,
  width: number,
  height: number,
  components: FrameComponent[],
  dcQuant: number[],
  dcTables: (Uint32Array | undefined)[],
  acTables: (Uint32Array | undefined)[],
  restartInterval: number,
): Float64Array {
  const n = data.length;
  const scanCount = data[headerStart + 2];
  if (scanCount !== components.length) {
    fail("unsupported", "components spread over several scans");
  }
  const scan = [];
  for (let i = 0; i < scanCount; i++) {
    const p = headerStart + 3 + i * 2;
    const index = components.findIndex((c) => c.id === data[p]);
    const dc = dcTables[data[p + 1] >> 4];
    const ac = acTables[data[p + 1] & 15];
    if (index < 0 || !dc || !ac) fail("unreadable", "bad scan header");
    scan.push({ component: components[index], index, dc, ac, pred: 0 });
  }

  const hMax = Math.max(...components.map((c) => c.h));
  const vMax = Math.max(...components.map((c) => c.v));
  const luma = components[0];
  const lumaQuant = dcQuant[luma.quantTable];
  if (lumaQuant === undefined) fail("unreadable", "missing quantisation table");
  const mcusX = Math.ceil(width / (8 * hMax));
  const mcusY = Math.ceil(height / (8 * vMax));
  const planeWidth = mcusX * luma.h;
  const planeHeight = mcusY * luma.v;
  const plane = new Float32Array(planeWidth * planeHeight);

  // Bit reader over the entropy-coded data. Byte stuffing (FF 00) is undone; at a marker it
  // supplies zero bits without moving, and `overrun` counts them so a truncated file fails.
  let p = scanStart;
  let bitBuffer = 0;
  let bitCount = 0;
  let atMarker = false;
  let overrun = 0;
  const fill = () => {
    while (bitCount <= 24) {
      let byte = 0;
      if (p < n && !atMarker) {
        byte = data[p];
        if (byte === 0xff) {
          if (p + 1 < n && data[p + 1] === 0) {
            p += 2;
          } else {
            atMarker = true;
            byte = 0;
            overrun++;
          }
        } else {
          p++;
        }
      } else {
        overrun++;
      }
      bitBuffer = ((bitBuffer << 8) | byte) >>> 0;
      bitCount += 8;
    }
  };
  const symbol = (table: Uint32Array): number => {
    fill();
    const entry = table[(bitBuffer >>> (bitCount - 16)) & 0xffff];
    if (entry === 0) fail("unreadable", "bad Huffman code");
    bitCount -= entry >> 8;
    return entry & 0xff;
  };
  const receive = (bits: number): number => {
    fill();
    bitCount -= bits;
    return (bitBuffer >>> bitCount) & ((1 << bits) - 1);
  };

  let mcu = 0;
  for (let my = 0; my < mcusY; my++) {
    for (let mx = 0; mx < mcusX; mx++) {
      if (restartInterval > 0 && mcu > 0 && mcu % restartInterval === 0) {
        bitBuffer = 0;
        bitCount = 0;
        atMarker = false;
        overrun = 0;
        while (
          p + 1 < n &&
          !(data[p] === 0xff && data[p + 1] >= 0xd0 && data[p + 1] <= 0xd7)
        ) {
          p++;
        }
        if (p + 1 >= n) fail("unreadable", "missing restart marker");
        p += 2;
        for (const s of scan) s.pred = 0;
      }
      for (const s of scan) {
        const { component } = s;
        for (let by = 0; by < component.v; by++) {
          for (let bx = 0; bx < component.h; bx++) {
            const size = symbol(s.dc);
            if (size > 11) fail("unreadable", "bad DC size");
            let diff = 0;
            if (size > 0) {
              diff = receive(size);
              if (diff < 1 << (size - 1)) diff += (-1 << size) + 1;
            }
            s.pred += diff;
            for (let k = 1; k < 64;) {
              const rs = symbol(s.ac);
              const run = rs >> 4;
              const bits = rs & 15;
              if (bits === 0) {
                if (run === 15) {
                  k += 16;
                  continue;
                }
                if (rs === 0) break;
                fail("unreadable", "bad AC symbol");
              }
              k += run + 1;
              receive(bits);
            }
            if (s.index === 0) {
              const mean = (s.pred * lumaQuant) / 8 + 128;
              plane[(my * luma.v + by) * planeWidth + mx * luma.h + bx] =
                mean < 0 ? 0 : mean > 255 ? 255 : mean;
            }
          }
        }
      }
      if (overrun > 64) fail("unreadable", "truncated image data");
      mcu++;
    }
  }

  // Reduce the block means to the grid, weighting each block by how much of the cell it covers.
  const lumaWidth = Math.ceil((width * luma.h) / hMax);
  const lumaHeight = Math.ceil((height * luma.v) / vMax);
  const grid = new Float64Array(GRID_COLUMNS * GRID_ROWS);
  const overlap = (a0: number, a1: number, b0: number, b1: number) =>
    Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));
  for (let gy = 0; gy < GRID_ROWS; gy++) {
    const y0 = (gy * lumaHeight) / GRID_ROWS;
    const y1 = ((gy + 1) * lumaHeight) / GRID_ROWS;
    for (let gx = 0; gx < GRID_COLUMNS; gx++) {
      const x0 = (gx * lumaWidth) / GRID_COLUMNS;
      const x1 = ((gx + 1) * lumaWidth) / GRID_COLUMNS;
      let sum = 0;
      let weight = 0;
      for (let by = Math.floor(y0 / 8); by * 8 < y1; by++) {
        const wy = overlap(y0, y1, by * 8, by * 8 + 8);
        for (let bx = Math.floor(x0 / 8); bx * 8 < x1; bx++) {
          const w = wy * overlap(x0, x1, bx * 8, bx * 8 + 8);
          sum += w * plane[by * planeWidth + bx];
          weight += w;
        }
      }
      grid[gy * GRID_COLUMNS + gx] = sum / weight;
    }
  }
  return grid;
}

// The difference hash: 16 lowercase hex characters, or the reason there is none.
function nearDuplicateHash(
  bytes: Uint8Array,
): { phash: string } | { skipped: "unsupported" | "unreadable" | "flat" } {
  try {
    const grid = jpegBrightnessGrid(bytes);
    if (Math.max(...grid) - Math.min(...grid) < MIN_BRIGHTNESS_SPREAD) {
      return { skipped: "flat" };
    }
    let phash = "";
    let nibble = 0;
    let bits = 0;
    for (let gy = 0; gy < GRID_ROWS; gy++) {
      for (let gx = 0; gx < GRID_COLUMNS - 1; gx++) {
        const i = gy * GRID_COLUMNS + gx;
        nibble = (nibble << 1) | (grid[i] > grid[i + 1] ? 1 : 0);
        if (++bits % 4 === 0) {
          phash += nibble.toString(16);
          nibble = 0;
        }
      }
    }
    return { phash };
  } catch (error) {
    // Anything the reader cannot handle, including a bug in it, must not fail the photo.
    return {
      skipped: error instanceof PhashSkip ? error.reason : "unreadable",
    };
  }
}

// Downloads the stored object and returns its SHA-256 and its near-duplicate hash, or throws
// with the reason the download failed.
async function processObject(path: string) {
  // Storage reports a missing object as HTTP 400 (statusCode "404" in the body), so any
  // non-200 is a failure.
  const res = await fetch(objectUrl(path), { headers: serviceHeaders });
  if (res.status !== 200) {
    const text = await res.text();
    throw new Error(`download failed (HTTP ${res.status}): ${text}`);
  }
  const declared = Number(res.headers.get("content-length"));
  if (declared > MAX_BYTES) {
    await res.body?.cancel();
    throw new Error(`body over ${MAX_BYTES} bytes (${declared})`);
  }
  const bytes = await res.arrayBuffer();
  if (bytes.byteLength === 0) throw new Error("empty body");
  if (bytes.byteLength > MAX_BYTES) {
    throw new Error(`body over ${MAX_BYTES} bytes (${bytes.byteLength})`);
  }
  return {
    sha256: hex(await crypto.subtle.digest("SHA-256", bytes)),
    near: nearDuplicateHash(new Uint8Array(bytes)),
  };
}

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method !== "POST") {
    return json(405, { error: "method not allowed" });
  }

  const auth = req.headers.get("authorization");
  if (!auth) return json(401, { error: "missing authorization header" });
  if (!SERVICE_KEY || auth !== `Bearer ${SERVICE_KEY}`) {
    return json(403, { error: "service role only" });
  }

  let paths: string[];
  try {
    paths = await rpc("pending_purchase_photos", { p_limit: BATCH_SIZE });
  } catch (error) {
    return json(500, { error: String(error) });
  }

  let hashed = 0;
  let failed = 0;
  for (const path of paths) {
    try {
      const { sha256, near } = await processObject(path);
      // Photos hashed before the near-duplicate hash existed are swept again: the SHA-256 is
      // the same, so this repeat changes nothing and only the phash is new.
      await rpc("record_purchase_photo_hash", {
        p_path: path,
        p_sha256: sha256,
      });
      await rpc("record_purchase_photo_phash", {
        p_path: path,
        p_phash: "phash" in near ? near.phash : null,
        p_skipped: "skipped" in near ? near.skipped : null,
      });
      hashed++;
    } catch (error) {
      failed++;
      try {
        await rpc("record_purchase_photo_failure", {
          p_path: path,
          p_error: String(error),
        });
      } catch {
        // Nothing more to do for this photo; the loop goes on.
      }
    }
  }

  try {
    const checked = await rpc("check_pending_purchase_photos", {});
    return json(200, { hashed, failed, checked });
  } catch (error) {
    return json(500, { error: String(error) });
  }
});
