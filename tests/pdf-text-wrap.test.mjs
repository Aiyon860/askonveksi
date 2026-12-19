import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { PDFDocument, StandardFonts } from "pdf-lib";

import { MIN_FONT_SIZE, wrapPdfText } from "../lib/crm/pdf-typography.ts";

const doc = await PDFDocument.create();
const font = await doc.embedFont(StandardFonts.Helvetica);

test("wrapPdfText membungkus Variasi banyak warna ke baris baru tanpa memotong", () => {
  const value = "Variasi: B-094 (Biru tua), K-05 (Hitam), M-12 (Maroon), S-03 (Navy), W-01 (Putih)";
  const maxWidth = 150;
  const lines = wrapPdfText(value, font, MIN_FONT_SIZE, maxWidth);
  assert.ok(lines.length > 1, "teks panjang harus menjadi beberapa baris");
  for (const line of lines) {
    assert.ok(font.widthOfTextAtSize(line, MIN_FONT_SIZE) <= maxWidth, `baris terlalu lebar: ${line}`);
  }
  assert.equal(lines.join(" ").replace(/\s+/g, " "), value);
  assert.ok(!lines.some((line) => line.endsWith("...")), "tidak boleh dipotong dengan elipsis");
});

test("wrapPdfText memecah kata panjang tanpa spasi agar tetap di dalam kolom", () => {
  const value = "Merah,Hijau,Biru,Kuning,Hitam,Putih,Abu-abu,Ungu";
  const maxWidth = 90;
  const lines = wrapPdfText(value, font, MIN_FONT_SIZE, maxWidth);
  assert.ok(lines.length > 1);
  for (const line of lines) {
    assert.ok(font.widthOfTextAtSize(line, MIN_FONT_SIZE) <= maxWidth, `baris terlalu lebar: ${line}`);
  }
  assert.equal(lines.join(""), value);
});

test("sel header PDF PO membungkus bullet dan baris Variasi, bukan clipPdfText", async () => {
  const pdfSource = await readFile(new URL("../lib/crm/purchase-order-pdf.ts", import.meta.url), "utf8");
  assert.doesNotMatch(pdfSource, /clipPdfText\(safe\(cell\.footerLine\)/);
  assert.doesNotMatch(pdfSource, /clipPdfText\(safe\(item\), regular/);
  assert.match(pdfSource, /for \(const text of wrapPdfText\(safe\(cell\.footerLine\)/);
  assert.match(pdfSource, /wrapPdfText\(safe\(item\), regular, MIN_FONT_SIZE, textWidth\)/);
});
