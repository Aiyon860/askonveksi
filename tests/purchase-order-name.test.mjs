import assert from "node:assert/strict";
import test from "node:test";

import {
  PURCHASE_ORDER_FILENAME_MAX_LENGTH,
  buildPurchaseOrderName,
  buildPurchaseOrderPenjahitName,
  penjahitNameFromCustomer,
  purchaseOrderFilenameSubject,
  purchaseOrderNameForVariant,
} from "../lib/crm/purchase-order-name.ts";

test("default customer dan penjahit memakai case sumber, tanpa potong", () => {
  const input = { customerName: "PT Maju", itemNames: ["Jas", "Jersey", "Kaos"] };
  assert.equal(buildPurchaseOrderName(input), "PO CUST PT Maju/Jas, Jersey, Kaos");
  assert.equal(buildPurchaseOrderPenjahitName(input), "PO PENJAHIT PT Maju/Jas, Jersey, Kaos");

  const longName = buildPurchaseOrderName({ customerName: "PT Maju", itemNames: Array.from({ length: 10 }, (_, index) => `Produk ${index + 1} dengan nama sangat panjang`) });
  assert.ok(longName.length > 120);
  assert.ok(!longName.endsWith("..."));
});

test("nama penjahit tersimpan menang; fallback diambil dari nama customer", () => {
  const names = { namaPO: "PO CUST abc/jas", namaPOPenjahit: "Buat ABC" };
  assert.equal(purchaseOrderNameForVariant(names, "customer"), "PO CUST abc/jas");
  assert.equal(purchaseOrderNameForVariant(names, "penjahit"), "Buat ABC");
  assert.equal(purchaseOrderNameForVariant({ namaPO: "PO CUST abc/jas", namaPOPenjahit: "" }, "penjahit"), "PO PENJAHIT abc/jas");
  assert.equal(penjahitNameFromCustomer("nama bebas"), "nama bebas");
});

test("filename persis ketikan, hanya karakter ilegal di-slug, tanpa tanggal", () => {
  assert.equal(purchaseOrderFilenameSubject("PO CUST abc/jas", "nomor-lama"), "PO-CUST-abc-jas");
  assert.equal(purchaseOrderFilenameSubject("  ", "nomor-lama"), "nomor-lama");
  assert.equal(purchaseOrderFilenameSubject("!!!", "nomor-lama"), "nomor-lama");
  assert.equal(purchaseOrderFilenameSubject("Buat ABC", "nomor-lama"), "Buat-ABC");
});

test("filename dibatasi batas aman filesystem", () => {
  const longName = "A".repeat(300);
  assert.equal(purchaseOrderFilenameSubject(longName, "nomor-lama").length, PURCHASE_ORDER_FILENAME_MAX_LENGTH);
});
