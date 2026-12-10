import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import sharp from "sharp";

import { normalizePdfImage } from "../lib/crm/pdf-image.ts";

const [route, poForm, penjahitSection] = await Promise.all([
  readFile(new URL("../app/api/crm/purchase-order/[id]/pdf/route.ts", import.meta.url), "utf8"),
  readFile(new URL("../components/crm/purchase-order-form.tsx", import.meta.url), "utf8"),
  readFile(new URL("../components/crm/penjahit-plan-section.tsx", import.meta.url), "utf8"),
]);

async function pngWithSubject({ width, height, subjectWidth, subjectHeight }) {
  const subject = await sharp({
    create: { width: subjectWidth, height: subjectHeight, channels: 3, background: "#c81e1e" },
  })
    .png()
    .toBuffer();
  return sharp({ create: { width, height, channels: 3, background: "#ffffff" } })
    .composite([{ input: subject, left: Math.round((width - subjectWidth) / 2), top: Math.round((height - subjectHeight) / 2) }])
    .png()
    .toBuffer();
}

test("trim membuang margin putih gambar desain PO", async () => {
  const padded = await pngWithSubject({ width: 800, height: 1000, subjectWidth: 200, subjectHeight: 400 });
  const trimmed = await sharp(await normalizePdfImage(new Uint8Array(padded), { trim: true })).metadata();
  assert.equal(trimmed.width, 200);
  assert.equal(trimmed.height, 400);

  const untrimmed = await sharp(await normalizePdfImage(new Uint8Array(padded))).metadata();
  assert.equal(untrimmed.width, 800);
  assert.equal(untrimmed.height, 1000);
});

test("trim gagal pada gambar satu warna penuh lalu memakai gambar asli", async () => {
  const solid = await sharp({ create: { width: 600, height: 600, channels: 3, background: "#c81e1e" } }).png().toBuffer();
  const result = await sharp(await normalizePdfImage(new Uint8Array(solid), { trim: true })).metadata();
  assert.equal(result.width, 600);
  assert.equal(result.height, 600);
});

test("route PDF PO memakai trim untuk desain dan form menampilkan ukuran Canva", () => {
  assert.equal(route.match(/normalizePdfImage\(new Uint8Array\(await data\.arrayBuffer\(\)\), \{ trim: true \}\)/g)?.length, 2);
  // Logo brand tidak ikut di-trim.
  assert.match(route, /logoBytes = await normalizePdfImage\(new Uint8Array\(await data\.arrayBuffer\(\)\)\)/);
  assert.match(poForm, /2040×1600 px/);
  assert.match(penjahitSection, /1680×2400 px/);
});
