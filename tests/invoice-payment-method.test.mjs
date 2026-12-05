import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const [schema, migration, masterData, validation, actions, form, workflow, page, data, invoicePdf, invoiceRoute, previewRoute] = await Promise.all([
  readFile(new URL("../prisma/schema.prisma", import.meta.url), "utf8"),
  readFile(new URL("../prisma/migrations/20261205010000_invoice_payment_method_snapshot/migration.sql", import.meta.url), "utf8"),
  readFile(new URL("../lib/master-data.ts", import.meta.url), "utf8"),
  readFile(new URL("../lib/crm/validation.ts", import.meta.url), "utf8"),
  readFile(new URL("../app/actions/crm.ts", import.meta.url), "utf8"),
  readFile(new URL("../components/crm/invoice-form.tsx", import.meta.url), "utf8"),
  readFile(new URL("../components/crm/invoice-workflow-section.tsx", import.meta.url), "utf8"),
  readFile(new URL("../app/(app)/crm/peluang/[id]/page.tsx", import.meta.url), "utf8"),
  readFile(new URL("../lib/crm/data.ts", import.meta.url), "utf8"),
  readFile(new URL("../lib/crm/invoice-pdf.ts", import.meta.url), "utf8"),
  readFile(new URL("../app/api/crm/invoice/[id]/pdf/route.ts", import.meta.url), "utf8"),
  readFile(new URL("../app/api/master-data/invoice-settings/preview/route.ts", import.meta.url), "utf8"),
]);

test("rekening tujuan tersimpan sebagai snapshot di invoice", () => {
  assert.match(schema, /snapshotPaymentMethodLabel\s+String\?\s+@db\.VarChar\(500\)/);
  assert.match(migration, /ADD COLUMN IF NOT EXISTS "snapshotPaymentMethodLabel" VARCHAR\(500\)/);
  assert.match(validation, /paymentMethodLabel: z\.string\(\)\.trim\(\)\.max\(500\)\.optional\(\)/);
  // Ditulis saat draft dibuat, diedit, dan direvisi — bukan saat invoice diterbitkan.
  assert.equal((actions.match(/snapshotPaymentMethodLabel: paymentMethodLabel/g) ?? []).length, 3);
  assert.doesNotMatch(actions.slice(actions.indexOf("export async function issueInvoiceAction"), actions.indexOf("export async function createInvoiceRevisionAction")), /snapshotPaymentMethodLabel/);
});

test("master menyaring metode tanpa deskripsi sebagai rekening", () => {
  const helper = masterData.slice(masterData.indexOf("export async function getInvoicePaymentMethodOptions"), masterData.indexOf("export async function getActiveGarmentSizes"));
  assert.match(helper, /where: \{ isActive: true \}/);
  assert.match(helper, /method\.description\?\.trim\(\)/);
  assert.match(helper, /`\$\{method\.name\} — \$\{method\.description!\.trim\(\)\}`/);
  // Action menolak label yang tidak lagi ada di master.
  assert.match(actions, /Rekening tujuan tidak ditemukan di master metode pembayaran/);
  assert.match(actions, /options\.includes\(label\)/);
});

test("form invoice memakai satu dropdown rekening dan nilai lama tetap tampil", () => {
  assert.match(form, /paymentMethodOptions: string\[\]/);
  assert.match(form, /name="paymentMethodLabel"/);
  const select = form.slice(form.indexOf('name="paymentMethodLabel"'), form.indexOf("</NativeSelect>"));
  assert.match(select, /paymentMethodOptions\.map\(/);
  assert.match(select, /Tanpa rekening/);
  assert.match(form, /values\?\.paymentMethodLabel && paymentMethodOptions\.includes\(values\.paymentMethodLabel\)/);
  assert.match(page, /getInvoicePaymentMethodOptions\(\)/);
  assert.match(page, /paymentMethodOptions=\{paymentMethodOptions\}/);
  assert.match(workflow, /paymentMethodOptions: string\[\]/);
  assert.match(page, /paymentMethodLabel: invoice\.snapshotPaymentMethodLabel \?\? ""/);
  assert.match(data, /snapshotPaymentMethodLabel: true/);
});

test("PDF mencetak rekening sebagai poin Keterangan yang diukur tingginya", () => {
  assert.match(invoicePdf, /snapshotPaymentMethodLabel: string \| null/);
  assert.match(invoicePdf, /Rekening tujuan: \$\{invoice\.snapshotPaymentMethodLabel\.trim\(\)\}/);
  assert.match(invoicePdf, /const keteranganPoints = \[\.\.\.bankPoint, \.\.\.settingPoints\.filter/);
  assert.match(invoicePdf, /pointListDrop\(keteranganPoints, LEFT_COLUMN\.width\)/);
  assert.match(invoiceRoute, /snapshotPaymentMethodLabel: true/);
  assert.match(previewRoute, /snapshotPaymentMethodLabel: null/);
  // Template lama tetap tidak memuat blok rekening dari snapshot lama.
  assert.doesNotMatch(invoicePdf, /Rekening pembayaran/);
});
