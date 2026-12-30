"use server";

import { Prisma, type CommunicationSystemEvent, type OpportunityStage, type ProductionStage, type ProductionWorkOrderStatus } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { revalidatePath, revalidateTag, updateTag } from "next/cache";
import { z } from "zod";

import { flashKindForError, flashMessagePath, messageForError, UserFacingError, runFormAction, runRedirectingAction, type FormActionState } from "@/lib/actions/response";
import { auditFieldLabel, type AuditDiffEntry } from "@/lib/audit/labels";
import { ARCHIVE_ROLES, CRM_OPERATOR_ROLES, CUSTOMER_REMINDER_SETTING_ROLES, DEAL_ROLES, GATE_OVERRIDE_ROLES, OWNER_ACTION_ROLES, REVERSE_DEAL_ROLES, hasRole } from "@/lib/auth/permissions";
import { requireActor, requireDeveloperActor, type Actor } from "@/lib/auth/session";
import { canPinOpportunity, DECORATION_METHOD_LABEL, GARMENT_TYPE_LABEL, INVOICE_STATUS_LABEL, OPEN_STAGES, PAYMENT_KIND_LABEL, PURCHASE_ORDER_STATUS_LABEL, rosterExtraLabelOrNull, STAGE_LABEL, type OpportunityDetailTab } from "@/lib/crm/constants";
import { formatCurrency, formatDate } from "@/lib/crm/format";
import { findImportCustomer, importCustomerLookupKeys, indexCustomers, normalizeImportText, upsertImportCustomerIndex } from "@/lib/crm/customer-import";
import { mergeCustomerAcrossBrands } from "@/lib/crm/customer-scope";
import { parseCustomerWorkbook } from "@/lib/crm/customer-excel";
import { designImageContentType, designImageExtensionFor, designImageRejection, type DesignImageMime } from "@/lib/design/image";
import { calculateInvoiceLines, type InvoiceAddonInput, type InvoiceDiscountType, type InvoiceOrderDiscountInput, type InvoicePricingInput } from "@/lib/crm/invoice-calculation";
import { groupPurchaseOrderInvoiceItems, resolveInvoiceProductRows } from "@/lib/crm/invoice-grouping";
import { formatPurchaseOrderRevisionNo, nextCustomerNo, nextOpportunityNo, nextInvoiceNo, nextPurchaseOrderNo, nextSalesOrderNo } from "@/lib/crm/numbers";
import { buildPurchaseOrderName, buildPurchaseOrderPenjahitName, penjahitNameFromCustomer } from "@/lib/crm/purchase-order-name";
import { productCostSeeds } from "@/lib/finance/project-products";
import { parseRosterFile, type ImportedRosterRow } from "@/lib/crm/roster-import";
import { findGarmentSizeByName, normalizeGarmentSizeName } from "@/lib/crm/size-aliases";
import { getInvoicePaymentMethodOptions } from "@/lib/master-data";
import {
  rearmCustomerRemindersAfterLost,
  restoreCustomerRemindersAfterCancellation,
  scheduleCustomerReminders,
} from "@/lib/crm/reminders";
import {
  editPaymentTransactionSchema,
  addCommunicationActivitySchema,
  archiveCustomerSchema,
  cancelInvoiceSchema,
  cancelPurchaseOrderSchema,
  createCustomerSchema,
  createProspectCustomerSchema,
  createOpportunitySchema,
  deleteInvoiceSchema,
  deleteProspectSchema,
  entityIdSchema,
  firstValidationMessage,
  moveOpportunitySchema,
  setOpportunityPinSchema,
  invoiceDraftSchema,
  invoiceIdSchema,
  invoiceInitialAmountUpdateSchema,
  paymentDeadlineUpdateSchema,
  paymentScheduleUpdateSchema,
  PURCHASE_ORDER_ATTACHMENT_MAX_BYTES,
  purchaseOrderDraftSchema,
  purchaseOrderIdSchema,
  payInvoicePaymentTermSchema,
  payPaymentTermSchema,
  purchaseOrderDepositSchema,
  payPendingInitialPaymentSchema,
  recordInitialPaymentSchema,
  recordFollowUpResultSchema,
  reverseSalesOrderSchema,
  updateCustomerSchema,
  updateOpportunitySchema,
  updateProspectSchema,
  validateOpenOpportunitySchedule,
  voidPaymentTransactionSchema,
} from "@/lib/crm/validation";
import { deleteInvoiceRecord } from "@/lib/crm/invoice-delete";
import { deleteProspectRecord } from "@/lib/crm/prospect-delete";
import { getPrismaClient } from "@/lib/prisma";
import { proofRequired, uploadPaymentProof, type PaymentProof } from "@/lib/payment-proof";
import { erpStorage, PAYMENT_PROOFS_BUCKET, PO_DESIGNS_BUCKET } from "@/lib/storage/erp-storage";
import { ensureProductionWorkOrder } from "@/lib/production/service";
import { enqueueIssuedInvoiceWhatsAppJob, enqueueManualWhatsAppMessage } from "@/lib/whatsapp/jobs";
import { DEFAULT_ORDER_REMINDER_TEMPLATE, renderWhatsAppTemplate } from "@/lib/whatsapp/core";

type Tx = Prisma.TransactionClient;
type CrmActionState = { error: string | null; success: boolean };

const DOCUMENT_DRAFT_TRANSACTION_OPTIONS = {
  maxWait: 20_000,
  timeout: 60_000,
} as const;
const CUSTOMER_IMPORT_TRANSACTION_OPTIONS = {
  isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
  maxWait: 20_000,
  timeout: 30_000,
} as const;
// Gambar desain customer dari form revisi PO (maks 5 file, 5 MB per file).
const DESIGN_UPLOAD_MAX_FILES = 5;
const DESIGN_UPLOAD_MAX_BYTES = 5 * 1024 * 1024;
const DEAL_TRANSACTION_OPTIONS = {
  isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
  // 6 query berurutan × ±450ms RTT + akuisisi antrean pool saat burst.
  maxWait: 15_000,
  timeout: 30_000,
} as const;

function shouldLogDocumentTiming() {
  return process.env.CRM_DOCUMENT_TIMING === "1" || process.env.NODE_ENV !== "production";
}

function documentTimer(action: string) {
  const startedAt = performance.now();
  let lastMark = startedAt;

  return {
    mark(step: string) {
      if (!shouldLogDocumentTiming()) return;
      const now = performance.now();
      console.info(`[crm:${action}] ${step} ${Math.round(now - lastMark)}ms total=${Math.round(now - startedAt)}ms`);
      lastMark = now;
    },
  };
}

function revalidateCustomerReminders() {
  revalidatePath("/", "layout");
  updateTag("badge-counts");
}

function formValue(formData: FormData, key: string) {
  return formData.get(key);
}

function opportunityTabFallback(formData: FormData, tab: OpportunityDetailTab) {
  const opportunityId = entityIdSchema.safeParse(formValue(formData, "opportunityId"));
  return opportunityId.success ? `/crm/peluang/${opportunityId.data}?tab=${tab}` : "/crm";
}

function opportunityRedirectPath(formData: FormData) {
  const fallback = opportunityTabFallback(formData, "po");
  const opportunityId = entityIdSchema.safeParse(formValue(formData, "opportunityId"));
  const rawRedirectTo = formValue(formData, "redirectTo");
  if (!opportunityId.success || typeof rawRedirectTo !== "string") return fallback;

  try {
    const url = new URL(rawRedirectTo, "http://askonveksi.local");
    if (url.origin === "http://askonveksi.local" && url.pathname === `/crm/peluang/${opportunityId.data}`) {
      return `${url.pathname}${url.search}${url.hash}`;
    }
  } catch {
    return fallback;
  }

  return fallback;
}

/** Kembalikan pengguna ke daftar prospek dengan filter yang sama, tanpa membuka redirect bebas. */
function prospekReturnPath(value: FormDataEntryValue | null) {
  if (typeof value !== "string" || value.length > 1_000) return "/crm/prospek";

  try {
    const url = new URL(value, "http://askonveksi.local");
    if (url.origin !== "http://askonveksi.local" || url.pathname !== "/crm/prospek") return "/crm/prospek";
    return `${url.pathname}${url.search}`;
  } catch {
    return "/crm/prospek";
  }
}

function optionalDate(value?: string) {
  if (!value) return null;
  const date = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime())) throw new UserFacingError("Tanggal tidak valid.");
  return date;
}

/** Header PO menyimpan deadline paling awal dari deadline PO per produk (kolom turunan). */
function earliestItemDeadline(items: Array<{ deadline?: string | null }>) {
  const dates = items
    .map((item) => optionalDate(item.deadline ?? undefined))
    .filter((date): date is Date => date !== null);
  if (!dates.length) return null;
  return new Date(Math.min(...dates.map((date) => date.getTime())));
}

function jakartaDateTime(value?: string) {
  if (!value) return null;
  const zoned = /(?:Z|[+-]\d{2}:\d{2})$/.test(value) ? value : `${value}:00+07:00`;
  const date = new Date(zoned);
  if (Number.isNaN(date.getTime())) throw new UserFacingError("Tanggal dan waktu tidak valid.");
  return date;
}

type DocumentSnapshot = Record<string, string | null>;

/**
 * Gabungkan `diff` ke metadata audit tanpa menimpa metadata yang sudah ada.
 * Metadata lama tetap dibaca oleh log aktivitas; `diff` hanya tambahan.
 */
function withAuditDiff(metadata: Prisma.InputJsonValue | undefined, diff?: AuditDiffEntry[]): Prisma.InputJsonValue | undefined {
  if (!diff?.length) return metadata;
  const base = metadata && typeof metadata === "object" && !Array.isArray(metadata) ? metadata : {};
  return { ...base, diff } as Prisma.InputJsonValue;
}

async function audit(
  tx: Tx,
  actor: Actor,
  entityType: string,
  entityId: string,
  action: string,
  changedFields: string[],
  metadata?: Prisma.InputJsonValue,
  diff?: AuditDiffEntry[],
) {
  return tx.auditEvent.create({
    data: { actorId: actor.id, entityType, entityId, action, changedFields, metadata: withAuditDiff(metadata, diff) },
    select: { id: true },
  });
}

/** Bandingkan dua snapshot dokumen; hanya field yang berubah yang dicatat. */
function diffSnapshots(before: DocumentSnapshot, after: DocumentSnapshot): AuditDiffEntry[] {
  const fields = new Set([...Object.keys(before), ...Object.keys(after)]);
  const entries: AuditDiffEntry[] = [];
  for (const field of fields) {
    const from = before[field] ?? null;
    const to = after[field] ?? null;
    if (from === to) continue;
    entries.push({ field, label: auditFieldLabel(field), from, to });
  }
  return entries;
}

function documentRevisionText(revision: number) {
  return revision <= 1 ? "Dokumen awal" : `Revisi ${revision - 1}`;
}

function decorationText(methods: readonly string[]) {
  if (!methods.length) return null;
  return methods.map((method) => DECORATION_METHOD_LABEL[method as keyof typeof DECORATION_METHOD_LABEL] ?? method).join(", ");
}

function invoiceDiscountText(
  discountType: "NONE" | "NOMINAL" | "PERCENTAGE",
  discountValue: Prisma.Decimal,
  discountNominal: Prisma.Decimal | null,
) {
  if (discountType === "PERCENTAGE") return `${Number(discountValue)}%`;
  if (discountType === "NOMINAL") return formatCurrency(discountNominal ?? discountValue);
  return null;
}

function paymentScheduleText(schedule: {
  kind: string;
  initialAmount: Prisma.Decimal;
  initialDueAt: Date | null;
  terms: Array<{ amount: Prisma.Decimal; dueAt: Date | null }>;
} | null) {
  if (!schedule) return null;
  const kind = PAYMENT_KIND_LABEL[schedule.kind as keyof typeof PAYMENT_KIND_LABEL] ?? schedule.kind;
  const initial = `awal ${formatCurrency(schedule.initialAmount)}${schedule.initialDueAt ? ` (${formatDate(schedule.initialDueAt)})` : ""}`;
  if (!schedule.terms.length) return `${kind} · ${initial}`;
  const terms = schedule.terms
    .map((term, index) => `termin ${index + 1} ${formatCurrency(term.amount)}${term.dueAt ? ` (${formatDate(term.dueAt)})` : ""}`)
    .join(", ");
  return `${kind} · ${initial} · ${terms}`;
}

/** Ringkasan deadline pembayaran (tanggal saja) untuk revisi jadwal. */
function paymentDeadlineText(initialDueAt: Date | null, terms: Array<{ dueAt: Date | null }>) {
  const parts = [initialDueAt ? `Awal ${formatDate(initialDueAt)}` : "Awal tanpa deadline"];
  terms.forEach((term, index) => {
    parts.push(term.dueAt ? `Termin ${index + 1} ${formatDate(term.dueAt)}` : `Termin ${index + 1} tanpa deadline`);
  });
  return parts.join(" · ");
}

/**
 * Snapshot isi PO untuk riwayat revisi. Nilai sudah diformat agar diff yang
 * tersimpan di audit langsung dapat dibaca (tanpa join tambahan di UI).
 */
async function purchaseOrderSnapshot(tx: Tx, purchaseOrderId: string): Promise<DocumentSnapshot> {
  const purchaseOrder = await tx.purchaseOrder.findUnique({
    where: { id: purchaseOrderId },
    select: {
      purchaseOrderNo: true,
      revision: true,
      status: true,
      garmentType: true,
      productName: true,
      instansi: true,
      material: true,
      baseColor: true,
      color: true,
      variationColor: true,
      decorationMethods: true,
      orderDate: true,
      sampleSize: true,
      designNotes: true,
      notes: true,
      depositRequired: true,
      agreedAt: true,
      designSentAt: true,
      customerConfirmedAt: true,
      designTask: { select: { deadline: true } },
      items: { orderBy: { position: "asc" }, select: { name: true, material: true, baseColor: true, variationColor: true, decorationMethods: true, deadline: true } },
      sizes: { select: { size: true, quantity: true } },
    },
  });
  if (!purchaseOrder) return {};

  const totalQuantity = purchaseOrder.sizes.reduce((sum, row) => sum + row.quantity, 0);
  const sizeNames = [...new Set(purchaseOrder.sizes.map((row) => row.size))];
  return {
    purchaseOrderNo: purchaseOrder.purchaseOrderNo,
    revision: documentRevisionText(purchaseOrder.revision),
    status: PURCHASE_ORDER_STATUS_LABEL[purchaseOrder.status],
    garmentType: purchaseOrder.garmentType ? GARMENT_TYPE_LABEL[purchaseOrder.garmentType] : null,
    productName: purchaseOrder.productName || null,
    instansi: purchaseOrder.instansi ?? null,
    material: purchaseOrder.material ?? null,
    baseColor: purchaseOrder.baseColor ?? purchaseOrder.color ?? null,
    variationColor: purchaseOrder.variationColor ?? null,
    decorationMethods: decorationText(purchaseOrder.decorationMethods),
    orderDate: purchaseOrder.orderDate ? formatDate(purchaseOrder.orderDate) : null,
    sampleSize: purchaseOrder.sampleSize ?? null,
    designNotes: purchaseOrder.designNotes ?? null,
    notes: purchaseOrder.notes ?? null,
    designDeadline: purchaseOrder.designTask?.deadline ? formatDate(purchaseOrder.designTask.deadline) : null,
    depositRequired: formatCurrency(purchaseOrder.depositRequired),
    items: purchaseOrder.items.length
      ? purchaseOrder.items
          .map((item, index) => {
            // Warna ikut produk: perubahan warna per produk muncul di riwayat revisi.
            const color = item.variationColor ? `${item.baseColor ?? "-"} / ${item.variationColor}` : item.baseColor;
            const parts = [item.material, color, item.decorationMethods.length ? item.decorationMethods.join(", ") : null, item.deadline ? `deadline ${formatDate(item.deadline)}` : null].filter(Boolean);
            return `${index + 1}. ${item.name}${parts.length ? ` (${parts.join(" · ")})` : ""}`;
          })
          .join("; ")
      : null,
    sizes: purchaseOrder.sizes.length
      ? `${totalQuantity} pcs · ${purchaseOrder.sizes.length} baris${sizeNames.length ? ` · ukuran ${sizeNames.join(", ")}` : ""}`
      : null,
    agreedAt: purchaseOrder.agreedAt ? formatDate(purchaseOrder.agreedAt, true) : null,
    designSentAt: purchaseOrder.designSentAt ? formatDate(purchaseOrder.designSentAt, true) : null,
    customerConfirmedAt: purchaseOrder.customerConfirmedAt ? formatDate(purchaseOrder.customerConfirmedAt, true) : null,
  };
}

/** Snapshot isi invoice (termasuk jadwal pembayaran) untuk riwayat revisi. */
async function invoiceSnapshot(tx: Tx, invoiceId: string): Promise<DocumentSnapshot> {
  const invoice = await tx.invoice.findUnique({
    where: { id: invoiceId },
    select: {
      invoiceNo: true,
      revision: true,
      status: true,
      discountType: true,
      discountValue: true,
      discountNominal: true,
      subtotal: true,
      totalDiscount: true,
      taxPercent: true,
      taxAmount: true,
      total: true,
      dueAt: true,
      notes: true,
      snapshotPaymentMethodLabel: true,
      issuedAt: true,
      purchaseOrder: { select: { purchaseOrderNo: true } },
      items: { orderBy: { position: "asc" }, select: { productName: true, size: true, quantity: true } },
      pendingPayment: {
        select: {
          kind: true,
          initialAmount: true,
          initialDueAt: true,
          terms: { orderBy: { position: "asc" }, select: { amount: true, dueAt: true } },
        },
      },
    },
  });
  if (!invoice) return {};

  const totalQuantity = invoice.items.reduce((sum, item) => sum + item.quantity, 0);
  return {
    invoiceNo: invoice.invoiceNo,
    revision: documentRevisionText(invoice.revision),
    status: INVOICE_STATUS_LABEL[invoice.status],
    purchaseOrder: invoice.purchaseOrder.purchaseOrderNo,
    items: invoice.items.length
      ? `${invoice.items.length} baris · ${totalQuantity} pcs · ${[...new Set(invoice.items.map((item) => item.productName || item.size))].join(", ")}`
      : null,
    discount: invoiceDiscountText(invoice.discountType, invoice.discountValue, invoice.discountNominal),
    subtotal: formatCurrency(invoice.subtotal),
    totalDiscount: formatCurrency(invoice.totalDiscount),
    taxPercent: `${Number(invoice.taxPercent)}%`,
    taxAmount: formatCurrency(invoice.taxAmount),
    total: formatCurrency(invoice.total),
    dueAt: invoice.dueAt ? formatDate(invoice.dueAt) : null,
    notes: invoice.notes ?? null,
    paymentMethodLabel: invoice.snapshotPaymentMethodLabel,
    paymentSchedule: paymentScheduleText(invoice.pendingPayment),
    issuedAt: invoice.issuedAt ? formatDate(invoice.issuedAt, true) : null,
  };
}

function statusDiff(from: string, to: string): AuditDiffEntry[] {
  return [{ field: "status", label: auditFieldLabel("status"), from, to }];
}

async function addSystemActivity(
  tx: Tx,
  actor: Actor,
  data: {
    customerId: string;
    opportunityId: string;
    systemEvent: CommunicationSystemEvent;
    content: string;
    occurredAt?: Date;
    metadata?: Prisma.InputJsonValue;
    sourceAuditEventId: string;
  },
) {
  await tx.communicationActivity.create({
    data: {
      customerId: data.customerId,
      opportunityId: data.opportunityId,
      authorId: actor.id,
      kind: "SYSTEM",
      systemEvent: data.systemEvent,
      content: data.content,
      occurredAt: data.occurredAt ?? new Date(),
      metadata: data.metadata,
      sourceAuditEventId: data.sourceAuditEventId,
    },
  });
}

function customerFields(formData: FormData) {
  return {
    name: formValue(formData, "name"),
    companyName: formValue(formData, "companyName"),
    whatsapp: formValue(formData, "whatsapp"),
    email: formValue(formData, "email"),
    instagram: formValue(formData, "instagram"),
    address: formValue(formData, "address"),
    city: formValue(formData, "city"),
    notes: formValue(formData, "notes"),
    customerTypeId: formValue(formData, "customerTypeId"),
    leadSourceId: formValue(formData, "leadSourceId"),
    salesPicId: formValue(formData, "salesPicId"),
  };
}

function customerExcelFile(formData: FormData) {
  const file = formData.get("file");
  if (!(file instanceof File)) throw new UserFacingError("Pilih file Excel customer terlebih dahulu.");
  return file;
}

function uniqueNameMap<T extends { name: string }>(items: T[], label: string) {
  const byName = new Map<string, T[]>();
  for (const item of items) {
    const key = normalizeImportText(item.name);
    if (!key) continue;
    byName.set(key, [...(byName.get(key) ?? []), item]);
  }
  for (const [name, matches] of byName) {
    if (matches.length > 1) throw new UserFacingError(`${label} "${name}" memiliki data duplikat. Rapikan data master sebelum import.`);
  }
  return new Map(Array.from(byName.entries()).map(([key, matches]) => [key, matches[0]]));
}

function invoiceInput(formData: FormData) {
  const purchaseOrderItemIds = formData.getAll("itemPurchaseOrderItemId");
  const productNames = formData.getAll("itemProductName");
  const descriptions = formData.getAll("itemDescription");
  const quantities = formData.getAll("itemQuantity");
  const unitPrices = formData.getAll("itemUnitPrice");
  const itemDiscounts = formData.getAll("itemDiscountPercent");
  const itemDiscountTypes = formData.getAll("itemDiscountType");
  const itemDiscountNominals = formData.getAll("itemDiscountNominal");
  const length = Math.max(purchaseOrderItemIds.length, productNames.length, quantities.length, unitPrices.length);
  const fallbackDiscount = formValue(formData, "discountPercent") || "0";
  const items = Array.from({ length }, (_, index) => ({
    purchaseOrderItemId: String(purchaseOrderItemIds[index] ?? ""),
    productName: productNames[index],
    description: descriptions[index],
    quantity: quantities[index],
    unitPrice: unitPrices[index],
    discountType: (itemDiscountTypes[index] || "PERCENTAGE") as InvoiceDiscountType,
    discountPercent: itemDiscounts[index] || "0",
    discountNominal: itemDiscountNominals[index] || "0",
  }));

  // Add On level invoice: satu daftar di bawah seluruh produk.
  const addonLabels = formData.getAll("addonLabel");
  const addonDescriptions = formData.getAll("addonDescription");
  const addonAmounts = formData.getAll("addonAmount");
  const addonQtys = formData.getAll("addonQty");
  const addons = Array.from({ length: Math.max(addonLabels.length, addonAmounts.length) }, (_, index) => ({
    label: addonLabels[index],
    description: addonDescriptions[index] || undefined,
    unitAmount: addonAmounts[index],
    qty: addonQtys[index] || "1",
  }));

  const termValueTypes = formData.getAll("termValueType");
  const termValues = formData.getAll("termValue");
  const termDueDates = formData.getAll("termDueAt");
  const kind = formValue(formData, "kind");
  // Jadwal pembayaran disimpan bersama draft; field tanpa `kind` dianggap tanpa jadwal.
  const schedule = kind
    ? {
        kind,
        initialValueType: formValue(formData, "initialValueType") || "NOMINAL",
        initialValue: formValue(formData, "initialValue"),
        initialDueAt: formValue(formData, "initialDueAt"),
        terms: Array.from({ length: Math.max(termValues.length, termDueDates.length) }, (_, index) => ({
          valueType: termValueTypes[index] || "NOMINAL",
          value: String(termValues[index] ?? ""),
          dueAt: String(termDueDates[index] ?? ""),
        })),
      }
    : undefined;

  return {
    opportunityId: formValue(formData, "opportunityId"),
    purchaseOrderId: formValue(formData, "purchaseOrderId"),
    invoiceId: formValue(formData, "invoiceId") || undefined,
    version: formValue(formData, "version") || undefined,
    dueAt: formValue(formData, "dueAt"),
    discountType: (formValue(formData, "discountType") || "PERCENTAGE") as InvoiceDiscountType,
    discountPercent: fallbackDiscount,
    discountNominal: formValue(formData, "discountNominal") || "0",
    taxPercent: formValue(formData, "taxPercent") || "0",
    notes: formValue(formData, "notes"),
    paymentMethodLabel: formValue(formData, "paymentMethodLabel") || undefined,
    schedule,
    items,
    addons,
  };
}

/** Label rekening harus masih ada di master metode pembayaran yang aktif & berdeskripsi. */
async function invoicePaymentMethodLabel(label: string | undefined) {
  if (!label) return null;
  const options = await getInvoicePaymentMethodOptions();
  if (!options.includes(label)) throw new UserFacingError("Rekening tujuan tidak ditemukan di master metode pembayaran.");
  return label;
}

function purchaseOrderInput(formData: FormData) {
  const itemKeys = formData.getAll("itemKey").map((value) => String(value));
  const items = itemKeys.map((key, position) => {
    const prefix = `item-${position}-`;
    const sizeIds = formData.getAll(`${prefix}sizeId`);
    const sleeveLengths = formData.getAll(`${prefix}sleeveLength`);
    const quantities = formData.getAll(`${prefix}sizeQuantity`);
    const rosterMemberIds = formData.getAll(`${prefix}rosterMemberId`);
    const rosterNames = formData.getAll(`${prefix}rosterName`);
    const rosterJabatans = formData.getAll(`${prefix}rosterJabatan`);
    const rosterSizeIds = formData.getAll(`${prefix}rosterSizeId`);
    const rosterSleeveLengths = formData.getAll(`${prefix}rosterSleeveLength`);
    return {
      key,
      name: formValue(formData, `${prefix}name`),
      pola: formValue(formData, `${prefix}pola`),
      material: formValue(formData, `${prefix}material`),
      baseColor: formValue(formData, `${prefix}baseColor`),
      variationColor: formValue(formData, `${prefix}variationColor`),
      productCategoryId: formValue(formData, `${prefix}productCategoryId`) || undefined,
      decorationMethods: formData.getAll(`${prefix}decorationMethod`).map((value) => String(value)),
      designNotes: formValue(formData, `${prefix}designNotes`),
      deadline: formValue(formData, `${prefix}deadline`),
      rosterExtraLabel: formValue(formData, `${prefix}rosterExtraLabel`),
      rosterMode: formValue(formData, `${prefix}rosterMode`),
      sizes: Array.from({ length: Math.max(sizeIds.length, quantities.length) }, (_, index) => ({
        sizeId: sizeIds[index],
        sleeveLength: sleeveLengths[index],
        quantity: quantities[index],
      })),
      roster: Array.from({ length: Math.max(rosterMemberIds.length, rosterNames.length, rosterJabatans.length, rosterSizeIds.length, rosterSleeveLengths.length) }, (_, index) => ({
        memberId: rosterMemberIds[index],
        name: rosterNames[index],
        jabatan: rosterJabatans[index],
        sizeId: rosterSizeIds[index],
        sleeveLength: rosterSleeveLengths[index],
      })).filter((item) => item.memberId || item.name || item.jabatan || item.sizeId || item.sleeveLength),
    };
  });
  return {
    opportunityId: formValue(formData, "opportunityId"),
    purchaseOrderId: formValue(formData, "purchaseOrderId") || undefined,
    version: formValue(formData, "version") || undefined,
    garmentType: formValue(formData, "garmentType"),
    productCategoryId: formValue(formData, "productCategoryId") || undefined,
    instansi: formValue(formData, "instansi"),
    material: formValue(formData, "material"),
    baseColor: formValue(formData, "baseColor"),
    variationColor: formValue(formData, "variationColor"),
    orderDate: formValue(formData, "orderDate"),
    sampleSize: formValue(formData, "sampleSize"),
    designNotes: formValue(formData, "designNotes"),
    notes: formValue(formData, "notes"),
    deadline: formValue(formData, "deadline"),
    designDeadline: formValue(formData, "designDeadline"),
    // Checkbox Deposit pada form PO (dapat diisi sebelum draft terbuat).
    depositRequired: formData.get("depositRequired") === "on",
    items,
  };
}

async function resolveProductCategory(reader: Tx, productCategoryId: string | undefined, fallbackGarmentType: "JERSEY" | "NON_JERSEY" | "AKSESORI") {
  if (!productCategoryId) return { productCategoryId: null, garmentType: fallbackGarmentType };
  const category = await reader.productCategory.findUnique({ where: { id: productCategoryId }, select: { garmentType: true, isActive: true } });
  if (!category) throw new UserFacingError("Kategori produk tidak ditemukan. Pilih kategori lain.");
  if (!category.isActive) throw new UserFacingError("Kategori produk sudah tidak aktif. Pilih kategori lain.");
  return { productCategoryId, garmentType: category.garmentType };
}

// Peluang memilih nama kategori (PDH/PDL, Kaos, Polo, ...); jenis Jersey/Non-jersey ikut mengikuti kategori terpilih.
async function resolveOpportunityCategory(reader: Tx, productCategoryId: string | undefined) {
  if (!productCategoryId) return null;
  const category = await reader.productCategory.findUnique({ where: { id: productCategoryId }, select: { id: true, garmentType: true, isActive: true } });
  if (!category) throw new UserFacingError("Kategori produk tidak ditemukan. Pilih kategori lain.");
  if (!category.isActive) throw new UserFacingError("Kategori produk sudah tidak aktif. Pilih kategori lain.");
  return category;
}

async function importedPurchaseOrderRoster(formData: FormData, fieldName: string, mode: "none" | "manual" | "excel") {
  const file = formData.get(fieldName);
  if (mode !== "excel") {
    if (file instanceof File && file.size) throw new UserFacingError("File roster hanya boleh diunggah pada mode Impor Excel.");
    return [];
  }
  if (!(file instanceof File) || !file.size) throw new UserFacingError("Pilih file Excel roster.");
  const rows = await parseRosterFile(file);
  if (!rows.length) throw new UserFacingError("File Excel roster belum berisi pemakai.");
  return rows;
}

type ParsedPoItem = {
  key: string;
  name: string;
  pola: string;
  // Revisi: bahan per produk.
  material: string;
  // Revisi: warna per produk (wajib dasar, variasi opsional).
  baseColor: string;
  variationColor?: string | null;
  productCategoryId?: string;
  decorationMethods: string[];
  designNotes?: string | null;
  deadline?: string;
  rosterExtraLabel?: string | null;
  sizes: Array<{ sizeId: string; sleeveLength: "PENDEK" | "PANJANG"; quantity: number }>;
  rosterMode: "none" | "manual" | "excel";
  roster: Array<{ memberId: string; name: string; jabatan?: string | null; sizeId: string; sleeveLength: "PENDEK" | "PANJANG" }>;
};

function legacyDecorationMethod(methods: string[]) {
  if (methods.length === 1 && methods[0] === "NONE") return "NONE";
  return methods.find((method) => method === "TINTA" || method === "BORDIR") ?? methods[0] ?? "NONE";
}

async function runDealTransaction<T>(work: (tx: Tx) => Promise<T>) {
  const prisma = getPrismaClient();

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      return await prisma.$transaction(work, DEAL_TRANSACTION_OPTIONS);
    } catch (error) {
      const canRetry = error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034";
      if (!canRetry || attempt === 1) throw error;
    }
  }

  throw new UserFacingError("Transaksi Deal belum dapat diselesaikan. Silakan coba lagi.");
}

function opportunityInput(formData: FormData) {
  return {
    title: formValue(formData, "title"),
    productCategoryId: formValue(formData, "productCategoryId") || undefined,
    leadSourceId: formData.has("opportunityLeadSourceId")
      ? formValue(formData, "opportunityLeadSourceId")
      : formValue(formData, "leadSourceId"),
    salesPicId: formData.has("opportunitySalesPicId")
      ? formValue(formData, "opportunitySalesPicId")
      : formValue(formData, "salesPicId"),
    productName: formValue(formData, "productName"),
    garmentType: formValue(formData, "garmentType"),
    needPurpose: formValue(formData, "needPurpose"),
    specification: formValue(formData, "specification"),
    nextAction: formValue(formData, "nextAction"),
    nextActionAt: formValue(formData, "nextActionAt"),
  };
}

type PurchaseOrderRowReader = {
  garmentSize: Tx["garmentSize"];
};

async function preparePurchaseOrderRows(
  db: PurchaseOrderRowReader,
  items: Array<ParsedPoItem & { itemId: string; fileRoster: ImportedRosterRow[] }>,
) {
  const requestedIds = new Set<string>();
  const importedNames = new Set<string>();
  for (const item of items) {
    item.sizes.forEach((size) => requestedIds.add(size.sizeId));
    item.roster.forEach((row) => requestedIds.add(row.sizeId));
    item.fileRoster.forEach((row) => {
      // Ambil master untuk nama asli maupun alias bakunya (mis. XXL → 2XL).
      importedNames.add(row.size);
      importedNames.add(normalizeGarmentSizeName(row.size));
    });
  }
  const sizeMasters = await db.garmentSize.findMany({
    where: {
      isActive: true,
      OR: [
        ...(requestedIds.size ? [{ id: { in: [...requestedIds] } }] : []),
        ...(importedNames.size ? [{ name: { in: [...importedNames], mode: "insensitive" as const } }] : []),
      ],
    },
    select: { id: true, name: true },
  });
  const byId = new Map(sizeMasters.map((item) => [item.id, item]));
  const byName = new Map(sizeMasters.map((item) => [item.name.toLocaleLowerCase("id-ID"), item]));

  const sizes: Array<{ itemId: string; sizeId: string; sleeveLength: "PENDEK" | "PANJANG"; quantity: number; size: string; position: number }> = [];
  const roster: Array<{ itemId: string; memberId: string; name: string; jabatan: string | null; sizeId: string; size: string; sleeveLength: "PENDEK" | "PANJANG"; position: number }> = [];
  for (const item of items) {
    const itemSizes = item.sizes.filter((size) => size.quantity > 0).map((size) => {
      const master = byId.get(size.sizeId);
      if (!master) throw new UserFacingError(`Salah satu ukuran matriks ${item.name} tidak aktif atau tidak ditemukan.`);
      const row = { itemId: item.itemId, sizeId: size.sizeId, sleeveLength: size.sleeveLength, quantity: size.quantity, size: master.name, position: sizes.length };
      sizes.push(row);
      return row;
    });
    const manualRoster = item.roster.map((row) => {
      const master = byId.get(row.sizeId);
      if (!master) throw new UserFacingError(`Salah satu ukuran roster ${item.name} tidak aktif atau tidak ditemukan.`);
      return { itemId: item.itemId, memberId: row.memberId, name: row.name, jabatan: row.jabatan?.trim() || null, sizeId: row.sizeId, size: master.name, sleeveLength: row.sleeveLength };
    });
    const fileRoster = item.fileRoster.map((row, index) => {
      const master = findGarmentSizeByName(byName, row.size);
      if (!master) throw new UserFacingError(`Ukuran ${row.size} pada baris roster ${index + 2} (${item.name}) belum tersedia di Data Master.`);
      return { itemId: item.itemId, memberId: row.memberId, name: row.name, jabatan: row.jabatan.trim() || null, sizeId: master.id, size: master.name, sleeveLength: row.sleeveLength };
    });
    const itemRoster = item.rosterMode === "excel" ? fileRoster : item.rosterMode === "manual" ? manualRoster : [];
    const normalizedIds = itemRoster.map((row) => row.memberId.toLocaleLowerCase("id-ID"));
    if (new Set(normalizedIds).size !== normalizedIds.length) throw new UserFacingError(`ID anggota roster ${item.name} tidak boleh duplikat.`);

    if (itemRoster.length) {
      const matrixTotals = new Map<string, number>();
      for (const size of itemSizes) {
        const key = `${size.sizeId}:${size.sleeveLength}`;
        matrixTotals.set(key, (matrixTotals.get(key) ?? 0) + size.quantity);
      }
      const rosterTotals = new Map<string, number>();
      for (const row of itemRoster) {
        const key = `${row.sizeId}:${row.sleeveLength}`;
        rosterTotals.set(key, (rosterTotals.get(key) ?? 0) + 1);
      }
      const allKeys = new Set([...matrixTotals.keys(), ...rosterTotals.keys()]);
      for (const key of allKeys) {
        if ((matrixTotals.get(key) ?? 0) !== (rosterTotals.get(key) ?? 0)) {
          const [sizeId, sleeveLength] = key.split(":");
          const sizeName = byId.get(sizeId)?.name ?? "tidak dikenal";
          throw new UserFacingError(`Total roster ${item.name} ukuran ${sizeName} lengan ${sleeveLength.toLocaleLowerCase("id-ID")} harus sama dengan jumlah pada matriks.`);
        }
      }
    }
    itemRoster.forEach((row) => roster.push({ ...row, position: roster.length }));
  }

  return { sizes, roster };
}

async function preparePoItems(formData: FormData, items: ParsedPoItem[]) {
  return Promise.all(items.map(async (item, index) => ({
    ...item,
    itemId: randomUUID(),
    fileRoster: await importedPurchaseOrderRoster(formData, `item-${index}-rosterFile`, item.rosterMode),
  })));
}

type PoDesignUpload = {
  position: number;
  attachments: Array<{ bytes: Uint8Array; path: string; originalName: string; contentType: DesignImageMime; sizeBytes: number }>;
};

/** Validasi & unggah desain customer dari form PO — dipakai saat buat PO dan revisi PO. */
async function preparePoDesignUploads(formData: FormData, items: ParsedPoItem[], purchaseOrderId: string) {
  const uploads: PoDesignUpload[] = [];
  for (const [position, item] of items.entries()) {
    const files = formData.getAll(`designFiles-${item.key}`).filter((value): value is File => value instanceof File && value.size > 0);
    if (!files.length) continue;
    if (files.length > DESIGN_UPLOAD_MAX_FILES) throw new UserFacingError(`Maksimal ${DESIGN_UPLOAD_MAX_FILES} gambar desain customer per produk.`);
    const attachments: PoDesignUpload["attachments"] = [];
    for (const file of files) {
      if (file.size > DESIGN_UPLOAD_MAX_BYTES) throw new UserFacingError(`Setiap gambar desain maksimal 5 MB (${file.name}).`);
      const bytes = new Uint8Array(await file.arrayBuffer());
      const contentType = designImageContentType(file.name, bytes);
      if (!contentType) throw new UserFacingError(designImageRejection(file.name));
      attachments.push({
        bytes,
        path: `design/${purchaseOrderId}/${randomUUID()}.${designImageExtensionFor(contentType)}`,
        originalName: file.name.slice(0, 255),
        contentType,
        sizeBytes: file.size,
      });
    }
    uploads.push({ position, attachments });
  }
  if (!uploads.length) return { uploads, uploadedDesignPaths: [] as string[] };
  const storage = erpStorage(PO_DESIGNS_BUCKET);
  const uploadedDesignPaths: string[] = [];
  for (const attachment of uploads.flatMap((upload) => upload.attachments)) {
    const { error } = await storage.upload(attachment.path, attachment.bytes, { contentType: attachment.contentType, upsert: false });
    if (error) {
      console.error("Gagal mengunggah desain customer PO.", { path: attachment.path, sizeBytes: attachment.bytes.length, status: error.status, statusCode: error.statusCode, message: error.message });
      if (uploadedDesignPaths.length) await storage.remove(uploadedDesignPaths);
      throw new UserFacingError("File desain belum dapat disimpan.");
    }
    uploadedDesignPaths.push(attachment.path);
  }
  return { uploads, uploadedDesignPaths };
}

/** Versi 1 tiap produk yang mendapat file baru saat PO dibuat. */
function poDesignRevisionData(uploads: PoDesignUpload[], preparedItems: Array<{ itemId: string }>, createdById: string) {
  return uploads.flatMap((upload) => {
    const item = preparedItems[upload.position];
    if (!item) return [];
    return [{
      itemId: item.itemId,
      revision: 1,
      notes: null,
      createdById,
      attachments: {
        create: upload.attachments.map(({ path, originalName, contentType, sizeBytes }) => ({ path, originalName, contentType, sizeBytes })),
      },
    }];
  });
}

function calculateInvoiceForPurchaseOrder(
  purchaseOrder: {
    productName: string;
    garmentType?: "JERSEY" | "NON_JERSEY" | "AKSESORI" | null;
    items?: Array<{ id: string; name: string; garmentType?: "JERSEY" | "NON_JERSEY" | "AKSESORI" | null }>;
    sizes: Array<{ id: string; itemId: string; sizeId: string | null; size: string; sleeveLength: "PENDEK" | "PANJANG"; quantity: number }>;
  },
  submittedItems: InvoicePricingInput[],
  orderDiscount: InvoiceOrderDiscountInput,
  taxPercent = "0",
  submittedAddons: InvoiceAddonInput[] = [],
) {
  const groups = groupPurchaseOrderInvoiceItems(purchaseOrder);
  if (!groups.length) throw new UserFacingError("PO belum memiliki baris ukuran yang dapat ditagihkan.");
  const resolved = resolveInvoiceProductRows(groups, submittedItems);
  const calculated = calculateInvoiceLines(resolved.map((item) => ({
    purchaseOrderItemId: item.sourceKey,
    productName: item.productName,
    // Satu baris produk menampung semua ukuran/lengan, jadi identitas varian tidak disimpan.
    size: "",
    sleeveLength: null,
    // Deskripsi opsional: bila tidak diisi, simpan kosong (ditampilkan "-" di Detail & PDF).
    description: String(item.description || "").trim(),
    quantity: item.quantity,
    unitPrice: String(item.unitPrice),
    discountType: item.discountType,
    discountPercent: String(item.discountPercent ?? "0"),
    discountNominal: String(item.discountNominal ?? "0"),
  })), orderDiscount, taxPercent, submittedAddons);
  return {
    ...calculated,
    // Hanya kirim kolom InvoiceItem; kunci sumber PO disimpan untuk revisi & larangan hapus.
    items: calculated.items.map((item) => ({
      position: item.position,
      purchaseOrderItemId: item.purchaseOrderItemId || null,
      productName: item.productName,
      size: item.size,
      sleeveLength: item.sleeveLength,
      description: item.description,
      quantity: item.quantity,
      unitPrice: item.unitPrice,
      grossAmount: item.grossAmount,
      discountType: item.discountType,
      discountPercent: item.discountPercent,
      discountCapAmount: item.discountCapAmount,
      discountAmount: item.discountAmount,
      total: item.total,
      subtotal: item.subtotal,
      sizeId: null,
    })),
    // total bukan kolom Prisma (hanya turunan kalkulasi untuk tampilan).
    addons: calculated.addons.map((addon) => ({
      position: addon.position,
      label: addon.label,
      description: addon.description,
      unitAmount: addon.unitAmount,
      qty: addon.qty,
    })),
  };
}

export async function createCustomerAction(formData: FormData) {
  return runRedirectingAction("/customers", async () => {
    const actor = await requireActor(CRM_OPERATOR_ROLES);
    const parsed = createCustomerSchema.safeParse(customerFields(formData));
    if (!parsed.success) throw new UserFacingError(firstValidationMessage(parsed.error));

    await getPrismaClient().$transaction(
      async (tx) => {
        const rawLeadSourceCustom = formValue(formData, "leadSourceCustom");
        const leadSourceCustom = typeof rawLeadSourceCustom === "string" ? rawLeadSourceCustom.trim() : "";
        let resolvedLeadSourceId = parsed.data.leadSourceId;

        if (resolvedLeadSourceId === "custom_other" || (resolvedLeadSourceId && leadSourceCustom)) {
          if (leadSourceCustom) {
            const trimmedCustom = leadSourceCustom.slice(0, 80);
            let customSource = await tx.leadSource.findFirst({
              where: { name: { equals: trimmedCustom, mode: "insensitive" } },
              select: { id: true },
            });
            if (!customSource) {
              customSource = await tx.leadSource.create({
                data: {
                  name: trimmedCustom,
                  description: "Sumber lead kustom dari form Customer",
                  position: 99,
                  isActive: true,
                },
                select: { id: true },
              });
            }
            resolvedLeadSourceId = customSource.id;
          } else if (resolvedLeadSourceId === "custom_other") {
            let otherSource = await tx.leadSource.findFirst({
              where: { name: { equals: "Lainnya", mode: "insensitive" } },
              select: { id: true },
            });
            if (!otherSource) {
              otherSource = await tx.leadSource.create({
                data: { name: "Lainnya", description: "Sumber lead lainnya", position: 99, isActive: true },
                select: { id: true },
              });
            }
            resolvedLeadSourceId = otherSource.id;
          }
        }

        const [customerType, leadSource, salesPic] = await Promise.all([
          tx.customerType.findUnique({ where: { id: parsed.data.customerTypeId }, select: { id: true } }),
          resolvedLeadSourceId ? tx.leadSource.findUnique({ where: { id: resolvedLeadSourceId }, select: { id: true } }) : null,
          parsed.data.salesPicId ? tx.salesPic.findFirst({ where: { id: parsed.data.salesPicId, isActive: true }, select: { id: true } }) : null,
        ]);
        if (!customerType) throw new UserFacingError("Jenis customer tidak ditemukan.");
        if (resolvedLeadSourceId && !leadSource) throw new UserFacingError("Sumber lead tidak ditemukan.");
        if (parsed.data.salesPicId && !salesPic) throw new UserFacingError("Sales/PIC tidak aktif atau tidak ditemukan.");
        const created = await tx.customer.create({
          data: {
            ...parsed.data,
            leadSourceId: resolvedLeadSourceId,
            email: parsed.data.email?.toLowerCase(),
            customerNo: await nextCustomerNo(tx),
            ...(await mergeCustomerAcrossBrands(tx, {
              whatsapp: parsed.data.whatsapp,
              email: parsed.data.email,
            }) === "BOTH" ? { brandScope: "BOTH" as const } : {}),
          },
          select: { id: true },
        });
        await audit(tx, actor, "Customer", created.id, "CUSTOMER_CREATED", [
          "name", "companyName", "whatsapp", "email", "instagram", "address", "city", "notes", "customerTypeId", "leadSourceId", "salesPicId",
        ]);
        return created;
      },
      CUSTOMER_IMPORT_TRANSACTION_OPTIONS,
    );

    revalidatePath("/crm");
    revalidatePath("/customers");
    return flashMessagePath("/customers", "notice", "Customer berhasil dibuat.");
  });
}

export async function importCustomersAction(formData: FormData) {
  return runRedirectingAction("/customers", async () => {
    const actor = await requireActor(CRM_OPERATOR_ROLES);
    const rows = await parseCustomerWorkbook(customerExcelFile(formData));
    const lookupKeys = importCustomerLookupKeys(rows);
    const customerLookupWhere: Prisma.CustomerWhereInput[] = [];
    if (lookupKeys.customerNos.length) customerLookupWhere.push({ customerNo: { in: lookupKeys.customerNos } });
    if (lookupKeys.names.length) customerLookupWhere.push({ name: { in: lookupKeys.names, mode: Prisma.QueryMode.insensitive } });
    if (lookupKeys.whatsapps.length) customerLookupWhere.push({ whatsapp: { in: lookupKeys.whatsapps } });
    if (lookupKeys.emails.length) customerLookupWhere.push({ email: { in: lookupKeys.emails, mode: Prisma.QueryMode.insensitive } });
    if (lookupKeys.instagrams.length) customerLookupWhere.push({ instagram: { in: lookupKeys.instagrams, mode: Prisma.QueryMode.insensitive } });

    const result = await getPrismaClient().$transaction(
      async (tx) => {
        const [customerTypes, leadSources, salesUsers, currentCustomers] = await Promise.all([
          tx.customerType.findMany({ select: { id: true, name: true } }),
          tx.leadSource.findMany({ select: { id: true, name: true } }),
          tx.salesPic.findMany({ where: { isActive: true }, select: { id: true, name: true } }),
          tx.customer.findMany({
            where: {
              OR: customerLookupWhere,
            },
            select: {
              id: true,
              customerNo: true,
              name: true,
              companyName: true,
              whatsapp: true,
              email: true,
              instagram: true,
              address: true,
              city: true,
              notes: true,
              customerTypeId: true,
              leadSourceId: true,
              salesPicId: true,
            },
            orderBy: { id: "asc" },
          }),
        ]);
        const customerTypeByName = uniqueNameMap(customerTypes, "Jenis customer");
        const leadSourceByName = uniqueNameMap(leadSources, "Sumber lead");
        const salesUserByName = uniqueNameMap(salesUsers, "Sales/PIC");
        const customerIndexes = indexCustomers(currentCustomers);
        const createdCustomerIds = new Set<string>();
        const updatedCustomerIds = new Set<string>();
        let createdCount = 0;

        for (const row of rows) {
          const customerType = customerTypeByName.get(normalizeImportText(row.customerTypeName) ?? "");
          if (!customerType) throw new UserFacingError(`Jenis customer pada baris ${row.rowNumber} tidak ditemukan.`);
          const leadSource = row.leadSourceName ? leadSourceByName.get(normalizeImportText(row.leadSourceName) ?? "") : null;
          if (row.leadSourceName && !leadSource) throw new UserFacingError(`Sumber lead pada baris ${row.rowNumber} tidak ditemukan.`);
          const salesPic = row.salesPicName ? salesUserByName.get(normalizeImportText(row.salesPicName) ?? "") : null;
          if (row.salesPicName && !salesPic) throw new UserFacingError(`Sales/PIC pada baris ${row.rowNumber} tidak ditemukan atau tidak aktif.`);

          const parsed = createCustomerSchema.safeParse({
            name: row.name,
            companyName: row.companyName,
            whatsapp: row.whatsapp,
            email: row.email,
            instagram: row.instagram,
            address: row.address,
            city: row.city,
            notes: row.notes,
            customerTypeId: customerType.id,
            leadSourceId: leadSource?.id ?? "",
            salesPicId: salesPic?.id ?? "",
          });
          if (!parsed.success) throw new UserFacingError(`Baris ${row.rowNumber}: ${firstValidationMessage(parsed.error)}`);

          const data = {
            name: parsed.data.name,
            companyName: parsed.data.companyName ?? null,
            whatsapp: parsed.data.whatsapp ?? null,
            email: parsed.data.email?.toLowerCase() ?? null,
            instagram: parsed.data.instagram ?? null,
            address: parsed.data.address ?? null,
            city: parsed.data.city ?? null,
            notes: parsed.data.notes ?? null,
            customerTypeId: parsed.data.customerTypeId,
            leadSourceId: parsed.data.leadSourceId ?? null,
            salesPicId: parsed.data.salesPicId ?? null,
          };
          const current = findImportCustomer(row, customerIndexes);

          if (!current) {
            const customerNo = await nextCustomerNo(tx);
            const brandScope = await mergeCustomerAcrossBrands(tx, { whatsapp: data.whatsapp, email: data.email });
            const created = await tx.customer.create({
              data: { ...data, customerNo, ...(brandScope === "BOTH" ? { brandScope } : {}) },
              select: { id: true },
            });
            upsertImportCustomerIndex(customerIndexes, null, { id: created.id, customerNo, ...data });
            createdCustomerIds.add(created.id);
            await audit(tx, actor, "Customer", created.id, "CUSTOMER_CREATED", [
              "name", "companyName", "whatsapp", "email", "instagram", "address", "city", "notes", "customerTypeId", "leadSourceId", "salesPicId",
            ], { source: "xlsx-import", rowNumber: row.rowNumber });
            createdCount += 1;
            continue;
          }

          const changedFields = [
            current.name !== data.name ? "name" : null,
            current.companyName !== data.companyName ? "companyName" : null,
            current.whatsapp !== data.whatsapp ? "whatsapp" : null,
            current.email !== data.email ? "email" : null,
            current.instagram !== data.instagram ? "instagram" : null,
            current.address !== data.address ? "address" : null,
            current.city !== data.city ? "city" : null,
            current.notes !== data.notes ? "notes" : null,
            current.customerTypeId !== data.customerTypeId ? "customerTypeId" : null,
            current.leadSourceId !== data.leadSourceId ? "leadSourceId" : null,
            current.salesPicId !== data.salesPicId ? "salesPicId" : null,
          ].filter((field): field is string => field !== null);

          const nextCustomer = { id: current.id, customerNo: current.customerNo, ...data };
          upsertImportCustomerIndex(customerIndexes, current, nextCustomer);

          if (!changedFields.length) continue;

          await tx.customer.update({
            where: { id: current.id },
            data: { ...data, version: { increment: 1 } },
          });
          await audit(tx, actor, "Customer", current.id, "CUSTOMER_UPDATED", changedFields, {
            source: "xlsx-import",
            rowNumber: row.rowNumber,
          });
          if (!createdCustomerIds.has(current.id)) updatedCustomerIds.add(current.id);
        }

        return { createdCount, updatedCount: updatedCustomerIds.size };
      },
      CUSTOMER_IMPORT_TRANSACTION_OPTIONS,
    );

    revalidatePath("/crm");
    revalidatePath("/customers");
    revalidateCustomerReminders();
    return flashMessagePath(
      "/customers",
      "notice",
      `Import customer berhasil: ${result.createdCount.toLocaleString("id-ID")} baru, ${result.updatedCount.toLocaleString("id-ID")} diperbarui.`,
    );
  });
}

async function resetCustomerOrderReminderDelivery(tx: Tx, customerId: string, enabled: boolean) {
  const reminders = await tx.customerReminder.findMany({
    where: { customerId, type: "REACTIVATION", resolvedAt: null },
    select: { id: true },
  });
  if (reminders.length) {
    const reminderIds = reminders.map((reminder) => reminder.id);
    await tx.customerReminder.updateMany({ where: { id: { in: reminderIds } }, data: { generation: { increment: 1 } } });
    if (enabled) await tx.customerReminderReceipt.deleteMany({ where: { reminderId: { in: reminderIds } } });
  }
  if (!enabled) {
    const jobs = await tx.whatsAppAutomationJob.findMany({
      where: { customerId, type: "REACTIVATION", status: { in: ["QUEUED", "RETRY"] } },
      select: { id: true },
    });
    if (jobs.length) {
      const ids = jobs.map((job) => job.id);
      await tx.whatsAppAutomationJob.updateMany({ where: { id: { in: ids } }, data: { status: "CANCELLED", lastError: "Reminder order dinonaktifkan." } });
      await tx.whatsAppMessage.updateMany({ where: { automationJobId: { in: ids }, status: { in: ["QUEUED", "FAILED"] } }, data: { status: "CANCELLED", errorMessage: "Reminder order dinonaktifkan." } });
    }
  }
}

export async function updateCustomerAction(formData: FormData) {
  return runRedirectingAction("/customers", async () => {
    const actor = await requireActor(CRM_OPERATOR_ROLES);
    const parsed = updateCustomerSchema.safeParse({
      ...customerFields(formData),
      customerId: formValue(formData, "customerId"),
      version: formValue(formData, "version"),
      orderReminderEnabled: formData.has("orderReminderEnabled") ? formValue(formData, "orderReminderEnabled") : undefined,
    });
    if (!parsed.success) throw new UserFacingError(firstValidationMessage(parsed.error));

    const { customerId, version, orderReminderEnabled, ...fields } = parsed.data;
    const result = await getPrismaClient().$transaction(async (tx) => {
      const current = await tx.customer.findUnique({ where: { id: customerId }, select: { customerTypeId: true, leadSourceId: true, salesPicId: true, orderReminderEnabled: true } });
      if (!current) throw new UserFacingError("Customer tidak ditemukan.");
      const [customerType, leadSource, salesPic] = await Promise.all([
        tx.customerType.findUnique({ where: { id: fields.customerTypeId }, select: { id: true } }),
        fields.leadSourceId ? tx.leadSource.findUnique({ where: { id: fields.leadSourceId }, select: { id: true } }) : null,
        fields.salesPicId ? tx.salesPic.findFirst({ where: { id: fields.salesPicId, OR: [{ isActive: true }, { id: current.salesPicId ?? "" }] }, select: { id: true } }) : null,
      ]);
      if (!customerType) throw new UserFacingError("Jenis customer tidak ditemukan.");
      if (fields.leadSourceId && !leadSource) throw new UserFacingError("Sumber lead tidak ditemukan.");
      if (fields.salesPicId && !salesPic) throw new UserFacingError("Sales/PIC tidak aktif atau tidak ditemukan.");
      const updated = await tx.customer.updateMany({
        where: { id: customerId, version, archivedAt: null },
        data: { ...fields, email: fields.email?.toLowerCase(), ...(orderReminderEnabled === undefined ? {} : { orderReminderEnabled }), version: { increment: 1 } },
      });
      if (updated.count !== 1) throw new UserFacingError("Customer sudah berubah atau telah diarsipkan. Muat ulang halaman.");
      if (orderReminderEnabled !== undefined && orderReminderEnabled !== current.orderReminderEnabled) {
        await resetCustomerOrderReminderDelivery(tx, customerId, orderReminderEnabled);
        await audit(tx, actor, "Customer", customerId, "ORDER_REMINDER_SETTING_UPDATED", ["orderReminderEnabled"]);
      }
      await audit(tx, actor, "Customer", customerId, "CUSTOMER_UPDATED", [
        "name", "companyName", "whatsapp", "email", "instagram", "address", "city", "notes", "customerTypeId", "leadSourceId", "salesPicId",
      ]);
      return updated;
    }, DEAL_TRANSACTION_OPTIONS);
    if (!result.count) throw new UserFacingError("Customer tidak dapat diperbarui.");

    revalidatePath("/customers");
    revalidatePath(`/customers/${customerId}`);
    revalidateCustomerReminders();
    return flashMessagePath("/customers", "notice", "Data customer diperbarui.");
  });
}

export async function updateCustomerOrderReminderAction(formData: FormData) {
  const customerId = String(formData.get("customerId") ?? "");
  return runRedirectingAction(`/customers/${encodeURIComponent(customerId)}`, async () => {
    const actor = await requireActor(CUSTOMER_REMINDER_SETTING_ROLES);
    const parsed = z.object({
      customerId: entityIdSchema,
      version: z.coerce.number().int().positive(),
      enabled: z.enum(["true", "false"]).transform((value) => value === "true"),
    }).safeParse({ customerId, version: formData.get("version"), enabled: formData.get("enabled") });
    if (!parsed.success) throw new UserFacingError(firstValidationMessage(parsed.error));

    await getPrismaClient().$transaction(async (tx) => {
      const updated = await tx.customer.updateMany({
        where: { id: parsed.data.customerId, version: parsed.data.version, archivedAt: null },
        data: { orderReminderEnabled: parsed.data.enabled, version: { increment: 1 } },
      });
      if (!updated.count) throw new UserFacingError("Pengaturan customer sudah berubah. Muat ulang halaman.");
      await resetCustomerOrderReminderDelivery(tx, parsed.data.customerId, parsed.data.enabled);
      await audit(tx, actor, "Customer", parsed.data.customerId, "ORDER_REMINDER_SETTING_UPDATED", ["orderReminderEnabled"]);
    }, DEAL_TRANSACTION_OPTIONS);
    revalidatePath(`/customers/${parsed.data.customerId}`);
    return flashMessagePath(`/customers/${parsed.data.customerId}`, "notice", `Reminder order ${parsed.data.enabled ? "diaktifkan" : "dinonaktifkan"}.`);
  });
}

export async function archiveCustomerAction(formData: FormData) {
  return runRedirectingAction("/customers", async () => {
    const actor = await requireActor(ARCHIVE_ROLES);
    const parsed = archiveCustomerSchema.safeParse({
      customerId: formValue(formData, "customerId"),
      version: formValue(formData, "version"),
    });
    if (!parsed.success) throw new UserFacingError(firstValidationMessage(parsed.error));

    const prisma = getPrismaClient();
    await prisma.$transaction(
      async (tx) => {
        const customer = await tx.customer.findUnique({
          where: { id: parsed.data.customerId },
          select: {
            archivedAt: true,
            opportunities: {
              where: {
                OR: [
                  { stage: { in: OPEN_STAGES } },
                  { salesOrders: { some: { status: "ACTIVE" } } },
                ],
              },
              select: { id: true },
              take: 1,
            },
          },
        });
        if (!customer || customer.archivedAt) throw new UserFacingError("Customer tidak ditemukan atau sudah diarsipkan.");
        if (customer.opportunities.length > 0) {
          throw new UserFacingError("Customer masih memiliki peluang terbuka atau Sales Order aktif.");
        }

        const updated = await tx.customer.updateMany({
          where: { id: parsed.data.customerId, version: parsed.data.version, archivedAt: null },
          data: { archivedAt: new Date(), version: { increment: 1 } },
        });
        if (updated.count !== 1) throw new UserFacingError("Data customer sudah berubah. Muat ulang halaman.");
        await audit(tx, actor, "Customer", parsed.data.customerId, "CUSTOMER_ARCHIVED", ["archivedAt"]);
      },
      DEAL_TRANSACTION_OPTIONS,
    );

    revalidatePath("/crm");
    revalidatePath("/customers");
    revalidatePath(`/customers/${parsed.data.customerId}`);
    revalidateCustomerReminders();
    return flashMessagePath("/customers", "notice", "Customer diarsipkan.");
  });
}

export async function restoreCustomerAction(formData: FormData) {
  return runRedirectingAction("/customers?segment=archived", async () => {
    const actor = await requireActor(ARCHIVE_ROLES);
    const parsed = archiveCustomerSchema.safeParse({
      customerId: formValue(formData, "customerId"),
      version: formValue(formData, "version"),
    });
    if (!parsed.success) throw new UserFacingError(firstValidationMessage(parsed.error));

    await getPrismaClient().$transaction(async (tx) => {
      const updated = await tx.customer.updateMany({
        where: {
          id: parsed.data.customerId,
          version: parsed.data.version,
          archivedAt: { not: null },
        },
        data: { archivedAt: null, version: { increment: 1 } },
      });
      if (updated.count !== 1) {
        throw new UserFacingError("Customer sudah aktif, tidak ditemukan, atau datanya telah berubah. Muat ulang halaman.");
      }
      await audit(tx, actor, "Customer", parsed.data.customerId, "CUSTOMER_RESTORED", ["archivedAt"]);
    }, DEAL_TRANSACTION_OPTIONS);

    revalidatePath("/crm");
    revalidatePath("/customers");
    revalidatePath(`/customers/${parsed.data.customerId}`);
    revalidateCustomerReminders();
    return flashMessagePath("/customers?segment=archived", "notice", "Customer diaktifkan kembali.");
  });
}

export async function createOpportunityAction(formData: FormData) {
  return runRedirectingAction("/crm", async () => {
    const actor = await requireActor(CRM_OPERATOR_ROLES);
    const parsed = createOpportunitySchema.safeParse({
      customerId: formValue(formData, "customerId"),
      ...opportunityInput(formData),
    });
    if (!parsed.success) throw new UserFacingError(firstValidationMessage(parsed.error));
    const scheduleError = validateOpenOpportunitySchedule(parsed.data);
    if (scheduleError) throw new UserFacingError(scheduleError);

    const prisma = getPrismaClient();
    const opportunity = await prisma.$transaction(
      async (tx) => {
        const customer = await tx.customer.findFirst({
          where: { id: parsed.data.customerId, archivedAt: null },
          select: { id: true, leadSourceId: true, salesPicId: true },
        });
        if (!customer) throw new UserFacingError("Customer aktif tidak ditemukan.");

        const leadSourceId = parsed.data.leadSourceId ?? customer.leadSourceId;
        const salesPicId = parsed.data.salesPicId ?? customer.salesPicId;
        const [leadSource, salesPic] = await Promise.all([
          leadSourceId ? tx.leadSource.findFirst({ where: { id: leadSourceId, isActive: true }, select: { id: true } }) : null,
          salesPicId ? tx.salesPic.findFirst({ where: { id: salesPicId, OR: [{ isActive: true }, { id: customer.salesPicId ?? "" }] }, select: { id: true } }) : null,
        ]);
        if (leadSourceId && !leadSource) throw new UserFacingError("Sumber lead tidak aktif atau tidak ditemukan.");
        if (salesPicId && !salesPic) throw new UserFacingError("Sales/PIC tidak aktif atau tidak ditemukan.");
        const category = await resolveOpportunityCategory(tx, parsed.data.productCategoryId);

        const created = await tx.opportunity.create({
          data: {
            opportunityNo: await nextOpportunityNo(tx),
            customerId: customer.id,
            title: parsed.data.title,
            leadSourceId,
            salesPicId,
            productName: parsed.data.productName,
            productCategoryId: category?.id ?? null,
            garmentType: category?.garmentType ?? parsed.data.garmentType ?? null,
            needPurpose: parsed.data.needPurpose,
            specification: parsed.data.specification,
            nextAction: parsed.data.nextAction,
            nextActionAt: jakartaDateTime(parsed.data.nextActionAt),
            stageEnteredAt: new Date(),
          },
          select: { id: true },
        });
        await audit(tx, actor, "Opportunity", created.id, "OPPORTUNITY_CREATED", [
          "customerId", "title", "leadSourceId", "salesPicId", "productName", "garmentType", "productCategoryId", "needPurpose",
          "specification", "nextAction", "nextActionAt", "stage",
        ], { stage: "LEAD_BARU" });
        return created;
      },
      DEAL_TRANSACTION_OPTIONS,
    );

    revalidatePath("/crm");
    revalidatePath("/customers");
    revalidateCustomerReminders();
    return flashMessagePath(`/crm/peluang/${opportunity.id}`, "notice", "Prospek berhasil dibuat.");
  });
}

/**
 * Sumber lead form prospek bisa berupa opsi "Lainnya" atau teks bebas.
 * Helper ini menyamakan perilaku tambah dan edit prospek.
 */
async function resolveProspectLeadSource(
  tx: Tx,
  selectedLeadSourceId: string | undefined,
  rawLeadSourceCustom: string,
) {
  const leadSourceCustom = rawLeadSourceCustom.trim();
  let resolvedLeadSourceId = selectedLeadSourceId;

  if (resolvedLeadSourceId === "custom_other" || (resolvedLeadSourceId && leadSourceCustom)) {
    if (leadSourceCustom) {
      const trimmedCustom = leadSourceCustom.slice(0, 80);
      let customSource = await tx.leadSource.findFirst({
        where: { name: { equals: trimmedCustom, mode: "insensitive" } },
        select: { id: true },
      });
      if (!customSource) {
        customSource = await tx.leadSource.create({
          data: {
            name: trimmedCustom,
            description: "Sumber lead kustom dari form Prospek",
            position: 99,
            isActive: true,
          },
          select: { id: true },
        });
      }
      resolvedLeadSourceId = customSource.id;
    } else if (resolvedLeadSourceId === "custom_other") {
      let otherSource = await tx.leadSource.findFirst({
        where: { name: { equals: "Lainnya", mode: "insensitive" } },
        select: { id: true },
      });
      if (!otherSource) {
        otherSource = await tx.leadSource.create({
          data: { name: "Lainnya", description: "Sumber lead lainnya", position: 99, isActive: true },
          select: { id: true },
        });
      }
      resolvedLeadSourceId = otherSource.id;
    }
  }

  return resolvedLeadSourceId;
}

export async function createProspectAction(formData: FormData) {
  return runRedirectingAction("/crm/prospek", async () => {
    const actor = await requireActor(CRM_OPERATOR_ROLES);
    const customerParsed = createProspectCustomerSchema.safeParse(customerFields(formData));
    if (!customerParsed.success) throw new UserFacingError(firstValidationMessage(customerParsed.error));

    await getPrismaClient().$transaction(async (tx) => {
      // PIC dipilih manual dari master Sales/PIC; boleh kosong (belum ditugaskan).
      const salesPicId = customerParsed.data.salesPicId ?? null;
      if (salesPicId && !await tx.salesPic.findFirst({ where: { id: salesPicId, isActive: true }, select: { id: true } })) {
        throw new UserFacingError("Sales/PIC tidak aktif atau tidak ditemukan.");
      }

      const rawLeadSourceCustom = formValue(formData, "leadSourceCustom");
      const resolvedLeadSourceId = await resolveProspectLeadSource(
        tx,
        customerParsed.data.leadSourceId,
        typeof rawLeadSourceCustom === "string" ? rawLeadSourceCustom : "",
      );

      const [customerType, customerLeadSource] = await Promise.all([
        tx.customerType.findUnique({ where: { id: customerParsed.data.customerTypeId }, select: { id: true } }),
        resolvedLeadSourceId ? tx.leadSource.findFirst({ where: { id: resolvedLeadSourceId, isActive: true }, select: { id: true } }) : null,
      ]);
      if (!customerType) throw new UserFacingError("Jenis customer tidak ditemukan.");
      if (resolvedLeadSourceId && !customerLeadSource) throw new UserFacingError("Sumber lead tidak aktif atau tidak ditemukan.");
      const customer = await tx.customer.create({
        data: {
          ...customerParsed.data,
          leadSourceId: resolvedLeadSourceId,
          salesPicId,
          lifecycle: "PROSPEK",
          email: customerParsed.data.email?.toLowerCase(),
          customerNo: await nextCustomerNo(tx),
          ...(await mergeCustomerAcrossBrands(tx, {
            whatsapp: customerParsed.data.whatsapp,
            email: customerParsed.data.email,
          }) === "BOTH" ? { brandScope: "BOTH" as const } : {}),
        },
        select: { id: true, name: true, leadSourceId: true },
      });
      await audit(tx, actor, "Customer", customer.id, "CUSTOMER_CREATED", [
        "name", "companyName", "whatsapp", "email", "instagram", "address", "city", "notes", "customerTypeId", "leadSourceId", "salesPicId", "lifecycle",
      ]);

      const leadSourceId = customer.leadSourceId;
      const leadSource = leadSourceId ? await tx.leadSource.findFirst({ where: { id: leadSourceId, isActive: true }, select: { id: true } }) : null;
      if (leadSourceId && !leadSource) throw new UserFacingError("Sumber lead tidak aktif atau tidak ditemukan.");

      const created = await tx.opportunity.create({
        data: {
          opportunityNo: await nextOpportunityNo(tx),
          customerId: customer.id,
          title: `Prospek: ${customer.name}`,
          stage: "FOLLOW_UP",
          origin: "PROSPEK_FORM",
          leadSourceId,
          salesPicId,
          stageEnteredAt: new Date(),
        },
        select: { id: true },
      });
      await audit(tx, actor, "Opportunity", created.id, "OPPORTUNITY_CREATED", [
        "customerId", "title", "leadSourceId", "salesPicId", "stage", "origin",
      ], { stage: "FOLLOW_UP", origin: "PROSPEK_FORM" });
      return created;
    }, DEAL_TRANSACTION_OPTIONS);

    revalidatePath("/crm");
    revalidatePath("/crm/prospek");
    revalidatePath("/customers");
    revalidatePath("/dashboard");
    revalidateCustomerReminders();
    return flashMessagePath("/crm/prospek", "notice", "Prospek berhasil dibuat.");
  });
}

/**
 * Hapus prospek dari halaman Prospek, sekaligus membersihkan PO, invoice, dan
 * order yang lahir dari prospek itu ketika admin salah input. Penghapusan
 * ditolak bila sudah ada uang masuk, produksi berjalan, atau pengeluaran.
 */
export async function deleteProspectAction(formData: FormData) {
  const returnTo = prospekReturnPath(formData.get("returnTo"));
  return runRedirectingAction(returnTo, async () => {
    const actor = await requireActor(CRM_OPERATOR_ROLES);
    const parsed = deleteProspectSchema.safeParse({
      opportunityId: formValue(formData, "opportunityId"),
      version: formValue(formData, "version"),
    });
    if (!parsed.success) throw new UserFacingError(firstValidationMessage(parsed.error));

    const deleted = await getPrismaClient().$transaction(async (tx) => {
      const result = await deleteProspectRecord(tx, parsed.data);
      await audit(tx, actor, "Opportunity", parsed.data.opportunityId, "OPPORTUNITY_DELETED", ["stage", "customerId"], {
        opportunityNo: result.opportunityNo,
        customerRemoved: result.customerRemoved,
        purchaseOrders: result.deletedPurchaseOrders,
        invoices: result.deletedInvoices,
        salesOrders: result.deletedSalesOrders,
      });
      for (const invoiceNo of result.deletedInvoices) {
        await audit(tx, actor, "Invoice", parsed.data.opportunityId, "INVOICE_DELETED_WITH_PROSPECT", ["status"], { invoiceNo });
      }
      for (const purchaseOrderNo of result.deletedPurchaseOrders) {
        await audit(tx, actor, "PurchaseOrder", parsed.data.opportunityId, "PURCHASE_ORDER_DELETED_WITH_PROSPECT", ["status"], { purchaseOrderNo });
      }
      if (result.customerRemoved) {
        await audit(tx, actor, "Customer", result.customerId, "CUSTOMER_DELETED", ["lifecycle"]);
      }
      return result;
    }, DEAL_TRANSACTION_OPTIONS);

    // Lampiran PO/desain dibersihkan setelah commit; kegagalan storage tidak
    // membatalkan penghapusan data yang sudah sah.
    if (deleted.filePaths.length) {
      const { error } = await erpStorage(PO_DESIGNS_BUCKET).remove(deleted.filePaths);
      if (error) console.error("[prospect-delete] gagal menghapus lampiran", error.message);
    }

    revalidatePath("/crm");
    revalidatePath("/crm/prospek");
    revalidatePath("/customers");
    revalidatePath("/dashboard");
    revalidateCustomerReminders();
    const documentSummary = [
      deleted.deletedPurchaseOrders.length ? `${deleted.deletedPurchaseOrders.length} PO` : null,
      deleted.deletedInvoices.length ? `${deleted.deletedInvoices.length} invoice` : null,
      deleted.deletedSalesOrders.length ? `${deleted.deletedSalesOrders.length} sales order` : null,
    ].filter((item): item is string => Boolean(item)).join(" dan ");
    return flashMessagePath(
      returnTo,
      "notice",
      `Prospek ${deleted.opportunityNo}${documentSummary ? ` beserta ${documentSummary}` : ""} dihapus.`,
    );
  });
}

/**
 * Edit data prospek dari halaman Prospek. Profil customer dan sumber lead peluang
 * diperbarui bersama; Sales/PIC tetap seperti form tambah prospek (read-only).
 */
export async function updateProspectAction(formData: FormData) {
  const returnTo = prospekReturnPath(formData.get("returnTo"));
  return runRedirectingAction(returnTo, async () => {
    const actor = await requireActor(CRM_OPERATOR_ROLES);
    const parsed = updateProspectSchema.safeParse({
      ...customerFields(formData),
      customerId: formValue(formData, "customerId"),
      opportunityId: formValue(formData, "opportunityId"),
      version: formValue(formData, "version"),
    });
    if (!parsed.success) throw new UserFacingError(firstValidationMessage(parsed.error));

    const { customerId, opportunityId, version, ...fields } = parsed.data;
    await getPrismaClient().$transaction(async (tx) => {
      const [current, opportunity] = await Promise.all([
        tx.customer.findUnique({
          where: { id: customerId },
          select: {
            name: true,
            companyName: true,
            whatsapp: true,
            email: true,
            instagram: true,
            address: true,
            city: true,
            notes: true,
            customerTypeId: true,
            leadSourceId: true,
            archivedAt: true,
          },
        }),
        tx.opportunity.findFirst({
          where: { id: opportunityId, customerId },
          select: { id: true, title: true, leadSourceId: true },
        }),
      ]);
      if (!current || current.archivedAt) throw new UserFacingError("Prospek tidak ditemukan atau customer telah diarsipkan.");
      if (!opportunity) throw new UserFacingError("Peluang prospek tidak ditemukan.");

      const rawLeadSourceCustom = formValue(formData, "leadSourceCustom");
      const resolvedLeadSourceId = await resolveProspectLeadSource(
        tx,
        fields.leadSourceId,
        typeof rawLeadSourceCustom === "string" ? rawLeadSourceCustom : "",
      );

      const [customerType, leadSource] = await Promise.all([
        tx.customerType.findUnique({ where: { id: fields.customerTypeId }, select: { id: true } }),
        resolvedLeadSourceId ? tx.leadSource.findFirst({ where: { id: resolvedLeadSourceId, isActive: true }, select: { id: true } }) : null,
      ]);
      if (!customerType) throw new UserFacingError("Jenis customer tidak ditemukan.");
      if (resolvedLeadSourceId && !leadSource) throw new UserFacingError("Sumber lead tidak aktif atau tidak ditemukan.");

      const data = {
        name: fields.name,
        companyName: fields.companyName ?? null,
        whatsapp: fields.whatsapp ?? null,
        email: fields.email?.toLowerCase() ?? null,
        instagram: fields.instagram ?? null,
        address: fields.address ?? null,
        city: fields.city ?? null,
        notes: fields.notes ?? null,
        customerTypeId: fields.customerTypeId,
        leadSourceId: resolvedLeadSourceId ?? null,
        version: { increment: 1 },
      };
      const updated = await tx.customer.updateMany({
        where: { id: customerId, version, archivedAt: null },
        data,
      });
      if (updated.count !== 1) throw new UserFacingError("Data prospek sudah berubah. Muat ulang halaman lalu coba lagi.");

      const nextTitle = opportunity.title.startsWith("Prospek: ") ? `Prospek: ${fields.name}` : opportunity.title;
      const leadSourceChanged = opportunity.leadSourceId !== data.leadSourceId;
      const titleChanged = opportunity.title !== nextTitle;
      const opportunityUpdated = await tx.opportunity.updateMany({
        where: { id: opportunityId, customerId },
        data: {
          leadSourceId: data.leadSourceId,
          ...(titleChanged ? { title: nextTitle } : {}),
          version: { increment: 1 },
        },
      });
      if (opportunityUpdated.count !== 1) throw new UserFacingError("Peluang prospek sudah berubah. Muat ulang halaman lalu coba lagi.");

      const changedFields = [
        current.name !== data.name ? "name" : null,
        current.companyName !== data.companyName ? "companyName" : null,
        current.whatsapp !== data.whatsapp ? "whatsapp" : null,
        current.email !== data.email ? "email" : null,
        current.instagram !== data.instagram ? "instagram" : null,
        current.address !== data.address ? "address" : null,
        current.city !== data.city ? "city" : null,
        current.notes !== data.notes ? "notes" : null,
        current.customerTypeId !== data.customerTypeId ? "customerTypeId" : null,
        current.leadSourceId !== data.leadSourceId ? "leadSourceId" : null,
      ].filter((field): field is string => field !== null);

      if (changedFields.length) {
        await audit(tx, actor, "Customer", customerId, "CUSTOMER_UPDATED", changedFields);
      }
      if (leadSourceChanged || titleChanged) {
        await audit(tx, actor, "Opportunity", opportunityId, "OPPORTUNITY_UPDATED", [
          ...(leadSourceChanged ? ["leadSourceId"] : []),
          ...(titleChanged ? ["title"] : []),
        ]);
      }
    }, DEAL_TRANSACTION_OPTIONS);

    revalidatePath("/crm");
    revalidatePath("/crm/prospek");
    revalidatePath(`/crm/peluang/${opportunityId}`);
    revalidatePath("/customers");
    revalidatePath(`/customers/${customerId}`);
    revalidatePath("/dashboard");
    return flashMessagePath(returnTo, "notice", "Data prospek diperbarui.");
  });
}

export async function createRepeatOrderAction(formData: FormData) {
  return runRedirectingAction("/customers", async () => {
    const actor = await requireActor(CRM_OPERATOR_ROLES);
    const customerId = entityIdSchema.safeParse(formValue(formData, "customerId"));
    if (!customerId.success) throw new UserFacingError("Pilih customer lama.");

    const opportunity = await getPrismaClient().$transaction(async (tx) => {
      const customer = await tx.customer.findFirst({
        where: { id: customerId.data, archivedAt: null, lifecycle: "CUSTOMER" },
        select: { id: true, name: true, leadSourceId: true, salesPicId: true },
      });
      if (!customer) throw new UserFacingError("Customer aktif tidak ditemukan.");
      if (customer.leadSourceId && !await tx.leadSource.findFirst({ where: { id: customer.leadSourceId, isActive: true }, select: { id: true } })) {
        throw new UserFacingError("Sumber lead customer tidak aktif atau tidak ditemukan.");
      }
      const created = await tx.opportunity.create({
        data: {
          opportunityNo: await nextOpportunityNo(tx),
          customerId: customer.id,
          title: `Repeat Order: ${customer.name}`,
          stage: "NEGOSIASI",
          isRepeatOrder: true,
          origin: "REPEAT_ORDER",
          leadSourceId: customer.leadSourceId,
          salesPicId: customer.salesPicId,
          stageEnteredAt: new Date(),
        },
        select: { id: true },
      });
      await audit(tx, actor, "Opportunity", created.id, "OPPORTUNITY_CREATED", ["customerId", "title", "stage", "leadSourceId", "salesPicId"], { stage: "NEGOSIASI", repeatOrder: true });
      return created;
    }, DEAL_TRANSACTION_OPTIONS);

    revalidatePath("/crm");
    revalidatePath("/crm/prospek");
    revalidatePath("/customers");
    revalidatePath(`/customers/${customerId.data}`);
    revalidatePath("/dashboard");
    return flashMessagePath(`/crm/peluang/${opportunity.id}`, "notice", "Repeat Order berhasil dibuat.");
  });
}

export async function updateOpportunityAction(formData: FormData) {
  return runRedirectingAction(opportunityTabFallback(formData, "po"), async () => {
    const actor = await requireActor(CRM_OPERATOR_ROLES);
    const parsed = updateOpportunitySchema.safeParse({
      opportunityId: formValue(formData, "opportunityId"),
      version: formValue(formData, "version"),
      ...opportunityInput(formData),
    });
    if (!parsed.success) throw new UserFacingError(firstValidationMessage(parsed.error));

    const result = await getPrismaClient().$transaction(async (tx) => {
      const current = await tx.opportunity.findUnique({
        where: { id: parsed.data.opportunityId },
        select: { stage: true, salesPicId: true },
      });
      if (!current) throw new UserFacingError("Peluang tidak ditemukan.");
      if (OPEN_STAGES.includes(current.stage)) {
        const scheduleError = validateOpenOpportunitySchedule(parsed.data);
        if (scheduleError) throw new UserFacingError(scheduleError);
      }
      const category = await resolveOpportunityCategory(tx, parsed.data.productCategoryId);

      const [leadSource, salesPic] = await Promise.all([
        parsed.data.leadSourceId ? tx.leadSource.findFirst({ where: { id: parsed.data.leadSourceId, isActive: true }, select: { id: true } }) : null,
        parsed.data.salesPicId ? tx.salesPic.findFirst({ where: { id: parsed.data.salesPicId, OR: [{ isActive: true }, { id: current.salesPicId ?? "" }] }, select: { id: true } }) : null,
      ]);
      if (parsed.data.leadSourceId && !leadSource) throw new UserFacingError("Sumber lead tidak aktif atau tidak ditemukan.");
      if (parsed.data.salesPicId && !salesPic) throw new UserFacingError("Sales/PIC tidak aktif atau tidak ditemukan.");
      const updated = await tx.opportunity.updateMany({
        where: { id: parsed.data.opportunityId, version: parsed.data.version },
        data: {
          title: parsed.data.title,
          leadSourceId: parsed.data.leadSourceId ?? null,
          salesPicId: parsed.data.salesPicId ?? null,
          productName: parsed.data.productName ?? null,
          productCategoryId: category?.id ?? null,
          garmentType: category?.garmentType ?? parsed.data.garmentType ?? null,
          needPurpose: parsed.data.needPurpose ?? null,
          specification: parsed.data.specification ?? null,
          nextAction: parsed.data.nextAction ?? null,
          nextActionAt: jakartaDateTime(parsed.data.nextActionAt),
          version: { increment: 1 },
        },
      });
      if (updated.count !== 1) throw new UserFacingError("Peluang sudah berubah. Muat ulang halaman.");
      await audit(tx, actor, "Opportunity", parsed.data.opportunityId, "OPPORTUNITY_UPDATED", [
        "title", "leadSourceId", "salesPicId", "productName", "garmentType", "productCategoryId", "needPurpose", "specification",
        "nextAction", "nextActionAt",
      ]);
      return updated;
    }, DEAL_TRANSACTION_OPTIONS);
    if (!result.count) throw new UserFacingError("Peluang tidak dapat diperbarui.");

    revalidatePath("/crm");
    revalidatePath(`/crm/peluang/${parsed.data.opportunityId}`);
    return flashMessagePath(`/crm/peluang/${parsed.data.opportunityId}?tab=po`, "notice", "Peluang diperbarui.");
  });
}

async function moveOpportunityStage(formData: FormData) {
  const actor = await requireActor(CRM_OPERATOR_ROLES);
  const parsed = moveOpportunitySchema.safeParse({
    opportunityId: formValue(formData, "opportunityId"),
    version: formValue(formData, "version"),
    stage: formValue(formData, "stage"),
    cancelReason: formValue(formData, "cancelReason"),
  });
  if (!parsed.success) throw new UserFacingError(firstValidationMessage(parsed.error));

  // Pindah stage kanban memakai anggaran transaksi yang sama seperti Deal: pooler Supabase
  // lambat (ratusan ms per query) sehingga default Prisma (maxWait 2s / timeout 5s) bisa P2028.
  const customerId = await getPrismaClient().$transaction(async (tx) => {
    const current = await tx.opportunity.findUnique({
      where: { id: parsed.data.opportunityId },
      select: { stage: true, customerId: true },
    });
    if (!current) throw new UserFacingError("Peluang tidak ditemukan.");
    if (current.stage === "DEAL") throw new UserFacingError("Deal hanya dapat dibatalkan melalui Sales Order oleh Admin.");
    const allowedTransitions: Record<string, readonly string[]> = {
      LEAD_BARU: ["FOLLOW_UP", "NEGOSIASI", "LOST"],
      FOLLOW_UP: ["NEGOSIASI", "LOST"],
      NEGOSIASI: ["FOLLOW_UP", "LOST"],
      LOST: ["FOLLOW_UP"],
    };
    if (!allowedTransitions[current.stage]?.includes(parsed.data.stage)) {
      throw new UserFacingError(`Status ${STAGE_LABEL[current.stage]} tidak dapat langsung dipindahkan ke ${STAGE_LABEL[parsed.data.stage]}.`);
    }

    const updated = await tx.opportunity.updateMany({
      where: { id: parsed.data.opportunityId, version: parsed.data.version, stage: { not: "DEAL" } },
      data: {
        stage: parsed.data.stage,
        stageEnteredAt: new Date(),
        nextAction: parsed.data.stage === "LOST" ? null : undefined,
        nextActionAt: parsed.data.stage === "LOST" ? null : undefined,
        cancelReason: parsed.data.stage === "LOST" ? parsed.data.cancelReason : null,
        version: { increment: 1 },
      },
    });
    if (updated.count !== 1) throw new UserFacingError("Status sudah berubah. Muat ulang board.");
    const auditEvent = await audit(tx, actor, "Opportunity", parsed.data.opportunityId, "OPPORTUNITY_STAGE_CHANGED", [
      "stage", "nextAction", "nextActionAt", "cancelReason",
    ], { from: current.stage, to: parsed.data.stage });
    await addSystemActivity(tx, actor, {
      customerId: current.customerId,
      opportunityId: parsed.data.opportunityId,
      systemEvent: "STAGE_CHANGED",
      content: parsed.data.stage === "LOST" && parsed.data.cancelReason
        ? `Status peluang berubah dari ${STAGE_LABEL[current.stage]} menjadi Lost. Alasan: ${parsed.data.cancelReason}`
        : `Status peluang berubah dari ${STAGE_LABEL[current.stage]} menjadi ${STAGE_LABEL[parsed.data.stage]}.`,
      metadata: {
        from: current.stage,
        to: parsed.data.stage,
        ...(parsed.data.cancelReason ? { cancelReason: parsed.data.cancelReason } : {}),
      },
      sourceAuditEventId: auditEvent.id,
    });
    if (parsed.data.stage === "LOST") {
      await rearmCustomerRemindersAfterLost(tx, current.customerId);
    }
    return current.customerId;
  }, DEAL_TRANSACTION_OPTIONS);

  revalidatePath("/crm");
  revalidatePath(`/crm/peluang/${parsed.data.opportunityId}`);
  revalidatePath(`/customers/${customerId}`);
  revalidateTag("pipeline-data", { expire: 0 });
  revalidateCustomerReminders();
  return { ...parsed.data, customerId };
}

export async function moveOpportunityStageAction(formData: FormData) {
  const redirectPath = opportunityRedirectPath(formData);
  return runRedirectingAction(redirectPath, async () => {
    await moveOpportunityStage(formData);
    return flashMessagePath(redirectPath, "notice", "Status peluang diperbarui.");
  });
}

export async function moveOpportunityStageOptimisticAction(formData: FormData) {
  try {
    const moved = await moveOpportunityStage(formData);
    return { ok: true as const, opportunityId: moved.opportunityId, version: moved.version + 1 };
  } catch (error) {
    return { ok: false as const, kind: flashKindForError(error), message: messageForError(error) };
  }
}

export async function setOpportunityPinAction(formData: FormData) {
  try {
    await requireActor(CRM_OPERATOR_ROLES);
    const parsed = setOpportunityPinSchema.safeParse({
      opportunityId: formValue(formData, "opportunityId"),
      pinned: formValue(formData, "pinned"),
    });
    if (!parsed.success) throw new UserFacingError(firstValidationMessage(parsed.error));
    const pinned = parsed.data.pinned === "true";

    const opportunity = await getPrismaClient().opportunity.findUnique({
      where: { id: parsed.data.opportunityId },
      select: { stage: true, pinnedAt: true },
    });
    if (!opportunity) throw new UserFacingError("Peluang tidak ditemukan.");
    if (pinned && !canPinOpportunity(opportunity.stage)) {
      throw new UserFacingError("Hanya kartu Follow Up dan Negosiasi yang bisa disematkan.");
    }

    const nextPinnedAt = pinned ? opportunity.pinnedAt ?? new Date() : null;
    await getPrismaClient().opportunity.update({
      where: { id: parsed.data.opportunityId },
      data: { pinnedAt: nextPinnedAt },
    });

    revalidatePath("/crm");
    revalidateTag("pipeline-data", { expire: 0 });
    return { ok: true as const, opportunityId: parsed.data.opportunityId, pinnedAt: nextPinnedAt?.toISOString() ?? null };
  } catch (error) {
    return { ok: false as const, kind: flashKindForError(error), message: messageForError(error) };
  }
}

export async function addCommunicationActivityAction(formData: FormData) {
  const fallbackOpportunityId = entityIdSchema.safeParse(formValue(formData, "opportunityId"));
  const fallbackCustomerId = entityIdSchema.safeParse(formValue(formData, "customerId"));
  const fallbackPath = fallbackOpportunityId.success
    ? `/crm/peluang/${fallbackOpportunityId.data}?tab=aktivitas`
    : fallbackCustomerId.success ? `/customers/${fallbackCustomerId.data}` : "/customers";

  return runRedirectingAction(fallbackPath, async () => {
    const actor = await requireActor(CRM_OPERATOR_ROLES);
    const parsed = addCommunicationActivitySchema.safeParse({
      context: formValue(formData, "context"),
      customerId: formValue(formData, "customerId"),
      opportunityId: formValue(formData, "opportunityId"),
      channel: formValue(formData, "channel"),
      direction: formValue(formData, "direction"),
      occurredAt: formValue(formData, "occurredAt"),
      content: formValue(formData, "content"),
    });
    if (!parsed.success) throw new UserFacingError(firstValidationMessage(parsed.error));
    const occurredAt = jakartaDateTime(parsed.data.occurredAt);
    if (!occurredAt || occurredAt > new Date()) throw new UserFacingError("Waktu aktivitas tidak boleh berada di masa depan.");

    await getPrismaClient().$transaction(async (tx) => {
      const customer = await tx.customer.findUnique({
        where: { id: parsed.data.customerId },
        select: { id: true, archivedAt: true },
      });
      if (!customer) throw new UserFacingError("Customer tidak ditemukan.");
      if (customer.archivedAt) throw new UserFacingError("Pulihkan customer sebelum mencatat aktivitas baru.");
      if (parsed.data.opportunityId) {
        const opportunity = await tx.opportunity.findFirst({
          where: { id: parsed.data.opportunityId, customerId: customer.id },
          select: { id: true },
        });
        if (!opportunity) throw new UserFacingError("Peluang tidak terhubung ke customer ini.");
      }

      const activity = await tx.communicationActivity.create({
        data: {
          customerId: customer.id,
          opportunityId: parsed.data.opportunityId,
          authorId: actor.id,
          kind: parsed.data.channel === "INTERNAL_NOTE" ? "INTERNAL_NOTE" : "COMMUNICATION",
          channel: parsed.data.channel === "INTERNAL_NOTE" ? null : parsed.data.channel,
          direction: parsed.data.channel === "INTERNAL_NOTE" ? null : parsed.data.direction,
          content: parsed.data.content,
          occurredAt,
        },
        select: { id: true },
      });
      await audit(tx, actor, "CommunicationActivity", activity.id, "COMMUNICATION_ACTIVITY_ADDED", [
        "kind", "channel", "direction", "content", "occurredAt",
      ], { customerId: customer.id, opportunityId: parsed.data.opportunityId ?? null });
    }, DEAL_TRANSACTION_OPTIONS);

    revalidatePath(`/customers/${parsed.data.customerId}`);
    if (parsed.data.opportunityId) revalidatePath(`/crm/peluang/${parsed.data.opportunityId}`);
    const destination = parsed.data.context === "opportunity" && parsed.data.opportunityId
      ? `/crm/peluang/${parsed.data.opportunityId}?tab=aktivitas`
      : `/customers/${parsed.data.customerId}`;
    return flashMessagePath(destination, "notice", "Aktivitas komunikasi ditambahkan.");
  });
}

export async function recordFollowUpResultAction(formData: FormData) {
  return runRedirectingAction("/crm/follow-up", async () => {
    const actor = await requireActor(CRM_OPERATOR_ROLES);
    const parsed = recordFollowUpResultSchema.safeParse({
      opportunityId: formValue(formData, "opportunityId"),
      version: formValue(formData, "version"),
      content: formValue(formData, "content"),
      contactedAt: formValue(formData, "contactedAt"),
      channel: formValue(formData, "channel"),
      direction: formValue(formData, "direction"),
      nextAction: formValue(formData, "nextAction"),
      nextActionAt: formValue(formData, "nextActionAt"),
      stage: formValue(formData, "stage"),
      cancelReason: formValue(formData, "cancelReason"),
    });
    if (!parsed.success) throw new UserFacingError(firstValidationMessage(parsed.error));

    const contactedAt = jakartaDateTime(parsed.data.contactedAt);
    if (!contactedAt || contactedAt > new Date()) throw new UserFacingError("Waktu kontak tidak boleh berada di masa depan.");
    const nextActionAt = parsed.data.stage === "LOST" ? null : jakartaDateTime(parsed.data.nextActionAt);
    if (nextActionAt && nextActionAt <= contactedAt) throw new UserFacingError("Jadwal berikutnya harus setelah waktu kontak.");

    const customerId = await getPrismaClient().$transaction(async (tx) => {
      const current = await tx.opportunity.findUnique({
        where: { id: parsed.data.opportunityId },
        select: { customerId: true, stage: true, customer: { select: { archivedAt: true } } },
      });
      if (!current) throw new UserFacingError("Peluang tidak ditemukan.");
      if (current.customer.archivedAt) throw new UserFacingError("Pulihkan customer sebelum mencatat follow-up.");

      const updated = await tx.opportunity.updateMany({
        where: { id: parsed.data.opportunityId, version: parsed.data.version, stage: { notIn: ["DEAL", "LOST"] } },
        data: {
          stage: parsed.data.stage,
          ...(current.stage !== parsed.data.stage ? { stageEnteredAt: contactedAt } : {}),
          lastContactedAt: contactedAt,
          nextAction: parsed.data.stage === "LOST" ? null : parsed.data.nextAction,
          nextActionAt,
          cancelReason: parsed.data.stage === "LOST" ? parsed.data.cancelReason : null,
          version: { increment: 1 },
        },
      });
      if (updated.count !== 1) throw new UserFacingError("Peluang sudah berubah atau telah ditutup. Muat ulang halaman.");
      const activity = await tx.communicationActivity.create({
        data: {
          customerId: current.customerId,
          opportunityId: parsed.data.opportunityId,
          authorId: actor.id,
          kind: "COMMUNICATION",
          channel: parsed.data.channel,
          direction: parsed.data.direction,
          content: parsed.data.content,
          occurredAt: contactedAt,
          metadata: {
            stage: parsed.data.stage,
            ...(parsed.data.nextAction ? { nextAction: parsed.data.nextAction } : {}),
            ...(nextActionAt ? { nextActionAt: nextActionAt.toISOString() } : {}),
            ...(parsed.data.cancelReason ? { cancelReason: parsed.data.cancelReason } : {}),
          },
        },
        select: { id: true },
      });
      await audit(tx, actor, "Opportunity", parsed.data.opportunityId, "FOLLOW_UP_RECORDED", [
        "lastContactedAt", "nextAction", "nextActionAt", "stage", "cancelReason", "communicationActivityId",
      ], { communicationActivityId: activity.id });
      if (parsed.data.stage === "LOST") {
        await rearmCustomerRemindersAfterLost(tx, current.customerId);
      }
      return current.customerId;
    }, DEAL_TRANSACTION_OPTIONS);

    revalidatePath("/crm");
    revalidatePath("/crm/follow-up");
    revalidatePath(`/crm/peluang/${parsed.data.opportunityId}`);
    revalidatePath(`/customers/${customerId}`);
    revalidateCustomerReminders();
    return flashMessagePath("/crm/follow-up", "notice", "Hasil follow-up dan langkah berikutnya tersimpan.");
  });
}

export async function createPurchaseOrderDraftAction(_prevState: FormActionState, formData: FormData): Promise<FormActionState> {
  return runFormAction("create-po-draft", async () => {
    const timer = documentTimer("create-po-draft");
    const actor = await requireActor(CRM_OPERATOR_ROLES);
    timer.mark("auth");
    const parsed = purchaseOrderDraftSchema.safeParse(purchaseOrderInput(formData));
    if (!parsed.success) throw new UserFacingError(firstValidationMessage(parsed.error));
    timer.mark("parse");

    const prisma = getPrismaClient();
    const purchaseOrderId = randomUUID();
    const preparedItems = await preparePoItems(formData, parsed.data.items);
    const rows = await preparePurchaseOrderRows(prisma, preparedItems);
    timer.mark("rows");
    const allDecorationMethods = [...new Set(preparedItems.flatMap((item) => item.decorationMethods))];
    const { uploads: draftDesignUploads, uploadedDesignPaths } = await preparePoDesignUploads(formData, parsed.data.items, purchaseOrderId);
    await prisma.$transaction(async (tx) => {
        const opportunity = await tx.opportunity.findUnique({
          where: { id: parsed.data.opportunityId },
          select: {
            stage: true,
            customer: { select: { id: true, name: true, poCustomerCode: true, archivedAt: true } },
            purchaseOrders: { where: { status: "DRAFT" }, select: { id: true }, take: 1 },
            _count: { select: { purchaseOrders: true } },
          },
        });
        if (!opportunity || opportunity.customer.archivedAt) throw new UserFacingError("Peluang aktif tidak ditemukan.");
        if (opportunity.stage !== "NEGOSIASI") throw new UserFacingError("PO hanya dapat dibuat saat peluang berada di Negosiasi.");
        if (opportunity.purchaseOrders.length) throw new UserFacingError("Selesaikan draft PO yang sedang aktif.");
        if (opportunity._count.purchaseOrders > 0) throw new UserFacingError("Peluang ini sudah punya riwayat PO. Gunakan tombol Buat PO baru pada dokumen terakhir.");

        const category = await resolveProductCategory(tx, parsed.data.productCategoryId, parsed.data.garmentType);
        const itemCategories = await Promise.all(preparedItems.map((item) => resolveProductCategory(tx, item.productCategoryId, category.garmentType)));
        const created = await tx.purchaseOrder.create({
          data: {
            id: purchaseOrderId,
            purchaseOrderNo: await nextPurchaseOrderNo(tx, opportunity.customer),
            namaPO: parsed.data.namaPO?.trim() || buildPurchaseOrderName({ customerName: opportunity.customer.name, itemNames: parsed.data.items.map((item) => item.name) }),
            namaPOPenjahit: parsed.data.namaPOPenjahit?.trim()
              || penjahitNameFromCustomer(parsed.data.namaPO?.trim() || buildPurchaseOrderName({ customerName: opportunity.customer.name, itemNames: parsed.data.items.map((item) => item.name) }))
              || buildPurchaseOrderPenjahitName({ customerName: opportunity.customer.name, itemNames: parsed.data.items.map((item) => item.name) }),
            opportunityId: parsed.data.opportunityId,
            revision: 1,
            garmentType: category.garmentType,
            productCategoryId: category.productCategoryId,
            // Kolom legacy: label dokumen & data lama — kini diisi otomatis dari nama produk item pertama.
            productName: parsed.data.items[0]?.name ?? "",
            instansi: parsed.data.instansi,
            material: parsed.data.material,
            // Kolom header = warna produk pertama (legacy); warna asli disimpan per item.
            color: parsed.data.items[0]?.baseColor ?? null,
            baseColor: parsed.data.items[0]?.baseColor ?? null,
            variationColor: parsed.data.items[0]?.variationColor ?? null,
            decorationMethod: legacyDecorationMethod(allDecorationMethods),
            decorationMethods: allDecorationMethods,
            orderDate: optionalDate(parsed.data.orderDate),
            sampleSize: category.garmentType === "JERSEY" ? parsed.data.sampleSize : null,
            designNotes: parsed.data.designNotes,
            notes: parsed.data.notes,
            deadline: earliestItemDeadline(parsed.data.items),
            depositRequired: parsed.data.depositRequired,
            designTask: {
              create: {
                deadline: optionalDate(parsed.data.designDeadline)!,
                revisions: { create: poDesignRevisionData(draftDesignUploads, preparedItems, actor.id) },
              },
            },
            createdById: actor.id,
            items: {
              create: preparedItems.map((item, position) => ({
                id: item.itemId,
                position,
                name: item.name,
                pola: item.pola,
                material: item.material,
                baseColor: item.baseColor,
                variationColor: item.variationColor ?? null,
                productCategoryId: itemCategories[position]?.productCategoryId ?? null,
                garmentType: itemCategories[position]?.garmentType ?? category.garmentType,
                decorationMethods: [...new Set(item.decorationMethods)],
                designNotes: item.designNotes,
                deadline: optionalDate(item.deadline),
                rosterExtraLabel: rosterExtraLabelOrNull(item.rosterExtraLabel),
              })),
            },
            sizes: { create: rows.sizes },
            rosterEntries: { create: rows.roster },
          },
          select: { id: true },
        });
        const snapshot = await purchaseOrderSnapshot(tx, created.id);
        await audit(tx, actor, "PurchaseOrder", created.id, "PURCHASE_ORDER_DRAFT_CREATED", [
          "garmentType", "productCategoryId", "productName", "instansi", "material", "baseColor", "variationColor", "decorationMethods", "orderDate", "sampleSize", "designNotes", "notes", "deadline", "designDeadline", "depositRequired", "items", "sizes", "roster",
        ], { opportunityId: parsed.data.opportunityId }, diffSnapshots({}, snapshot));
    }, DOCUMENT_DRAFT_TRANSACTION_OPTIONS).catch(async (error) => {
      if (uploadedDesignPaths.length) await erpStorage(PO_DESIGNS_BUCKET).remove(uploadedDesignPaths);
      throw error;
    });
    timer.mark("transaction");

    revalidatePath("/crm");
    revalidatePath(`/crm/peluang/${parsed.data.opportunityId}`);
    timer.mark("revalidate");
    return flashMessagePath(`/crm/peluang/${parsed.data.opportunityId}?tab=po`, "notice", "Draft PO dibuat.");
  });
}

export async function updatePurchaseOrderDraftAction(_prevState: FormActionState, formData: FormData): Promise<FormActionState> {
  return runFormAction("update-po-draft", async () => {
    const timer = documentTimer("update-po-draft");
    const actor = await requireActor(CRM_OPERATOR_ROLES);
    timer.mark("auth");
    const parsed = purchaseOrderDraftSchema.safeParse(purchaseOrderInput(formData));
    if (!parsed.success || !parsed.data.purchaseOrderId || !parsed.data.version) {
      throw new UserFacingError(parsed.success ? "Identitas PO tidak lengkap." : firstValidationMessage(parsed.error));
    }
    timer.mark("parse");
    const prisma = getPrismaClient();
    const purchaseOrderId = parsed.data.purchaseOrderId;
    const preparedItems = await preparePoItems(formData, parsed.data.items);
    const rows = await preparePurchaseOrderRows(prisma, preparedItems);
    timer.mark("rows");
    const allDecorationMethods = [...new Set(preparedItems.flatMap((item) => item.decorationMethods))];
    await prisma.$transaction(async (tx) => {
        const category = await resolveProductCategory(tx, parsed.data.productCategoryId, parsed.data.garmentType);
        const itemCategories = await Promise.all(preparedItems.map((item) => resolveProductCategory(tx, item.productCategoryId, category.garmentType)));
        // Snapshot sebelum perubahan menjadi sisi "sebelum" pada riwayat revisi.
        const beforeSnapshot = await purchaseOrderSnapshot(tx, purchaseOrderId);
        const updated = await tx.purchaseOrder.updateMany({
          where: { id: purchaseOrderId, opportunityId: parsed.data.opportunityId, status: "DRAFT", version: parsed.data.version, opportunity: { purchaseOrders: { none: { status: "AGREED" } }, invoices: { none: { status: "ISSUED" } } } },
          data: {
            garmentType: category.garmentType,
            productCategoryId: category.productCategoryId,
            productName: parsed.data.items[0]?.name ?? "",
            instansi: parsed.data.instansi,
            material: parsed.data.material,
            // Kolom header = warna produk pertama (legacy); warna asli disimpan per item.
            color: parsed.data.items[0]?.baseColor ?? null,
            baseColor: parsed.data.items[0]?.baseColor ?? null,
            variationColor: parsed.data.items[0]?.variationColor ?? null,
            decorationMethod: legacyDecorationMethod(allDecorationMethods),
            decorationMethods: allDecorationMethods,
            orderDate: optionalDate(parsed.data.orderDate),
            sampleSize: category.garmentType === "JERSEY" ? parsed.data.sampleSize : null,
            designNotes: parsed.data.designNotes,
            notes: parsed.data.notes,
            deadline: earliestItemDeadline(parsed.data.items),
            depositRequired: parsed.data.depositRequired,
            version: { increment: 1 },
          },
        });
        if (updated.count !== 1) throw new UserFacingError("Draft sudah berubah atau tidak lagi dapat diedit.");
        await tx.designTask.upsert({ where: { purchaseOrderId }, update: { deadline: optionalDate(parsed.data.designDeadline)! }, create: { purchaseOrderId, deadline: optionalDate(parsed.data.designDeadline)! } });
        // Edit draft mengganti baris item (id baru). Deadline & desain penjahit disalin
        // per posisi supaya data yang sudah diunggah lewat "Edit PDF Penjahit" tidak hilang.
        const previousItems = await tx.purchaseOrderItem.findMany({
          where: { purchaseOrderId },
          orderBy: { position: "asc" },
          select: {
            position: true,
            penjahitDeadline: true,
            sampleQty: true,
            sampleSize: true,
            sampleSleeve: true,
            sampleName: true,
            designs: { orderBy: { position: "asc" }, select: { position: true, path: true, originalName: true, contentType: true, sizeBytes: true } },
          },
        });
        await tx.purchaseOrderRosterEntry.deleteMany({ where: { purchaseOrderId } });
        await tx.purchaseOrderSize.deleteMany({ where: { purchaseOrderId } });
        await tx.purchaseOrderItem.deleteMany({ where: { purchaseOrderId } });
        await tx.purchaseOrderItem.createMany({
          data: preparedItems.map((item, position) => ({
            id: item.itemId,
            purchaseOrderId,
            position,
            name: item.name,
            pola: item.pola,
            material: item.material,
            baseColor: item.baseColor,
            variationColor: item.variationColor ?? null,
            penjahitDeadline: previousItems[position]?.penjahitDeadline ?? null,
            sampleQty: previousItems[position]?.sampleQty ?? 1,
            sampleSize: previousItems[position]?.sampleSize ?? null,
            sampleSleeve: previousItems[position]?.sampleSleeve ?? null,
            sampleName: previousItems[position]?.sampleName ?? null,
            productCategoryId: itemCategories[position]?.productCategoryId ?? null,
            garmentType: itemCategories[position]?.garmentType ?? category.garmentType,
            decorationMethods: [...new Set(item.decorationMethods)],
            designNotes: item.designNotes ?? null,
            deadline: optionalDate(item.deadline),
            rosterExtraLabel: rosterExtraLabelOrNull(item.rosterExtraLabel),
          })),
        });
        const carriedDesigns = preparedItems.flatMap((item, position) =>
          (previousItems[position]?.designs ?? []).map((design) => ({
            itemId: item.itemId,
            position: design.position,
            path: design.path,
            originalName: design.originalName,
            contentType: design.contentType,
            sizeBytes: design.sizeBytes,
          })),
        );
        if (carriedDesigns.length) await tx.purchaseOrderItemDesign.createMany({ data: carriedDesigns });
        await tx.purchaseOrderSize.createMany({
          data: rows.sizes.map((item) => ({ purchaseOrderId, ...item })),
        });
        if (rows.roster.length) await tx.purchaseOrderRosterEntry.createMany({ data: rows.roster.map((item) => ({ purchaseOrderId, ...item })) });
        const afterSnapshot = await purchaseOrderSnapshot(tx, purchaseOrderId);
        await audit(tx, actor, "PurchaseOrder", purchaseOrderId, "PURCHASE_ORDER_DRAFT_UPDATED", [
          "garmentType", "productCategoryId", "productName", "instansi", "material", "baseColor", "variationColor", "decorationMethods", "orderDate", "sampleSize", "designNotes", "notes", "deadline", "designDeadline", "depositRequired", "items", "sizes", "roster",
        ], undefined, diffSnapshots(beforeSnapshot, afterSnapshot));
    }, DOCUMENT_DRAFT_TRANSACTION_OPTIONS);
    timer.mark("transaction");

    revalidatePath("/crm");
    revalidatePath(`/crm/peluang/${parsed.data.opportunityId}`);
    timer.mark("revalidate");
    return flashMessagePath(`/crm/peluang/${parsed.data.opportunityId}?tab=po`, "notice", "Draft PO diperbarui.");
  });
}

export async function agreePurchaseOrderAction(formData: FormData) {
  return runRedirectingAction(opportunityTabFallback(formData, "po"), async () => {
    const actor = await requireActor(CRM_OPERATOR_ROLES);
    const parsed = purchaseOrderIdSchema.safeParse({
      purchaseOrderId: formValue(formData, "purchaseOrderId"),
      version: formValue(formData, "version"),
    });
    if (!parsed.success) throw new UserFacingError(firstValidationMessage(parsed.error));

    const result = await getPrismaClient().$transaction(async (tx) => {
      const purchaseOrder = await tx.purchaseOrder.findUnique({
        where: { id: parsed.data.purchaseOrderId },
        select: {
          purchaseOrderNo: true,
          opportunityId: true,
          status: true,
          garmentType: true,
          deadline: true,
          designSentAt: true,
          items: { select: { id: true } },
          designTask: { select: { revisions: { select: { itemId: true } } } },
          sizes: { select: { id: true }, take: 1 },
          opportunity: {
            select: {
              stage: true,
              customerId: true,
              invoices: { where: { status: { in: ["DRAFT", "ISSUED"] } }, select: { id: true, status: true } },
              purchaseOrders: { where: { status: "AGREED", id: { not: parsed.data.purchaseOrderId } }, select: { id: true }, take: 1 },
            },
          },
        },
      });
      if (!purchaseOrder || purchaseOrder.status !== "DRAFT") throw new UserFacingError("Draft PO tidak ditemukan.");
      if (purchaseOrder.opportunity.stage !== "NEGOSIASI") throw new UserFacingError("PO hanya dapat disepakati saat Negosiasi.");
      if (purchaseOrder.opportunity.invoices.some((invoice) => invoice.status === "ISSUED")) throw new UserFacingError("Invoice sudah diterbitkan dan bersifat final.");
      if (purchaseOrder.opportunity.invoices.length) throw new UserFacingError("Selesaikan invoice draft sebelum menyepakati PO.");
      if (purchaseOrder.opportunity.purchaseOrders.length) throw new UserFacingError("PO sudah disepakati dan bersifat final.");
      if (!purchaseOrder.sizes.length) throw new UserFacingError("PO belum memiliki ukuran dan jumlah.");
      // Deadline produksi opsional (permintaan client): PO boleh disepakati tanpa deadline.
      if (!purchaseOrder.garmentType) throw new UserFacingError("Jenis pakaian wajib dilengkapi sebelum PO disepakati.");
      // Sepakati PO dibuka bersama "Kirim 1 set PDF" begitu desain SETIAP produk terunggah
      // (tanpa langkah konfirmasi customer); DEVELOPER/OWNER tetap bisa melewatinya (AGENTS.md).
      const agreedUploadedItemIds = new Set((purchaseOrder.designTask?.revisions ?? []).map((revision) => revision.itemId));
      const agreedDesignUploaded = purchaseOrder.items.length > 0 && purchaseOrder.items.every((item) => agreedUploadedItemIds.has(item.id));
      if (!agreedDesignUploaded && !hasRole(actor.role, GATE_OVERRIDE_ROLES)) throw new UserFacingError("Unggah desain terlebih dahulu sebelum menyepakati PO.");
      const business = await tx.businessProfile.findFirst({ where: {} });

      const agreedAt = new Date();
      const updated = await tx.purchaseOrder.updateMany({
        where: { id: parsed.data.purchaseOrderId, status: "DRAFT", version: parsed.data.version },
        data: {
          status: "AGREED",
          agreedAt,
          snapshotBusinessName: business?.name ?? "AS Konveksi",
          snapshotBusinessPhone: business?.phone,
          snapshotBusinessEmail: business?.email,
          snapshotBusinessAddress: business?.address,
          snapshotBusinessLogoPath: business?.logoPath,
          version: { increment: 1 },
        },
      });
      if (updated.count !== 1) throw new UserFacingError("PO sudah berubah. Muat ulang halaman.");
      const auditEvent = await audit(tx, actor, "PurchaseOrder", parsed.data.purchaseOrderId, "PURCHASE_ORDER_AGREED", ["status", "agreedAt"], undefined, [
        ...statusDiff(PURCHASE_ORDER_STATUS_LABEL.DRAFT, PURCHASE_ORDER_STATUS_LABEL.AGREED),
        { field: "agreedAt", label: auditFieldLabel("agreedAt"), from: null, to: formatDate(agreedAt, true) },
      ]);
      await addSystemActivity(tx, actor, {
        customerId: purchaseOrder.opportunity.customerId,
        opportunityId: purchaseOrder.opportunityId,
        systemEvent: "PURCHASE_ORDER_AGREED",
        content: `PO ${purchaseOrder.purchaseOrderNo} disepakati.`,
        occurredAt: agreedAt,
        metadata: { purchaseOrderId: parsed.data.purchaseOrderId, purchaseOrderNo: purchaseOrder.purchaseOrderNo },
        sourceAuditEventId: auditEvent.id,
      });
      return { opportunityId: purchaseOrder.opportunityId, customerId: purchaseOrder.opportunity.customerId };
    }, DEAL_TRANSACTION_OPTIONS);

    revalidatePath("/crm");
    revalidatePath(`/crm/peluang/${result.opportunityId}`);
    revalidatePath(`/customers/${result.customerId}`);
    return flashMessagePath(`/crm/peluang/${result.opportunityId}?tab=po`, "notice", "PO disepakati dan dikunci.");
  });
}

/**
 * Tabel CRM > Purchase order membaca data dari `unstable_cache` bertag "purchase-orders" (30 detik).
 * Deposit baru harus langsung tampil di kolom Deposit/Tanggal Deposit, jadi tag dikosongkan juga.
 */
function revalidatePurchaseOrderList() {
  revalidatePath("/crm/purchase-orders");
  revalidateTag("purchase-orders", { expire: 0 });
}

/**
 * Lewat `useActionState` (bukan redirect-redirect): dialog Isi Deposit tetap terbuka
 * saat gagal sehingga pesan error tampil inline, dan menutup sendiri saat sukses.
 */
export async function recordPurchaseOrderDepositAction(_prevState: CrmActionState, formData: FormData): Promise<CrmActionState> {
  try {
    const actor = await requireActor(CRM_OPERATOR_ROLES);
    const parsed = purchaseOrderDepositSchema.safeParse({
      purchaseOrderId: formValue(formData, "purchaseOrderId"),
      amount: formValue(formData, "amount"),
      paymentMethodId: formValue(formData, "paymentMethodId"),
      paidAt: formValue(formData, "paidAt"),
      reference: formValue(formData, "reference"),
      note: formValue(formData, "note"),
    });
    if (!parsed.success) throw new UserFacingError(firstValidationMessage(parsed.error));
    const paidAt = jakartaDateTime(parsed.data.paidAt) ?? new Date();
    if (paidAt.getTime() > Date.now() + 5 * 60 * 1000) throw new UserFacingError("Tanggal deposit tidak boleh maju ke masa depan.");
    // Bukti lama tetap dipakai bila tidak ada file baru, jadi tanda "sudah ada bukti" ikut dikirim.
    const existingDeposit = await getPrismaClient().purchaseOrderDeposit.findUnique({
      where: { purchaseOrderId: parsed.data.purchaseOrderId },
      select: { proofPath: true },
    });
    const proof = await paymentProof(formData, actor.id, parsed.data.paymentMethodId, Boolean(existingDeposit?.proofPath));

    const opportunityId = await getPrismaClient().$transaction(async (tx) => {
      const purchaseOrder = await tx.purchaseOrder.findUnique({
        where: { id: parsed.data.purchaseOrderId },
        select: { id: true, purchaseOrderNo: true, status: true, opportunityId: true, depositRequired: true, deposit: { select: { id: true } } },
      });
      if (!purchaseOrder) throw new UserFacingError("Purchase order tidak ditemukan.");
      // Deposit hanya untuk PO yang checkbox Deposit-nya dicentang; DEVELOPER/OWNER tetap bisa mengisinya (AGENTS.md).
      if (!purchaseOrder.depositRequired && !purchaseOrder.deposit && !hasRole(actor.role, GATE_OVERRIDE_ROLES)) throw new UserFacingError("PO ini tidak memerlukan deposit. Centang Deposit pada form PO terlebih dahulu.");
      // Deposit dibuka selama PO masih draft; DEVELOPER/OWNER tetap bisa memperbaikinya (AGENTS.md).
      if (purchaseOrder.status !== "DRAFT" && !hasRole(actor.role, GATE_OVERRIDE_ROLES)) throw new UserFacingError("Deposit hanya dapat diubah saat PO masih draft.");
      const values = {
        amount: new Prisma.Decimal(parsed.data.amount),
        paidAt,
        paymentMethodId: parsed.data.paymentMethodId,
        reference: parsed.data.reference ?? null,
        note: parsed.data.note ?? null,
        ...(proof ?? {}),
        createdById: actor.id,
      };
      const deposit = purchaseOrder.deposit
        ? await tx.purchaseOrderDeposit.update({ where: { id: purchaseOrder.deposit.id }, data: values })
        : await tx.purchaseOrderDeposit.create({ data: { ...values, purchaseOrderId: purchaseOrder.id } });
      await audit(tx, actor, "PurchaseOrderDeposit", deposit.id, purchaseOrder.deposit ? "PURCHASE_ORDER_DEPOSIT_UPDATED" : "PURCHASE_ORDER_DEPOSIT_RECORDED", ["amount", "paidAt", "paymentMethodId", "reference", "note"], {
        purchaseOrderId: purchaseOrder.id,
        purchaseOrderNo: purchaseOrder.purchaseOrderNo,
        amount: parsed.data.amount,
      });
      return purchaseOrder.opportunityId;
    }, DEAL_TRANSACTION_OPTIONS);

    revalidatePath("/crm");
    revalidatePurchaseOrderList();
    revalidatePath(`/crm/peluang/${opportunityId}`);
    return crmActionSuccess();
  } catch (error) {
    return crmActionFailure(error);
  }
}

/**
 * Sprint 11 (R3): dialog "Edit PDF Penjahit" — deadline penjahit per produk + desain
 * penjahit. Revisi: desain boleh lebih dari satu gambar per produk (maks
 * `PENJAHIT_DESIGN_MAX_PER_ITEM`); tiap gambar dicetak sebagai satu halaman PDF.
 * Aksi terpisah dari form PO supaya data customer tidak ikut tersentuh dan alur
 * revisi PO tidak terpicu.
 * Kunci form per item: `deadline-<itemId>` ("" = kosong), `designs-<itemId>` (0..n file),
 * `sampleName-<itemId>` (maks 160 karakter), `sampleQty-<itemId>`, `sampleSize-<itemId>` (maks 40 karakter), `sampleSleeve-<itemId>`
 * (PENDEK|PANJANG, menentukan baris tabel ukuran PDF penjahit). Semuanya opsional dan selalu
 * terkirim: disimpan apa adanya, termasuk kosong / 0 / terisi sebagian. Tanpa kunci QTY,
 * ketiga field sample tidak diubah.
 * Hapus per gambar: `removeDesign-<designId>` = "1".
 */
const PENJAHIT_DESIGN_MAX_PER_ITEM = 10;

type PenjahitDesignUpload = { itemId: string; bytes: Uint8Array; contentType: DesignImageMime; originalName: string; sizeBytes: number; path: string };

async function preparePenjahitDesign(file: File, itemId: string): Promise<PenjahitDesignUpload> {
  if (file.size > PURCHASE_ORDER_ATTACHMENT_MAX_BYTES) throw new UserFacingError(`Gambar desain penjahit maksimal 5 MB (${file.name}).`);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const contentType = designImageContentType(file.name, bytes);
  if (!contentType) throw new UserFacingError(designImageRejection(file.name));
  return {
    itemId,
    bytes,
    contentType,
    sizeBytes: file.size,
    originalName: file.name.replace(/[\\/\r\n]/g, "-").slice(0, 255) || "desain-penjahit",
    path: `penjahit/${itemId}/${randomUUID()}.${designImageExtensionFor(contentType)}`,
  };
}

export async function savePenjahitPlanAction(_prevState: CrmActionState, formData: FormData): Promise<CrmActionState> {
  try {
    const actor = await requireActor(CRM_OPERATOR_ROLES);
    const parsed = purchaseOrderIdSchema.safeParse({ purchaseOrderId: formValue(formData, "purchaseOrderId"), version: formValue(formData, "version") });
    if (!parsed.success) throw new UserFacingError(firstValidationMessage(parsed.error));

    const prisma = getPrismaClient();
    const purchaseOrder = await prisma.purchaseOrder.findUnique({
      where: { id: parsed.data.purchaseOrderId },
      select: {
        id: true,
        purchaseOrderNo: true,
        status: true,
        opportunityId: true,
        version: true,
        items: {
          orderBy: { position: "asc" },
          select: {
            id: true,
            name: true,
            penjahitDesignPath: true,
            sampleQty: true,
            sampleSize: true,
            sampleSleeve: true,
            sampleName: true,
            designs: { orderBy: { position: "asc" }, select: { id: true, position: true, path: true } },
          },
        },
      },
    });
    if (!purchaseOrder) throw new UserFacingError("Purchase order tidak ditemukan.");
    if (!purchaseOrder.items.length) throw new UserFacingError("PO belum memiliki produk, jadi deadline penjahit belum bisa diisi.");
    if ((purchaseOrder.status !== "DRAFT" && purchaseOrder.status !== "AGREED") && !hasRole(actor.role, GATE_OVERRIDE_ROLES)) throw new UserFacingError("Deadline & desain penjahit hanya dapat diubah selama PO berstatus Draft atau Disepakati.");
    if (purchaseOrder.version !== parsed.data.version) throw new UserFacingError("PO sudah berubah di tab lain. Muat ulang halaman lalu coba lagi.");

    const deadlines = new Map<string, Date | null>();
    const sampleQtys = new Map<string, number>();
    const sampleSizes = new Map<string, string | null>();
    const sampleSleeves = new Map<string, "PENDEK" | "PANJANG" | null>();
    const sampleNames = new Map<string, string | null>();
    const uploads: PenjahitDesignUpload[] = [];
    // Desain yang dihapus per id (bukan per item) karena satu item boleh punya banyak gambar.
    const removals: Array<{ designId: string; itemId: string; oldPath: string }> = [];
    // Penghapusan kolom tunggal lama (data sebelum migrasi desain multi-gambar).
    const legacyRemovals: Array<{ itemId: string; oldPath: string }> = [];
    const designsByItem = new Map(purchaseOrder.items.map((item) => [item.id, item.designs]));
    for (const item of purchaseOrder.items) {
      const rawDeadline = formData.get(`deadline-${item.id}`);
      // Kunci selalu ada di dialog; "" berarti mengosongkan deadline, kehilangan kunci = tidak diubah.
      if (typeof rawDeadline === "string") deadlines.set(item.id, optionalDate(rawDeadline.trim() || undefined));

      const rawSampleQty = formData.get(`sampleQty-${item.id}`);
      // Kunci QTY selalu ada di dialog. Ketiga field sampel opsional: disimpan apa adanya
      // (kosong = 0 / null), boleh terisi sebagian. Tanpa kunci QTY, sample tidak diubah.
      if (typeof rawSampleQty === "string") {
        const qty = Number(rawSampleQty);
        if (!Number.isInteger(qty) || qty < 0) throw new UserFacingError(`QTY sample ${item.name} harus berupa bilangan bulat minimal 0.`);
        const rawSampleSize = formData.get(`sampleSize-${item.id}`);
        const size = typeof rawSampleSize === "string" ? rawSampleSize.trim().slice(0, 40) : "";
        const rawSampleSleeve = formData.get(`sampleSleeve-${item.id}`);
        const sleeve = rawSampleSleeve === "PENDEK" || rawSampleSleeve === "PANJANG" ? rawSampleSleeve : null;
        const rawSampleName = formData.get(`sampleName-${item.id}`);
        const sampleName = typeof rawSampleName === "string" ? rawSampleName.trim().slice(0, 160) : "";
        sampleQtys.set(item.id, Math.min(qty, 9999));
        sampleSizes.set(item.id, size || null);
        sampleSleeves.set(item.id, sleeve);
        sampleNames.set(item.id, sampleName || null);
      }

      const files = formData.getAll(`designs-${item.id}`).filter((entry): entry is File => entry instanceof File && entry.size > 0);
      const existing = designsByItem.get(item.id) ?? [];
      const removedIds = new Set(
        existing
          .filter((design) => formData.get(`removeDesign-${design.id}`) === "1")
          .map((design) => design.id),
      );
      for (const design of existing) {
        if (removedIds.has(design.id)) removals.push({ designId: design.id, itemId: item.id, oldPath: design.path });
      }
      // Dialog menampilkan desain lama dengan id `legacy-<itemId>` bila tabel desain kosong.
      if (formData.get(`removeDesign-legacy-${item.id}`) === "1" && !existing.length && item.penjahitDesignPath) {
        legacyRemovals.push({ itemId: item.id, oldPath: item.penjahitDesignPath });
      }
      if (!files.length) continue;
      // Batas dihitung setelah penghapusan pada penyimpanan yang sama.
      const remaining = existing.length - removedIds.size;
      if (remaining + files.length > PENJAHIT_DESIGN_MAX_PER_ITEM) {
        throw new UserFacingError(`Desain penjahit ${item.name} maksimal ${PENJAHIT_DESIGN_MAX_PER_ITEM} gambar (sekarang ${remaining + files.length}).`);
      }
      for (const file of files) uploads.push(await preparePenjahitDesign(file, item.id));
    }
    if (!deadlines.size && !sampleQtys.size && !sampleSizes.size && !sampleSleeves.size && !sampleNames.size && !uploads.length && !removals.length && !legacyRemovals.length) throw new UserFacingError("Tidak ada perubahan untuk disimpan.");

    const storage = erpStorage(PO_DESIGNS_BUCKET);
    try {
      for (const upload of uploads) {
        const { error } = await storage.upload(upload.path, upload.bytes, { contentType: upload.contentType, upsert: false });
        if (error) throw new UserFacingError("Gambar desain penjahit belum dapat disimpan.");
      }
      await prisma.$transaction(async (tx) => {
        const guarded = await tx.purchaseOrder.updateMany({ where: { id: purchaseOrder.id, version: parsed.data.version }, data: { version: { increment: 1 } } });
        if (guarded.count === 0) throw new UserFacingError("PO sudah berubah di tab lain. Muat ulang halaman lalu coba lagi.");
        const current = await tx.purchaseOrder.findUnique({ where: { id: purchaseOrder.id }, select: { status: true } });
        if (!current || ((current.status !== "DRAFT" && current.status !== "AGREED") && !hasRole(actor.role, GATE_OVERRIDE_ROLES))) throw new UserFacingError("PO tidak lagi berstatus Draft atau Disepakati.");

        for (const removal of removals) {
          await tx.purchaseOrderItemDesign.deleteMany({ where: { id: removal.designId, itemId: removal.itemId } });
        }
        for (const upload of uploads) {
          // Position dihitung dari state DB saat transaksi supaya urutan PDF stabil.
          const last = await tx.purchaseOrderItemDesign.findFirst({
            where: { itemId: upload.itemId },
            orderBy: { position: "desc" },
            select: { position: true },
          });
          await tx.purchaseOrderItemDesign.create({
            data: {
              itemId: upload.itemId,
              position: (last?.position ?? -1) + 1,
              path: upload.path,
              originalName: upload.originalName,
              contentType: upload.contentType,
              sizeBytes: upload.sizeBytes,
            },
          });
        }
        for (const item of purchaseOrder.items) {
          const hasDeadline = deadlines.has(item.id);
          const hasSampleQty = sampleQtys.has(item.id);
          const hasSampleSize = sampleSizes.has(item.id);
          const hasSampleSleeve = sampleSleeves.has(item.id);
          const hasSampleName = sampleNames.has(item.id);
          const uploadedHere = uploads.filter((upload) => upload.itemId === item.id);
          const removedLegacy = legacyRemovals.some((removal) => removal.itemId === item.id)
            || removals.some((removal) => removal.itemId === item.id && removal.oldPath === item.penjahitDesignPath);
          // Kolom tunggal legacy hanya diisi saat item belum punya baris desain (data baru),
          // supaya PDF lama/ekspor tetap konsisten tanpa menyimpan referensi ganda.
          const designFields = uploadedHere.length && !(designsByItem.get(item.id)?.length)
            ? {
                penjahitDesignPath: uploadedHere[0].path,
                penjahitDesignName: uploadedHere[0].originalName,
                penjahitDesignType: uploadedHere[0].contentType,
              }
            : removedLegacy
              ? { penjahitDesignPath: null, penjahitDesignName: null, penjahitDesignType: null }
              : {};
          if (!hasDeadline && !hasSampleQty && !hasSampleSize && !hasSampleSleeve && !hasSampleName && !uploadedHere.length && !removedLegacy) continue;
          await tx.purchaseOrderItem.update({
            where: { id: item.id },
            data: {
              ...(hasDeadline ? { penjahitDeadline: deadlines.get(item.id) ?? null } : {}),
              ...(hasSampleQty ? { sampleQty: sampleQtys.get(item.id)! } : {}),
              ...(hasSampleSize ? { sampleSize: sampleSizes.get(item.id) ?? null } : {}),
              ...(hasSampleSleeve ? { sampleSleeve: sampleSleeves.get(item.id)! } : {}),
              ...(hasSampleName ? { sampleName: sampleNames.get(item.id) ?? null } : {}),
              ...designFields,
            },
          });
        }
        await audit(tx, actor, "PurchaseOrder", purchaseOrder.id, "PENJAHIT_PLAN_UPDATED", ["penjahitDeadline", "sampleQty", "sampleSize", "sampleSleeve", "sampleName", "penjahitDesign"], {
          purchaseOrderNo: purchaseOrder.purchaseOrderNo,
          deadlineCount: deadlines.size,
          sampleQtyCount: sampleQtys.size,
          sampleSizeCount: sampleSizes.size,
          sampleSleeveCount: sampleSleeves.size,
          sampleNameCount: sampleNames.size,
          uploadCount: uploads.length,
          removalCount: removals.length + legacyRemovals.length,
        });
      }, DOCUMENT_DRAFT_TRANSACTION_OPTIONS);
    } catch (error) {
      // Berkas baru dibatalkan; berkas lama masih dirujuk DB lama sehingga PDF lama tetap tampil.
      await Promise.all(uploads.map((upload) => storage.remove([upload.path])));
      throw error;
    }
    // File lama dilepas hanya setelah transaksi sukses (best-effort) dan hanya bila
    // tidak lagi dirujuk baris lain — revisi PO berbagi path yang sama.
    const candidates = [...new Set([...removals.map((entry) => entry.oldPath), ...legacyRemovals.map((entry) => entry.oldPath)])];
    if (candidates.length) {
      const stillUsed = await prisma.purchaseOrderItemDesign.findMany({ where: { path: { in: candidates } }, select: { path: true } });
      const legacyUsed = await prisma.purchaseOrderItem.findMany({ where: { penjahitDesignPath: { in: candidates } }, select: { penjahitDesignPath: true } });
      const referenced = new Set([...stillUsed.map((row) => row.path), ...legacyUsed.map((row) => row.penjahitDesignPath ?? "")]);
      const orphaned = candidates.filter((path) => !referenced.has(path));
      await Promise.all(orphaned.map((path) => storage.remove([path])));
    }

    revalidatePath("/crm");
    revalidatePurchaseOrderList();
    revalidatePath(`/crm/peluang/${purchaseOrder.opportunityId}`);
    return crmActionSuccess();
  } catch (error) {
    return crmActionFailure(error);
  }
}

export async function markPurchaseOrderDesignSentAction(formData: FormData) {
  return runRedirectingAction(opportunityTabFallback(formData, "po"), async () => {
    const actor = await requireActor(CRM_OPERATOR_ROLES);
    const parsed = purchaseOrderIdSchema.safeParse({ purchaseOrderId: formValue(formData, "purchaseOrderId"), version: formValue(formData, "version") });
    if (!parsed.success) throw new UserFacingError(firstValidationMessage(parsed.error));
    const updated = await getPrismaClient().$transaction(async (tx) => {
      const purchaseOrder = await tx.purchaseOrder.findUnique({
        where: { id: parsed.data.purchaseOrderId },
        select: {
          opportunityId: true,
          status: true,
          items: { select: { id: true } },
          designTask: { select: { revisions: { select: { itemId: true } } } },
        },
      });
      if (!purchaseOrder || purchaseOrder.status !== "DRAFT") throw new UserFacingError("Hanya PO draft yang dapat ditandai terkirim.");
      // PDF dikirim setelah desain SETIAP produk diunggah; DEVELOPER/OWNER selalu boleh melewati gate ini.
      const uploadedItemIds = new Set((purchaseOrder.designTask?.revisions ?? []).map((revision) => revision.itemId));
      const designUploaded = purchaseOrder.items.length > 0 && purchaseOrder.items.every((item) => uploadedItemIds.has(item.id));
      if (!designUploaded && !hasRole(actor.role, GATE_OVERRIDE_ROLES)) throw new UserFacingError("Unggah desain terlebih dahulu sebelum mengirim 1 set PDF ke customer.");
      const customerConfirmed = String(formData.get("customerConfirmed") ?? "") === "yes";
      const now = new Date();
      const result = await tx.purchaseOrder.updateMany({
        where: { id: parsed.data.purchaseOrderId, status: "DRAFT", version: parsed.data.version },
        data: { designSentAt: now, designSentById: actor.id, ...(customerConfirmed ? { customerConfirmedAt: now, customerConfirmedById: actor.id } : {}) },
      });
      if (result.count !== 1) throw new UserFacingError("PO sudah berubah. Muat ulang halaman.");
      await audit(tx, actor, "PurchaseOrder", parsed.data.purchaseOrderId, "PURCHASE_ORDER_DESIGN_SENT", ["designSentAt", "designSentById", ...(customerConfirmed ? ["customerConfirmedAt", "customerConfirmedById"] : [])], undefined, [
        { field: "designSentAt", label: auditFieldLabel("designSentAt"), from: null, to: formatDate(now, true) },
        ...(customerConfirmed ? [{ field: "customerConfirmedAt", label: auditFieldLabel("customerConfirmedAt"), from: null, to: formatDate(now, true) }] : []),
      ]);
      return purchaseOrder;
    }, DEAL_TRANSACTION_OPTIONS);
    revalidatePath("/crm");
    revalidatePath(`/crm/peluang/${updated.opportunityId}`);
    return flashMessagePath(`/crm/peluang/${updated.opportunityId}?tab=po`, "notice", `1 set PDF PO ditandai terkirim oleh ${actor.name}.`);
  });
}

export async function confirmPurchaseOrderCustomerAction(formData: FormData) {
  return runRedirectingAction(opportunityTabFallback(formData, "po"), async () => {
    const actor = await requireActor(CRM_OPERATOR_ROLES);
    const parsed = purchaseOrderIdSchema.safeParse({ purchaseOrderId: formValue(formData, "purchaseOrderId"), version: formValue(formData, "version") });
    if (!parsed.success) throw new UserFacingError(firstValidationMessage(parsed.error));
    const updated = await getPrismaClient().$transaction(async (tx) => {
      const purchaseOrder = await tx.purchaseOrder.findUnique({ where: { id: parsed.data.purchaseOrderId }, select: { opportunityId: true, status: true, designSentAt: true } });
      if (!purchaseOrder || purchaseOrder.status !== "DRAFT") throw new UserFacingError("Hanya PO draft yang dapat dikonfirmasi.");
      if (!purchaseOrder.designSentAt) throw new UserFacingError("Kirim 1 set PDF PO ke customer terlebih dahulu.");
      const confirmedAt = new Date();
      const result = await tx.purchaseOrder.updateMany({
        where: { id: parsed.data.purchaseOrderId, status: "DRAFT", version: parsed.data.version },
        data: { customerConfirmedAt: confirmedAt, customerConfirmedById: actor.id },
      });
      if (result.count !== 1) throw new UserFacingError("PO sudah berubah. Muat ulang halaman.");
      await audit(tx, actor, "PurchaseOrder", parsed.data.purchaseOrderId, "PURCHASE_ORDER_CUSTOMER_CONFIRMED", ["customerConfirmedAt", "customerConfirmedById"], undefined, [
        { field: "customerConfirmedAt", label: auditFieldLabel("customerConfirmedAt"), from: null, to: formatDate(confirmedAt, true) },
      ]);
      return purchaseOrder;
    }, DEAL_TRANSACTION_OPTIONS);
    revalidatePath("/crm");
    revalidatePath(`/crm/peluang/${updated.opportunityId}`);
    return flashMessagePath(`/crm/peluang/${updated.opportunityId}?tab=po`, "notice", "Customer dikonfirmasi tidak ada revisi. PO siap disepakati.");
  });
}

export async function createPurchaseOrderRevisionAction(_prevState: FormActionState, formData: FormData): Promise<FormActionState> {
  return runFormAction("create-po-revision", async () => {
    const timer = documentTimer("create-po-revision");
    const actor = await requireActor(CRM_OPERATOR_ROLES);
    timer.mark("auth");
    const sourcePurchaseOrderId = entityIdSchema.safeParse(formValue(formData, "sourcePurchaseOrderId"));
    if (!sourcePurchaseOrderId.success) throw new UserFacingError(firstValidationMessage(sourcePurchaseOrderId.error));
    const parsed = purchaseOrderDraftSchema.safeParse(purchaseOrderInput(formData));
    if (!parsed.success) throw new UserFacingError(firstValidationMessage(parsed.error));
    timer.mark("parse");
    const prisma = getPrismaClient();
    const purchaseOrderId = randomUUID();
    const preparedItems = await preparePoItems(formData, parsed.data.items);
    const rows = await preparePurchaseOrderRows(prisma, preparedItems);
    timer.mark("rows");
    const allDecorationMethods = [...new Set(preparedItems.flatMap((item) => item.decorationMethods))];
    // Desain customer yang diganti dari form revisi: divalidasi & diunggah sebelum transaksi,
    // lalu ditempelkan sebagai versi berikutnya pada tugas desain PO revisi.
    const { uploads: revisionDesignUploads, uploadedDesignPaths } = await preparePoDesignUploads(formData, parsed.data.items, purchaseOrderId);
    const designStorage = revisionDesignUploads.length ? erpStorage(PO_DESIGNS_BUCKET) : null;
    let opportunityId: { opportunityId: string; replacedCancelled: boolean };
    try {
      opportunityId = await prisma.$transaction(async (tx) => {
        const source = await tx.purchaseOrder.findUnique({
          where: { id: sourcePurchaseOrderId.data },
          select: {
            id: true,
            opportunityId: true,
            purchaseOrderNo: true,
            status: true,
            revision: true,
            version: true,
            // Desain dari form edit tetap menunggu deposit bila PO mencentang "Perlu deposit".
            depositRequired: true,
            deposit: { select: { id: true } },
            // Deadline & desain penjahit per posisi item disalin ke PO revisi supaya
            // dokumen baru tidak kehilangan gambar yang sudah diunggah.
            items: {
              orderBy: { position: "asc" },
              select: {
                id: true,
                penjahitDeadline: true,
                sampleQty: true,
                sampleSize: true,
                sampleSleeve: true,
                sampleName: true,
                designs: { orderBy: { position: "asc" }, select: { position: true, path: true, originalName: true, contentType: true, sizeBytes: true } },
              },
            },
            // Desain customer ikut disalin ke PO revisi: gambar lama tetap dipakai bila
            // user hanya memperbaiki teks PO, dan mengganti gambar sifatnya opsional.
            designTask: {
              select: {
                revisions: {
                  orderBy: [{ revision: "desc" }, { createdAt: "desc" }],
                  select: {
                    itemId: true,
                    revision: true,
                    notes: true,
                    attachments: { orderBy: { createdAt: "asc" }, select: { path: true, originalName: true, contentType: true, sizeBytes: true } },
                  },
                },
              },
            },
            opportunity: {
              select: {
                stage: true,
                customer: { select: { id: true, name: true, poCustomerCode: true } },
                invoices: { where: { status: { in: ["DRAFT", "ISSUED"] } }, select: { id: true, status: true } },
                purchaseOrders: { where: { status: { in: ["DRAFT", "AGREED"] } }, select: { id: true }, take: 2 },
              },
            },
          },
        });
        if (!source || (source.status !== "DRAFT" && source.status !== "AGREED" && source.status !== "CANCELLED")) throw new UserFacingError("Revisi hanya dapat dibuat dari PO draft, disepakati, atau dibatalkan.");
        if (source.opportunityId !== parsed.data.opportunityId) throw new UserFacingError("PO sumber tidak sesuai dengan peluang.");
        if (source.opportunity.stage !== "NEGOSIASI") throw new UserFacingError("Revisi PO hanya dapat dibuat saat Negosiasi.");
        const otherActivePo = source.opportunity.purchaseOrders.find((purchaseOrder) => purchaseOrder.id !== source.id);
        if (source.status === "CANCELLED") {
          // PO batal adalah jalan keluar peluang: dokumen pengganti disalin dari dokumen terakhir
          // supaya isian lama tetap terpakai dan rantai nomor PO berlanjut (-R berikutnya).
          if (otherActivePo) throw new UserFacingError("Masih ada PO aktif pada peluang ini. Selesaikan draft atau revisi PO tersebut terlebih dahulu.");
          // Hanya dokumen terakhir yang boleh dilanjutkan: nomor revisi harus unik per peluang,
          // jadi melanjutkan dokumen lama akan bentrok dengan revisi yang sudah ada.
          const latestRevision = await tx.purchaseOrder.aggregate({ where: { opportunityId: source.opportunityId }, _max: { revision: true } });
          if ((latestRevision._max.revision ?? 0) > source.revision) throw new UserFacingError("Hanya dokumen terakhir pada rantai PO yang dapat dilanjutkan. Gunakan tombol Buat PO baru pada dokumen terbaru.");
          if (source.opportunity.invoices.some((invoice) => invoice.status === "ISSUED")) throw new UserFacingError("Masih ada invoice terbit. Batalkan invoice tersebut terlebih dahulu sebelum membuat PO baru.");
          if (source.opportunity.invoices.length) throw new UserFacingError("Selesaikan invoice draft sebelum membuat PO baru.");
        } else if (source.status === "DRAFT") {
          if (otherActivePo || source.opportunity.invoices.some((invoice) => invoice.status === "ISSUED")) throw new UserFacingError("PO atau invoice sudah final dan tidak dapat direvisi.");
          if (source.opportunity.invoices.length) throw new UserFacingError("Selesaikan invoice draft sebelum membuat revisi PO.");
        } else {
          // E3: revisi dari PO yang sudah disepakati (mis. tambah qty H-1).
          // Sales Order diperiksa lebih dulu: SO aktif berarti pembayaran/produksi sudah
          // berjalan. Invoice terbit tanpa SO cukup dibatalkan dari tab Invoice, bukan SO.
          const downstream = await tx.salesOrder.findFirst({ where: { purchaseOrderId: source.id, status: "ACTIVE" }, select: { salesOrderNo: true } });
          if (downstream) throw new UserFacingError(`Sales Order ${downstream.salesOrderNo} sudah terbentuk. Batalkan Sales Order terlebih dahulu sebelum merevisi PO yang disepakati.`);
          if (source.opportunity.invoices.some((invoice) => invoice.status === "ISSUED")) throw new UserFacingError("Masih ada invoice terbit. Batalkan invoice tersebut terlebih dahulu sebelum merevisi PO yang disepakati.");
          if (source.opportunity.invoices.length) throw new UserFacingError("Selesaikan invoice draft sebelum membuat revisi PO.");
        }
        const category = await resolveProductCategory(tx, parsed.data.productCategoryId, parsed.data.garmentType);
        const itemCategories = await Promise.all(preparedItems.map((item) => resolveProductCategory(tx, item.productCategoryId, category.garmentType)));
        // Sisi "sebelum" revisi diambil sebelum PO sumber dikunci menjadi SUPERSEDED.
        const sourceSnapshot = await purchaseOrderSnapshot(tx, source.id);
        // PO batal tetap berstatus CANCELLED di riwayat (bukti pembatalannya tidak ditimpa);
        // versinya naik hanya untuk mengunci klik ganda pembuatan PO pengganti.
        const locked = source.status === "CANCELLED"
          ? await tx.purchaseOrder.updateMany({
              where: { id: source.id, status: "CANCELLED", version: source.version },
              data: { version: { increment: 1 } },
            })
          : await tx.purchaseOrder.updateMany({
              where: { id: source.id, status: source.status, revision: source.revision, version: source.version },
              data: { status: "SUPERSEDED", version: { increment: 1 } },
            });
        if (locked.count !== 1) throw new UserFacingError("PO sudah berubah. Muat ulang halaman.");
        // Data penjahit & desain disalin per identitas produk (form key = ID item sumber),
        // bukan per posisi, supaya reorder produk tidak menukar sample/desain antar produk.
        // Produk baru (key bukan ID sumber) tidak mendapat salinan. Path berkas dipakai
        // bersama, jadi tidak ada gambar yang dihapus/disalin.
        const sourceById = new Map(source.items.map((item) => [item.id, item] as const));
        const latestSourceDesign = new Map(
          (source.designTask?.revisions ?? [])
            .filter((revision, index, all) => all.findIndex((entry) => entry.itemId === revision.itemId) === index)
            .map((revision) => [revision.itemId, revision] as const),
        );
        const carriedDesignRevisions = preparedItems.flatMap((item) => {
          const sourceItemId = sourceById.get(item.key)?.id;
          const design = sourceItemId ? latestSourceDesign.get(sourceItemId) : undefined;
          if (!design || !design.attachments.length) return [];
          return [{
            itemId: item.itemId,
            revision: 1,
            notes: design.notes,
            createdById: actor.id,
            attachments: { create: design.attachments.map(({ path, originalName, contentType, sizeBytes }) => ({ path, originalName, contentType, sizeBytes })) },
          }];
        });
        // Gambar baru dari form menjadi versi terbaru produk; versi lama tetap tersimpan.
        const designRevisions = [...carriedDesignRevisions];
        for (const upload of revisionDesignUploads) {
          const item = preparedItems[upload.position];
          if (!item) continue;
          const sourceItemId = sourceById.get(item.key)?.id;
          const carried = sourceItemId ? latestSourceDesign.get(sourceItemId) : undefined;
          designRevisions.push({
            itemId: item.itemId,
            revision: carried && carried.attachments.length ? 2 : 1,
            notes: null,
            createdById: actor.id,
            attachments: {
              create: upload.attachments.map(({ path, originalName, contentType, sizeBytes }) => ({ path, originalName, contentType, sizeBytes })),
            },
          });
        }
        const created = await tx.purchaseOrder.create({
          data: {
            id: purchaseOrderId,
            purchaseOrderNo: formatPurchaseOrderRevisionNo(source.purchaseOrderNo, source.revision + 1),
            namaPO: parsed.data.namaPO?.trim() || buildPurchaseOrderName({ customerName: source.opportunity.customer.name, itemNames: parsed.data.items.map((item) => item.name) }),
            namaPOPenjahit: parsed.data.namaPOPenjahit?.trim()
              || penjahitNameFromCustomer(parsed.data.namaPO?.trim() || buildPurchaseOrderName({ customerName: source.opportunity.customer.name, itemNames: parsed.data.items.map((item) => item.name) }))
              || buildPurchaseOrderPenjahitName({ customerName: source.opportunity.customer.name, itemNames: parsed.data.items.map((item) => item.name) }),
            opportunityId: source.opportunityId,
            revision: source.revision + 1,
            garmentType: category.garmentType,
            productCategoryId: category.productCategoryId,
            productName: parsed.data.items[0]?.name ?? "",
            instansi: parsed.data.instansi,
            material: parsed.data.material,
            // Kolom header = warna produk pertama (legacy); warna asli disimpan per item.
            color: parsed.data.items[0]?.baseColor ?? null,
            baseColor: parsed.data.items[0]?.baseColor ?? null,
            variationColor: parsed.data.items[0]?.variationColor ?? null,
            decorationMethod: legacyDecorationMethod(allDecorationMethods),
            decorationMethods: allDecorationMethods,
            orderDate: optionalDate(parsed.data.orderDate),
            sampleSize: category.garmentType === "JERSEY" ? parsed.data.sampleSize : null,
            designNotes: parsed.data.designNotes,
            notes: parsed.data.notes,
            deadline: earliestItemDeadline(parsed.data.items),
            depositRequired: parsed.data.depositRequired,
            designTask: {
              create: {
                deadline: optionalDate(parsed.data.designDeadline)!,
                ...(designRevisions.length ? { revisions: { create: designRevisions } } : {}),
              },
            },
            createdById: actor.id,
            items: {
              create: preparedItems.map((item, position) => ({
                id: item.itemId,
                position,
                name: item.name,
                pola: item.pola,
                material: item.material,
                baseColor: item.baseColor,
                variationColor: item.variationColor ?? null,
                penjahitDeadline: sourceById.get(item.key)?.penjahitDeadline ?? null,
                sampleQty: sourceById.get(item.key)?.sampleQty ?? 0,
                sampleSize: sourceById.get(item.key)?.sampleSize ?? null,
                sampleSleeve: sourceById.get(item.key)?.sampleSleeve ?? null,
                sampleName: sourceById.get(item.key)?.sampleName ?? null,
                productCategoryId: itemCategories[position]?.productCategoryId ?? null,
                garmentType: itemCategories[position]?.garmentType ?? category.garmentType,
                decorationMethods: [...new Set(item.decorationMethods)],
                designNotes: item.designNotes,
                deadline: optionalDate(item.deadline),
                rosterExtraLabel: rosterExtraLabelOrNull(item.rosterExtraLabel),
                // Gambar penjahit disalin per identitas produk (path sama, item baru).
                designs: {
                  create: (sourceById.get(item.key)?.designs ?? []).map((design) => ({
                    position: design.position,
                    path: design.path,
                    originalName: design.originalName,
                    contentType: design.contentType,
                    sizeBytes: design.sizeBytes,
                  })),
                },
              })),
            },
            sizes: { create: rows.sizes },
            rosterEntries: { create: rows.roster },
          },
          select: { id: true },
        });
        const snapshot = await purchaseOrderSnapshot(tx, created.id);
        await audit(tx, actor, "PurchaseOrder", created.id, "PURCHASE_ORDER_REVISION_CREATED", [
          "revision", "garmentType", "productCategoryId", "productName", "instansi", "material", "baseColor", "variationColor", "decorationMethods", "orderDate", "sampleSize", "designNotes", "notes", "deadline", "designDeadline", "depositRequired", "items", "sizes", "roster",
        ], {
          sourcePurchaseOrderId: source.id,
          fromStatus: source.status,
          uploadedDesignFiles: revisionDesignUploads.reduce((sum, upload) => sum + upload.attachments.length, 0),
        }, diffSnapshots(sourceSnapshot, snapshot));
        return { opportunityId: source.opportunityId, replacedCancelled: source.status === "CANCELLED" };
      }, { ...DOCUMENT_DRAFT_TRANSACTION_OPTIONS, isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    } catch (error) {
      // Jangan tinggalkan gambar yatim saat PO revisi gagal dibuat.
      if (uploadedDesignPaths.length && designStorage) await designStorage.remove(uploadedDesignPaths);
      throw error;
    }
    timer.mark("transaction");

    revalidatePath("/crm");
    revalidatePath(`/crm/peluang/${opportunityId.opportunityId}`);
    timer.mark("revalidate");
    return flashMessagePath(
      `/crm/peluang/${opportunityId.opportunityId}?tab=po`,
      "notice",
      opportunityId.replacedCancelled ? "PO baru dibuat dari dokumen yang dibatalkan." : "Draft revisi PO dibuat.",
    );
  });
}

type InvoiceScheduleInput = {
  kind: "LUNAS" | "DP" | "DEPOSIT";
  initialValueType: "NOMINAL" | "PERCENTAGE";
  initialValue: string;
  initialDueAt?: string;
  terms: Array<{ valueType: "NOMINAL" | "PERCENTAGE"; value: string; dueAt?: string }>;
};

/**
 * Validasi jadwal DP/Lunas terhadap nilai invoice otoritatif (total − deposit) lalu rakit
 * data `PendingDealPayment`. Deadline boleh kosong (tanpa peringatan terlambat); urutan
 * hanya dinilai pada tanggal yang diisi — baseline deadline termin adalah deadline DP,
 * atau jatuh tempo bila deadline DP kosong.
 */
function buildPaymentSchedule(invoiceDueAt: Date, invoiceTotal: Prisma.Decimal, depositAmount: Prisma.Decimal, schedule: InvoiceScheduleInput) {
  const collectibleTotal = invoiceTotal.sub(depositAmount);
  if (collectibleTotal.lte(0)) throw new UserFacingError("Deposit sudah menutup seluruh total invoice. Sesuaikan nominal deposit pada PO terlebih dahulu.");
  const requestedInitial = new Prisma.Decimal(schedule.initialValue);
  if (schedule.initialValueType === "PERCENTAGE" && requestedInitial.gt(100)) throw new UserFacingError("Persentase pembayaran maksimal 100%.");
  // DP nominal yang menutup sisa tagihan (setelah deposit) dihitung Lunas — aturan DP 50% sudah dihapus (R7).
  const coversCollectible = schedule.kind === "DP" && schedule.initialValueType === "NOMINAL" && requestedInitial.gte(collectibleTotal);
  const kind = schedule.kind === "LUNAS" || coversCollectible || (schedule.initialValueType === "PERCENTAGE" && requestedInitial.eq(100)) ? "LUNAS" as const : schedule.kind;
  if (kind === "DP" && schedule.terms.length === 0) throw new UserFacingError("DP wajib memiliki minimal satu termin.");
  if (kind === "DEPOSIT" && schedule.terms.length === 0) throw new UserFacingError("Deposit wajib memiliki minimal satu termin sisa.");
  if (kind === "LUNAS" && schedule.terms.length) throw new UserFacingError("Pembayaran Lunas tidak memakai termin.");
  const amountFor = (valueType: "NOMINAL" | "PERCENTAGE", value: string) => {
    const decimal = new Prisma.Decimal(value);
    if (valueType === "PERCENTAGE" && decimal.gt(100)) throw new UserFacingError("Persentase pembayaran maksimal 100%.");
    return valueType === "PERCENTAGE" ? collectibleTotal.mul(decimal).div(100).toDecimalPlaces(2) : decimal;
  };
  const initialValueType = kind === "LUNAS" ? ("PERCENTAGE" as const) : schedule.initialValueType;
  const initialValue = kind === "LUNAS" ? new Prisma.Decimal(100) : requestedInitial;
  // Lunas menutup seluruh sisa tagihan apa adanya.
  const initialAmount = kind === "LUNAS" ? collectibleTotal : amountFor(initialValueType, initialValue.toString());
  if (initialAmount.lt(0) || initialAmount.gt(collectibleTotal)) throw new UserFacingError("Nilai pembayaran awal tidak valid.");
  // Deadline Lunas mengikuti jatuh tempo; deadline DP boleh dikosongkan.
  const initialDueAt = kind === "LUNAS" ? invoiceDueAt : optionalDate(schedule.initialDueAt);
  let previousDueAt = initialDueAt ?? invoiceDueAt;
  let previousLabel = initialDueAt ? "deadline DP." : "jatuh tempo.";
  const terms = schedule.terms.map((term, position) => {
    const dueAt = optionalDate(term.dueAt);
    if (dueAt) {
      if (dueAt <= previousDueAt) throw new UserFacingError(`Deadline Termin ${position + 1} minimal satu hari setelah ${previousLabel}`);
      previousDueAt = dueAt;
      previousLabel = `Deadline Termin ${position + 1}.`;
    }
    return { position, valueType: term.valueType, value: new Prisma.Decimal(term.value), amount: amountFor(term.valueType, term.value), dueAt };
  });
  const outstandingAmount = collectibleTotal.sub(initialAmount);
  const termTotal = terms.reduce((sum, term) => sum.add(term.amount), new Prisma.Decimal(0));
  if (!termTotal.eq(outstandingAmount)) throw new UserFacingError(depositAmount.gt(0) ? "Total seluruh termin harus sama dengan sisa setelah pembayaran awal dan deposit." : "Total seluruh termin harus sama dengan sisa setelah pembayaran awal.");
  return { kind, initialValueType, initialValue, initialAmount, initialDueAt, terms };
}

export async function createInvoiceDraftAction(_prevState: FormActionState, formData: FormData): Promise<FormActionState> {
  return runFormAction("create-invoice-draft", async () => {
    const timer = documentTimer("create-invoice-draft");
    const actor = await requireActor(CRM_OPERATOR_ROLES);
    timer.mark("auth");
    const parsed = invoiceDraftSchema.safeParse(invoiceInput(formData));
    if (!parsed.success) throw new UserFacingError(firstValidationMessage(parsed.error));
    timer.mark("parse");

    const prisma = getPrismaClient();
    const invoice = await prisma.$transaction(
      async (tx) => {
        const opportunity = await tx.opportunity.findUnique({
          where: { id: parsed.data.opportunityId },
          select: {
            id: true,
            stage: true,
            customer: { select: { name: true, companyName: true, whatsapp: true, email: true, instagram: true, address: true, archivedAt: true } },
            invoices: { where: { status: { in: ["DRAFT", "ISSUED"] } }, select: { id: true, status: true, purchaseOrderId: true } },
            purchaseOrders: { where: { status: "DRAFT" }, select: { id: true }, take: 1 },
          },
        });
        if (!opportunity || opportunity.customer.archivedAt) throw new UserFacingError("Peluang aktif tidak ditemukan.");
        if (opportunity.stage !== "NEGOSIASI") throw new UserFacingError("Invoice hanya dapat dibuat saat Negosiasi.");
        if (opportunity.purchaseOrders.length) throw new UserFacingError("Sepakati atau selesaikan draft PO sebelum membuat invoice.");
        if (opportunity.invoices.some((item) => item.status === "DRAFT")) throw new UserFacingError("Peluang ini masih memiliki invoice draft.");
        if (opportunity.invoices.some((item) => item.status === "ISSUED" && item.purchaseOrderId === parsed.data.purchaseOrderId)) {
          throw new UserFacingError("PO ini sudah memiliki invoice terbit. Batalkan invoice tersebut terlebih dahulu untuk membuat invoice baru.");
        }

        const purchaseOrder = await tx.purchaseOrder.findFirst({
          where: { id: parsed.data.purchaseOrderId, opportunityId: opportunity.id, status: "AGREED" },
          select: {
            productName: true,
            garmentType: true,
            deposit: { select: { amount: true } },
            items: { select: { id: true, name: true, garmentType: true }, orderBy: { position: "asc" } },
            sizes: { select: { id: true, itemId: true, sizeId: true, size: true, sleeveLength: true, quantity: true }, orderBy: { position: "asc" } },
          },
        });
        if (!purchaseOrder) throw new UserFacingError("PO Disepakati tidak ditemukan.");
        const calculated = calculateInvoiceForPurchaseOrder(purchaseOrder, parsed.data.items, { type: parsed.data.discountType, percent: parsed.data.discountPercent, nominal: parsed.data.discountNominal }, parsed.data.taxPercent, parsed.data.addons);
        const business = await tx.businessProfile.findFirst({ where: {} });
        const paymentMethodLabel = await invoicePaymentMethodLabel(parsed.data.paymentMethodLabel);

        const aggregate = await tx.invoice.aggregate({ where: { opportunityId: opportunity.id }, _max: { revision: true } });
        const created = await tx.invoice.create({
          data: {
            invoiceNo: await nextInvoiceNo(tx),
            opportunityId: opportunity.id,
            purchaseOrderId: parsed.data.purchaseOrderId,
            revision: (aggregate._max.revision ?? 0) + 1,
            snapshotCustomerName: opportunity.customer.name,
            snapshotCompanyName: opportunity.customer.companyName,
            snapshotWhatsapp: opportunity.customer.whatsapp,
            snapshotEmail: opportunity.customer.email,
            snapshotInstagram: opportunity.customer.instagram,
            snapshotAddress: opportunity.customer.address,
            snapshotBusinessName: business?.name ?? "AS Konveksi",
            snapshotBusinessPhone: business?.phone,
            snapshotBusinessEmail: business?.email,
            snapshotBusinessAddress: business?.address,
            snapshotBusinessLogoPath: business?.logoPath,
            snapshotSignatureName: business?.signatureName,
            snapshotSignatureTitle: business?.signatureTitle,
            snapshotSignaturePath: business?.signaturePath,
            discountType: calculated.discountType,
            discountValue: calculated.discountPercent,
            discountNominal: calculated.discountNominal,
            subtotal: calculated.subtotal,
            totalDiscount: calculated.totalDiscount,
            taxPercent: calculated.taxPercent,
            taxAmount: calculated.taxAmount,
            total: calculated.total,
            dueAt: optionalDate(parsed.data.dueAt),
            notes: parsed.data.notes ?? business?.invoiceNotes,
            snapshotPaymentMethodLabel: paymentMethodLabel,
            createdById: actor.id,
            items: { create: calculated.items },
            ...(calculated.addons.length ? { addons: { create: calculated.addons } } : {}),
          },
          select: { id: true },
        });
        if (parsed.data.schedule) {
          const dueAtDate = optionalDate(parsed.data.dueAt);
          if (!dueAtDate) throw new UserFacingError("Tgl. jatuh tempo wajib diisi.");
          const { terms: scheduleTerms, ...scheduleData } = buildPaymentSchedule(dueAtDate, calculated.total, purchaseOrder.deposit?.amount ?? new Prisma.Decimal(0), parsed.data.schedule);
          await tx.pendingDealPayment.create({ data: { invoiceId: created.id, createdById: actor.id, ...scheduleData, terms: { create: scheduleTerms } } });
          await audit(tx, actor, "Invoice", created.id, "PAYMENT_SCHEDULED", ["paymentSchedule"], { kind: scheduleData.kind, initialDueAt: scheduleData.initialDueAt, terms: scheduleTerms.length }, [
            { field: "paymentSchedule", label: auditFieldLabel("paymentSchedule"), from: null, to: paymentScheduleText({ kind: scheduleData.kind, initialAmount: scheduleData.initialAmount, initialDueAt: scheduleData.initialDueAt ?? null, terms: scheduleTerms }) },
          ]);
        }
        const snapshot = await invoiceSnapshot(tx, created.id);
        await audit(tx, actor, "Invoice", created.id, "INVOICE_DRAFT_CREATED", [
          "purchaseOrderId", "items", "addons", "discountType", "discountValue", "subtotal", "totalDiscount", "taxPercent", "taxAmount", "total", "dueAt", "notes", "paymentMethodLabel",
        ], { opportunityId: opportunity.id }, diffSnapshots({}, snapshot));
        return created;
      },
      DOCUMENT_DRAFT_TRANSACTION_OPTIONS,
    );
    timer.mark("transaction");

    revalidatePath("/crm");
    revalidatePath(`/crm/peluang/${parsed.data.opportunityId}`);
    revalidateInvoiceList();
    timer.mark("revalidate");
    return flashMessagePath(`/crm/peluang/${parsed.data.opportunityId}?tab=invoice`, "notice", `Draft invoice ${invoice.id ? "berhasil dibuat" : "dibuat"}.`);
  });
}

export async function updateInvoiceDraftAction(_prevState: FormActionState, formData: FormData): Promise<FormActionState> {
  return runFormAction("update-invoice-draft", async () => {
    const timer = documentTimer("update-invoice-draft");
    const actor = await requireActor(CRM_OPERATOR_ROLES);
    timer.mark("auth");
    const parsed = invoiceDraftSchema.safeParse(invoiceInput(formData));
    if (!parsed.success || !parsed.data.invoiceId || !parsed.data.version) {
      throw new UserFacingError(parsed.success ? "Identitas invoice tidak lengkap." : firstValidationMessage(parsed.error));
    }
    timer.mark("parse");
    const invoiceId = parsed.data.invoiceId;
    const prisma = getPrismaClient();
    const purchaseOrder = await prisma.purchaseOrder.findFirst({
      where: { id: parsed.data.purchaseOrderId, opportunityId: parsed.data.opportunityId, status: "AGREED" },
      select: {
        productName: true,
        garmentType: true,
        items: { select: { id: true, name: true, garmentType: true }, orderBy: { position: "asc" } },
        sizes: { select: { id: true, itemId: true, sizeId: true, size: true, sleeveLength: true, quantity: true }, orderBy: { position: "asc" } },
      },
    });
    if (!purchaseOrder) throw new UserFacingError("PO Disepakati tidak ditemukan.");
    const calculated = calculateInvoiceForPurchaseOrder(purchaseOrder, parsed.data.items, { type: parsed.data.discountType, percent: parsed.data.discountPercent, nominal: parsed.data.discountNominal }, parsed.data.taxPercent, parsed.data.addons);
    const paymentMethodLabel = await invoicePaymentMethodLabel(parsed.data.paymentMethodLabel);
    timer.mark("calculate");

    await prisma.$transaction(
      async (tx) => {
        const beforeSnapshot = await invoiceSnapshot(tx, invoiceId);
        const updated = await tx.invoice.updateMany({
          where: { id: invoiceId, opportunityId: parsed.data.opportunityId, status: "DRAFT", version: parsed.data.version, purchaseOrder: { is: { id: parsed.data.purchaseOrderId, status: "AGREED" } }, opportunity: { invoices: { none: { status: "ISSUED" } } } },
          data: {
            purchaseOrderId: parsed.data.purchaseOrderId,
            discountType: calculated.discountType,
            discountValue: calculated.discountPercent,
            discountNominal: calculated.discountNominal,
            subtotal: calculated.subtotal,
            totalDiscount: calculated.totalDiscount,
            taxPercent: calculated.taxPercent,
            taxAmount: calculated.taxAmount,
            total: calculated.total,
            dueAt: optionalDate(parsed.data.dueAt),
            notes: parsed.data.notes,
            snapshotPaymentMethodLabel: paymentMethodLabel,
            version: { increment: 1 },
          },
        });
        if (updated.count !== 1) throw new UserFacingError("Draft sudah berubah atau tidak lagi dapat diedit.");
        await tx.invoiceItem.deleteMany({ where: { invoiceId } });
        await tx.invoiceAddon.deleteMany({ where: { invoiceId } });
        await tx.invoiceItem.createMany({
          data: calculated.items.map((item) => ({ ...item, invoiceId })),
        });
        if (calculated.addons.length) {
          await tx.invoiceAddon.createMany({ data: calculated.addons.map((addon) => ({ ...addon, invoiceId })) });
        }
        const afterSnapshot = await invoiceSnapshot(tx, invoiceId);
        await audit(tx, actor, "Invoice", invoiceId, "INVOICE_DRAFT_UPDATED", [
          "purchaseOrderId", "items", "addons", "discountType", "discountValue", "subtotal", "totalDiscount", "taxPercent", "taxAmount", "total", "dueAt", "notes", "paymentMethodLabel",
        ], undefined, diffSnapshots(beforeSnapshot, afterSnapshot));
      },
      DOCUMENT_DRAFT_TRANSACTION_OPTIONS,
    );
    timer.mark("transaction");

    revalidatePath("/crm");
    revalidatePath(`/crm/peluang/${parsed.data.opportunityId}`);
    revalidateInvoiceList();
    timer.mark("revalidate");
    return flashMessagePath(`/crm/peluang/${parsed.data.opportunityId}?tab=invoice`, "notice", "Draft invoice diperbarui.");
  });
}

export async function issueInvoiceAction(formData: FormData) {
  return runRedirectingAction(opportunityTabFallback(formData, "invoice"), async () => {
    const actor = await requireActor(CRM_OPERATOR_ROLES);
    const parsed = invoiceIdSchema.safeParse({ invoiceId: formValue(formData, "invoiceId"), version: formValue(formData, "version") });
    if (!parsed.success) throw new UserFacingError(firstValidationMessage(parsed.error));

    const issuedInvoice = await getPrismaClient().$transaction(async (tx) => {
      const invoice = await tx.invoice.findUnique({
        where: { id: parsed.data.invoiceId },
        select: {
          opportunityId: true,
          invoiceNo: true,
          revision: true,
          status: true,
          dueAt: true,
          purchaseOrderId: true,
          pendingPayment: { select: { kind: true, initialAmount: true } },
          purchaseOrder: { select: { status: true } },
          items: { select: { id: true }, take: 1 },
          opportunity: {
            select: {
              stage: true,
              customerId: true,
              customer: { select: { name: true, companyName: true, whatsapp: true, email: true, instagram: true, address: true } },
              invoices: {
                where: { status: { in: ["DRAFT", "ISSUED"] }, id: { not: parsed.data.invoiceId } },
                select: { id: true, status: true, revision: true, purchaseOrderId: true },
              },
            },
          },
        },
      });
      if (!invoice || invoice.status !== "DRAFT") throw new UserFacingError("Invoice draft tidak ditemukan.");
      if (invoice.opportunity.stage !== "NEGOSIASI") throw new UserFacingError("Invoice hanya dapat diterbitkan saat Negosiasi.");
      if (invoice.purchaseOrder.status !== "AGREED") throw new UserFacingError("PO terkait tidak lagi berstatus Disepakati.");
      if (invoice.opportunity.invoices.some((item) => item.status === "DRAFT")) {
        throw new UserFacingError("Selesaikan invoice draft lain sebelum menerbitkan invoice ini.");
      }
      // Revisi invoice terbit tetap menyimpan dokumen lama sebagai ISSUED sampai revisi
      // benar-benar diterbitkan. Saat itu dokumen sebelumnya baru digantikan.
      const previousIssued = invoice.opportunity.invoices.filter((item) => item.status === "ISSUED" && item.purchaseOrderId === invoice.purchaseOrderId && item.revision < invoice.revision);
      const conflictingIssued = invoice.opportunity.invoices.filter((item) => item.status === "ISSUED" && !(item.purchaseOrderId === invoice.purchaseOrderId && item.revision < invoice.revision));
      if (conflictingIssued.length) throw new UserFacingError("Invoice lain masih terbit. Selesaikan atau batalkan invoice tersebut terlebih dahulu.");
      if (!invoice.items.length) throw new UserFacingError("Invoice belum memiliki item.");
      // Jatuh tempo & jadwal diisi manual bersama draft; keduanya wajib sebelum invoice dikunci.
      if (!invoice.dueAt) throw new UserFacingError("Tgl. jatuh tempo wajib diisi sebelum invoice diterbitkan.");
      if (!invoice.pendingPayment) throw new UserFacingError("Jadwal pembayaran belum diatur. Lengkapi jadwal DP/Lunas pada draft invoice terlebih dahulu.");

      const issuedAt = new Date();
      const business = await tx.businessProfile.findFirst({ where: {} });
      // Urutan penting: unique index parsial hanya mengizinkan satu invoice ISSUED per
      // peluang. Invoice lama harus di-SUPERSEDED lebih dulu, kalau tidak update ke
      // ISSUED di bawahnya menabrak index dan gagal sebagai P2002.
      if (previousIssued.length) {
        await tx.invoice.updateMany({
          where: { id: { in: previousIssued.map((item) => item.id) }, status: "ISSUED" },
          data: { status: "SUPERSEDED", version: { increment: 1 } },
        });
      }
      const updated = await tx.invoice.updateMany({
        where: { id: parsed.data.invoiceId, status: "DRAFT", version: parsed.data.version },
        data: {
          status: "ISSUED",
          issuedAt,
          snapshotCustomerName: invoice.opportunity.customer.name,
          snapshotCompanyName: invoice.opportunity.customer.companyName,
          snapshotWhatsapp: invoice.opportunity.customer.whatsapp,
          snapshotEmail: invoice.opportunity.customer.email,
          snapshotInstagram: invoice.opportunity.customer.instagram,
          snapshotAddress: invoice.opportunity.customer.address,
          snapshotBusinessName: business?.name ?? "AS Konveksi",
          snapshotBusinessPhone: business?.phone,
          snapshotBusinessEmail: business?.email,
          snapshotBusinessAddress: business?.address,
          snapshotBusinessLogoPath: business?.logoPath,
          snapshotSignatureName: business?.signatureName,
          snapshotSignatureTitle: business?.signatureTitle,
          snapshotSignaturePath: business?.signaturePath,
          version: { increment: 1 },
        },
      });
      if (updated.count !== 1) throw new UserFacingError("Invoice sudah berubah. Muat ulang halaman.");
      const auditEvent = await audit(tx, actor, "Invoice", parsed.data.invoiceId, "INVOICE_ISSUED", ["status", "issuedAt", "snapshot"], undefined, [
        ...statusDiff(INVOICE_STATUS_LABEL.DRAFT, INVOICE_STATUS_LABEL.ISSUED),
        { field: "issuedAt", label: auditFieldLabel("issuedAt"), from: null, to: formatDate(issuedAt, true) },
      ]);
      await addSystemActivity(tx, actor, {
        customerId: invoice.opportunity.customerId,
        opportunityId: invoice.opportunityId,
        systemEvent: "INVOICE_ISSUED",
        content: `Invoice ${invoice.invoiceNo} diterbitkan.`,
        occurredAt: issuedAt,
        metadata: {
          invoiceId: parsed.data.invoiceId,
          invoiceNo: invoice.invoiceNo,
          revision: invoice.revision,
        },
        sourceAuditEventId: auditEvent.id,
      });
      // DP Rp 0: jadwal sudah tersimpan sejak draft, jadi Sales Order + deposit + Work Order
      // langsung terbentuk dalam transaksi penerbitan ini (finalize menuntut status ISSUED).
      const finalized = invoice.pendingPayment.kind === "DP" && invoice.pendingPayment.initialAmount.isZero()
        ? await finalizeDeal(tx, actor, parsed.data.invoiceId, null)
        : null;
      if (actor.role !== "DEVELOPER") await enqueueIssuedInvoiceWhatsAppJob(tx, parsed.data.invoiceId);
      return { opportunityId: invoice.opportunityId, customerId: invoice.opportunity.customerId, finalized };
    }, DEAL_TRANSACTION_OPTIONS);

    revalidatePath("/crm");
    revalidatePath(`/crm/peluang/${issuedInvoice.opportunityId}`);
    revalidatePath(`/customers/${issuedInvoice.customerId}`);
    revalidateInvoiceList();
    if (issuedInvoice.finalized) {
      revalidatePaymentMutationPaths(issuedInvoice.finalized.id);
      revalidateCustomerReminders();
      return flashMessagePath(`/crm/peluang/${issuedInvoice.opportunityId}?tab=invoice`, "notice", `Invoice diterbitkan. Sales Order ${issuedInvoice.finalized.salesOrderNo} dan Work Order langsung terbentuk karena DP Rp 0.`);
    }
    return flashMessagePath(`/crm/peluang/${issuedInvoice.opportunityId}?tab=invoice`, "notice", "Invoice diterbitkan, dikunci, dan pengiriman WhatsApp dijadwalkan.");
  });
}

export async function createInvoiceRevisionAction(_prevState: FormActionState, formData: FormData): Promise<FormActionState> {
  return runFormAction("create-invoice-revision", async () => {
    const actor = await requireActor(CRM_OPERATOR_ROLES);
    const sourceInvoiceId = entityIdSchema.safeParse(formValue(formData, "sourceInvoiceId"));
    if (!sourceInvoiceId.success) throw new UserFacingError(firstValidationMessage(sourceInvoiceId.error));
    const parsed = invoiceDraftSchema.safeParse(invoiceInput(formData));
    if (!parsed.success) throw new UserFacingError(firstValidationMessage(parsed.error));
    const paymentMethodLabel = await invoicePaymentMethodLabel(parsed.data.paymentMethodLabel);

    const opportunityId = await getPrismaClient().$transaction(
      async (tx) => {
        const source = await tx.invoice.findUnique({
          where: { id: sourceInvoiceId.data },
          select: {
            id: true,
            opportunityId: true,
            purchaseOrderId: true,
            status: true,
            revision: true,
            version: true,
            snapshotCustomerName: true,
            snapshotCompanyName: true,
            snapshotWhatsapp: true,
            snapshotEmail: true,
            snapshotInstagram: true,
            snapshotAddress: true,
            snapshotBusinessName: true,
            snapshotBusinessPhone: true,
            snapshotBusinessEmail: true,
            snapshotBusinessAddress: true,
            snapshotBusinessLogoPath: true,
            discountType: true,
            discountValue: true,
            subtotal: true,
            totalDiscount: true,
            total: true,
            dueAt: true,
            notes: true,
            salesOrder: { select: { id: true, status: true } },
            opportunity: {
              select: {
                stage: true,
                purchaseOrders: { where: { status: "DRAFT" }, select: { id: true }, take: 1 },
                invoices: {
                  where: { status: { in: ["DRAFT", "ISSUED"] }, id: { not: sourceInvoiceId.data } },
                  select: { id: true, status: true, revision: true, purchaseOrderId: true },
                },
              },
            },
            purchaseOrder: {
              select: {
                status: true,
                productName: true,
                garmentType: true,
                deposit: { select: { amount: true } },
                items: { select: { id: true, name: true, garmentType: true }, orderBy: { position: "asc" } },
                sizes: { select: { id: true, itemId: true, sizeId: true, size: true, sleeveLength: true, quantity: true }, orderBy: { position: "asc" } },
              },
            },
          },
        });
        const isCancelled = source?.status === "CANCELLED";
        if (!source || (source.status !== "DRAFT" && source.status !== "ISSUED" && source.status !== "CANCELLED")) {
          throw new UserFacingError("Revisi hanya dapat dibuat dari draft, invoice terbit, atau invoice yang dibatalkan.");
        }
        if (source.opportunityId !== parsed.data.opportunityId || source.purchaseOrderId !== parsed.data.purchaseOrderId) {
          throw new UserFacingError("Invoice sumber tidak sesuai dengan peluang atau PO aktif.");
        }
        if (source.status === "ISSUED" && source.salesOrder?.status === "ACTIVE") {
          throw new UserFacingError("Invoice terbit yang sudah memiliki Sales Order tidak dapat direvisi. Batalkan Sales Order terlebih dahulu.");
        }
        if (source.status === "ISSUED" && source.salesOrder) {
          // SO-nya sudah dibatalkan: invoice tidak bisa lanjut ke Deal karena satu PO hanya boleh
          // punya satu Sales Order. Dokumen baru harus lewat revisi PO, bukan revisi invoice.
          throw new UserFacingError("Sales Order invoice ini sudah dibatalkan. Batalkan invoice ini lalu buat revisi PO untuk melanjutkan dokumen baru.");
        }
        if (isCancelled) {
          // Invoice batal adalah jalan keluar rantai dokumen: isian dokumen terakhir dipakai ulang.
          // PO yang sudah pernah menjadi Sales Order tidak bisa dilanjutkan lewat invoice baru
          // karena `SalesOrder.purchaseOrderId` unik; revisi PO adalah jalurnya.
          const previousOrder = await tx.salesOrder.findFirst({
            where: { purchaseOrderId: source.purchaseOrderId },
            select: { salesOrderNo: true },
          });
          if (previousOrder) {
            throw new UserFacingError(`PO ini sudah pernah menjadi ${previousOrder.salesOrderNo}. Buat revisi PO untuk melanjutkan dokumen baru.`);
          }
        }
        if (source.opportunity.invoices.some((item) => item.status === "DRAFT")) {
          throw new UserFacingError("Selesaikan invoice draft lain sebelum membuat revisi.");
        }
        if (isCancelled) {
          // Invoice batal hanya boleh dilanjutkan saat tidak ada invoice terbit yang masih hidup.
          if (source.opportunity.invoices.some((item) => item.status === "ISSUED")) {
            throw new UserFacingError("Masih ada invoice terbit. Batalkan invoice tersebut terlebih dahulu sebelum membuat revisi.");
          }
        } else {
          // Invoice terbit lama boleh tetap aktif selama revisi masih draft. Yang tidak boleh
          // adalah invoice lain pada PO berbeda atau revisi yang lebih baru sudah terbit.
          const conflictingIssued = source.opportunity.invoices.some((item) => item.status === "ISSUED" && (item.purchaseOrderId !== source.purchaseOrderId || item.revision >= source.revision));
          if (conflictingIssued) throw new UserFacingError("Invoice lain masih terbit. Selesaikan invoice tersebut terlebih dahulu.");
        }
        if (source.opportunity.stage !== "NEGOSIASI" || source.purchaseOrder.status !== "AGREED") {
          throw new UserFacingError("Revisi invoice hanya dapat dibuat dari PO aktif saat Negosiasi.");
        }
        if (source.opportunity.purchaseOrders.length) throw new UserFacingError("Sepakati atau selesaikan draft PO sebelum merevisi invoice.");
        if ((source.status === "ISSUED" || isCancelled) && !parsed.data.schedule) {
          throw new UserFacingError("Jadwal pembayaran wajib diisi pada revisi invoice terbit atau invoice yang dibatalkan.");
        }
        const aggregate = await tx.invoice.aggregate({ where: { opportunityId: source.opportunityId }, _max: { revision: true } });
        const latestRevision = aggregate._max.revision ?? source.revision;
        if (isCancelled && latestRevision > source.revision) {
          throw new UserFacingError("Hanya invoice terakhir pada rantai yang dapat dilanjutkan. Gunakan tombol Buat revisi pada invoice terbaru.");
        }
        const calculated = calculateInvoiceForPurchaseOrder(source.purchaseOrder, parsed.data.items, { type: parsed.data.discountType, percent: parsed.data.discountPercent, nominal: parsed.data.discountNominal }, parsed.data.taxPercent, parsed.data.addons);
        // Snapshot sebelum draft sumber ditandai SUPERSEDED dan jadwalnya dilepas.
        const sourceSnapshot = await invoiceSnapshot(tx, source.id);
        if (source.status === "CANCELLED") {
          // Riwayat pembatalan tetap CANCELLED (bukti pembatalan tidak ditimpa); versinya
          // naik hanya untuk mengunci klik ganda pembuatan dokumen pengganti.
          const locked = await tx.invoice.updateMany({
            where: { id: source.id, status: "CANCELLED", version: source.version },
            data: { version: { increment: 1 } },
          });
          if (locked.count !== 1) throw new UserFacingError("Invoice yang dibatalkan sudah berubah. Muat ulang halaman.");
        } else if (source.status === "DRAFT") {
          const locked = await tx.invoice.updateMany({
            where: { id: source.id, status: "DRAFT", revision: source.revision, version: source.version },
            data: { status: "SUPERSEDED", version: { increment: 1 } },
          });
          if (locked.count !== 1) throw new UserFacingError("Draft invoice sudah berubah. Muat ulang halaman.");
          // Jadwal pembayaran melekat pada baris draft: baris SUPERSEDED dilepas dari jadwalnya
          // dan jadwal baru menempel pada baris revisi.
          await tx.pendingPaymentTerm.deleteMany({ where: { pendingPayment: { invoiceId: source.id } } });
          await tx.pendingDealPayment.deleteMany({ where: { invoiceId: source.id } });
        }
        const created = await tx.invoice.create({
          data: {
            invoiceNo: await nextInvoiceNo(tx),
            opportunityId: source.opportunityId,
            purchaseOrderId: source.purchaseOrderId,
            revision: latestRevision + 1,
            snapshotCustomerName: source.snapshotCustomerName,
            snapshotCompanyName: source.snapshotCompanyName,
            snapshotWhatsapp: source.snapshotWhatsapp,
            snapshotEmail: source.snapshotEmail,
            snapshotInstagram: source.snapshotInstagram,
            snapshotAddress: source.snapshotAddress,
            snapshotBusinessName: source.snapshotBusinessName,
            snapshotBusinessPhone: source.snapshotBusinessPhone,
            snapshotBusinessEmail: source.snapshotBusinessEmail,
            snapshotBusinessAddress: source.snapshotBusinessAddress,
            snapshotBusinessLogoPath: source.snapshotBusinessLogoPath,
            discountType: calculated.discountType,
            discountValue: calculated.discountPercent,
            discountNominal: calculated.discountNominal,
            subtotal: calculated.subtotal,
            totalDiscount: calculated.totalDiscount,
            taxPercent: calculated.taxPercent,
            taxAmount: calculated.taxAmount,
            total: calculated.total,
            dueAt: optionalDate(parsed.data.dueAt),
            notes: parsed.data.notes,
            snapshotPaymentMethodLabel: paymentMethodLabel,
            createdById: actor.id,
            items: { create: calculated.items },
            ...(calculated.addons.length ? { addons: { create: calculated.addons } } : {}),
          },
          select: { id: true },
        });
        if (parsed.data.schedule) {
          const dueAtDate = optionalDate(parsed.data.dueAt);
          if (!dueAtDate) throw new UserFacingError("Tgl. jatuh tempo wajib diisi.");
          const { terms: scheduleTerms, ...scheduleData } = buildPaymentSchedule(dueAtDate, calculated.total, source.purchaseOrder.deposit?.amount ?? new Prisma.Decimal(0), parsed.data.schedule);
          await tx.pendingDealPayment.create({ data: { invoiceId: created.id, createdById: actor.id, ...scheduleData, terms: { create: scheduleTerms } } });
          await audit(tx, actor, "Invoice", created.id, "PAYMENT_SCHEDULED", ["paymentSchedule"], { kind: scheduleData.kind, initialDueAt: scheduleData.initialDueAt, terms: scheduleTerms.length }, [
            { field: "paymentSchedule", label: auditFieldLabel("paymentSchedule"), from: null, to: paymentScheduleText({ kind: scheduleData.kind, initialAmount: scheduleData.initialAmount, initialDueAt: scheduleData.initialDueAt ?? null, terms: scheduleTerms }) },
          ]);
        }
        const snapshot = await invoiceSnapshot(tx, created.id);
        await audit(tx, actor, "Invoice", created.id, "INVOICE_REVISION_CREATED", [
          "revision", "purchaseOrderId", "items", "addons", "discountType", "discountValue", "subtotal", "totalDiscount", "taxPercent", "taxAmount", "total", "dueAt", "notes", "paymentMethodLabel",
        ], { sourceInvoiceId: source.id }, diffSnapshots(sourceSnapshot, snapshot));
        return source.opportunityId;
      },
      DEAL_TRANSACTION_OPTIONS,
    );

    revalidatePath("/crm");
    revalidatePath(`/crm/peluang/${opportunityId}`);
    revalidateInvoiceList();
    return flashMessagePath(`/crm/peluang/${opportunityId}?tab=invoice`, "notice", "Draft revisi invoice dibuat.");
  });
}

/**
 * Ubah deadline pembayaran (tanggal saja) setelah invoice terbit — untuk koreksi salah ketik.
 * Berlaku untuk jadwal menunggu pembayaran awal (PendingDealPayment) maupun yang sudah
 * tercatat (DealPayment). Nominal pembayaran dan jatuh tempo invoice tidak boleh diubah lewat aksi ini.
 */
export async function updateInvoicePaymentDeadlinesAction(_prevState: CrmActionState, formData: FormData): Promise<CrmActionState> {
  try {
    const actor = await requireActor(DEAL_ROLES);
    const parsed = paymentDeadlineUpdateSchema.safeParse({
      invoiceId: formValue(formData, "invoiceId"),
      initialDueAt: formValue(formData, "initialDueAt"),
      termDueAt: formData.getAll("termDueAt").map((value) => String(value)),
    });
    if (!parsed.success) throw new UserFacingError(firstValidationMessage(parsed.error));
    const result = await runDealTransaction(async (tx) => {
      const invoice = await tx.invoice.findUnique({
        where: { id: parsed.data.invoiceId },
        select: {
          id: true, status: true, opportunityId: true, dueAt: true,
          pendingPayment: { select: { id: true, kind: true, initialDueAt: true, terms: { select: { id: true, position: true, dueAt: true }, orderBy: { position: "asc" } } } },
          salesOrder: { select: { id: true, payment: { select: { id: true, kind: true, initialDueAt: true, terms: { select: { id: true, position: true, dueAt: true }, orderBy: { position: "asc" } } } } } },
        },
      });
      if (!invoice || invoice.status !== "ISSUED") throw new UserFacingError("Hanya invoice terbit yang deadline pembayarannya dapat diubah.");
      const target = invoice.pendingPayment
        ? { scope: "pending" as const, paymentId: invoice.pendingPayment.id, kind: invoice.pendingPayment.kind, initialDueAt: invoice.pendingPayment.initialDueAt, terms: invoice.pendingPayment.terms }
        : invoice.salesOrder?.payment
          ? { scope: "payment" as const, paymentId: invoice.salesOrder.payment.id, kind: invoice.salesOrder.payment.kind, initialDueAt: invoice.salesOrder.payment.initialDueAt, terms: invoice.salesOrder.payment.terms }
          : null;
      if (!target) throw new UserFacingError("Jadwal pembayaran invoice ini tidak ditemukan.");
      if (parsed.data.termDueAt.length !== target.terms.length) throw new UserFacingError("Jumlah deadline termin berubah. Muat ulang halaman.");
      if (!invoice.dueAt) throw new UserFacingError("Tgl. jatuh tempo invoice tidak tersedia.");
      const initialDueAt = optionalDate(parsed.data.initialDueAt);
      // Aturan urutan sama dengan saat jadwal disimpan: hanya tanggal terisi yang dinilai.
      let previousDueAt = initialDueAt ?? invoice.dueAt;
      let previousLabel = initialDueAt ? (target.kind === "DP" ? "deadline DP." : "deadline pembayaran awal.") : "jatuh tempo.";
      const termUpdates = target.terms.map((term, position) => {
        const dueAt = optionalDate(parsed.data.termDueAt[position]);
        if (dueAt) {
          if (dueAt <= previousDueAt) throw new UserFacingError(`Deadline Termin ${position + 1} minimal satu hari setelah ${previousLabel}`);
          previousDueAt = dueAt;
          previousLabel = `Deadline Termin ${position + 1}.`;
        }
        return { id: term.id, dueAt };
      });
      if (target.scope === "pending") {
        await tx.pendingDealPayment.update({ where: { id: target.paymentId }, data: { initialDueAt } });
        for (const term of termUpdates) await tx.pendingPaymentTerm.update({ where: { id: term.id }, data: { dueAt: term.dueAt } });
      } else {
        await tx.dealPayment.update({ where: { id: target.paymentId }, data: { initialDueAt } });
        for (const term of termUpdates) await tx.paymentTerm.update({ where: { id: term.id }, data: { dueAt: term.dueAt } });
      }
      await audit(tx, actor, "Invoice", invoice.id, "PAYMENT_DEADLINES_UPDATED", ["paymentSchedule"], {
        scope: target.scope,
        initialDueAt,
        terms: termUpdates.map((term) => term.dueAt),
      }, [
        {
          field: "paymentSchedule",
          label: auditFieldLabel("paymentSchedule"),
          from: paymentDeadlineText(target.initialDueAt, target.terms),
          to: paymentDeadlineText(initialDueAt, termUpdates),
        },
      ]);
      return { opportunityId: invoice.opportunityId, salesOrderId: target.scope === "payment" ? invoice.salesOrder?.id ?? null : null };
    });

    revalidatePath("/crm");
    revalidateInvoiceList();
    revalidatePath(`/crm/peluang/${result.opportunityId}`);
    revalidatePath("/keuangan");
    revalidatePath("/dashboard");
    if (result.salesOrderId) revalidatePaymentMutationPaths(result.salesOrderId);
    return crmActionSuccess();
  } catch (error) {
    return crmActionFailure(error);
  }
}

/**
 * Revisi nominal dan deadline jadwal pembayaran setelah invoice terbit.
 * - PendingDealPayment (belum ada pembayaran awal): ubah DP dan termin langsung.
 * - DealPayment (sudah ada pembayaran awal): ubah DP dan termin; bila transaksi DP
 *   sudah aktif, nominalnya ikut disesuaikan dan sisa pembayaran dihitung ulang.
 * Termin yang sudah dibayar nominalnya terkunci, hanya deadline yang boleh diubah.
 */
export async function updateInvoicePaymentScheduleAction(_prevState: CrmActionState, formData: FormData): Promise<CrmActionState> {
  try {
    const actor = await requireActor(DEAL_ROLES);
    const parsed = paymentScheduleUpdateSchema.safeParse({
      invoiceId: formValue(formData, "invoiceId"),
      initialValueType: formValue(formData, "initialValueType"),
      initialValue: formValue(formData, "initialValue"),
      initialDueAt: formValue(formData, "initialDueAt"),
      termAmount: formData.getAll("termAmount").map((value) => String(value)),
      termDueAt: formData.getAll("termDueAt").map((value) => String(value)),
    });
    if (!parsed.success) throw new UserFacingError(firstValidationMessage(parsed.error));
    const result = await runDealTransaction(async (tx) => {
      const invoice = await tx.invoice.findUnique({
        where: { id: parsed.data.invoiceId },
        select: {
          id: true, status: true, opportunityId: true, dueAt: true, total: true,
          purchaseOrder: { select: { deposit: { select: { amount: true } } } },
          pendingPayment: {
            select: {
              id: true, kind: true, initialValueType: true, initialValue: true, initialAmount: true, initialDueAt: true,
              terms: { select: { id: true, position: true, amount: true, dueAt: true }, orderBy: { position: "asc" } },
            },
          },
          salesOrder: {
            select: {
              id: true,
              payment: {
                select: {
                  id: true, kind: true, initialValueType: true, initialValue: true, initialAmount: true, initialDueAt: true,
                  terms: {
                    select: { id: true, position: true, amount: true, dueAt: true, transactions: { where: { status: "ACTIVE" }, select: { id: true }, take: 1 } },
                    orderBy: { position: "asc" },
                  },
                  transactions: { where: { paymentTermId: null, isDeposit: false, status: "ACTIVE" }, select: { id: true, amount: true, version: true }, take: 1 },
                },
              },
            },
          },
        },
      });
      if (!invoice || invoice.status !== "ISSUED") throw new UserFacingError("Hanya invoice terbit yang jadwal pembayarannya dapat diubah.");
      const target = invoice.pendingPayment
        ? {
            scope: "pending" as const, paymentId: invoice.pendingPayment.id, kind: invoice.pendingPayment.kind,
            initialValueType: invoice.pendingPayment.initialValueType, initialValue: invoice.pendingPayment.initialValue,
            initialAmount: invoice.pendingPayment.initialAmount, initialDueAt: invoice.pendingPayment.initialDueAt,
            terms: invoice.pendingPayment.terms, initialTransaction: null as { id: string; amount: Prisma.Decimal; version: number } | null,
          }
        : invoice.salesOrder?.payment
          ? {
              scope: "payment" as const, paymentId: invoice.salesOrder.payment.id, kind: invoice.salesOrder.payment.kind,
              initialValueType: invoice.salesOrder.payment.initialValueType, initialValue: invoice.salesOrder.payment.initialValue,
              initialAmount: invoice.salesOrder.payment.initialAmount, initialDueAt: invoice.salesOrder.payment.initialDueAt,
              terms: invoice.salesOrder.payment.terms, initialTransaction: invoice.salesOrder.payment.transactions[0] ?? null,
            }
          : null;
      if (!target) throw new UserFacingError("Jadwal pembayaran invoice ini tidak ditemukan.");
      if (!invoice.dueAt) throw new UserFacingError("Tgl. jatuh tempo invoice tidak tersedia.");
      if (parsed.data.termAmount.length !== target.terms.length || parsed.data.termDueAt.length !== target.terms.length) {
        throw new UserFacingError("Jumlah termin berubah. Muat ulang halaman.");
      }
      const depositAmount = invoice.purchaseOrder.deposit?.amount ?? new Prisma.Decimal(0);
      const collectibleTotal = invoice.total.sub(depositAmount);
      if (collectibleTotal.lte(0)) throw new UserFacingError("Deposit sudah menutup seluruh total invoice.");
      const requestedInitial = new Prisma.Decimal(parsed.data.initialValue);
      if (target.kind !== "LUNAS") {
        if (parsed.data.initialValueType === "PERCENTAGE" && requestedInitial.gt(100)) throw new UserFacingError("Persentase pembayaran maksimal 100%.");
        if (parsed.data.initialValueType === "NOMINAL" && requestedInitial.lt(0)) throw new UserFacingError("Nominal pembayaran awal tidak valid.");
      }
      const initialValueType = target.kind === "LUNAS" ? "PERCENTAGE" as const : parsed.data.initialValueType;
      const initialValue = target.kind === "LUNAS" ? new Prisma.Decimal(100) : requestedInitial;
      const initialAmount = target.kind === "LUNAS"
        ? collectibleTotal
        : initialValueType === "PERCENTAGE"
          ? collectibleTotal.mul(initialValue).div(100).toDecimalPlaces(2)
          : initialValue;
      if (initialAmount.lt(0) || initialAmount.gt(collectibleTotal)) throw new UserFacingError("Nominal pembayaran awal tidak valid.");
      if (target.kind !== "LUNAS" && initialAmount.gte(collectibleTotal)) {
        throw new UserFacingError("Pembayaran awal harus lebih kecil dari sisa tagihan. Gunakan jenis Lunas untuk pelunasan penuh.");
      }
      const termAmounts = parsed.data.termAmount.map((value) => new Prisma.Decimal(value));
      if (target.kind !== "LUNAS" && termAmounts.some((amount) => amount.lte(0))) throw new UserFacingError("Nominal termin harus lebih dari 0.");
      if (target.scope === "payment") {
        target.terms.forEach((term, index) => {
          if (term.transactions.length && !termAmounts[index].eq(term.amount)) {
            throw new UserFacingError(`Nominal Termin ${index + 1} sudah dibayar dan tidak dapat diubah.`);
          }
        });
        if (initialAmount.gt(0) && !target.initialTransaction) {
          throw new UserFacingError("Pembayaran awal belum tercatat. Catat pembayaran awal sebelum menaikkan nominal DP.");
        }
        if (target.initialTransaction && initialAmount.lte(0)) {
          throw new UserFacingError("Nominal pembayaran awal harus lebih dari 0 karena pembayaran awal sudah tercatat.");
        }
        if (target.initialTransaction) {
          const otherPaid = await tx.paymentTransaction.aggregate({
            where: { paymentId: target.paymentId, status: "ACTIVE", id: { not: target.initialTransaction.id } },
            _sum: { amount: true },
          });
          if ((otherPaid._sum.amount ?? new Prisma.Decimal(0)).add(initialAmount).gt(invoice.total)) {
            throw new UserFacingError("Nominal pembayaran awal membuat total pembayaran melebihi invoice.");
          }
        }
      }
      const initialDueAt = optionalDate(parsed.data.initialDueAt);
      let previousDueAt = initialDueAt ?? invoice.dueAt;
      let previousLabel = initialDueAt ? (target.kind === "DP" ? "deadline DP." : "deadline pembayaran awal.") : "jatuh tempo.";
      const termUpdates = target.terms.map((term, position) => {
        const dueAt = optionalDate(parsed.data.termDueAt[position]);
        if (dueAt) {
          if (dueAt <= previousDueAt) throw new UserFacingError(`Deadline Termin ${position + 1} minimal satu hari setelah ${previousLabel}`);
          previousDueAt = dueAt;
          previousLabel = `Deadline Termin ${position + 1}.`;
        }
        return { id: term.id, amount: termAmounts[position], dueAt };
      });
      const termTotal = termAmounts.reduce((sum, amount) => sum.add(amount), new Prisma.Decimal(0));
      const expectedTerms = collectibleTotal.sub(initialAmount);
      if (!termTotal.eq(expectedTerms)) {
        throw new UserFacingError(depositAmount.gt(0) ? "Total seluruh termin harus sama dengan sisa setelah pembayaran awal dan deposit." : "Total seluruh termin harus sama dengan sisa setelah pembayaran awal.");
      }
      const before = paymentScheduleText({ kind: target.kind, initialAmount: target.initialAmount, initialDueAt: target.initialDueAt, terms: target.terms });
      const after = paymentScheduleText({ kind: target.kind, initialAmount, initialDueAt, terms: termUpdates });
      if (target.scope === "pending") {
        await tx.pendingDealPayment.update({
          where: { id: target.paymentId },
          data: { initialValueType, initialValue, initialAmount, initialDueAt },
        });
        for (const term of termUpdates) {
          await tx.pendingPaymentTerm.update({
            where: { id: term.id },
            data: { valueType: "NOMINAL", value: term.amount, amount: term.amount, dueAt: term.dueAt },
          });
        }
      } else {
        await tx.dealPayment.update({
          where: { id: target.paymentId },
          data: { initialValueType, initialValue, initialAmount, initialDueAt },
        });
        for (const term of termUpdates) {
          await tx.paymentTerm.update({
            where: { id: term.id },
            data: { valueType: "NOMINAL", value: term.amount, amount: term.amount, dueAt: term.dueAt },
          });
        }
        if (target.initialTransaction && !target.initialTransaction.amount.eq(initialAmount)) {
          await tx.paymentTransaction.update({
            where: { id: target.initialTransaction.id },
            data: { amount: initialAmount, version: { increment: 1 } },
          });
          await audit(tx, actor, "PaymentTransaction", target.initialTransaction.id, "PAYMENT_UPDATED", ["amount", "version"], {
            salesOrderId: invoice.salesOrder?.id ?? null,
            previousAmount: target.initialTransaction.amount.toString(),
            amount: initialAmount.toString(),
            reason: "PAYMENT_SCHEDULE_UPDATED",
          });
        }
        const activeTotals = await tx.paymentTransaction.aggregate({
          where: { paymentId: target.paymentId, status: "ACTIVE" },
          _sum: { amount: true },
        });
        await tx.dealPayment.update({
          where: { id: target.paymentId },
          data: { outstandingAmount: Prisma.Decimal.max(invoice.total.sub(activeTotals._sum.amount ?? new Prisma.Decimal(0)), new Prisma.Decimal(0)) },
        });
      }
      await audit(tx, actor, "Invoice", invoice.id, "PAYMENT_SCHEDULE_UPDATED", ["paymentSchedule"], {
        scope: target.scope,
        initialValueType,
        initialValue: initialValue.toString(),
        initialAmount: initialAmount.toString(),
        initialDueAt,
        termAmounts: termAmounts.map((amount) => amount.toString()),
        termDueAt: termUpdates.map((term) => term.dueAt),
      }, [
        {
          field: "paymentSchedule",
          label: auditFieldLabel("paymentSchedule"),
          from: before,
          to: after,
        },
      ]);
      return { opportunityId: invoice.opportunityId, salesOrderId: target.scope === "payment" ? invoice.salesOrder?.id ?? null : null };
    });

    revalidatePath("/crm");
    revalidateInvoiceList();
    revalidatePath(`/crm/peluang/${result.opportunityId}`);
    revalidatePath("/keuangan");
    revalidatePath("/dashboard");
    if (result.salesOrderId) revalidatePaymentMutationPaths(result.salesOrderId);
    return crmActionSuccess();
  } catch (error) {
    return crmActionFailure(error);
  }
}

/**
 * Edit cepat nominal DP pada kartu jadwal pembayaran (sebelum deal).
 * Jenis nominal menjadi NOMINAL; sisa tagihan dibagi ulang otomatis ke termin:
 * kelebihan memotong termin dari terakhir, kekurangan ditambahkan ke termin terakhir.
 */
export async function updateInvoiceInitialAmountAction(_prevState: CrmActionState, formData: FormData): Promise<CrmActionState> {
  try {
    const actor = await requireActor(DEAL_ROLES);
    const parsed = invoiceInitialAmountUpdateSchema.safeParse({
      invoiceId: formValue(formData, "invoiceId"),
      amount: formValue(formData, "amount"),
    });
    if (!parsed.success) throw new UserFacingError(firstValidationMessage(parsed.error));
    const result = await runDealTransaction(async (tx) => {
      const invoice = await tx.invoice.findUnique({
        where: { id: parsed.data.invoiceId },
        select: {
          id: true, status: true, opportunityId: true, total: true,
          purchaseOrder: { select: { deposit: { select: { amount: true } } } },
          pendingPayment: {
            select: {
              id: true, kind: true, initialAmount: true, initialDueAt: true,
              terms: { select: { position: true, amount: true, dueAt: true }, orderBy: { position: "asc" } },
            },
          },
        },
      });
      if (!invoice || invoice.status !== "ISSUED") throw new UserFacingError("Hanya invoice terbit yang nominal DP-nya dapat diubah.");
      if (!invoice.pendingPayment) throw new UserFacingError("Nominal DP hanya dapat diedit sebelum pembayaran awal tercatat.");
      if (invoice.pendingPayment.kind === "LUNAS") throw new UserFacingError("Nominal Lunas mengikuti seluruh sisa tagihan dan tidak dapat diubah.");
      const depositAmount = invoice.purchaseOrder.deposit?.amount ?? new Prisma.Decimal(0);
      const collectibleTotal = invoice.total.sub(depositAmount);
      if (collectibleTotal.lte(0)) throw new UserFacingError("Deposit sudah menutup seluruh total invoice.");
      const initialAmount = new Prisma.Decimal(parsed.data.amount);
      if (initialAmount.lte(0)) throw new UserFacingError("Nominal DP harus lebih dari 0.");
      if (initialAmount.gte(collectibleTotal)) throw new UserFacingError("Nominal DP harus lebih kecil dari sisa tagihan. Gunakan Ubah jadwal pembayaran untuk melunasi penuh.");
      const sortedTerms = [...invoice.pendingPayment.terms].sort((left, right) => left.position - right.position);
      if (!sortedTerms.length) throw new UserFacingError("DP wajib memiliki minimal satu termin.");
      const delta = initialAmount.sub(invoice.pendingPayment.initialAmount);
      let adjustedTerms: Array<{ amount: Prisma.Decimal; dueAt: Date | null }>;
      if (delta.gt(0)) {
        let excess = delta;
        adjustedTerms = [...sortedTerms].reverse().map((term) => {
          if (excess.lte(0)) return { amount: term.amount, dueAt: term.dueAt };
          const reduce = term.amount.lt(excess) ? term.amount : excess;
          excess = excess.sub(reduce);
          return { amount: term.amount.sub(reduce), dueAt: term.dueAt };
        }).filter((term) => term.amount.gt(0)).reverse();
      } else if (delta.lt(0)) {
        const shortage = delta.abs();
        adjustedTerms = sortedTerms.map((term, index) => (index === sortedTerms.length - 1
          ? { amount: term.amount.add(shortage), dueAt: term.dueAt }
          : { amount: term.amount, dueAt: term.dueAt }));
      } else {
        adjustedTerms = sortedTerms.map((term) => ({ amount: term.amount, dueAt: term.dueAt }));
      }
      const before = paymentScheduleText({ kind: invoice.pendingPayment.kind, initialAmount: invoice.pendingPayment.initialAmount, initialDueAt: invoice.pendingPayment.initialDueAt, terms: sortedTerms });
      const after = paymentScheduleText({ kind: invoice.pendingPayment.kind, initialAmount, initialDueAt: invoice.pendingPayment.initialDueAt, terms: adjustedTerms });
      await tx.pendingDealPayment.update({
        where: { id: invoice.pendingPayment.id },
        data: { initialValueType: "NOMINAL", initialValue: initialAmount, initialAmount },
      });
      await tx.pendingPaymentTerm.deleteMany({ where: { pendingPaymentId: invoice.pendingPayment.id } });
      await tx.pendingPaymentTerm.createMany({
        data: adjustedTerms.map((term, position) => ({
          pendingPaymentId: invoice.pendingPayment!.id,
          position,
          valueType: "NOMINAL",
          value: term.amount,
          amount: term.amount,
          dueAt: term.dueAt,
        })),
      });
      await audit(tx, actor, "Invoice", invoice.id, "PAYMENT_SCHEDULE_UPDATED", ["paymentSchedule"], {
        scope: "pending",
        initialValueType: "NOMINAL",
        initialValue: initialAmount.toString(),
        initialAmount: initialAmount.toString(),
        initialDueAt: invoice.pendingPayment.initialDueAt,
        termAmounts: adjustedTerms.map((term) => term.amount.toString()),
        termDueAt: adjustedTerms.map((term) => term.dueAt),
      }, [
        {
          field: "paymentSchedule",
          label: auditFieldLabel("paymentSchedule"),
          from: before,
          to: after,
        },
      ]);
      return { opportunityId: invoice.opportunityId };
    });

    revalidatePath("/crm");
    revalidateInvoiceList();
    revalidatePath(`/crm/peluang/${result.opportunityId}`);
    revalidatePath("/keuangan");
    revalidatePath("/dashboard");
    return crmActionSuccess();
  } catch (error) {
    return crmActionFailure(error);
  }
}

function crmActionSuccess(): CrmActionState {
  return { error: null, success: true };
}

function crmActionFailure(error: unknown): CrmActionState {
  return { error: messageForError(error), success: false };
}

/**
 * Tabel CRM > Invoice membaca data dari `unstable_cache` bertag "invoices" (30 detik).
 * `revalidatePath` saja tidak mengosongkan cache itu, sehingga baris tabel (mis. status
 * pembayaran) bisa tampak tertinggal setelah aksi; tag dikosongkan bersamaan agar
 * auto-refresh halaman langsung menampilkan data segar.
 */
function revalidateInvoiceList() {
  revalidatePath("/crm/invoices");
  revalidateTag("invoices", { expire: 0 });
}

function revalidatePaymentMutationPaths(salesOrderId?: string) {
  if (salesOrderId) revalidatePath(`/sales-orders/${salesOrderId}`);
  revalidatePath("/crm");
  revalidatePath("/crm/prospek");
  revalidatePath("/dashboard");
  revalidatePath("/keuangan");
  revalidatePath("/produksi");
  revalidateInvoiceList();
}

async function paymentProof(formData: FormData, actorId: string, paymentMethodId: string, hasExistingProof = false) {
  const method = await getPrismaClient().paymentMethod.findFirst({ where: { id: paymentMethodId, isActive: true }, select: { name: true } });
  if (!method) throw new UserFacingError("Metode pembayaran tidak tersedia.");
  const proof = await uploadPaymentProof(formData.get("proof"), actorId);
  if (proofRequired(method.name) && !proof && !hasExistingProof) throw new UserFacingError(`Bukti pembayaran wajib untuk metode ${method.name}.`);
  return proof;
}

type DealFinalizePayment = {
  paidAt: Date;
  paymentMethodId: string;
  amount?: Prisma.Decimal;
  reference: string | null;
  note: string | null;
  proof: PaymentProof | null;
};

async function createSalesOrderFromPendingPayment(formData: FormData) {
  const actor = await requireActor(DEAL_ROLES);
  const parsed = payPendingInitialPaymentSchema.safeParse({
    invoiceId: formValue(formData, "invoiceId"),
    paymentMethodId: formValue(formData, "paymentMethodId"),
    amount: formValue(formData, "amount"),
    paidAt: formValue(formData, "paidAt"),
    reference: formValue(formData, "reference"),
    note: formValue(formData, "note"),
  });
  if (!parsed.success) throw new UserFacingError(firstValidationMessage(parsed.error));
  const proof = await paymentProof(formData, actor.id, parsed.data.paymentMethodId);
  const paidAt = parsed.data.paidAt ? jakartaDateTime(parsed.data.paidAt) ?? new Date() : new Date();
  if (paidAt.getTime() > Date.now() + 5 * 60 * 1000) throw new UserFacingError("Tanggal pembayaran tidak boleh maju ke masa depan.");
  const payment: DealFinalizePayment = {
    paidAt,
    paymentMethodId: parsed.data.paymentMethodId,
    amount: parsed.data.amount ? new Prisma.Decimal(parsed.data.amount) : undefined,
    reference: parsed.data.reference ?? null,
    note: parsed.data.note ?? null,
    proof,
  };

  return runDealTransaction((tx) => finalizeDeal(tx, actor, parsed.data.invoiceId, payment));
}

/**
 * Merampungkan Deal dari jadwal pembayaran tersimpan: peluang → DEAL, Sales Order terbentuk,
 * deposit PO dicatat sebagai transaksi `isDeposit` tersendiri, pembayaran awal (DP/Lunas)
 * dicatat bila ada uang diterima (`initialPayment` null = DP Rp 0), lalu Work Order dipastikan
 * terbentuk. Dipakai oleh "Catat pembayaran awal" dan penyimpanan jadwal DP 0 (R7).
 */
async function finalizeDeal(tx: Tx, actor: Actor, invoiceId: string, initialPayment: DealFinalizePayment | null) {
  const invoice = await tx.invoice.findUnique({
    where: { id: invoiceId },
    select: {
      id: true,
      invoiceNo: true,
      purchaseOrderId: true,
      status: true,
      opportunityId: true,
      snapshotCustomerName: true,
      snapshotCompanyName: true,
      snapshotWhatsapp: true,
      snapshotEmail: true,
      snapshotInstagram: true,
      snapshotAddress: true,
      discountType: true,
      discountValue: true,
      discountNominal: true,
      subtotal: true,
      totalDiscount: true,
      taxPercent: true,
      taxAmount: true,
      total: true,
      salesOrder: { select: { id: true } },
      purchaseOrder: { select: { purchaseOrderNo: true, productName: true, status: true, garmentType: true, deadline: true, deposit: { select: { amount: true, paidAt: true, paymentMethodId: true, reference: true, note: true, createdById: true } } } },
      pendingPayment: {
        select: {
          id: true,
          kind: true,
          initialValueType: true,
          initialValue: true,
          initialAmount: true,
          initialDueAt: true,
          terms: { select: { id: true, position: true, valueType: true, value: true, amount: true, dueAt: true }, orderBy: { position: "asc" } },
        },
      },
      items: {
        select: {
          position: true, productName: true, size: true, sleeveLength: true, description: true, quantity: true,
          unitPrice: true, grossAmount: true, discountPercent: true, discountCapAmount: true,
          discountAmount: true, total: true, subtotal: true,
        },
        orderBy: { position: "asc" },
      },
      opportunity: {
        select: {
          stage: true,
          customerId: true,
          customer: { select: { lifecycle: true } },
          purchaseOrders: { where: { status: "DRAFT" }, select: { id: true }, take: 1 },
          invoices: { where: { status: "DRAFT" }, select: { id: true }, take: 1 },
        },
      },
    },
  });
  if (!invoice || invoice.status !== "ISSUED") throw new UserFacingError("Invoice tidak lagi berstatus terbit.");
  if (!invoice.pendingPayment) throw new UserFacingError("Jadwal pembayaran invoice tidak ditemukan.");
  if (invoice.purchaseOrder.status !== "AGREED") throw new UserFacingError("Invoice tidak terhubung ke PO Disepakati.");
  if (!invoice.purchaseOrder.garmentType) throw new UserFacingError("Jenis pakaian pada PO final belum ditentukan.");
  if (!invoice.purchaseOrder.deadline) throw new UserFacingError("Deadline produksi pada PO final belum ditentukan. Isi deadline lewat Edit PO sebelum Deal.");
  if (invoice.opportunity.stage !== "NEGOSIASI") throw new UserFacingError("Peluang tidak lagi berada di Negosiasi.");
  if (invoice.opportunity.purchaseOrders.length || invoice.opportunity.invoices.length) throw new UserFacingError("Selesaikan seluruh draft PO dan invoice sebelum Deal.");
  // Satu PO hanya boleh punya satu Sales Order (`SalesOrder.purchaseOrderId` unik), termasuk SO
  // yang sudah dibatalkan. Periksa lewat PO, bukan lewat invoice, supaya pesannya akurat dan
  // tidak berakhir sebagai galat unik saat SO lama sudah dibatalkan.
  const previousOrder = await tx.salesOrder.findFirst({
    where: { purchaseOrderId: invoice.purchaseOrderId },
    select: { salesOrderNo: true, status: true },
  });
  if (previousOrder) {
    throw new UserFacingError(
      previousOrder.status === "ACTIVE"
        ? `Invoice ini sudah menjadi ${previousOrder.salesOrderNo}.`
        : `PO ini sudah pernah menjadi ${previousOrder.salesOrderNo} yang dibatalkan. Buat revisi PO lalu invoice baru untuk melanjutkan.`,
    );
  }

  const activeOrder = await tx.salesOrder.findFirst({ where: { opportunityId: invoice.opportunityId, status: "ACTIVE" }, select: { id: true } });
  if (activeOrder) throw new UserFacingError("Peluang ini sudah memiliki Sales Order aktif.");

  const deposit = invoice.purchaseOrder.deposit;
  const depositAmount = deposit?.amount ?? new Prisma.Decimal(0);
  const collectibleTotal = invoice.total.sub(depositAmount);
  const scheduledTotal = invoice.pendingPayment.terms.reduce((sum, term) => sum.add(term.amount), invoice.pendingPayment.initialAmount);
  if (!scheduledTotal.eq(collectibleTotal)) throw new UserFacingError("Jadwal pembayaran tidak sama dengan sisa setelah deposit.");
  // Deposit tidak lagi dilipat ke pembayaran awal: dicatat terpisah sebagai transaksi `isDeposit` (R7).
  const scheduledInitialAmount = invoice.pendingPayment.initialAmount;
  if (scheduledInitialAmount.gt(0) && !initialPayment) throw new UserFacingError("Pembayaran awal wajib dicatat.");
  const payment = scheduledInitialAmount.gt(0) ? initialPayment : null;
  // Admin boleh mencatat penerimaan awal lebih besar dari jadwal DP. Nominal aktual
  // menggantikan DP terjadwal dan kelebihannya memotong termin dari termin terakhir.
  const initialAmount = payment ? payment.amount ?? scheduledInitialAmount : new Prisma.Decimal(0);
  if (payment && initialAmount.lte(0)) throw new UserFacingError("Nominal pembayaran awal harus lebih dari 0.");
  if (initialAmount.gt(collectibleTotal)) throw new UserFacingError("Nominal pembayaran awal melebihi sisa tagihan invoice.");
  const paidInFull = collectibleTotal.gt(0) && initialAmount.gte(collectibleTotal);
  const scheduledDelta = initialAmount.sub(scheduledInitialAmount);
  let adjustedTerms: typeof invoice.pendingPayment.terms;
  if (paidInFull) {
    adjustedTerms = [];
  } else if (scheduledDelta.gt(0)) {
    let excess = scheduledDelta;
    adjustedTerms = [...invoice.pendingPayment.terms]
      .sort((left, right) => right.position - left.position)
      .map((term) => {
        if (excess.lte(0)) return term;
        const reduce = term.amount.lt(excess) ? term.amount : excess;
        excess = excess.sub(reduce);
        return { ...term, amount: term.amount.sub(reduce) };
      })
      .filter((term) => term.amount.gt(0))
      .sort((left, right) => left.position - right.position)
      .map((term, position) => ({ ...term, position }));
  } else if (scheduledDelta.lt(0) && invoice.pendingPayment.terms.length) {
    // Bayar lebih kecil dari DP jadwal: kekurangan ditambahkan ke termin terakhir agar total tetap utuh.
    const shortage = scheduledDelta.abs();
    const sorted = [...invoice.pendingPayment.terms].sort((left, right) => left.position - right.position);
    const lastIndex = sorted.length - 1;
    adjustedTerms = sorted.map((term, index) => (index === lastIndex ? { ...term, amount: term.amount.add(shortage) } : term));
  } else {
    adjustedTerms = [...invoice.pendingPayment.terms].sort((left, right) => left.position - right.position);
  }
  const outstandingAmount = collectibleTotal.sub(initialAmount);
  const paymentKind = paidInFull ? "LUNAS" : invoice.pendingPayment.kind;
  const initialValueType = paidInFull ? "PERCENTAGE" : invoice.pendingPayment.initialValueType;
  const initialValue = paidInFull
    ? new Prisma.Decimal(100)
    : initialValueType === "PERCENTAGE"
      ? (collectibleTotal.gt(0) ? initialAmount.div(collectibleTotal).mul(100).toDecimalPlaces(2) : new Prisma.Decimal(0))
      : initialAmount;
  const paidAt = payment?.paidAt ?? new Date();

  const opportunityUpdated = await tx.opportunity.updateMany({
    where: { id: invoice.opportunityId, stage: "NEGOSIASI" },
    data: { stage: "DEAL", stageEnteredAt: new Date(), nextAction: null, nextActionAt: null, cancelReason: null, version: { increment: 1 } },
  });
  if (opportunityUpdated.count !== 1) throw new UserFacingError("Peluang sudah berubah. Muat ulang halaman.");
  if (invoice.opportunity.customer.lifecycle === "PROSPEK") {
    await tx.customer.update({ where: { id: invoice.opportunity.customerId }, data: { lifecycle: "CUSTOMER" } });
  }

  const created = await tx.salesOrder.create({
    data: {
      salesOrderNo: await nextSalesOrderNo(tx),
      opportunityId: invoice.opportunityId,
      purchaseOrderId: invoice.purchaseOrderId,
      invoiceId: invoice.id,
      purchaseOrderNo: invoice.purchaseOrder.purchaseOrderNo,
      invoiceNo: invoice.invoiceNo,
      snapshotCustomerName: invoice.snapshotCustomerName,
      snapshotCompanyName: invoice.snapshotCompanyName,
      snapshotWhatsapp: invoice.snapshotWhatsapp,
      snapshotEmail: invoice.snapshotEmail,
      snapshotInstagram: invoice.snapshotInstagram,
      snapshotAddress: invoice.snapshotAddress,
      discountType: invoice.discountType,
      discountValue: invoice.discountValue,
      discountNominal: invoice.discountNominal,
      subtotal: invoice.subtotal,
      totalDiscount: invoice.totalDiscount,
      taxPercent: invoice.taxPercent,
      taxAmount: invoice.taxAmount,
      total: invoice.total,
      acceptedAt: paidAt,
      createdById: actor.id,
      items: { create: invoice.items },
      cost: { create: {} },
      productCosts: { create: productCostSeeds(invoice.items, invoice.purchaseOrder.productName) },
      payment: {
        create: {
          kind: paymentKind,
          paidAt,
          initialValueType,
          initialValue,
          initialAmount,
          // Salinan deadline pembayaran awal (boleh null = tanpa deadline di jadwal).
          initialDueAt: invoice.pendingPayment.initialDueAt,
          outstandingAmount,
          createdById: actor.id,
          terms: { create: adjustedTerms.map(({ position, valueType, value, amount, dueAt }) => ({ position, valueType, value, amount, dueAt })) },
        },
      },
    },
    select: { id: true, salesOrderNo: true, payment: { select: { id: true } } },
  });
  const paymentId = created.payment?.id;
  if (!paymentId) throw new UserFacingError("Pembayaran Sales Order gagal dibuat.");

  // Deposit PO jadi transaksi sendiri ber-flag isDeposit; bukti unggahan tetap milik PO deposit (tidak disalin).
  const depositTransactionId = deposit && depositAmount.gt(0)
    ? (await tx.paymentTransaction.create({
        data: {
          paymentId,
          isDeposit: true,
          amount: depositAmount,
          paidAt: deposit.paidAt,
          paymentMethodId: deposit.paymentMethodId,
          reference: deposit.reference,
          note: deposit.note ? `Deposit desain · ${deposit.note}` : "Deposit desain",
          createdById: deposit.createdById,
        },
        select: { id: true },
      })).id
    : null;
  const initialTransactionId = payment
    ? (await tx.paymentTransaction.create({
        data: {
          paymentId,
          amount: initialAmount,
          paidAt: payment.paidAt,
          paymentMethodId: payment.paymentMethodId,
          reference: payment.reference,
          note: payment.note,
          ...(payment.proof ?? {}),
          createdById: actor.id,
        },
        select: { id: true },
      })).id
    : null;

  await tx.pendingPaymentTerm.deleteMany({ where: { pendingPaymentId: invoice.pendingPayment.id } });
  await tx.pendingDealPayment.delete({ where: { id: invoice.pendingPayment.id } });
  await ensureProductionWorkOrder(tx, actor, created.id);

  const salesOrderAudit = await audit(tx, actor, "SalesOrder", created.id, "SALES_ORDER_CREATED", ["status", "snapshot", "items", "total", "payment", "terms"], {
    opportunityId: invoice.opportunityId,
    purchaseOrderId: invoice.purchaseOrderId,
    invoiceId: invoice.id,
    paymentKind,
  });
  if (depositTransactionId) {
    await audit(tx, actor, "PaymentTransaction", depositTransactionId, "PAYMENT_RECORDED", ["amount", "paidAt", "paymentMethodId", "reference", "note"], {
      salesOrderId: created.id,
      paymentKind: "DEPOSIT",
    });
  }
  if (initialTransactionId) {
    await audit(tx, actor, "PaymentTransaction", initialTransactionId, "PAYMENT_RECORDED", ["amount", "paidAt", "paymentMethodId", "reference", "note"], {
      salesOrderId: created.id,
      paymentKind: "INITIAL",
    });
  }
  await audit(tx, actor, "Opportunity", invoice.opportunityId, "OPPORTUNITY_STAGE_CHANGED", ["stage"], { from: invoice.opportunity.stage, to: "DEAL" });
  await addSystemActivity(tx, actor, {
    customerId: invoice.opportunity.customerId,
    opportunityId: invoice.opportunityId,
    systemEvent: "DEAL_ORDER_CREATED",
    content: `Customer deal dan Sales Order ${created.salesOrderNo} terbentuk.`,
    occurredAt: paidAt,
    metadata: {
      invoiceId: invoice.id,
      invoiceNo: invoice.invoiceNo,
      purchaseOrderId: invoice.purchaseOrderId,
      purchaseOrderNo: invoice.purchaseOrder.purchaseOrderNo,
      salesOrderId: created.id,
      salesOrderNo: created.salesOrderNo,
      paymentKind,
    },
    sourceAuditEventId: salesOrderAudit.id,
  });
  await scheduleCustomerReminders(tx, {
    customerId: invoice.opportunity.customerId,
    sourceSalesOrderId: created.id,
    acceptedAt: paidAt,
  });

  return {
    id: created.id,
    salesOrderNo: created.salesOrderNo,
    customerId: invoice.opportunity.customerId,
    opportunityId: invoice.opportunityId,
  };
}

async function recordPaymentTerm(formData: FormData, paidAt: Date) {
  const actor = await requireActor(DEAL_ROLES);
  const parsed = payInvoicePaymentTermSchema.safeParse({
    salesOrderId: formValue(formData, "salesOrderId"),
    paymentTermId: formValue(formData, "paymentTermId"),
    paymentMethodId: formValue(formData, "paymentMethodId"),
    paidAt: formValue(formData, "paidAt"),
  });
  if (!parsed.success) throw new UserFacingError(firstValidationMessage(parsed.error));
  const resolvedPaidAt = parsed.data.paidAt ? jakartaDateTime(parsed.data.paidAt) ?? paidAt : paidAt;
  if (resolvedPaidAt.getTime() > Date.now() + 5 * 60 * 1000) throw new UserFacingError("Tanggal pembayaran tidak boleh maju ke masa depan.");
  const proof = await paymentProof(formData, actor.id, parsed.data.paymentMethodId);
  const reference = typeof formValue(formData, "reference") === "string" ? String(formValue(formData, "reference")).trim() || null : null;
  const note = typeof formValue(formData, "note") === "string" ? String(formValue(formData, "note")).trim() || null : null;

  await runDealTransaction(async (tx) => {
    if (!await tx.paymentMethod.findFirst({ where: { id: parsed.data.paymentMethodId, isActive: true }, select: { id: true } })) throw new UserFacingError("Metode pembayaran tidak tersedia.");
    const term = await tx.paymentTerm.findFirst({
      where: { id: parsed.data.paymentTermId, payment: { salesOrderId: parsed.data.salesOrderId, salesOrder: { status: "ACTIVE" } } },
      select: {
        id: true,
        amount: true,
        paymentId: true,
        transactions: { where: { status: "ACTIVE" }, select: { id: true }, take: 1 },
      },
    });
    if (!term) throw new UserFacingError("Termin pembayaran tidak ditemukan.");
    if (term.transactions.length) throw new UserFacingError("Termin ini sudah dibayar.");
    const transaction = await tx.paymentTransaction.create({
      data: {
        paymentId: term.paymentId,
        paymentTermId: term.id,
        paymentMethodId: parsed.data.paymentMethodId,
        amount: term.amount,
        paidAt: resolvedPaidAt,
        reference,
        note,
        ...(proof ?? {}),
        createdById: actor.id,
      },
      select: { id: true },
    });
    const totals = await tx.paymentTransaction.aggregate({
      where: { paymentId: term.paymentId, status: "ACTIVE" },
      _sum: { amount: true },
    });
    const payment = await tx.dealPayment.findUniqueOrThrow({ where: { id: term.paymentId }, select: { salesOrder: { select: { total: true } } } });
    await tx.dealPayment.update({
      where: { id: term.paymentId },
      data: { outstandingAmount: Prisma.Decimal.max(payment.salesOrder.total.sub(totals._sum.amount ?? 0), 0) },
    });
    await ensureProductionWorkOrder(tx, actor, parsed.data.salesOrderId);
    await audit(tx, actor, "PaymentTransaction", transaction.id, "PAYMENT_RECORDED", ["amount", "paidAt", "paymentMethodId", "reference", "note"], {
      salesOrderId: parsed.data.salesOrderId,
      paymentTermId: term.id,
    });
  });

  revalidatePaymentMutationPaths(parsed.data.salesOrderId);
}

async function editPaymentTransaction(formData: FormData) {
  const actor = await requireActor(DEAL_ROLES);
  const parsed = editPaymentTransactionSchema.safeParse({
    salesOrderId: formValue(formData, "salesOrderId"),
    transactionId: formValue(formData, "transactionId"),
    version: formValue(formData, "version"),
    paymentMethodId: formValue(formData, "paymentMethodId"),
    amount: formValue(formData, "amount"),
    paidAt: formValue(formData, "paidAt"),
    reference: formValue(formData, "reference"),
    note: formValue(formData, "note"),
  });
  if (!parsed.success) throw new UserFacingError(firstValidationMessage(parsed.error));
  const existingProof = await getPrismaClient().paymentTransaction.findFirst({ where: { id: parsed.data.transactionId, status: "ACTIVE", payment: { salesOrderId: parsed.data.salesOrderId } }, select: { proofPath: true } });
  const proof = await paymentProof(formData, actor.id, parsed.data.paymentMethodId, Boolean(existingProof?.proofPath));
  const paidAt = jakartaDateTime(parsed.data.paidAt);
  if (!paidAt || paidAt.getTime() > Date.now() + 5 * 60 * 1000) throw new UserFacingError("Tanggal pembayaran tidak valid.");
  const amount = new Prisma.Decimal(parsed.data.amount);

  await runDealTransaction(async (tx) => {
    const transaction = await tx.paymentTransaction.findFirst({
      where: { id: parsed.data.transactionId, status: "ACTIVE", payment: { salesOrderId: parsed.data.salesOrderId, salesOrder: { status: "ACTIVE" } } },
      select: { id: true, paymentId: true, version: true, amount: true, paidAt: true },
    });
    if (!transaction) throw new UserFacingError("Pembayaran aktif tidak ditemukan.");
    if (transaction.version !== parsed.data.version) throw new UserFacingError("Pembayaran sudah berubah. Muat ulang halaman.");
    const otherPayments = await tx.paymentTransaction.aggregate({
      where: { paymentId: transaction.paymentId, status: "ACTIVE", id: { not: transaction.id } },
      _sum: { amount: true },
    });
    const payment = await tx.dealPayment.findUniqueOrThrow({ where: { id: transaction.paymentId }, select: { salesOrder: { select: { total: true } } } });
    const newTotal = (otherPayments._sum.amount ?? new Prisma.Decimal(0)).add(amount);
    if (amount.lte(0) || newTotal.gt(payment.salesOrder.total)) throw new UserFacingError("Nominal harus positif dan total pembayaran tidak boleh melebihi invoice.");
    const updated = await tx.paymentTransaction.updateMany({
      where: { id: transaction.id, status: "ACTIVE", version: transaction.version },
      data: {
        amount,
        paidAt,
        paymentMethodId: parsed.data.paymentMethodId,
        reference: parsed.data.reference,
        note: parsed.data.note,
        ...(proof ?? {}),
        version: { increment: 1 },
      },
    });
    if (updated.count !== 1) throw new UserFacingError("Pembayaran sudah berubah. Muat ulang halaman.");
    await tx.dealPayment.update({ where: { id: transaction.paymentId }, data: { outstandingAmount: payment.salesOrder.total.sub(newTotal) } });
    await audit(tx, actor, "PaymentTransaction", transaction.id, "PAYMENT_UPDATED", ["amount", "paidAt", "paymentMethodId", "reference", "note", "version"], {
      salesOrderId: parsed.data.salesOrderId,
      previousAmount: transaction.amount.toString(),
      amount: amount.toString(),
      previousPaidAt: transaction.paidAt.toISOString(),
      paidAt: paidAt.toISOString(),
    });
  });

  revalidatePaymentMutationPaths(parsed.data.salesOrderId);
}

async function voidPaymentTransaction(formData: FormData) {
  const actor = await requireActor(DEAL_ROLES);
  const parsed = voidPaymentTransactionSchema.safeParse({
    salesOrderId: formValue(formData, "salesOrderId"),
    transactionId: formValue(formData, "transactionId"),
    reason: formValue(formData, "reason"),
  });
  if (!parsed.success) throw new UserFacingError(firstValidationMessage(parsed.error));

  await getPrismaClient().$transaction(async (tx) => {
    const transaction = await tx.paymentTransaction.findFirst({
      where: { id: parsed.data.transactionId, status: "ACTIVE", payment: { salesOrderId: parsed.data.salesOrderId, salesOrder: { status: "ACTIVE" } } },
      select: { id: true, paymentId: true },
    });
    if (!transaction) throw new UserFacingError("Pembayaran aktif tidak ditemukan.");
    const updated = await tx.paymentTransaction.updateMany({
      where: { id: transaction.id, status: "ACTIVE" },
      data: { status: "VOIDED", voidedAt: new Date(), voidReason: parsed.data.reason, voidedById: actor.id },
    });
    if (updated.count !== 1) throw new UserFacingError("Pembayaran sudah berubah. Muat ulang halaman.");
    const totals = await tx.paymentTransaction.aggregate({
      where: { paymentId: transaction.paymentId, status: "ACTIVE" },
      _sum: { amount: true },
    });
    const payment = await tx.dealPayment.findUniqueOrThrow({ where: { id: transaction.paymentId }, select: { salesOrder: { select: { total: true } } } });
    await tx.dealPayment.update({
      where: { id: transaction.paymentId },
      data: { outstandingAmount: Prisma.Decimal.max(payment.salesOrder.total.sub(totals._sum.amount ?? 0), 0) },
    });
    await audit(tx, actor, "PaymentTransaction", transaction.id, "PAYMENT_VOIDED", ["status", "voidedAt", "voidReason", "voidedById"], {
      salesOrderId: parsed.data.salesOrderId,
    });
  }, DEAL_TRANSACTION_OPTIONS);

  revalidatePaymentMutationPaths(parsed.data.salesOrderId);
}

export async function payPendingInitialPaymentAction(_prevState: CrmActionState, formData: FormData): Promise<CrmActionState> {
  try {
    const salesOrder = await createSalesOrderFromPendingPayment(formData);
    revalidatePaymentMutationPaths(salesOrder.id);
    revalidatePath("/crm/invoices");
    revalidatePath(`/crm/peluang/${salesOrder.opportunityId}`);
    revalidatePath(`/customers/${salesOrder.customerId}`);
    revalidateCustomerReminders();
    return crmActionSuccess();
  } catch (error) {
    return crmActionFailure(error);
  }
}

export async function payInvoicePaymentTermAction(_prevState: CrmActionState, formData: FormData): Promise<CrmActionState> {
  try {
    await recordPaymentTerm(formData, new Date());
    return crmActionSuccess();
  } catch (error) {
    return crmActionFailure(error);
  }
}

export async function editInvoicePaymentTransactionAction(_prevState: CrmActionState, formData: FormData): Promise<CrmActionState> {
  try {
    await editPaymentTransaction(formData);
    return crmActionSuccess();
  } catch (error) {
    return crmActionFailure(error);
  }
}

export async function voidInvoicePaymentTransactionAction(_prevState: CrmActionState, formData: FormData): Promise<CrmActionState> {
  try {
    await voidPaymentTransaction(formData);
    return crmActionSuccess();
  } catch (error) {
    return crmActionFailure(error);
  }
}

export async function payPaymentTermAction(formData: FormData) {
  const fallbackId = typeof formData.get("salesOrderId") === "string" ? String(formData.get("salesOrderId")) : "";
  return runRedirectingAction(fallbackId ? `/sales-orders/${fallbackId}` : "/crm", async () => {
    const parsed = payPaymentTermSchema.safeParse({
      salesOrderId: formValue(formData, "salesOrderId"),
      paymentTermId: formValue(formData, "paymentTermId"),
      paymentMethodId: formValue(formData, "paymentMethodId"),
      paidAt: formValue(formData, "paidAt"),
      reference: formValue(formData, "reference"),
      note: formValue(formData, "note"),
    });
    if (!parsed.success) throw new UserFacingError(firstValidationMessage(parsed.error));
    const paidAt = jakartaDateTime(parsed.data.paidAt);
    if (!paidAt || paidAt.getTime() > Date.now() + 5 * 60 * 1000) throw new UserFacingError("Tanggal pembayaran tidak valid.");
    const normalized = new FormData();
    normalized.set("salesOrderId", parsed.data.salesOrderId);
    normalized.set("paymentTermId", parsed.data.paymentTermId);
    normalized.set("paymentMethodId", parsed.data.paymentMethodId);
    if (parsed.data.reference) normalized.set("reference", parsed.data.reference);
    if (parsed.data.note) normalized.set("note", parsed.data.note);
    const proof = formData.get("proof"); if (proof instanceof File && proof.size) normalized.set("proof", proof);
    await recordPaymentTerm(normalized, paidAt);

    return flashMessagePath(`/sales-orders/${parsed.data.salesOrderId}`, "notice", "Pembayaran termin berhasil dicatat.");
  });
}

export async function recordInitialPaymentAction(formData: FormData) {
  const fallbackId = typeof formData.get("salesOrderId") === "string" ? String(formData.get("salesOrderId")) : "";
  return runRedirectingAction(fallbackId ? `/sales-orders/${fallbackId}` : "/crm", async () => {
    const actor = await requireActor(DEAL_ROLES);
    const parsed = recordInitialPaymentSchema.safeParse({
      salesOrderId: formValue(formData, "salesOrderId"),
      paymentMethodId: formValue(formData, "paymentMethodId"),
      paidAt: formValue(formData, "paidAt"),
      reference: formValue(formData, "reference"),
      note: formValue(formData, "note"),
    });
    if (!parsed.success) throw new UserFacingError(firstValidationMessage(parsed.error));
    const paidAt = jakartaDateTime(parsed.data.paidAt);
    if (!paidAt || paidAt.getTime() > Date.now() + 5 * 60 * 1000) throw new UserFacingError("Tanggal pembayaran tidak valid.");
    const proof = await paymentProof(formData, actor.id, parsed.data.paymentMethodId);

    await runDealTransaction(async (tx) => {
      const payment = await tx.dealPayment.findFirst({
        where: { salesOrderId: parsed.data.salesOrderId, salesOrder: { status: "ACTIVE" } },
        select: {
          id: true,
          initialAmount: true,
          salesOrder: { select: { total: true } },
          transactions: { where: { paymentTermId: null, isDeposit: false, status: "ACTIVE" }, select: { id: true }, take: 1 },
        },
      });
      if (!payment) throw new UserFacingError("Pembayaran Sales Order aktif tidak ditemukan.");
      if (payment.initialAmount.lte(0)) throw new UserFacingError("Tidak ada pembayaran awal yang perlu dicatat.");
      if (payment.transactions.length) throw new UserFacingError("Pembayaran awal sudah tercatat aktif.");
      const transaction = await tx.paymentTransaction.create({
        data: {
          paymentId: payment.id,
          amount: payment.initialAmount,
          paidAt,
          paymentMethodId: parsed.data.paymentMethodId,
          reference: parsed.data.reference,
          note: parsed.data.note,
          ...(proof ?? {}),
          createdById: actor.id,
        },
        select: { id: true },
      });
      const totals = await tx.paymentTransaction.aggregate({
        where: { paymentId: payment.id, status: "ACTIVE" },
        _sum: { amount: true },
      });
      await tx.dealPayment.update({
        where: { id: payment.id },
        data: { outstandingAmount: Prisma.Decimal.max(payment.salesOrder.total.sub(totals._sum.amount ?? 0), 0) },
      });
      await ensureProductionWorkOrder(tx, actor, parsed.data.salesOrderId);
      await audit(tx, actor, "PaymentTransaction", transaction.id, "PAYMENT_RECORDED", ["amount", "paidAt", "paymentMethodId", "reference", "note"], {
        salesOrderId: parsed.data.salesOrderId,
        paymentKind: "INITIAL",
      });
    });

    revalidatePath(`/sales-orders/${parsed.data.salesOrderId}`);
    revalidatePath("/dashboard");
    revalidatePath("/keuangan");
    revalidatePath("/produksi");
    revalidateInvoiceList();
    return flashMessagePath(`/sales-orders/${parsed.data.salesOrderId}`, "notice", "Pembayaran awal berhasil dicatat ulang.");
  });
}

export async function editPaymentTransactionAction(formData: FormData) {
  const fallbackId = typeof formData.get("salesOrderId") === "string" ? String(formData.get("salesOrderId")) : "";
  return runRedirectingAction(fallbackId ? `/sales-orders/${fallbackId}` : "/crm", async () => {
    await editPaymentTransaction(formData);
    return flashMessagePath(fallbackId ? `/sales-orders/${fallbackId}` : "/crm", "notice", "Pembayaran berhasil diperbarui.");
  });
}

export async function voidPaymentTransactionAction(formData: FormData) {
  const fallbackId = typeof formData.get("salesOrderId") === "string" ? String(formData.get("salesOrderId")) : "";
  return runRedirectingAction(fallbackId ? `/sales-orders/${fallbackId}` : "/crm", async () => {
    await voidPaymentTransaction(formData);
    return flashMessagePath(fallbackId ? `/sales-orders/${fallbackId}` : "/crm", "notice", "Pembayaran dibatalkan dan saldo diperbarui.");
  });
}

type SalesOrderCancellationTarget = {
  id: string;
  salesOrderNo: string;
  opportunityId: string;
  productionWorkOrders: Array<{ id: string; status: ProductionWorkOrderStatus; currentStage: ProductionStage }>;
  opportunity: { stage: OpportunityStage; version: number; customerId: string };
};

/**
 * Pembayaran yang mengunci pembatalan dokumen hanya DP/Lunas. Deposit desain
 * (`isDeposit`) adalah titipan terpisah dan tidak dihitung sebagai pembayaran order.
 */
async function settledPaymentCount(tx: Tx, filter: { purchaseOrderId?: string; invoiceId?: string }) {
  return tx.paymentTransaction.count({
    where: {
      status: "ACTIVE",
      isDeposit: false,
      payment: {
        salesOrder: filter.purchaseOrderId
          ? { is: { purchaseOrderId: filter.purchaseOrderId } }
          : { is: { invoiceId: filter.invoiceId } },
      },
    },
  });
}

/**
 * Batalkan Sales Order yang belum menerima DP/Lunas agar dokumen bisa direvisi.
 * Berbeda dengan `reverseSalesOrderAction`, peluang kembali ke Negosiasi (bukan Lost)
 * karena order belum dibayar dan revisi masih mungkin dilakukan.
 */
async function cancelSalesOrderForRevision(tx: Tx, actor: Actor, order: SalesOrderCancellationTarget, reason: string) {
  const cancelledAt = new Date();
  const cancelled = await tx.salesOrder.updateMany({
    where: { id: order.id, status: "ACTIVE" },
    data: { status: "CANCELLED", cancelledAt, cancelledById: actor.id, cancelReason: reason },
  });
  if (cancelled.count !== 1) throw new UserFacingError("Sales Order sudah berubah. Muat ulang halaman.");
  // Peluang kembali ke Negosiasi supaya PO/invoice dapat direvisi. Lost dipakai untuk
  // pembatalan deal yang sudah berjalan (lihat reverseSalesOrderAction).
  const opportunity = await tx.opportunity.updateMany({
    where: { id: order.opportunityId, stage: "DEAL", version: order.opportunity.version },
    data: { stage: "NEGOSIASI", stageEnteredAt: new Date(), cancelReason: null, version: { increment: 1 } },
  });
  if (opportunity.count !== 1) throw new UserFacingError("Peluang sudah berubah.");

  for (const workOrder of order.productionWorkOrders) {
    if (workOrder.status === "CANCELLED") continue;
    await tx.productionWorkOrder.update({
      where: { id: workOrder.id },
      data: { status: "CANCELLED", cancelledAt, version: { increment: 1 } },
    });
    await tx.productionActivity.create({
      data: {
        workOrderId: workOrder.id,
        actorId: actor.id,
        type: "CANCELLED",
        fromStage: workOrder.currentStage,
        note: reason,
      },
    });
    await audit(tx, actor, "ProductionWorkOrder", workOrder.id, "PRODUCTION_WORK_ORDER_CANCELLED", ["status", "cancelledAt"], { salesOrderId: order.id });
  }

  const salesOrderAudit = await audit(tx, actor, "SalesOrder", order.id, "SALES_ORDER_CANCELLED", ["status", "cancelledAt", "cancelledById", "cancelReason"], {
    reason: "NO_PAYMENT_DOCUMENT_CANCELLED",
    documentReason: reason,
  });
  await audit(tx, actor, "Opportunity", order.opportunityId, "OPPORTUNITY_STAGE_CHANGED", ["stage"], { from: order.opportunity.stage, to: "NEGOSIASI" });
  await addSystemActivity(tx, actor, {
    customerId: order.opportunity.customerId,
    opportunityId: order.opportunityId,
    systemEvent: "SALES_ORDER_CANCELLED",
    content: `Sales Order ${order.salesOrderNo} dibatalkan karena belum ada pembayaran DP/Lunas. Peluang kembali ke Negosiasi.`,
    occurredAt: cancelledAt,
    metadata: {
      salesOrderId: order.id,
      salesOrderNo: order.salesOrderNo,
      cancelReason: reason,
    },
    sourceAuditEventId: salesOrderAudit.id,
  });
  await restoreCustomerRemindersAfterCancellation(tx, order.opportunity.customerId);
}

export async function cancelPurchaseOrderAction(formData: FormData) {
  return runRedirectingAction(opportunityTabFallback(formData, "po"), async () => {
    const actor = await requireActor(OWNER_ACTION_ROLES);
    const parsed = cancelPurchaseOrderSchema.safeParse({
      purchaseOrderId: formValue(formData, "purchaseOrderId"),
      version: formValue(formData, "version"),
      cancelReason: formValue(formData, "cancelReason"),
    });
    if (!parsed.success) throw new UserFacingError(firstValidationMessage(parsed.error));

    const result = await getPrismaClient().$transaction(async (tx) => {
      const purchaseOrder = await tx.purchaseOrder.findUnique({
        where: { id: parsed.data.purchaseOrderId },
        select: {
          id: true,
          purchaseOrderNo: true,
          opportunityId: true,
          status: true,
          invoices: { where: { status: { in: ["DRAFT", "ISSUED"] } }, select: { invoiceNo: true, status: true }, take: 1 },
          salesOrder: {
            select: {
              id: true,
              salesOrderNo: true,
              opportunityId: true,
              status: true,
              opportunity: { select: { stage: true, version: true, customerId: true } },
              productionWorkOrders: { select: { id: true, status: true, currentStage: true } },
            },
          },
        },
      });
      if (!purchaseOrder) throw new UserFacingError("Purchase Order tidak ditemukan.");
      if (purchaseOrder.status !== "DRAFT" && purchaseOrder.status !== "AGREED") {
        throw new UserFacingError("Hanya PO berstatus Draft atau Disepakati yang dapat dibatalkan.");
      }
      if (purchaseOrder.status === "AGREED") {
        const blockingInvoice = purchaseOrder.invoices[0];
        if (blockingInvoice) {
          throw new UserFacingError(`Invoice ${blockingInvoice.invoiceNo} masih berstatus ${INVOICE_STATUS_LABEL[blockingInvoice.status]}. Batalkan invoice tersebut terlebih dahulu sebelum membatalkan PO.`);
        }
        if (await settledPaymentCount(tx, { purchaseOrderId: purchaseOrder.id })) {
          throw new UserFacingError("Pembayaran DP/Lunas sudah masuk pada PO ini. PO yang sudah dibayar tidak dapat dibatalkan.");
        }
      }
      const updated = await tx.purchaseOrder.updateMany({
        where: { id: parsed.data.purchaseOrderId, status: purchaseOrder.status, version: parsed.data.version },
        data: { status: "CANCELLED", version: { increment: 1 } },
      });
      if (updated.count !== 1) throw new UserFacingError("PO sudah berubah. Muat ulang halaman.");
      // SO aktif tanpa pembayaran ikut dibatalkan agar revisi PO bisa dilanjutkan.
      if (purchaseOrder.salesOrder?.status === "ACTIVE") {
        await cancelSalesOrderForRevision(tx, actor, purchaseOrder.salesOrder, parsed.data.cancelReason);
      }
      await audit(tx, actor, "PurchaseOrder", parsed.data.purchaseOrderId, "PURCHASE_ORDER_CANCELLED", ["status", "cancelReason"], {
        purchaseOrderNo: purchaseOrder.purchaseOrderNo,
        cancelReason: parsed.data.cancelReason,
        cancelledById: actor.id,
        cancelledByName: actor.name,
      }, [
        ...statusDiff(PURCHASE_ORDER_STATUS_LABEL[purchaseOrder.status], PURCHASE_ORDER_STATUS_LABEL.CANCELLED),
        { field: "cancelReason", label: auditFieldLabel("cancelReason"), from: null, to: parsed.data.cancelReason },
      ]);
      return { opportunityId: purchaseOrder.opportunityId, previousLabel: PURCHASE_ORDER_STATUS_LABEL[purchaseOrder.status] };
    }, DEAL_TRANSACTION_OPTIONS);

    revalidatePath("/crm");
    revalidatePath("/crm/purchase-orders");
    revalidatePath(`/crm/peluang/${result.opportunityId}`);
    return flashMessagePath(
      `/crm/peluang/${result.opportunityId}?tab=po`,
      "notice",
      `PO ${result.previousLabel.toLowerCase()} dibatalkan oleh ${actor.name}. Alasan: ${parsed.data.cancelReason}`,
    );
  });
}

/**
 * Hapus permanen invoice dari tabel Invoice beserta Sales Order, transaksi
 * keuangan, produksi, WhatsApp, dan riwayatnya; peluang kembali ke Negosiasi.
 */
export async function deleteInvoiceAction(formData: FormData) {
  return runRedirectingAction("/crm/invoices", async () => {
    await requireActor(OWNER_ACTION_ROLES);
    const parsed = deleteInvoiceSchema.safeParse({
      invoiceId: formValue(formData, "invoiceId"),
      version: formValue(formData, "version"),
    });
    if (!parsed.success) throw new UserFacingError(firstValidationMessage(parsed.error));

    const deleted = await getPrismaClient().$transaction(
      (tx) => deleteInvoiceRecord(tx, parsed.data),
      DEAL_TRANSACTION_OPTIONS,
    );

    // Bukti pembayaran di storage dibersihkan setelah commit agar kegagalan
    // storage tidak membatalkan penghapusan data yang sudah sah.
    if (deleted.proofPaths.length) {
      const { error } = await erpStorage(PAYMENT_PROOFS_BUCKET).remove(deleted.proofPaths);
      if (error) console.error("[invoice-delete] gagal menghapus bukti pembayaran", error.message);
    }

    revalidatePath("/crm");
    revalidatePath("/crm/invoices");
    revalidatePath("/crm/prospek");
    revalidatePath("/customers");
    revalidatePath("/dashboard");
    revalidatePath("/keuangan");
    revalidatePath("/produksi");
    revalidatePath("/sales-orders");
    revalidatePath(`/crm/peluang/${deleted.opportunityId}`);
    if (deleted.salesOrderId) revalidatePath(`/sales-orders/${deleted.salesOrderId}`);
    revalidateTag("invoices", { expire: 0 });
    revalidateTag("sales-orders", { expire: 0 });
    revalidateTag("production-board", { expire: 0 });
    revalidateTag("pipeline-data", { expire: 0 });
    revalidateTag("finance-overview", { expire: 0 });
    revalidateCustomerReminders();

    return flashMessagePath(
      "/crm/invoices",
      "notice",
      `Invoice ${deleted.invoiceNo} beserta seluruh data dan pencatatan keuangannya dihapus permanen.`,
    );
  });
}

export async function cancelInvoiceAction(formData: FormData) {
  return runRedirectingAction(opportunityTabFallback(formData, "invoice"), async () => {
    const actor = await requireActor(OWNER_ACTION_ROLES);
    const parsed = cancelInvoiceSchema.safeParse({
      invoiceId: formValue(formData, "invoiceId"),
      version: formValue(formData, "version"),
      cancelReason: formValue(formData, "cancelReason"),
    });
    if (!parsed.success) throw new UserFacingError(firstValidationMessage(parsed.error));

    const result = await getPrismaClient().$transaction(async (tx) => {
      const invoice = await tx.invoice.findUnique({
        where: { id: parsed.data.invoiceId },
        select: {
          invoiceNo: true,
          opportunityId: true,
          status: true,
          salesOrder: {
            select: {
              id: true,
              salesOrderNo: true,
              opportunityId: true,
              status: true,
              opportunity: { select: { stage: true, version: true, customerId: true } },
              productionWorkOrders: { select: { id: true, status: true, currentStage: true } },
            },
          },
        },
      });
      if (!invoice) throw new UserFacingError("Invoice tidak ditemukan.");
      if (invoice.status !== "DRAFT" && invoice.status !== "ISSUED") {
        throw new UserFacingError("Invoice yang sudah digantikan atau dibatalkan tidak dapat dibatalkan lagi.");
      }
      // Pembatalan hanya diblokir setelah ada DP/Lunas masuk. Deposit desain tidak mengunci
      // dokumen. SO aktif tanpa pembayaran ikut dibatalkan agar PO bisa direvisi.
      if (await settledPaymentCount(tx, { invoiceId: parsed.data.invoiceId })) {
        throw new UserFacingError(`Pembayaran DP/Lunas sudah masuk pada invoice ${invoice.invoiceNo}. Invoice yang sudah dibayar tidak dapat dibatalkan.`);
      }
      const updated = await tx.invoice.updateMany({
        where: { id: parsed.data.invoiceId, status: invoice.status, version: parsed.data.version },
        data: { status: "CANCELLED", version: { increment: 1 } },
      });
      if (updated.count !== 1) throw new UserFacingError("Invoice sudah berubah. Muat ulang halaman.");
      // SO aktif tanpa pembayaran dibatalkan lebih dulu supaya revisi PO bisa dilanjutkan;
      // satu PO hanya boleh punya satu Sales Order, jadi SO lama harus dilepas.
      if (invoice.salesOrder?.status === "ACTIVE") {
        await cancelSalesOrderForRevision(tx, actor, invoice.salesOrder, parsed.data.cancelReason);
      }
      // Jadwal pembayaran tetap disimpan pada invoice batal sebagai arsip dan prefill
      // form revisi; dokumen batal tidak bisa menerbitkan atau menagih pembayaran.
      // Pengiriman WhatsApp yang belum jalan dibatalkan agar invoice batal tidak terkirim
      // (worker juga menolak job yang invoice-nya bukan ISSUED lagi).
      const pendingJobs = await tx.whatsAppAutomationJob.findMany({
        where: { invoiceId: parsed.data.invoiceId, status: { in: ["QUEUED", "RETRY"] } },
        select: { id: true },
      });
      if (pendingJobs.length) {
        const jobIds = pendingJobs.map((job) => job.id);
        await tx.whatsAppAutomationJob.updateMany({
          where: { id: { in: jobIds } },
          data: { status: "CANCELLED", nextAttemptAt: null, leaseOwner: null, leaseExpiresAt: null, lastError: "Invoice dibatalkan." },
        });
        await tx.whatsAppMessage.updateMany({
          where: { automationJobId: { in: jobIds }, status: { in: ["QUEUED", "SENDING"] } },
          data: { status: "CANCELLED" },
        });
      }
      await audit(tx, actor, "Invoice", parsed.data.invoiceId, "INVOICE_CANCELLED", ["status", "cancelReason"], {
        invoiceNo: invoice.invoiceNo,
        previousStatus: invoice.status,
        cancelReason: parsed.data.cancelReason,
        cancelledById: actor.id,
        cancelledByName: actor.name,
      }, [
        ...statusDiff(INVOICE_STATUS_LABEL[invoice.status], INVOICE_STATUS_LABEL.CANCELLED),
        { field: "cancelReason", label: auditFieldLabel("cancelReason"), from: null, to: parsed.data.cancelReason },
      ]);
      return { opportunityId: invoice.opportunityId, invoiceNo: invoice.invoiceNo, wasIssued: invoice.status === "ISSUED" };
    }, DEAL_TRANSACTION_OPTIONS);

    revalidatePath("/crm");
    revalidateInvoiceList();
    revalidatePath(`/crm/peluang/${result.opportunityId}`);
    return flashMessagePath(
      `/crm/peluang/${result.opportunityId}?tab=invoice`,
      "notice",
      `${result.wasIssued ? "Invoice terbit" : "Invoice draft"} ${result.invoiceNo} dibatalkan oleh ${actor.name}. Alasan: ${parsed.data.cancelReason}`,
    );
  });
}

export async function reverseSalesOrderAction(formData: FormData) {
  return runRedirectingAction("/crm", async () => {
    const actor = await requireActor(REVERSE_DEAL_ROLES);
    const parsed = reverseSalesOrderSchema.safeParse({
      salesOrderId: formValue(formData, "salesOrderId"),
      cancelReason: formValue(formData, "cancelReason"),
    });
    if (!parsed.success) throw new UserFacingError(firstValidationMessage(parsed.error));

    const cancelledOrder = await getPrismaClient().$transaction(
      async (tx) => {
        const order = await tx.salesOrder.findUnique({
          where: { id: parsed.data.salesOrderId },
          select: {
            status: true,
            salesOrderNo: true,
            opportunityId: true,
            opportunity: { select: { stage: true, version: true, customerId: true } },
            productionWorkOrders: { select: { id: true, status: true, currentStage: true } },
          },
        });
        if (!order || order.status !== "ACTIVE") throw new UserFacingError("Sales Order tidak aktif atau tidak ditemukan.");
        if (order.opportunity.stage !== "DEAL") throw new UserFacingError("Peluang tidak lagi berada di stage Deal.");

        const cancelledAt = new Date();
        const cancelled = await tx.salesOrder.updateMany({
          where: { id: parsed.data.salesOrderId, status: "ACTIVE" },
          data: { status: "CANCELLED", cancelledAt, cancelledById: actor.id, cancelReason: parsed.data.cancelReason },
        });
        if (cancelled.count !== 1) throw new UserFacingError("Sales Order sudah berubah.");
        const opportunity = await tx.opportunity.updateMany({
          where: { id: order.opportunityId, stage: "DEAL", version: order.opportunity.version },
          data: { stage: "LOST", stageEnteredAt: new Date(), cancelReason: parsed.data.cancelReason, version: { increment: 1 } },
        });
        if (opportunity.count !== 1) throw new UserFacingError("Peluang sudah berubah.");

        for (const workOrder of order.productionWorkOrders) {
          if (workOrder.status === "CANCELLED") continue;
          await tx.productionWorkOrder.update({
            where: { id: workOrder.id },
            data: { status: "CANCELLED", cancelledAt, version: { increment: 1 } },
          });
          await tx.productionActivity.create({
            data: {
              workOrderId: workOrder.id,
              actorId: actor.id,
              type: "CANCELLED",
              fromStage: workOrder.currentStage,
              note: parsed.data.cancelReason,
            },
          });
          await audit(tx, actor, "ProductionWorkOrder", workOrder.id, "PRODUCTION_WORK_ORDER_CANCELLED", ["status", "cancelledAt"], { salesOrderId: parsed.data.salesOrderId });
        }

        const salesOrderAudit = await audit(tx, actor, "SalesOrder", parsed.data.salesOrderId, "SALES_ORDER_CANCELLED", ["status", "cancelledAt", "cancelledById", "cancelReason"]);
        await audit(tx, actor, "Opportunity", order.opportunityId, "OPPORTUNITY_STAGE_CHANGED", ["stage", "cancelReason"], { from: "DEAL", to: "LOST" });
        await addSystemActivity(tx, actor, {
          customerId: order.opportunity.customerId,
          opportunityId: order.opportunityId,
          systemEvent: "SALES_ORDER_CANCELLED",
          content: `Sales Order ${order.salesOrderNo} dibatalkan dan peluang dipindahkan ke Lost.`,
          occurredAt: cancelledAt,
          metadata: {
            salesOrderId: parsed.data.salesOrderId,
            salesOrderNo: order.salesOrderNo,
            cancelReason: parsed.data.cancelReason,
          },
          sourceAuditEventId: salesOrderAudit.id,
        });
        await restoreCustomerRemindersAfterCancellation(tx, order.opportunity.customerId);
        return { opportunityId: order.opportunityId, customerId: order.opportunity.customerId };
      },
      DEAL_TRANSACTION_OPTIONS,
    );

    revalidatePath("/crm");
    revalidatePath(`/sales-orders/${parsed.data.salesOrderId}`);
    revalidatePath(`/crm/peluang/${cancelledOrder.opportunityId}`);
    revalidatePath(`/customers/${cancelledOrder.customerId}`);
    revalidateInvoiceList();
    revalidateCustomerReminders();
    return flashMessagePath(`/crm/peluang/${cancelledOrder.opportunityId}?tab=invoice`, "notice", "Sales Order dibatalkan dan peluang dipindahkan ke Lost.");
  });
}

export async function forceSendRepeatOrderReminderAction(formData: FormData) {
  const parsedCustomerId = entityIdSchema.safeParse(formValue(formData, "customerId"));
  const fallbackPath = parsedCustomerId.success ? `/customers/${parsedCustomerId.data}` : "/customers";

  return runRedirectingAction(fallbackPath, async () => {
    const actor = await requireDeveloperActor();
    if (!parsedCustomerId.success) throw new UserFacingError("Customer tidak valid.");

    const prisma = getPrismaClient();
    const [customer, business, template] = await Promise.all([
      prisma.customer.findUnique({
        where: { id: parsedCustomerId.data },
        select: { id: true, name: true, companyName: true, archivedAt: true, salesPic: { select: { name: true } } },
      }),
      prisma.businessProfile.findFirst({ where: {}, select: { name: true } }),
      prisma.whatsAppTemplate.findFirst({ where: { triggerType: "REACTIVATION", isActive: true }, orderBy: { updatedAt: "desc" }, select: { body: true } }),
    ]);
    if (!customer || customer.archivedAt) throw new UserFacingError("Customer tidak tersedia.");

    const text = renderWhatsAppTemplate(template?.body ?? DEFAULT_ORDER_REMINDER_TEMPLATE, {
      business_name: business?.name ?? "AS Konveksi",
      customer_name: customer.name,
      company_name: customer.companyName ?? "",
      sales_pic_name: customer.salesPic?.name ?? "",
    });
    await enqueueManualWhatsAppMessage({ actor, customerId: customer.id, text });
    await prisma.auditEvent.create({
      data: {
        actorId: actor.id,
        entityType: "Customer",
        entityId: customer.id,
        action: "REPEAT_ORDER_TEST_FORCED",
        changedFields: [],
        metadata: { source: "developer-test" },
      },
    });
    revalidatePath(`/customers/${customer.id}`);
    revalidatePath("/whatsapp/jobs");
    return flashMessagePath(`/customers/${customer.id}`, "notice", "Reminder repeat order test dijadwalkan untuk dikirim.");
  });
}
