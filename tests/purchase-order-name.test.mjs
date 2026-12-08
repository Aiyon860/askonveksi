import assert from "node:assert/strict";
import test from "node:test";

import {
  PURCHASE_ORDER_FILENAME_MAX_LENGTH,
  PURCHASE_ORDER_NAME_MAX_LENGTH,
  buildPurchaseOrderName,
  penjahitPurchaseOrderName,
  purchaseOrderFilenameSubject,
} from "../lib/crm/purchase-order-name.ts";
import { downloadFilename } from "../lib/download-filename.ts";

test("nama PO customer mengikuti format customer dan daftar item", () => {
  assert.equal(
    buildPurchaseOrderName({ customerName: "PT Maju", itemNames: ["Jas", "Jersey", "Kaos"] }),
    "PO CUST PT MAJU/JAS, JERSEY, KAOS",
  );
});

test("nama PO penjahit hanya mengganti awalan", () => {
  const name = buildPurchaseOrderName({ customerName: "PT Maju", itemNames: ["Jas", "Jersey"] });
  assert.equal(penjahitPurchaseOrderName(name), "PO PENJAHIT PT MAJU/JAS, JERSEY");
  assert.equal(penjahitPurchaseOrderName("Kaos khusus"), "PO PENJAHIT KAOS KHUSUS");
});

test("nama PO dipotong pada batas kolom", () => {
  const name = buildPurchaseOrderName({ customerName: "PT Maju", itemNames: Array.from({ length: 10 }, (_, index) => `Produk ${index + 1} dengan nama sangat panjang`) });
  assert.equal(name.length, PURCHASE_ORDER_NAME_MAX_LENGTH);
  assert.ok(name.endsWith("..."));
});

test("subject nama file dibatasi dan fallback ke nomor PO saat nama kosong", () => {
  const name = buildPurchaseOrderName({ customerName: "PT Maju", itemNames: ["Jas", "Jersey", "Kaos"] });
  assert.equal(purchaseOrderFilenameSubject(name, "nomor-lama", "customer"), name);
  assert.equal(purchaseOrderFilenameSubject(name, "nomor-lama", "penjahit"), penjahitPurchaseOrderName(name));
  assert.equal(purchaseOrderFilenameSubject("", "nomor-lama", "penjahit"), "nomor-lama");

  const longName = buildPurchaseOrderName({ customerName: "PT Maju", itemNames: Array.from({ length: 10 }, (_, index) => `Produk ${index + 1} dengan nama sangat panjang`) });
  assert.equal(purchaseOrderFilenameSubject(longName, "nomor-lama", "customer").length, PURCHASE_ORDER_FILENAME_MAX_LENGTH);
});

test("nama file PO mempertahankan huruf kapital", () => {
  const name = buildPurchaseOrderName({ customerName: "PT Maju", itemNames: ["Jas", "Jersey", "Kaos"] });
  const date = new Date("2026-12-08T00:00:00.000Z");
  const subject = purchaseOrderFilenameSubject(name, "", "customer");
  assert.equal(downloadFilename(subject, "pdf", date, true), "PO-CUST-PT-MAJU-JAS-JERSEY-KAOS-08-12-2026.pdf");
  assert.equal(
    downloadFilename(purchaseOrderFilenameSubject(name, "", "penjahit"), "pdf", date, true),
    "PO-PENJAHIT-PT-MAJU-JAS-JERSEY-KAOS-08-12-2026.pdf",
  );
});
