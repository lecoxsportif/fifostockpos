// HTTP tests for the photo-integrity Edge Function (#20), against the local Supabase stack.
// Node built-ins only. Run with `pnpm test:photos` after `supabase start`, `supabase db reset`
// and, in its own terminal, `supabase functions serve` (left running).
//
// API_URL, ANON_KEY and SERVICE_ROLE_KEY come from the environment or, if unset, from
// `supabase status -o env`. The script creates its own users, items, photos and submissions and
// removes what it can at the end, so it can run twice in a row. purchase_photos rows are
// append-only and stay; the script drives its own failing rows to the 10-attempt cap so they do
// not count as failures in the next run. Before the tests it sweeps the pending photos that
// other runs left behind (for example the objects `pnpm test:storage` deleted), for the same
// reason.
//
// Storage reports every error as HTTP 400 with the real code in the JSON body.
import { execSync } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import zlib from "node:zlib";
import { after, before, describe, test } from "node:test";

const BUCKET = "purchase-photos";
const PASSWORD = "e2e-password-123456";
const HOUR = 3600 * 1000;

function loadEnv() {
  const wanted = ["API_URL", "ANON_KEY", "SERVICE_ROLE_KEY"];
  const env = {};
  for (const key of wanted) env[key] = process.env[key];
  if (wanted.every((key) => env[key])) return env;
  const run = (cmd) =>
    execSync(cmd, { encoding: "utf8", shell: true, stdio: "pipe" });
  let out;
  try {
    out = run("supabase status -o env");
  } catch {
    // The CLI is not on the PATH: use the one from npx.
    out = run("npx supabase status -o env");
  }
  for (const line of out.split(/\r?\n/)) {
    const match = line.match(/^([A-Z_0-9]+)="?(.*?)"?$/);
    if (match && wanted.includes(match[1])) env[match[1]] ??= match[2];
  }
  for (const key of wanted)
    assert.ok(env[key], `${key} is not set and not in supabase status`);
  return env;
}

const { API_URL, ANON_KEY, SERVICE_ROLE_KEY } = loadEnv();
const FN_URL = `${API_URL}/functions/v1/photo-integrity`;
const service = {
  apikey: SERVICE_ROLE_KEY,
  Authorization: `Bearer ${SERVICE_ROLE_KEY}`,
};
const anon = { apikey: ANON_KEY, Authorization: `Bearer ${ANON_KEY}` };
const JSON_TYPE = { "content-type": "application/json" };

// The function server must be running: `supabase functions serve`.
try {
  const res = await fetch(FN_URL, { method: "POST" });
  if (res.status === 404 || res.status >= 500)
    throw new Error(`HTTP ${res.status}`);
} catch {
  console.error(
    `${FN_URL} does not answer. Start the function server in its own terminal with ` +
      "`supabase functions serve` and run this script again.",
  );
  process.exit(1);
}

async function call(path, { method = "GET", headers = {}, body } = {}) {
  const res = await fetch(`${API_URL}${path}`, { method, headers, body });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = undefined;
  }
  return { status: res.status, text, json, code: json?.statusCode };
}

const post = (path, headers, payload) =>
  call(path, {
    method: "POST",
    headers: { ...headers, ...JSON_TYPE },
    body: JSON.stringify(payload),
  });

const objectUrl = (path) =>
  `/storage/v1/object/${BUCKET}/${path.split("/").map(encodeURIComponent).join("/")}`;

// ---------------------------------------------------------------------------------------
// Test images (#57). No dependency: a small baseline JPEG encoder (8-bit, 4:2:0 or 4:4:4,
// standard quantisation tables scaled by quality, simple Huffman tables), a progressive-JPEG
// variant, and a PNG writer on node:zlib. An "image" is { width, height, r, g, b } with
// Float64Array planes holding 0 to 255.
// ---------------------------------------------------------------------------------------
const ZIGZAG = [
  0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40,
  48, 41, 34, 27, 20, 13, 6, 7, 14, 21, 28, 35, 42, 49, 56, 57, 50, 43, 36, 29,
  22, 15, 23, 30, 37, 44, 51, 58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61, 54,
  47, 55, 62, 63,
];
const LUMA_Q = [
  16, 11, 10, 16, 24, 40, 51, 61, 12, 12, 14, 19, 26, 58, 60, 55, 14, 13, 16,
  24, 40, 57, 69, 56, 14, 17, 22, 29, 51, 87, 80, 62, 18, 22, 37, 56, 68, 109,
  103, 77, 24, 35, 55, 64, 81, 104, 113, 92, 49, 64, 78, 87, 103, 121, 120, 101,
  72, 92, 95, 98, 112, 100, 103, 99,
];
const CHROMA_Q = [
  17,
  18,
  24,
  47,
  99,
  99,
  99,
  99,
  18,
  21,
  26,
  66,
  99,
  99,
  99,
  99,
  24,
  26,
  56,
  99,
  99,
  99,
  99,
  99,
  47,
  66,
  99,
  99,
  99,
  99,
  99,
  99,
  ...new Array(32).fill(99),
];
// The 12 DC sizes use 4-bit codes 0..11; the 162 AC symbols (EOB, ZRL, run/size with size 1
// to 10) use 8-bit codes in this order.
const AC_SYMBOLS = [0x00, 0xf0];
for (let run = 0; run < 16; run++)
  for (let size = 1; size <= 10; size++) AC_SYMBOLS.push((run << 4) | size);
const AC_CODE = new Map(AC_SYMBOLS.map((symbol, i) => [symbol, i]));
const COS = Array.from({ length: 8 }, (_, u) =>
  Array.from(
    { length: 8 },
    (_, x) =>
      Math.cos(((2 * x + 1) * u * Math.PI) / 16) *
      (u === 0 ? Math.SQRT1_2 / 2 : 0.5),
  ),
);

// A small deterministic generator, so every run makes the same images.
function random(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// A picture with structure in every part: a gradient and a dozen soft coloured blobs.
function makeImage(seed, width, height) {
  const rnd = random(seed);
  const blobs = Array.from({ length: 12 }, () => ({
    x: rnd() * width,
    y: rnd() * height,
    radius: (0.08 + rnd() * 0.18) * Math.max(width, height),
    color: [rnd() * 255, rnd() * 255, rnd() * 255],
  }));
  const base = [rnd() * 255, rnd() * 255, rnd() * 255];
  const image = {
    width,
    height,
    r: new Float64Array(width * height),
    g: new Float64Array(width * height),
    b: new Float64Array(width * height),
  };
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const px = [0, 1, 2].map(
        (c) => base[c] * (0.4 + (0.6 * (x + y)) / (width + height)),
      );
      for (const blob of blobs) {
        const d2 = ((x - blob.x) ** 2 + (y - blob.y) ** 2) / blob.radius ** 2;
        const w = Math.exp(-d2);
        for (let c = 0; c < 3; c++) px[c] = px[c] * (1 - w) + blob.color[c] * w;
      }
      const i = y * width + x;
      image.r[i] = px[0];
      image.g[i] = px[1];
      image.b[i] = px[2];
    }
  }
  return image;
}

function solidImage(width, height, value) {
  const fill = () => new Float64Array(width * height).fill(value);
  return { width, height, r: fill(), g: fill(), b: fill() };
}

const clamp255 = (v) => Math.max(0, Math.min(255, v));
const brighten = (image, factor) => ({
  ...image,
  r: image.r.map((v) => clamp255(v * factor)),
  g: image.g.map((v) => clamp255(v * factor)),
  b: image.b.map((v) => clamp255(v * factor)),
});
// Halves each side by averaging 2 x 2 pixels.
function halve(image) {
  const width = Math.ceil(image.width / 2);
  const height = Math.ceil(image.height / 2);
  const half = (plane) => {
    const out = new Float64Array(width * height);
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++) {
        let sum = 0;
        for (const [dx, dy] of [
          [0, 0],
          [1, 0],
          [0, 1],
          [1, 1],
        ]) {
          const sx = Math.min(image.width - 1, 2 * x + dx);
          const sy = Math.min(image.height - 1, 2 * y + dy);
          sum += plane[sy * image.width + sx];
        }
        out[y * width + x] = sum / 4;
      }
    return out;
  };
  return {
    width,
    height,
    r: half(image.r),
    g: half(image.g),
    b: half(image.b),
  };
}

// The reference hash, computed from the pixels (not from any JPEG): luma averaged over a 9 x 8
// grid, bit set when a cell is brighter than its right neighbour, 16 hex characters.
function referenceHash(image) {
  const luma = (i) =>
    0.299 * image.r[i] + 0.587 * image.g[i] + 0.114 * image.b[i];
  const cell = (gx, gy) => {
    let sum = 0;
    let count = 0;
    for (
      let y = Math.floor((gy * image.height) / 8);
      y < Math.floor(((gy + 1) * image.height) / 8);
      y++
    )
      for (
        let x = Math.floor((gx * image.width) / 9);
        x < Math.floor(((gx + 1) * image.width) / 9);
        x++
      ) {
        sum += luma(y * image.width + x);
        count++;
      }
    return sum / count;
  };
  let bits = "";
  for (let gy = 0; gy < 8; gy++)
    for (let gx = 0; gx < 8; gx++)
      bits += cell(gx, gy) > cell(gx + 1, gy) ? "1" : "0";
  let hex = "";
  for (let i = 0; i < 64; i += 4)
    hex += parseInt(bits.slice(i, i + 4), 2).toString(16);
  return hex;
}
const hammingDistance = (a, b) => {
  let x = BigInt(`0x${a}`) ^ BigInt(`0x${b}`);
  let count = 0;
  for (; x > 0n; x >>= 1n) count += Number(x & 1n);
  return count;
};

function bitWriter() {
  const bytes = [];
  let buffer = 0;
  let count = 0;
  return {
    bytes,
    write(value, bits) {
      for (let i = bits - 1; i >= 0; i--) {
        buffer = (buffer << 1) | ((value >> i) & 1);
        if (++count === 8) {
          bytes.push(buffer);
          if (buffer === 0xff) bytes.push(0);
          buffer = 0;
          count = 0;
        }
      }
    },
    flush() {
      while (count !== 0) this.write(1, 1);
    },
  };
}

const bitLength = (v) => (v === 0 ? 0 : Math.floor(Math.log2(Math.abs(v))) + 1);
const scaledTable = (table, quality) => {
  const scale = quality < 50 ? 5000 / quality : 200 - 2 * quality;
  // Zigzag order, as stored in the file.
  return ZIGZAG.map((n) =>
    Math.max(1, Math.min(255, Math.floor((table[n] * scale + 50) / 100))),
  );
};

// Quantised coefficients (zigzag order) of every 8 x 8 block of a plane, in raster order of
// blocks; samples beyond the edge repeat the edge.
function planeBlocks(plane, width, height, quant) {
  const blocksX = Math.ceil(width / 8);
  const blocksY = Math.ceil(height / 8);
  const blocks = [];
  for (let by = 0; by < blocksY; by++)
    for (let bx = 0; bx < blocksX; bx++) {
      const sample = (x, y) =>
        plane[
          Math.min(height - 1, by * 8 + y) * width +
            Math.min(width - 1, bx * 8 + x)
        ] - 128;
      const rows = Array.from({ length: 8 }, (_, y) =>
        Array.from({ length: 8 }, (_, u) => {
          let sum = 0;
          for (let x = 0; x < 8; x++) sum += sample(x, y) * COS[u][x];
          return sum;
        }),
      );
      const coefficients = new Array(64);
      for (let v = 0; v < 8; v++)
        for (let u = 0; u < 8; u++) {
          let sum = 0;
          for (let y = 0; y < 8; y++) sum += rows[y][u] * COS[v][y];
          const zigzagIndex = ZIGZAG.indexOf(v * 8 + u);
          coefficients[zigzagIndex] = Math.round(sum / quant[zigzagIndex]);
        }
      blocks.push(coefficients);
    }
  return { blocks, blocksX, blocksY };
}

function writeDc(writer, coefficient, previous) {
  const diff = coefficient - previous;
  const size = bitLength(diff);
  writer.write(size, 4);
  if (size > 0) writer.write(diff > 0 ? diff : diff + (1 << size) - 1, size);
}
function writeAc(writer, coefficients, from, to) {
  let run = 0;
  for (let k = from; k <= to; k++) {
    const v = coefficients[k];
    if (v === 0) {
      run++;
      continue;
    }
    while (run > 15) {
      writer.write(AC_CODE.get(0xf0), 8);
      run -= 16;
    }
    const size = bitLength(v);
    writer.write(AC_CODE.get((run << 4) | size), 8);
    writer.write(v > 0 ? v : v + (1 << size) - 1, size);
    run = 0;
  }
  if (run > 0) writer.write(AC_CODE.get(0x00), 8);
}

const segment = (marker, body) => [
  0xff,
  marker,
  (body.length + 2) >> 8,
  (body.length + 2) & 255,
  ...body,
];

// options: quality (default 90), subsample (4:2:0, default true), progressive (4:4:4 only).
function encodeJpeg(
  image,
  { quality = 90, subsample = true, progressive = false } = {},
) {
  const { width, height } = image;
  if (progressive) subsample = false;
  const y = new Float64Array(width * height);
  const cb = new Float64Array(width * height);
  const cr = new Float64Array(width * height);
  for (let i = 0; i < y.length; i++) {
    const [r, g, b] = [image.r[i], image.g[i], image.b[i]];
    y[i] = 0.299 * r + 0.587 * g + 0.114 * b;
    cb[i] = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
    cr[i] = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;
  }
  const chromaWidth = subsample ? Math.ceil(width / 2) : width;
  const chromaHeight = subsample ? Math.ceil(height / 2) : height;
  const reduce = (plane) => {
    if (!subsample) return plane;
    const out = new Float64Array(chromaWidth * chromaHeight);
    for (let yy = 0; yy < chromaHeight; yy++)
      for (let xx = 0; xx < chromaWidth; xx++) {
        let sum = 0;
        for (const [dx, dy] of [
          [0, 0],
          [1, 0],
          [0, 1],
          [1, 1],
        ])
          sum +=
            plane[
              Math.min(height - 1, 2 * yy + dy) * width +
                Math.min(width - 1, 2 * xx + dx)
            ];
        out[yy * chromaWidth + xx] = sum / 4;
      }
    return out;
  };
  const lumaQuant = scaledTable(LUMA_Q, quality);
  const chromaQuant = scaledTable(CHROMA_Q, quality);
  const planes = [
    {
      ...planeBlocks(y, width, height, lumaQuant),
      h: subsample ? 2 : 1,
      v: subsample ? 2 : 1,
    },
    {
      ...planeBlocks(reduce(cb), chromaWidth, chromaHeight, chromaQuant),
      h: 1,
      v: 1,
    },
    {
      ...planeBlocks(reduce(cr), chromaWidth, chromaHeight, chromaQuant),
      h: 1,
      v: 1,
    },
  ];

  const out = [0xff, 0xd8];
  out.push(...segment(0xdb, [0, ...lumaQuant, 1, ...chromaQuant]));
  out.push(
    ...segment(progressive ? 0xc2 : 0xc0, [
      8,
      height >> 8,
      height & 255,
      width >> 8,
      width & 255,
      3,
      1,
      planes[0].h * 16 + planes[0].v,
      0,
      2,
      0x11,
      1,
      3,
      0x11,
      1,
    ]),
  );
  const dcCounts = new Array(16).fill(0);
  dcCounts[3] = 12;
  const acCounts = new Array(16).fill(0);
  acCounts[7] = AC_SYMBOLS.length;
  out.push(
    ...segment(0xc4, [
      0x00,
      ...dcCounts,
      ...Array.from({ length: 12 }, (_, i) => i),
    ]),
  );
  out.push(...segment(0xc4, [0x10, ...acCounts, ...AC_SYMBOLS]));

  const scanHeader = (components, ss, se) =>
    segment(0xda, [
      components.length,
      ...components.flatMap((c) => [c, 0x00]),
      ss,
      se,
      0,
    ]);
  const mcusX = Math.ceil(width / (subsample ? 16 : 8));
  const mcusY = Math.ceil(height / (subsample ? 16 : 8));

  if (!progressive) {
    out.push(...scanHeader([1, 2, 3], 0, 63));
    const writer = bitWriter();
    const previous = [0, 0, 0];
    for (let my = 0; my < mcusY; my++)
      for (let mx = 0; mx < mcusX; mx++)
        planes.forEach((plane, c) => {
          for (let by = 0; by < plane.v; by++)
            for (let bx = 0; bx < plane.h; bx++) {
              const block =
                plane.blocks[
                  (my * plane.v + by) * plane.blocksX + mx * plane.h + bx
                ];
              writeDc(writer, block[0], previous[c]);
              previous[c] = block[0];
              writeAc(writer, block, 1, 63);
            }
        });
    writer.flush();
    for (const byte of writer.bytes) out.push(byte);
  } else {
    // Scan 1: the DC coefficients of all components. Then one scan of AC coefficients per
    // component (spectral selection, no successive approximation).
    out.push(...scanHeader([1, 2, 3], 0, 0));
    let writer = bitWriter();
    const previous = [0, 0, 0];
    for (let b = 0; b < planes[0].blocks.length; b++)
      planes.forEach((plane, c) => {
        writeDc(writer, plane.blocks[b][0], previous[c]);
        previous[c] = plane.blocks[b][0];
      });
    writer.flush();
    for (const byte of writer.bytes) out.push(byte);
    planes.forEach((plane, c) => {
      out.push(...scanHeader([c + 1], 1, 63));
      writer = bitWriter();
      for (const block of plane.blocks) writeAc(writer, block, 1, 63);
      writer.flush();
      for (const byte of writer.bytes) out.push(byte);
    });
  }
  out.push(0xff, 0xd9);
  return Buffer.from(out);
}

function encodePng(image) {
  const { width, height } = image;
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let yy = 0; yy < height; yy++)
    for (let xx = 0; xx < width; xx++) {
      const i = yy * width + xx;
      const o = yy * (width * 3 + 1) + 1 + xx * 3;
      raw[o] = Math.round(image.r[i]);
      raw[o + 1] = Math.round(image.g[i]);
      raw[o + 2] = Math.round(image.b[i]);
    }
  const chunk = (type, data) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(Buffer.concat([Buffer.from(type), data])));
    return Buffer.concat([length, Buffer.from(type), data, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", zlib.deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const users = [];
const submissionIds = [];
const objectPaths = [];
const failingPaths = [];
let itemId;

async function makeUser(label, role) {
  const email = `e2e-photos-${label}-${randomUUID()}@example.com`;
  const made = await post("/auth/v1/admin/users", service, {
    email,
    password: PASSWORD,
    email_confirm: true,
  });
  assert.equal(made.status, 200, made.text);
  const user = { id: made.json.id, email, headers: {} };
  users.push(user);
  if (role) {
    const res = await call(`/rest/v1/profiles?id=eq.${user.id}`, {
      method: "PATCH",
      headers: { ...service, ...JSON_TYPE },
      body: JSON.stringify({ role }),
    });
    assert.equal(res.status, 204, res.text);
  }
  const token = await post(
    "/auth/v1/token?grant_type=password",
    { apikey: ANON_KEY },
    { email, password: PASSWORD },
  );
  assert.equal(token.status, 200, token.text);
  user.headers = {
    apikey: ANON_KEY,
    Authorization: `Bearer ${token.json.access_token}`,
  };
  return user;
}

// Uploads as the buyer to <uid>/<uuid>.<ext> and returns the path.
async function upload(user, bytes, { ext = "jpg", type = "image/jpeg" } = {}) {
  const path = `${user.id}/${randomUUID()}.${ext}`;
  objectPaths.push(path);
  const res = await call(objectUrl(path), {
    method: "POST",
    headers: { ...user.headers, "content-type": type },
    body: bytes,
  });
  assert.equal(res.status, 200, res.text);
  return path;
}

// Inserts a submission through PostgREST as the buyer; returns its id.
async function submit(
  user,
  path,
  { capturedAt = new Date(), mode = "makola" } = {},
) {
  const id = randomUUID();
  submissionIds.push(id);
  const res = await call("/rest/v1/purchase_submissions", {
    method: "POST",
    headers: { ...user.headers, ...JSON_TYPE, Prefer: "return=minimal" },
    body: JSON.stringify({
      id,
      mode,
      item_id: itemId,
      quantity: 10,
      unit_cost: 100,
      total_paid: mode === "makola" ? 1000 : null,
      photo_path: path,
      buyer_id: user.id,
      captured_at: capturedAt.toISOString(),
    }),
  });
  assert.equal(res.status, 201, res.text);
  return id;
}

const rest = async (query) => {
  const res = await call(`/rest/v1/${query}`, { headers: service });
  assert.equal(res.status, 200, res.text);
  return res.json;
};
const photoRow = async (path) =>
  (
    await rest(`purchase_photos?path=eq.${encodeURIComponent(path)}&select=*`)
  )[0];
const submissionRow = async (id) =>
  (await rest(`purchase_submissions?id=eq.${id}&select=*`))[0];
const flagsOf = (id) =>
  rest(`flags?type=eq.photo_suspect&reference_id=eq.${id}&select=*`);
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

// One call of the function with the service key.
async function sweep(headers = service) {
  const res = await call("/functions/v1/photo-integrity", {
    method: "POST",
    headers,
  });
  return res;
}
async function sweepOk() {
  const res = await sweep();
  assert.equal(res.status, 200, res.text);
  return res.json;
}
// Calls until nothing is hashed or failed any more.
async function sweepUntilQuiet() {
  for (let i = 0; i < 200; i++) {
    const out = await sweepOk();
    if (out.hashed === 0 && out.failed === 0) return;
  }
  assert.fail("the function never went quiet");
}

before(async () => {
  // Leftovers of other runs, for example photos that `pnpm test:storage` uploaded and removed.
  await sweepUntilQuiet();
  const admin = await makeUser("admin", "admin");
  itemId = randomUUID();
  const item = await post(
    "/rest/v1/items",
    { ...service, Prefer: "return=representation" },
    {
      id: itemId,
      name: `e2e photos ${randomUUID()}`,
      unit: "1 pc",
      created_by: admin.id,
    },
  );
  assert.equal(item.status, 201, item.text);
});

after(async () => {
  // Keep this run's failing rows from counting as failures in the next run.
  for (const path of failingPaths) {
    const row = await photoRow(path);
    for (let i = row?.hash_attempts ?? 10; i < 10; i++) {
      await post("/rest/v1/rpc/record_purchase_photo_failure", service, {
        p_path: path,
        p_error: "e2e cleanup",
      });
    }
  }
  const ids = submissionIds;
  for (let i = 0; i < ids.length; i += 50) {
    await call(
      `/rest/v1/purchase_submissions?id=in.(${ids.slice(i, i + 50).join(",")})`,
      { method: "DELETE", headers: service },
    );
  }
  const paths = [...new Set(objectPaths)];
  for (let i = 0; i < paths.length; i += 100) {
    await call(`/storage/v1/object/${BUCKET}`, {
      method: "DELETE",
      headers: { ...service, ...JSON_TYPE },
      body: JSON.stringify({ prefixes: paths.slice(i, i + 100) }),
    });
  }
  if (itemId) {
    await call(`/rest/v1/items?id=eq.${itemId}`, {
      method: "DELETE",
      headers: service,
    });
  }
  for (const user of users) {
    await call(`/auth/v1/admin/users/${user.id}`, {
      method: "DELETE",
      headers: service,
    });
  }
});

describe("who may call the function", () => {
  test("a Buyer token, the anon key and no header are rejected and a pending photo stays pending", async () => {
    const buyer = await makeUser("auth-buyer", "buyer");
    const path = await upload(buyer, randomBytes(200));
    const before = await photoRow(path);
    assert.equal(before.sha256, null);

    const asBuyer = await sweep(buyer.headers);
    assert.equal(asBuyer.status, 403, asBuyer.text);
    assert.deepEqual(asBuyer.json, { error: "service role only" });
    const asAnon = await sweep(anon);
    assert.equal(asAnon.status, 403, asAnon.text);
    assert.deepEqual(asAnon.json, { error: "service role only" });
    const noHeader = await sweep({});
    assert.equal(noHeader.status, 401, noHeader.text);

    const after = await photoRow(path);
    assert.equal(after.sha256, null, "the photo is still pending");
    assert.equal(after.hash_attempts, 0);
  });

  test("a GET is 405", async () => {
    const res = await call("/functions/v1/photo-integrity", {
      method: "GET",
      headers: service,
    });
    assert.equal(res.status, 405, res.text);
  });
});

describe("hashing and the duplicate rule", () => {
  test("the same bytes under two paths by two buyers: the second submission gets one duplicate flag", async () => {
    const buyer1 = await makeUser("dup-1", "buyer");
    const buyer2 = await makeUser("dup-2", "buyer");
    const bytes = randomBytes(4096);
    const path1 = await upload(buyer1, bytes);
    const first = await submit(buyer1, path1);
    const path2 = await upload(buyer2, bytes);
    const second = await submit(buyer2, path2);
    await sweepUntilQuiet();

    assert.equal((await flagsOf(first)).length, 0, "the first is not flagged");
    const flags = await flagsOf(second);
    assert.equal(flags.length, 1);
    assert.equal(flags[0].status, "open");
    assert.deepEqual(flags[0].details.reasons, ["duplicate_hash"]);
    assert.equal(flags[0].details.earlier_submission_id, first);
    assert.equal(flags[0].details.earlier_photo_path, path1);
    assert.equal(flags[0].details.sha256, sha256(bytes));
  });

  test("the stored hash equals the SHA-256 of the exact uploaded bytes, and different bytes give no flag", async () => {
    const buyer = await makeUser("hash", "buyer");
    const bytesA = randomBytes(1500);
    const bytesB = randomBytes(1500);
    const pathA = await upload(buyer, bytesA);
    const pathB = await upload(buyer, bytesB);
    const a = await submit(buyer, pathA);
    const b = await submit(buyer, pathB);
    await sweepUntilQuiet();

    assert.equal((await photoRow(pathA)).sha256, sha256(bytesA));
    assert.equal((await photoRow(pathB)).sha256, sha256(bytesB));
    assert.notEqual(sha256(bytesA), sha256(bytesB));
    assert.equal((await flagsOf(a)).length, 0);
    assert.equal((await flagsOf(b)).length, 0);
  });
});

describe("the time gap rule", () => {
  test("25 hours before now is flagged, 1 hour before is not", async () => {
    const buyer = await makeUser("gap", "buyer");
    const oldPath = await upload(buyer, randomBytes(300));
    const old = await submit(buyer, oldPath, {
      capturedAt: new Date(Date.now() - 25 * HOUR),
    });
    const freshPath = await upload(buyer, randomBytes(300));
    const fresh = await submit(buyer, freshPath, {
      capturedAt: new Date(Date.now() - HOUR),
    });
    await sweepUntilQuiet();

    const flags = await flagsOf(old);
    assert.equal(flags.length, 1);
    assert.deepEqual(flags[0].details.reasons, ["time_gap"]);
    assert.ok(Math.abs(flags[0].details.gap_seconds - 25 * 3600) < 60);
    assert.equal((await flagsOf(fresh)).length, 0);
  });

  test("a duplicate with an old capture time gets one flag with both reasons", async () => {
    const buyer1 = await makeUser("both-1", "buyer");
    const buyer2 = await makeUser("both-2", "buyer");
    const bytes = randomBytes(700);
    const first = await submit(buyer1, await upload(buyer1, bytes));
    const second = await submit(buyer2, await upload(buyer2, bytes), {
      capturedAt: new Date(Date.now() - 48 * HOUR),
    });
    await sweepUntilQuiet();

    assert.equal((await flagsOf(first)).length, 0);
    const flags = await flagsOf(second);
    assert.equal(flags.length, 1);
    assert.deepEqual(flags[0].details.reasons, ["duplicate_hash", "time_gap"]);
    assert.equal(flags[0].details.earlier_submission_id, first);
  });
});

describe("arrival order, retries and Melchior", () => {
  test("a submission inserted before its upload and one inserted after both end up checked", async () => {
    const buyer = await makeUser("order", "buyer");
    // Submission first: the path does not exist yet.
    const pathBefore = `${buyer.id}/${randomUUID()}.jpg`;
    const before = await submit(buyer, pathBefore);
    assert.equal((await submissionRow(before)).photo_checked_at, null);
    objectPaths.push(pathBefore);
    const up = await call(objectUrl(pathBefore), {
      method: "POST",
      headers: { ...buyer.headers, "content-type": "image/jpeg" },
      body: randomBytes(256),
    });
    assert.equal(up.status, 200, up.text);
    assert.equal((await submissionRow(before)).photo_checked_at, null);
    // Upload first, hashed, then the submission.
    const pathAfter = await upload(buyer, randomBytes(256));
    await sweepUntilQuiet();
    const after = await submit(buyer, pathAfter);

    assert.notEqual((await submissionRow(after)).photo_checked_at, null);
    await sweepUntilQuiet();
    assert.notEqual((await submissionRow(before)).photo_checked_at, null);
  });

  test("a second call changes nothing", async () => {
    const buyer = await makeUser("idem", "buyer");
    const path = await upload(buyer, randomBytes(512));
    const id = await submit(buyer, path, {
      capturedAt: new Date(Date.now() - 30 * HOUR),
    });
    const first = await sweepOk();
    assert.equal(first.hashed, 1);
    assert.equal(first.failed, 0);
    const snapshot = async () =>
      JSON.stringify([
        await photoRow(path),
        await submissionRow(id),
        await flagsOf(id),
      ]);
    const state = await snapshot();
    assert.equal((await flagsOf(id)).length, 1);

    assert.deepEqual(await sweepOk(), { hashed: 0, failed: 0, checked: 0 });
    assert.equal(await snapshot(), state);
  });

  test("a Melchior submission (no photo_path) is not processed", async () => {
    const buyer = await makeUser("melchior", "buyer");
    const id = await submit(buyer, null, {
      mode: "melchior",
      capturedAt: new Date(0),
    });
    const out = await sweepOk();
    assert.equal(out.failed, 0);
    assert.equal((await submissionRow(id)).photo_checked_at, null);
    assert.equal((await flagsOf(id)).length, 0);
  });
});

describe("failures", () => {
  test("a photo deleted before it was hashed counts as failed, every call", async () => {
    const buyer = await makeUser("gone", "buyer");
    const path = await upload(buyer, randomBytes(128));
    failingPaths.push(path);
    const del = await call(objectUrl(path), {
      method: "DELETE",
      headers: service,
    });
    assert.equal(del.status, 200, del.text);

    const first = await sweepOk();
    assert.deepEqual(first, { hashed: 0, failed: 1, checked: 0 });
    let row = await photoRow(path);
    assert.equal(row.hash_attempts, 1);
    assert.equal(row.sha256, null);
    assert.ok(row.last_error && row.last_error.length > 0);

    const second = await sweepOk();
    assert.deepEqual(second, { hashed: 0, failed: 1, checked: 0 });
    row = await photoRow(path);
    assert.equal(row.hash_attempts, 2);
  });
});

// ---------------------------------------------------------------------------------------
// Near duplicates (#57)
// ---------------------------------------------------------------------------------------
// Calls the function until it is quiet and returns the totals of all calls.
async function sweepTotals() {
  const total = { hashed: 0, failed: 0 };
  for (let i = 0; i < 200; i++) {
    const out = await sweepOk();
    total.hashed += out.hashed;
    total.failed += out.failed;
    if (out.hashed === 0 && out.failed === 0) return total;
  }
  assert.fail("the function never went quiet");
}

// Uploads, submits as the same buyer and returns { path, id }.
async function uploadAndSubmit(user, bytes, options) {
  const path = await upload(user, bytes, options);
  return { path, id: await submit(user, path) };
}

describe("near duplicates", () => {
  const variants = [
    [
      "re-saved at JPEG quality 50",
      (image) => encodeJpeg(image, { quality: 50 }),
    ],
    ["halved in size", (image) => encodeJpeg(halve(image))],
    ["10 percent brighter", (image) => encodeJpeg(brighten(image, 1.1))],
  ];

  variants.forEach(([name, makeVariant], index) => {
    test(`the same photo ${name} gets one near_duplicate flag naming the first`, async () => {
      const buyer1 = await makeUser(`near-${index}-1`, "buyer");
      const buyer2 = await makeUser(`near-${index}-2`, "buyer");
      const image = makeImage(1000 + index, 250, 187);
      const original = encodeJpeg(image);
      const edited = makeVariant(image);
      assert.notEqual(sha256(original), sha256(edited), "the bytes differ");

      const first = await uploadAndSubmit(buyer1, original);
      const second = await uploadAndSubmit(buyer2, edited);
      await sweepUntilQuiet();

      // The stored hash is the hash of the picture: it is within 3 bits of one computed from
      // the pixels by a separate routine, not just equal to the other photo's hash.
      const stored = (await photoRow(first.path)).phash;
      assert.match(stored, /^[0-9a-f]{16}$/);
      assert.ok(hammingDistance(stored, referenceHash(image)) <= 3, stored);
      assert.equal((await photoRow(second.path)).phash_skipped, null);

      assert.equal((await flagsOf(first.id)).length, 0);
      const flags = await flagsOf(second.id);
      assert.equal(flags.length, 1);
      assert.equal(flags[0].status, "open");
      assert.deepEqual(flags[0].details.reasons, ["near_duplicate"]);
      assert.equal(flags[0].details.near_earlier_submission_id, first.id);
      assert.equal(flags[0].details.near_earlier_photo_path, first.path);
      assert.ok(Number.isInteger(flags[0].details.hamming_distance));
      assert.ok(flags[0].details.hamming_distance <= 5);
      assert.equal(flags[0].details.earlier_submission_id, undefined);
    });
  });

  test("two unrelated photos give no flag", async () => {
    const buyer = await makeUser("near-unrelated", "buyer");
    const a = await uploadAndSubmit(
      buyer,
      encodeJpeg(makeImage(2001, 250, 187)),
    );
    const b = await uploadAndSubmit(
      buyer,
      encodeJpeg(makeImage(2002, 250, 187)),
    );
    await sweepUntilQuiet();
    assert.ok((await photoRow(a.path)).phash);
    assert.ok((await photoRow(b.path)).phash);
    assert.notEqual(
      (await photoRow(a.path)).phash,
      (await photoRow(b.path)).phash,
    );
    assert.equal((await flagsOf(a.id)).length, 0);
    assert.equal((await flagsOf(b.id)).length, 0);
  });

  test("the same photo with a different subsampling and size is still found", async () => {
    const buyer = await makeUser("near-444", "buyer");
    const image = makeImage(2003, 256, 192);
    const a = await uploadAndSubmit(
      buyer,
      encodeJpeg(image, { subsample: false }),
    );
    const b = await uploadAndSubmit(
      buyer,
      encodeJpeg(halve(image), { quality: 70 }),
    );
    await sweepUntilQuiet();
    const flags = await flagsOf(b.id);
    assert.equal(flags.length, 1);
    assert.equal(flags[0].details.near_earlier_submission_id, a.id);
  });

  test("a progressive JPEG and a PNG upload cleanly, are skipped as unsupported, and an exact repeat of the PNG is a duplicate", async () => {
    const buyer1 = await makeUser("near-unsupported-1", "buyer");
    const buyer2 = await makeUser("near-unsupported-2", "buyer");
    const image = makeImage(3001, 128, 96);
    const progressive = encodeJpeg(image, { progressive: true });
    const png = encodePng(image);
    const png1 = await uploadAndSubmit(buyer1, png, {
      ext: "png",
      type: "image/png",
    });
    const jpg = await uploadAndSubmit(buyer1, progressive);
    const png2 = await uploadAndSubmit(buyer2, png, {
      ext: "png",
      type: "image/png",
    });
    const totals = await sweepTotals();
    assert.equal(totals.failed, 0, "nothing failed");
    assert.ok(totals.hashed >= 3, "all three count as hashed");

    for (const [item, bytes] of [
      [png1, png],
      [jpg, progressive],
      [png2, png],
    ]) {
      const row = await photoRow(item.path);
      assert.equal(row.sha256, sha256(bytes));
      assert.equal(row.phash, null);
      assert.equal(row.phash_skipped, "unsupported");
      assert.notEqual((await submissionRow(item.id)).photo_checked_at, null);
    }
    assert.equal((await flagsOf(png1.id)).length, 0);
    assert.equal((await flagsOf(jpg.id)).length, 0);
    const flags = await flagsOf(png2.id);
    assert.equal(flags.length, 1);
    assert.deepEqual(flags[0].details.reasons, ["duplicate_hash"]);
    assert.equal(flags[0].details.earlier_submission_id, png1.id);
  });

  test("solid black and solid white images are flat and never flagged, not even against each other", async () => {
    const buyer = await makeUser("near-flat", "buyer");
    const items = [
      await uploadAndSubmit(buyer, encodeJpeg(solidImage(64, 64, 0))),
      await uploadAndSubmit(buyer, encodeJpeg(solidImage(96, 80, 0))),
      await uploadAndSubmit(buyer, encodeJpeg(solidImage(64, 64, 255))),
      await uploadAndSubmit(buyer, encodeJpeg(solidImage(96, 80, 255))),
    ];
    await sweepUntilQuiet();
    for (const item of items) {
      const row = await photoRow(item.path);
      assert.equal(row.phash, null);
      assert.equal(row.phash_skipped, "flat");
      assert.notEqual((await submissionRow(item.id)).photo_checked_at, null);
      assert.equal((await flagsOf(item.id)).length, 0);
    }
  });

  test("a truncated JPEG and bytes that are no image are unreadable but still hashed", async () => {
    const buyer = await makeUser("near-unreadable", "buyer");
    const whole = encodeJpeg(makeImage(4001, 250, 187));
    const truncated = whole.subarray(0, Math.floor(whole.length * 0.6));
    const garbage = randomBytes(3000);
    const a = await uploadAndSubmit(buyer, truncated);
    const b = await uploadAndSubmit(buyer, garbage);
    const totals = await sweepTotals();
    assert.equal(totals.failed, 0);
    for (const [item, bytes] of [
      [a, truncated],
      [b, garbage],
    ]) {
      const row = await photoRow(item.path);
      assert.equal(row.sha256, sha256(bytes));
      assert.equal(row.phash, null);
      assert.equal(row.phash_skipped, "unreadable");
    }
  });

  test("a photo hashed before the near-duplicate hash existed is swept again and gets its phash; a second call changes nothing", async () => {
    const buyer = await makeUser("near-legacy", "buyer");
    const bytes = encodeJpeg(makeImage(5001, 250, 187));
    const item = await uploadAndSubmit(buyer, bytes);
    // As if hashed by the version before #57: sha256 stored, no phash decision.
    const stored = await post(
      "/rest/v1/rpc/record_purchase_photo_hash",
      service,
      {
        p_path: item.path,
        p_sha256: sha256(bytes),
      },
    );
    assert.ok([200, 204].includes(stored.status), stored.text);
    assert.equal((await photoRow(item.path)).phash, null);
    assert.equal(
      (await submissionRow(item.id)).photo_checked_at,
      null,
      "the check waits for the phash",
    );

    const first = await sweepOk();
    assert.equal(first.hashed, 1);
    assert.equal(first.failed, 0);
    const row = await photoRow(item.path);
    assert.match(row.phash, /^[0-9a-f]{16}$/);
    assert.notEqual((await submissionRow(item.id)).photo_checked_at, null);

    const snapshot = async () =>
      JSON.stringify([
        await photoRow(item.path),
        await submissionRow(item.id),
        await flagsOf(item.id),
      ]);
    const state = await snapshot();
    assert.deepEqual(await sweepOk(), { hashed: 0, failed: 0, checked: 0 });
    assert.equal(await snapshot(), state);
  });

  test("a photo of the upload limit (about 5 MB) is processed in one call", async () => {
    const buyer = await makeUser("near-big", "buyer");
    const image = makeImage(6001, 1520, 1120);
    const noise = random(77);
    for (const plane of [image.r, image.g, image.b])
      for (let i = 0; i < plane.length; i++)
        plane[i] = clamp255(plane[i] + (noise() - 0.5) * 120);
    const bytes = encodeJpeg(image, { quality: 92, subsample: false });
    assert.ok(
      bytes.length > 4.5 * 1024 * 1024 && bytes.length <= 5242880,
      `${bytes.length} bytes`,
    );
    const item = await uploadAndSubmit(buyer, bytes);
    await sweepUntilQuiet(); // anything else that is pending, so the timed call has one photo
    const again = await uploadAndSubmit(
      buyer,
      Buffer.concat([bytes, Buffer.from([0])]),
    );
    const started = performance.now();
    const out = await sweepOk();
    const elapsed = Math.round(performance.now() - started);
    console.log(`# ${bytes.length} byte photo: one call took ${elapsed} ms`);
    assert.deepEqual([out.hashed, out.failed], [1, 0]);
    assert.match((await photoRow(item.path)).phash, /^[0-9a-f]{16}$/);
    assert.match((await photoRow(again.path)).phash, /^[0-9a-f]{16}$/);
  });
});
