import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const [page, correction, form] = await Promise.all([
  readFile(new URL("../app/(app)/crm/peluang/[id]/page.tsx", import.meta.url), "utf8"),
  readFile(new URL("../app/actions/purchase-order-correction.ts", import.meta.url), "utf8"),
  readFile(new URL("../components/crm/purchase-order-form.tsx", import.meta.url), "utf8"),
]);

test("Edit PO mengisi jumlah aksesori per produk, bukan dari garmentType header PO", () => {
  assert.doesNotMatch(page, /const accessoryQuantity = purchaseOrder\.garmentType === "AKSESORI"/);
  assert.match(page, /const itemGarmentType = poItem\.garmentType/);
  assert.match(page, /const accessoryQuantity = itemGarmentType === "AKSESORI"/);
});

test("rename produk di Edit PO ikut menyinkronkan kop nama PO customer dan penjahit", () => {
  assert.match(correction, /function syncDocumentProductNames\(/);
  assert.match(correction, /const productRenames = new Map<string, string>\(\)/);
  assert.match(correction, /const nextNamaPO = syncDocumentProductNames\(parsed\.data\.namaPO \?\? "", productRenames\)/);
  assert.match(correction, /const nextNamaPOPenjahit = syncDocumentProductNames\(parsed\.data\.namaPOPenjahit \?\? "", productRenames\)/);
  assert.match(correction, /namaPO: nextNamaPO,/);
  assert.match(correction, /namaPOPenjahit: nextNamaPOPenjahit,/);
});

test("jumlah yang dikunci invoice tetap terbaca jelas di form", () => {
  assert.match(form, /Jumlah produk \$\{item\.name \|\| index \+ 1\}`[\s\S]*?disabled:opacity-100/);
  assert.match(form, /sizeQuantity[\s\S]*?disabled:opacity-100/);
});
