import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const [form, actions, correction, validation] = await Promise.all([
  readFile(new URL("../components/crm/purchase-order-form.tsx", import.meta.url), "utf8"),
  readFile(new URL("../app/actions/crm.ts", import.meta.url), "utf8"),
  readFile(new URL("../app/actions/purchase-order-correction.ts", import.meta.url), "utf8"),
  readFile(new URL("../lib/crm/validation.ts", import.meta.url), "utf8"),
]);

test("form PO menyediakan geser urutan produk via tombol atas/bawah dan pilih posisi", () => {
  assert.match(form, /function moveItem\(key: string, toIndex: number\)/);
  assert.match(form, /aria-label=\{`Pindahkan \$\{item\.name\.trim\(\) \|\| `produk \$\{index \+ 1\}`\} ke atas`\}/);
  assert.match(form, /aria-label=\{`Pindahkan \$\{item\.name\.trim\(\) \|\| `produk \$\{index \+ 1\}`\} ke bawah`\}/);
  assert.match(form, /moveItem\(item\.key, Number\(event\.currentTarget\.value\) - 1\)/);
  assert.match(form, /Posisi \{optionIndex \+ 1\}/);
  // Snapshot submisi gagal tidak boleh diterapkan ulang setelah urutan berubah.
  assert.match(form, /failedSubmissionRef\.current = null/);
});

test("kategori produk mengikuti produknya di semua posisi, header mengikuti produk pertama", () => {
  assert.doesNotMatch(form, /hasCategoryOptions && items\.length > 1 && index > 0/);
  assert.match(form, /hasCategoryOptions && items\.length > 1 \?/);
  assert.match(form, /if \(index === 0\) setProductCategoryId\(event\.currentTarget\.value\)/);
});

test("revisi PO menyalin data per identitas produk, bukan per posisi", () => {
  assert.match(actions, /const sourceById = new Map\(source\.items\.map\(/);
  assert.match(actions, /sourceById\.get\(item\.key\)\?\.penjahitDeadline/);
  assert.match(actions, /sourceById\.get\(item\.key\)\?\.id/);
  assert.doesNotMatch(actions, /source\.items\[position\]/);
});

test("koreksi PO in-place mencocokkan item dari itemKey dan menulis position dua fase", () => {
  assert.match(validation, /key: z\.string\(\)\.trim\(\)\.min\(1\)\.max\(40\)/);
  assert.match(correction, /key: String\(itemKeys\[index\] \?\? ""\)/);
  assert.match(correction, /itemById\.get\(item\.key\)/);
  assert.match(correction, /addDiff\("position", `Urutan \$\{current\.name\}`/);
  assert.match(correction, /position: current\.position \+ 10000/);
  assert.doesNotMatch(correction, /purchaseOrder\.items\[position\]/);
});
