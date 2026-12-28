import type { Prisma } from "@prisma/client";

import { UserFacingError } from "../actions/errors.ts";

export type DeletedInvoice = {
  invoiceNo: string;
  opportunityId: string;
  salesOrderId: string | null;
  proofPaths: string[];
};

/**
 * Hapus permanen satu invoice beserta seluruh jejak yang lahir darinya:
 * Sales Order, transaksi/termin pembayaran, pengeluaran terkait, work order
 * produksi, reminder, pesan & job WhatsApp, serta audit/aktivitas sistem.
 * Peluang dikembalikan ke Negosiasi agar PO Disepakati bisa dipakai membuat
 * invoice baru seolah invoice ini belum pernah dibuat.
 *
 * Urutan hapus mengikuti foreign key `Restrict`; seluruh langkah berjalan
 * dalam satu transaksi yang sama dengan action pemanggil.
 */
export async function deleteInvoiceRecord(
  tx: Prisma.TransactionClient,
  { invoiceId, version }: { invoiceId: string; version: number },
): Promise<DeletedInvoice> {
  const invoice = await tx.invoice.findUnique({
    where: { id: invoiceId },
    select: {
      id: true,
      invoiceNo: true,
      version: true,
      opportunityId: true,
      salesOrder: {
        select: {
          id: true,
          payment: { select: { transactions: { select: { id: true, proofPath: true } } } },
          productionWorkOrders: { select: { id: true } },
          expenses: { select: { id: true } },
          customerReminders: { select: { id: true } },
        },
      },
      opportunity: { select: { stage: true, version: true } },
    },
  });
  if (!invoice) throw new UserFacingError("Invoice tidak ditemukan atau sudah dihapus.");
  if (invoice.version !== version) throw new UserFacingError("Invoice sudah berubah. Muat ulang halaman.");

  const salesOrder = invoice.salesOrder;
  const salesOrderId = salesOrder?.id ?? null;
  const transactions = salesOrder?.payment?.transactions ?? [];
  const reminderIds = salesOrder?.customerReminders.map((item) => item.id) ?? [];
  const proofPaths = transactions.map((item) => item.proofPath).filter((path): path is string => Boolean(path));
  const deletedEntityIds = [
    invoice.id,
    ...(salesOrderId ? [salesOrderId] : []),
    ...transactions.map((item) => item.id),
    ...(salesOrder?.productionWorkOrders.map((item) => item.id) ?? []),
    ...(salesOrder?.expenses.map((item) => item.id) ?? []),
    ...reminderIds,
  ];
  const otherActiveOrder = await tx.salesOrder.findFirst({
    where: {
      opportunityId: invoice.opportunityId,
      status: "ACTIVE",
      ...(salesOrderId ? { id: { not: salesOrderId } } : {}),
    },
    select: { id: true },
  });
  const rollbackDeal = !otherActiveOrder;

  // Kumpulkan audit yang akan dihapus lebih dulu agar CommunicationActivity
  // (FK Restrict ke AuditEvent) bisa dibersihkan sebelum auditnya.
  const auditWhere: Prisma.AuditEventWhereInput = {
    OR: [
      { entityId: { in: deletedEntityIds } },
      { metadata: { path: ["invoiceId"], equals: invoice.id } },
      ...(salesOrderId ? [{ metadata: { path: ["salesOrderId"], equals: salesOrderId } }] : []),
      ...(rollbackDeal
        ? [{ entityType: "Opportunity", entityId: invoice.opportunityId, action: "OPPORTUNITY_STAGE_CHANGED", metadata: { path: ["to"], equals: "DEAL" } }]
        : []),
    ],
  };
  const auditEvents = await tx.auditEvent.findMany({ where: auditWhere, select: { id: true } });
  const auditIds = auditEvents.map((item) => item.id);

  const activityWhere: Prisma.CommunicationActivityWhereInput = {
    OR: [
      ...(auditIds.length ? [{ sourceAuditEventId: { in: auditIds } }] : []),
      { metadata: { path: ["invoiceId"], equals: invoice.id } },
      ...(salesOrderId ? [{ metadata: { path: ["salesOrderId"], equals: salesOrderId } }] : []),
    ],
  };
  await tx.communicationActivity.deleteMany({ where: activityWhere });

  // 1. Job WhatsApp invoice/reminder beserta pesan yang sudah dibuat.
  const jobs = await tx.whatsAppAutomationJob.findMany({
    where: {
      OR: [
        { invoiceId: invoice.id },
        ...(reminderIds.length ? [{ reminderId: { in: reminderIds } }] : []),
      ],
    },
    select: { id: true },
  });
  if (jobs.length) {
    const jobIds = jobs.map((item) => item.id);
    await tx.whatsAppMessage.deleteMany({ where: { automationJobId: { in: jobIds } } });
    await tx.whatsAppAutomationJob.deleteMany({ where: { id: { in: jobIds } } });
  }

  // 2. Reminder pelanggan yang lahir dari Sales Order.
  if (reminderIds.length) {
    await tx.customerReminderReceipt.deleteMany({ where: { reminderId: { in: reminderIds } } });
    await tx.customerReminder.deleteMany({ where: { id: { in: reminderIds } } });
  }

  // 3. Sales Order beserta seluruh pencatatan keuangan dan produksinya.
  if (salesOrderId) {
    await tx.expense.deleteMany({
      where: {
        OR: [{ salesOrderId }, { salesOrderProductCost: { salesOrderId } }],
      },
    });
    await tx.productionActivity.deleteMany({ where: { workOrder: { salesOrderId } } });
    await tx.productionStep.deleteMany({ where: { workOrder: { salesOrderId } } });
    await tx.productionWorkOrder.deleteMany({ where: { salesOrderId } });
    await tx.paymentTransaction.deleteMany({ where: { payment: { salesOrderId } } });
    await tx.paymentTerm.deleteMany({ where: { payment: { salesOrderId } } });
    await tx.dealPayment.deleteMany({ where: { salesOrderId } });
    await tx.salesOrderItem.deleteMany({ where: { salesOrderId } });
    await tx.salesOrderCost.deleteMany({ where: { salesOrderId } });
    await tx.salesOrderProductCost.deleteMany({ where: { salesOrderId } });
    await tx.salesOrder.deleteMany({ where: { id: salesOrderId } });
  }

  // 4. Invoice beserta baris, add on, dan jadwal pembayarannya.
  await tx.invoiceItemAddon.deleteMany({ where: { invoiceItem: { invoiceId } } });
  await tx.invoiceItem.deleteMany({ where: { invoiceId } });
  await tx.invoiceAddon.deleteMany({ where: { invoiceId } });
  await tx.pendingPaymentTerm.deleteMany({ where: { pendingPayment: { invoiceId } } });
  await tx.pendingDealPayment.deleteMany({ where: { invoiceId } });
  const removed = await tx.invoice.deleteMany({ where: { id: invoiceId, version } });
  if (removed.count !== 1) throw new UserFacingError("Invoice sudah berubah. Muat ulang halaman.");

  // 5. Riwayat audit invoice ini supaya tidak menyisakan jejak.
  if (auditIds.length) await tx.auditEvent.deleteMany({ where: { id: { in: auditIds } } });

  // 6. Kembalikan peluang ke Negosiasi bila Deal ini berasal dari invoice yang dihapus.
  if (rollbackDeal && invoice.opportunity.stage === "DEAL") {
    await tx.opportunity.updateMany({
      where: { id: invoice.opportunityId, stage: "DEAL", version: invoice.opportunity.version },
      data: {
        stage: "NEGOSIASI",
        stageEnteredAt: new Date(),
        nextAction: null,
        nextActionAt: null,
        cancelReason: null,
        version: { increment: 1 },
      },
    });
  }

  return { invoiceNo: invoice.invoiceNo, opportunityId: invoice.opportunityId, salesOrderId, proofPaths };
}
