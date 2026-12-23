import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const [schema, migration, sleeveMigration, dialog, actions, data, page, pdfRoute, pdf, planDialog] = await Promise.all([
  readFile(new URL("../prisma/schema.prisma", import.meta.url), "utf8"),
  readFile(new URL("../prisma/migrations/20261126010000_purchase_order_item_sample/migration.sql", import.meta.url), "utf8"),
  readFile(new URL("../prisma/migrations/20261205000000_purchase_order_item_sample_sleeve/migration.sql", import.meta.url), "utf8"),
  readFile(new URL("../components/crm/penjahit-plan-section.tsx", import.meta.url), "utf8"),
  readFile(new URL("../app/actions/crm.ts", import.meta.url), "utf8"),
  readFile(new URL("../lib/crm/data.ts", import.meta.url), "utf8"),
  readFile(new URL("../app/(app)/crm/peluang/[id]/page.tsx", import.meta.url), "utf8"),
  readFile(new URL("../app/api/crm/purchase-order/[id]/pdf/route.ts", import.meta.url), "utf8"),
  readFile(new URL("../lib/crm/purchase-order-pdf.ts", import.meta.url), "utf8"),
  readFile(new URL("../components/crm/penjahit-plan-dialog.tsx", import.meta.url), "utf8"),
]);

test("sampel per produk tersimpan di DB dengan qty default 1", () => {
  assert.match(schema, /sampleQty\s+Int\s+@default\(1\)/);
  assert.match(schema, /sampleSize\s+String\?\s+@db\.VarChar\(40\)/);
  assert.match(migration, /ADD COLUMN IF NOT EXISTS "sampleQty" INTEGER NOT NULL DEFAULT 1/);
  assert.match(migration, /ADD COLUMN IF NOT EXISTS "sampleSize" VARCHAR\(40\)/);
});

test("section penjahit menyediakan QTY sample (number, 0 = tanpa sample) dan Ukuran sample (text) berisi nilai lama", () => {
  assert.match(dialog, /name={`sampleQty-\$\{item\.id\}`}/);
  assert.match(dialog, /name={`sampleSize-\$\{item\.id\}`}/);
  assert.match(dialog, /type="number"/);
  // QTY awal diturunkan dari simpanan: produk tanpa sample tersimpan tampil 0, bukan 1.
  assert.match(dialog, /min=\{0\}/);
  assert.match(dialog, /value=\{sampleQtyValue\(item\)\}/);
  assert.match(dialog, /hasStoredSample\(item\) \? item\.sampleQty \?\? 1 : 0/);
  assert.match(dialog, /defaultValue=\{storedSample\(item\)\.size\}/);
  assert.match(dialog, /defaultValue=\{item\.deadline \?\? ""\}/);
});

test("action menyimpan sampel apa adanya: semua field opsional, kosong dan terisi sebagian sah", () => {
  assert.match(actions, /formData\.get\(`sampleQty-\$\{item\.id\}`\)/);
  assert.match(actions, /formData\.get\(`sampleSize-\$\{item\.id\}`\)/);
  assert.match(actions, /qty < 0/);
  assert.match(actions, /bilangan bulat minimal 0/);
  assert.match(actions, /sampleQtys\.set\(item\.id, Math\.min\(qty, 9999\)\)/);
  assert.match(actions, /sampleSizes\.set\(item\.id, size \|\| null\)/);
  assert.match(actions, /sampleSleeves\.set\(item\.id, sleeve\)/);
  // Tidak ada lagi kewajiban kelengkapan: QTY > 0 tanpa ukuran/lengan, atau QTY 0 dengan keduanya terisi, tetap tersimpan.
  assert.doesNotMatch(actions, /wajib diisi bila QTY/);
  assert.doesNotMatch(actions, /wajib dipilih bila QTY/);
  assert.doesNotMatch(actions, /harus lebih dari 0 bila ukuran atau lengan diisi/);
  assert.match(actions, /sampleQty: sampleQtys\.get\(item\.id\)!/);
  assert.match(actions, /sampleSize: sampleSizes\.get\(item\.id\) \?\? null/);
  // Sampel ikut tersalin saat PO direvisi per identitas produk (bukan per posisi).
  assert.match(actions, /sampleQty: sourceById\.get\(item\.key\)\?\.sampleQty \?\? 0/);
  assert.match(actions, /sampleQty: previousItems\[position\]\?\.sampleQty \?\? 1/);
});

test("sampel sampai ke PDF dari query sampai props dialog", () => {
  assert.match(data, /sampleQty: true, sampleSize: true/);
  assert.match(page, /sampleQty: item\.sampleQty/);
  assert.match(page, /sampleSize: item\.sampleSize \?\? null/);
  assert.match(pdfRoute, /sampleQty: true, sampleSize: true/);
  assert.match(pdf, /sampleQty: number; sampleSize: string \| null/);
});

test("NOTE sampel hanya dicetak di PDF penjahit", () => {
  // Gerbang variant berada sebelum komposisi sampel, jadi varian customer kembali lebih awal.
  assert.ok(pdf.indexOf('if (variant !== "penjahit") return designNote;') < pdf.indexOf("SAMPLE SIZE ${sampleSize} JML"));
  assert.match(pdf, /const sampleNote = `SAMPLE SIZE \$\{sampleSize\} JML \$\{item\?\.sampleQty \?\? 1\}`/);
  assert.match(pdf, /return designNote \? `\$\{sampleNote\} \| \$\{designNote\}` : sampleNote/);
  // QTY 0 = tanpa sample: NOTE sampel tidak dicetak walau ukuran lama masih terisi.
  assert.match(pdf, /if \(!sampleSize \|\| \(item\?\.sampleQty \?\? 1\) <= 0\) return designNote;/);
  // NOTE dipakai dua jalur (size chart & aksesori) lewat helper yang sama.
  assert.match(pdf, /drawModelTable\(rows, noteFor\(item\), sampleFor\(item\)\)/);
  assert.match(pdf, /drawAccessoryTotal\(quantity, `JUMLAH PRODUK/);
});

test("isian sampel bebas urutan: ukuran & lengan selalu aktif, kelengkapan divalidasi saat submit", () => {
  assert.doesNotMatch(dialog, /htmlFor={`penjahit-sample-size-\$\{item\.id\}`} required/);
  assert.match(dialog, /name={`sampleSize-\$\{item\.id\}`}/);
  const input = dialog.slice(dialog.indexOf('name={`sampleSize-${item.id}`}'), dialog.indexOf('placeholder="Mis. M"'));
  assert.doesNotMatch(input, /required/);
  // Tidak ada gating disabled berdasarkan QTY — urutan pengisian tidak lagi menentukan field yang bisa diisi.
  assert.doesNotMatch(dialog, /disabled=\{!sampleEnabled\(item\)\}/);
  assert.match(dialog, /function sampleValidationError\(/);
  // Validasi client hanya menyisakan QTY bilangan bulat ≥ 0; ukuran/lengan tidak pernah mewajibkan apa pun.
  assert.match(dialog, /bilangan bulat minimal 0/);
  assert.doesNotMatch(dialog, /wajib diisi bila QTY/);
  assert.doesNotMatch(dialog, /wajib dipilih bila QTY/);
  assert.doesNotMatch(dialog, /harus lebih dari 0 bila ukuran atau lengan diisi/);
  // Kegagalan simpan tidak lagi dilempar ke error boundary halaman.
  assert.doesNotMatch(dialog, /throw error;/);
});

test("popup dialog penjahit tidak menjadi scroll container (modal tidak kosong putih saat field item bawah di-focus)", () => {
  // overflow-hidden pada popup masih bisa di-scroll programatik oleh focus/scrollIntoView
  // ke input item 3/4, menggeser seluruh isi keluar kotak popup. overflow-clip tidak bisa.
  assert.match(planDialog, /overflow-clip sm:max-w-3xl/);
  assert.doesNotMatch(planDialog, /gap-4 overflow-hidden/);
});

test("TOTAL baris NOTE dan total lengan = order + sampel hanya di PDF penjahit", () => {
  assert.match(pdf, /function sampleQtyFor\(item: PurchaseOrderPdfItem \| undefined\)/);
  assert.match(pdf, /if \(variant !== "penjahit" \|\| !item\?\.sampleSize\?\.trim\(\) \|\| \(item\.sampleQty \?\? 1\) <= 0\) return 0;/);
  // Sampel ikut dihitung di tabel: grand total NOTE dan sel/total ukuran sampel memuatnya.
  assert.match(pdf, /const grandTotal = rows\.reduce\(\(sum, row\) => sum \+ row\.quantity, 0\) \+ sampleQty/);
  assert.match(pdf, /function sampleFor\(item: PurchaseOrderPdfItem \| undefined\)/);
  assert.match(pdf, /const quantity = quantityFor\(size, sleeve\) \+ sampleExtra/);
  assert.match(pdf, /centeredText\(String\(total \+ columnSampleQty\)/);
  assert.match(pdf, /String\(quantity \+ sampleQty\)/);
  assert.match(pdf, /drawModelTable\(rows, noteFor\(data\.items\[0\]\), sampleFor\(data\.items\[0\]\)\)/);
  assert.match(pdf, /drawAccessoryTotal\(totalQuantity, null, noteFor\(data\.items\[0\]\), sampleQtyFor\(data\.items\[0\]\)\)/);
  // Sampel hanya masuk hitungan penjahit, bukan dokumen customer.
  assert.match(pdf, /if \(variant !== "penjahit" \|\| !size \|\| \(item\?\.sampleQty \?\? 1\) <= 0\) return null;/);
  // Angka grad total memakai ukuran font minimum yang sama dengan teks lain.
  assert.match(pdf, /widthOfTextAtSize\(String\(grandTotal\), MIN_FONT_SIZE\)/);
  assert.match(pdf, /String\(grandTotal\), \{[^\n]*size: MIN_FONT_SIZE/);
});

test("nama sample di roster penjahit disisipkan ke kelompok ukurannya, bukan baris terpisah di akhir", () => {
  assert.match(pdf, /const lastSame = entries\.map\(\(entry\) => normalizeGarmentSizeName\(entry\.size\)\)\.lastIndexOf\(sampleSize\)/);
  assert.match(pdf, /\.\.\.entries\.slice\(0, sampleInsertAt\),\s*\.\.\.sampleEntry,\s*\.\.\.entries\.slice\(sampleInsertAt\)\.map/);
  assert.doesNotMatch(pdf, /\[\.\.\.entries, \.\.\.sampleEntry\]/);
  // Baris sample memakai nomor posisinya; ID numerik sesudahnya bergeser satu, tanpa label SAMPLE.
  assert.match(pdf, /const sampleNumber = sampleInsertAt \+ 1;/);
  assert.match(pdf, /sampleEntry\[0\]\.memberId = String\(sampleNumber\)/);
  assert.match(pdf, /numeric >= sampleNumber \? \{ \.\.\.entry, memberId: String\(numeric \+ 1\) \}/);
  assert.doesNotMatch(pdf, /memberId: "SAMPLE"/);
});

test("teks NOTE dicetak bold hitam (bukan abu-abu)", () => {
  assert.equal((pdf.match(/font: bold, color: rgb\(0\.12, 0\.12, 0\.12\)/g) ?? []).length >= 2, true);
  assert.doesNotMatch(pdf, /noteText, \{[^}]*font: regular, color: rgb\(0\.28, 0\.28, 0\.28\)/);
});

test("lengan sample opsional dan menentukan baris tabel ukuran PDF penjahit bila dipilih", () => {
  assert.match(schema, /sampleSleeve\s+SleeveLength\?/);
  assert.match(sleeveMigration, /ADD COLUMN IF NOT EXISTS "sampleSleeve" "SleeveLength"/);
  // Select tanpa required HTML dan selalu aktif: opsi kosong bisa dipilih lagi untuk produk tanpa sampel.
  const select = dialog.slice(dialog.indexOf('name={`sampleSleeve-${item.id}`}'), dialog.indexOf("</NativeSelect>"));
  assert.doesNotMatch(select, /required/);
  assert.doesNotMatch(select, /disabled/);
  assert.match(select, /defaultValue=\{storedSample\(item\)\.sleeve\}/);
  assert.match(select, /<NativeSelectOption value="">Pilih lengan<\/NativeSelectOption>/);
  assert.match(select, /<NativeSelectOption value="PENDEK">Pendek<\/NativeSelectOption>/);
  assert.match(select, /<NativeSelectOption value="PANJANG">Panjang<\/NativeSelectOption>/);
  // Action hanya menerima dua pilihan (sisanya null) dan ikut tersalin saat revisi.
  assert.doesNotMatch(actions, /Lengan sample \$\{item\.name\} wajib dipilih/);
  assert.match(actions, /sampleSleeve: sampleSleeves\.get\(item\.id\)!/);
  assert.match(actions, /sampleSleeve: previousItems\[position\]\?\.sampleSleeve \?\? null/);
  assert.match(actions, /sampleSleeve: sourceById\.get\(item\.key\)\?\.sampleSleeve \?\? null/);
  assert.doesNotMatch(actions, /source\.items\[position\]/);
  // Sampel sampai ke PDF dari query sampai props dialog.
  assert.match(data, /sampleSize: true, sampleSleeve: true/);
  assert.match(page, /sampleSleeve: item\.sampleSleeve \?\? null/);
  assert.match(pdfRoute, /sampleSize: true, sampleSleeve: true/);
  assert.match(pdf, /sample\.sleeve \?\? \(\["PENDEK", "PANJANG"\] as const\)\.find/);
  assert.match(pdf, /return \{ size, qty: item\?\.sampleQty \?\? 1, sleeve: item\?\.sampleSleeve \?\? null \}/);
  // NOTE tidak berubah: lengan hanya menentukan baris tabel, bukan teks sampel.
  assert.match(pdf, /const sampleNote = `SAMPLE SIZE \$\{sampleSize\} JML \$\{item\?\.sampleQty \?\? 1\}`/);
});
