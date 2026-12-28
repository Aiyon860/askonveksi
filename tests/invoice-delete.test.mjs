import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { deleteInvoiceSchema } from "../lib/crm/validation.ts";

test("hapus invoice memvalidasi identitas dan versi", () => {
  assert.deepEqual(deleteInvoiceSchema.safeParse({ invoiceId: "cm123456789012", version: "3" }).data, {
    invoiceId: "cm123456789012",
    version: 3,
  });
  assert.equal(deleteInvoiceSchema.safeParse({ invoiceId: "cm123456789012", version: "0" }).success, false);
  assert.equal(deleteInvoiceSchema.safeParse({ invoiceId: "x", version: "1" }).success, false);
});

test("tabel invoice menyediakan tombol hapus permanen untuk Owner/Developer/Keuangan", async () => {
  const [page, button, action, record] = await Promise.all([
    readFile(new URL("../app/(app)/crm/invoices/page.tsx", import.meta.url), "utf8"),
    readFile(new URL("../components/crm/delete-invoice-button.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/actions/crm.ts", import.meta.url), "utf8"),
    readFile(new URL("../lib/crm/invoice-delete.ts", import.meta.url), "utf8"),
  ]);

  assert.match(page, /hasRole\(actor\.role, OWNER_ACTION_ROLES\)/);
  assert.match(page, /<DeleteInvoiceButton invoiceId=\{item\.id\} invoiceNo=\{item\.invoiceNo\} version=\{item\.version\} \/>/);
  assert.match(button, /<form action=\{deleteInvoiceAction\}>/);
  assert.match(button, /confirmTitle=\{`Hapus permanen invoice/);
  assert.match(button, /tidak bisa dibatalkan/);
  assert.match(action, /export async function deleteInvoiceAction/);
  assert.match(action, /requireActor\(OWNER_ACTION_ROLES\)/);
  assert.match(action, /deleteInvoiceRecord\(tx, parsed\.data\)/);
  assert.match(action, /revalidateTag\("finance-overview"/);

  // Urutan hapus mengikuti FK Restrict dan menghapus seluruh jejak keuangan/produksi.
  for (const table of [
    "communicationActivity.deleteMany",
    "whatsAppAutomationJob.deleteMany",
    "customerReminder.deleteMany",
    "expense.deleteMany",
    "productionWorkOrder.deleteMany",
    "paymentTransaction.deleteMany",
    "dealPayment.deleteMany",
    "salesOrder.deleteMany",
    "invoiceItem.deleteMany",
    "pendingDealPayment.deleteMany",
    "invoice.deleteMany",
    "auditEvent.deleteMany",
  ]) {
    assert.ok(record.includes(`tx.${table}`), `hapus ${table} wajib ada`);
  }
  assert.match(record, /stage: "NEGOSIASI"/);
});
