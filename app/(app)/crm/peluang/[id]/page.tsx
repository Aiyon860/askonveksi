import Link from "next/link";
import { Suspense } from "react";
import { notFound, redirect } from "next/navigation";
import { CheckCircle2, FileDown, FileText, Paperclip } from "lucide-react";

import { BackButton } from "@/components/back-button";
import { DocumentRevisionHistory } from "@/components/crm/document-revision-history";
import { InvoiceForm } from "@/components/crm/invoice-form";
import { InvoiceWorkflowSection } from "@/components/crm/invoice-workflow-section";
import { OpportunityProcessPanel, OpportunityProcessTabs } from "@/components/crm/opportunity-process-tabs";
import { IssueInvoiceAction } from "@/components/crm/issue-invoice-action";
import { PurchaseOrderAgreementAction } from "@/components/crm/purchase-order-agreement-action";
import { PurchaseOrderForm } from "@/components/crm/purchase-order-form";
import { PurchaseOrderWorkflowSection } from "@/components/crm/purchase-order-workflow-section";
import { PageHeader } from "@/components/page-header";
import { PageMessage } from "@/components/page-message";
import { Skeleton } from "@/components/ui/skeleton";
import { OpportunityStatusBadge, SalesOrderStatusBadge } from "@/components/status-badge";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { CRM_OPERATOR_ROLES, GARMENT_SIZE_ROLES, OWNER_ACTION_ROLES, hasRole } from "@/lib/auth/permissions";
import { getCurrentActor } from "@/lib/auth/session";
import { getOpportunityDetail, getOpportunityDocumentHistory, getPurchaseOrderNoPreview } from "@/lib/crm/data";
import { decorationMethodsLabel, effectiveRosterExtraLabel, GARMENT_TYPE_LABEL, INVOICE_STATUS_LABEL, parseOpportunityDetailTab, PAYMENT_KIND_LABEL, PURCHASE_ORDER_STATUS_LABEL, type OpportunityDetailTab } from "@/lib/crm/constants";
import { formatPurchaseOrderRevisionNo } from "@/lib/crm/document-numbers";
import { carryInvoiceItemsToGroups, groupPurchaseOrderInvoiceItems } from "@/lib/crm/invoice-grouping";
import { formatCurrency, formatDate } from "@/lib/crm/format";
import { findGarmentSizeByName } from "@/lib/crm/size-aliases";
import { numericCellClass } from "@/lib/table-alignment";
import { getActiveGarmentSizes, getActivePaymentMethods, getActiveProductCategories, getInvoicePaymentMethodOptions } from "@/lib/master-data";
import { parsePageParam } from "@/lib/pagination";

type OpportunityDetail = NonNullable<Awaited<ReturnType<typeof getOpportunityDetail>>>;

function dateInputValue(value: Date | null) {
  return value ? value.toISOString().slice(0, 10) : "";
}

function documentRevisionLabel(revision: number) {
  return revision <= 1 ? "Dokumen awal" : `Revisi ${revision - 1}`;
}

/**
 * Hanya DP/Lunas yang mengunci pembatalan. Query peluang sudah menyaring transaksi deposit
 * (`isDeposit: false`), jadi hitungan ini cukup memakai daftar transaksi yang tersedia.
 */
function invoiceSettledPaymentCount(invoice: OpportunityDetail["invoices"][number]) {
  const payment = invoice.salesOrder?.payment;
  if (!payment) return 0;
  return payment.transactions.length + payment.terms.reduce((total, term) => total + term.transactions.length, 0);
}

export default async function OpportunityDetailPage({ params, searchParams }: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ document?: string | string[]; historyPage?: string | string[]; tab?: string | string[] }>;
}) {
  const { id } = await params;
  const resolvedSearchParams = await searchParams;
  const historyPage = parsePageParam(resolvedSearchParams.historyPage);
  const documentId = typeof resolvedSearchParams.document === "string" ? resolvedSearchParams.document : undefined;
  const initialTab = parseOpportunityDetailTab(resolvedSearchParams.tab);

  return (
    <div className="flex min-w-0 max-w-full flex-col gap-6 overflow-x-clip">
      <div className="flex flex-col gap-3">
        <BackButton fallbackHref="/crm" className="w-fit" />
        <Suspense fallback={<Skeleton className="h-16 w-full" />}>
          <OpportunityHeader id={id} />
        </Suspense>
      </div>
      <PageMessage />

      <div className="flex min-w-0 max-w-full flex-col">
        <Suspense fallback={<Skeleton className="h-96 w-full" />}>
          <OpportunityContent id={id} initialTab={initialTab} historyPage={historyPage} documentId={documentId} />
        </Suspense>
      </div>
    </div>
  );
}

async function OpportunityHeader({ id }: { id: string }) {
  const opportunity = await getOpportunityDetail(id);
  if (!opportunity) notFound();

  return (
    <PageHeader
      title={opportunity.title}
      description={
        <>
          {opportunity.opportunityNo} ·{" "}
          <Link href={`/customers/${opportunity.customer.id}`} className="underline-offset-4 hover:underline focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            {opportunity.customer.name}
          </Link>{" "}
          · Diperbarui {formatDate(opportunity.updatedAt, true)}
        </>
      }
      action={<OpportunityStatusBadge stage={opportunity.stage} className="h-7 px-3 text-sm" />}
    />
  );
}

async function OpportunityContent({ id, initialTab, historyPage, documentId }: { id: string; initialTab: OpportunityDetailTab; historyPage: number; documentId?: string }) {
  const [opportunity, actor, documentHistory, sizeOptions, categoryOptions, paymentMethods, paymentMethodOptions] = await Promise.all([
    getOpportunityDetail(id),
    getCurrentActor(),
    getOpportunityDocumentHistory({ opportunityId: id, page: historyPage, documentId }),
    getActiveGarmentSizes(),
    getActiveProductCategories(),
    getActivePaymentMethods(),
    getInvoicePaymentMethodOptions(),
  ]);
  if (!opportunity || !actor) notFound();
  const purchaseOrderNoPreview = await getPurchaseOrderNoPreview(opportunity.customer);
  if (historyPage > documentHistory.pageCount) {
    const params = new URLSearchParams({ tab: "aktivitas", historyPage: String(documentHistory.pageCount) });
    if (documentHistory.documentId) params.set("document", documentHistory.documentId);
    redirect(`/crm/peluang/${id}?${params.toString()}#document-history`);
  }

  const canOperate = hasRole(actor.role, CRM_OPERATOR_ROLES);
  // Admin PO boleh menambah ukuran langsung dari form PO; role lain hanya melihat tautan bila berhak.
  const canManageSizes = hasRole(actor.role, GARMENT_SIZE_ROLES);
  const canCancelDocuments = hasRole(actor.role, OWNER_ACTION_ROLES);
  const inNegotiation = opportunity.stage === "NEGOSIASI";
  const poDraft = opportunity.purchaseOrders.find((item) => item.status === "DRAFT");
  const agreedPo = opportunity.purchaseOrders.find((item) => item.status === "AGREED");
  // Objek PO mentah mengandung Decimal (mis. deposit.amount) yang tidak boleh
  // dikirim sebagai prop ke Client Component; form invoice hanya butuh field ini.
  const invoicePo = agreedPo
    ? {
        id: agreedPo.id,
        purchaseOrderNo: agreedPo.purchaseOrderNo,
        productName: agreedPo.productName,
        garmentType: agreedPo.garmentType,
        items: agreedPo.items.map((item) => ({ id: item.id, name: item.name, garmentType: item.garmentType })),
        sizes: agreedPo.sizes.map((size) => ({ id: size.id, itemId: size.itemId, size: size.size, sleeveLength: size.sleeveLength, quantity: size.quantity })),
        depositAmount: agreedPo.deposit ? agreedPo.deposit.amount.toString() : null,
      }
    : undefined;
  const cancelledPo = opportunity.purchaseOrders.find((item) => item.status === "CANCELLED");
  const invoiceDraft = opportunity.invoices.find((item) => item.status === "DRAFT");
  const cancelledInvoice = opportunity.invoices.find((item) => item.status === "CANCELLED");
  // Invoice terakhir yang sudah tidak aktif dipakai sebagai prefill form invoice baru,
  // termasuk setelah revisi PO (upsize) yang mengganti id produk PO.
  const priorInvoice = opportunity.invoices.find((item) => item.status === "CANCELLED" || item.status === "SUPERSEDED");
  const carriedInvoiceValues = (() => {
    if (!agreedPo || !priorInvoice) return undefined;
    const groups = groupPurchaseOrderInvoiceItems(agreedPo);
    return {
      notes: priorInvoice.notes ?? "",
      paymentMethodLabel: priorInvoice.snapshotPaymentMethodLabel ?? "",
      dueAt: priorInvoice.dueAt?.toISOString().slice(0, 10) ?? "",
      schedule: priorInvoice.pendingPayment
        ? {
            kind: priorInvoice.pendingPayment.kind,
            initialValueType: priorInvoice.pendingPayment.initialValueType,
            initialValue: priorInvoice.pendingPayment.initialValue.toString(),
            initialDueAt: priorInvoice.pendingPayment.initialDueAt?.toISOString().slice(0, 10) ?? "",
            terms: priorInvoice.pendingPayment.terms.map((term) => ({ value: term.value.toString(), dueAt: term.dueAt?.toISOString().slice(0, 10) ?? "" })),
          }
        : undefined,
      discountType: priorInvoice.discountType,
      discountPercent: priorInvoice.discountValue.toString(),
      discountNominal: priorInvoice.discountNominal.toString(),
      taxPercent: priorInvoice.taxPercent?.toString() ?? "0",
      addons: [
        ...priorInvoice.addons.map((addon) => ({ label: addon.label, description: addon.description ?? "", amount: addon.unitAmount.toString(), qty: addon.qty })),
        ...priorInvoice.items.flatMap((item) => item.addons.map((addon) => ({ label: addon.label, description: addon.description ?? "", amount: addon.unitAmount.toString(), qty: addon.qty }))),
      ],
      items: carryInvoiceItemsToGroups(groups, priorInvoice.items.map((item) => ({
        purchaseOrderItemId: item.purchaseOrderItemId ?? "",
        productName: item.productName ?? "",
        description: item.description,
        quantity: item.quantity,
        unitPrice: item.unitPrice.toString(),
        discountType: item.discountType,
        discountPercent: item.discountPercent?.toString() ?? "0",
        discountNominal: item.discountAmount?.toString() ?? "0",
      }))),
    };
  })();
  const issuedInvoice = opportunity.invoices.find((item) => item.status === "ISSUED" && item.purchaseOrderId === agreedPo?.id);
  const scheduledPayment = invoiceDraft ? undefined : issuedInvoice?.pendingPayment;
  const readyForDeal = Boolean(agreedPo && issuedInvoice && !poDraft && !invoiceDraft);
  const poRevisionCount = Math.max(0, opportunity.purchaseOrders.length - 1);
  const purchaseOrderCancelBlockedReason = (purchaseOrderId: string) => {
    const activeInvoice = opportunity.invoices.find((invoice) => invoice.purchaseOrderId === purchaseOrderId && (invoice.status === "DRAFT" || invoice.status === "ISSUED"));
    if (activeInvoice) {
      return `Invoice ${activeInvoice.invoiceNo} masih ${INVOICE_STATUS_LABEL[activeInvoice.status]}. Batalkan invoice tersebut terlebih dahulu sebelum membatalkan PO.`;
    }
    if (opportunity.invoices.some((invoice) => invoice.purchaseOrderId === purchaseOrderId && invoiceSettledPaymentCount(invoice) > 0)) {
      return "Pembayaran DP/Lunas sudah masuk. PO yang sudah dibayar tidak dapat dibatalkan.";
    }
    return null;
  };
  const poTabStatus = poDraft ? "Draft" : agreedPo ? "Disepakati" : cancelledPo ? "Dibatalkan" : poRevisionCount ? `${poRevisionCount} revisi` : opportunity.purchaseOrders.length ? "Dokumen awal" : "Belum ada";
  const invoiceTabStatus = invoiceDraft ? "Draft" : issuedInvoice ? "Terbit" : cancelledInvoice ? "Dibatalkan" : opportunity.invoices.length ? `${opportunity.invoices.length} revisi` : "Belum ada";
  const canShowPurchaseOrderAgreement = canOperate && inNegotiation && (Boolean(poDraft) || opportunity.purchaseOrders.length === 0);
  // Desain diunggah per produk; PO lama tanpa baris produk memakai satu produk implisit.
  const designRevisionByItem = new Map<string, number>();
  for (const revision of poDraft?.designTask?.revisions ?? []) {
    designRevisionByItem.set(revision.itemId, Math.max(designRevisionByItem.get(revision.itemId) ?? 0, revision.revision));
  }
  const designItemSources = poDraft
    ? poDraft.items.length
      ? poDraft.items.map((item) => ({ id: item.id, name: item.name }))
      : [{ id: "", name: poDraft.productName }]
    : [];
  const designItems = designItemSources.map((item) => ({ ...item, revisionCount: designRevisionByItem.get(item.id) ?? 0 }));
  const designUploadedCount = designItems.filter((item) => item.revisionCount > 0).length;
  // Desain diubah lewat Edit PO (satu pintu), bukan dialog di tab PO.
  const designMessage = !poDraft?.designTask
    ? "Tugas desain belum tersedia."
    : designUploadedCount > 0 && designUploadedCount < designItems.length
      ? `Desain terunggah untuk ${designUploadedCount}/${designItems.length} produk. Lengkapi sisanya lewat Edit PO.`
      : designUploadedCount === designItems.length && designItems.length > 0
        ? "Desain tersimpan dan dipakai ulang. Ubah dari Edit PO bila ingin mengganti gambar."
        : "Unggah desain lewat Edit PO bila sudah tersedia.";
  const canAgreePurchaseOrderDraft = Boolean(poDraft?.garmentType && poDraft.sizes.length && designItems.length > 0 && designUploadedCount === designItems.length);
  const depositForDraft = poDraft?.deposit
    ? {
        amount: poDraft.deposit.amount.toString(),
        paidAt: poDraft.deposit.paidAt,
        paymentMethodId: poDraft.deposit.paymentMethodId,
        reference: poDraft.deposit.reference,
        note: poDraft.deposit.note,
        proofFileName: poDraft.deposit.proofFileName,
        proofMimeType: poDraft.deposit.proofMimeType,
      }
    : null;

  return (
    <OpportunityProcessTabs
      initialTab={initialTab}
      status={{
        po: poTabStatus,
        invoice: invoiceTabStatus,
        aktivitas: `${documentHistory.total} perubahan`,
      }}
    >
      <OpportunityProcessPanel value="po">
      <Card id="purchase-orders">
        <CardHeader>
          <CardTitle>Purchase Order customer</CardTitle>
          <CardDescription>Satu rantai revisi berisi bahan, desain, ukuran, dan jumlah yang disepakati.</CardDescription>
          {canShowPurchaseOrderAgreement ? (
            <CardAction className="w-full pl-0 max-sm:col-span-2 max-sm:col-start-1 max-sm:row-start-3 max-sm:mt-3 max-sm:justify-self-stretch sm:w-auto sm:pl-4">
              {poDraft ? (
                <PurchaseOrderAgreementAction
                  opportunityId={opportunity.id}
                  purchaseOrderId={poDraft.id}
                  version={poDraft.version}
                  revisionLabel={documentRevisionLabel(poDraft.revision)}
                  canAgree={canAgreePurchaseOrderDraft}
                  designMessage={designMessage}
                  designSentAt={poDraft.designSentAt}
                  designSentByName={poDraft.designSentBy?.name ?? null}
                  designItems={designItems}
                  depositRequired={poDraft.depositRequired}
                  deposit={depositForDraft}
                  depositMethods={paymentMethods}
                  canEditDeposit={canOperate && poDraft.status === "DRAFT"}
                />
              ) : (
                <Button variant="outline" className="w-full sm:w-auto" disabled>
                  <CheckCircle2 data-icon="inline-start" aria-hidden="true" />
                  Sepakati PO terbaru
                </Button>
              )}
            </CardAction>
          ) : null}
        </CardHeader>
        <CardContent className="min-w-0 max-w-full">
          {!inNegotiation && opportunity.purchaseOrders.length === 0 ? (
            <Empty className="p-8">
              <EmptyHeader>
                <EmptyMedia variant="icon"><FileText aria-hidden="true" /></EmptyMedia>
                <EmptyTitle>PO belum diperlukan</EmptyTitle>
                <EmptyDescription>Data PO baru tersedia saat peluang masuk ke Negosiasi.</EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : (
            <div className="flex min-w-0 max-w-full flex-col gap-6">
              {opportunity.purchaseOrders.map((purchaseOrder, purchaseOrderIndex) => (
                <section key={purchaseOrder.id} aria-labelledby={`po-${purchaseOrder.id}`} className="min-w-0 rounded-lg border p-4">
                  <PurchaseOrderWorkflowSection
                    opportunityId={opportunity.id}
                    purchaseOrderId={purchaseOrder.id}
                    purchaseOrderVersion={purchaseOrder.version}
                    purchaseOrderStatus={purchaseOrder.status}
                    title={`${purchaseOrder.purchaseOrderNo} · ${documentRevisionLabel(purchaseOrder.revision)}`}
                    description={`Dibuat ${formatDate(purchaseOrder.createdAt, true)} oleh ${purchaseOrder.createdBy.name}`}
                    canOperate={canOperate}
                    canCancel={canCancelDocuments}
                    cancelBlockedReason={purchaseOrderCancelBlockedReason(purchaseOrder.id)}
                    inNegotiation={inNegotiation}
                    sizeOptions={sizeOptions}
                    categoryOptions={categoryOptions}
                    draftValues={(() => {
                      const poItems = purchaseOrder.items.length ? purchaseOrder.items : [{
                        id: "",
                        position: 0,
                        name: purchaseOrder.productName,
                        pola: purchaseOrder.pola ?? "",
                        material: purchaseOrder.material ?? "",
                        baseColor: purchaseOrder.baseColor ?? purchaseOrder.color,
                        variationColor: purchaseOrder.variationColor,
                        productCategoryId: purchaseOrder.productCategoryId,
                        garmentType: purchaseOrder.garmentType,
                        decorationMethods: purchaseOrder.decorationMethods.length ? purchaseOrder.decorationMethods : (purchaseOrder.decorationMethod ? [purchaseOrder.decorationMethod] : []),
                        designNotes: purchaseOrder.designNotes ?? "",
                        deadline: null,
                        rosterExtraLabel: null,
                        designs: [],
                      }];
                      return {
                        purchaseOrderNo: purchaseOrder.purchaseOrderNo,
                        namaPO: purchaseOrder.namaPO,
                        namaPOPenjahit: purchaseOrder.namaPOPenjahit,
                        garmentType: purchaseOrder.garmentType,
                        productCategoryId: purchaseOrder.productCategoryId,
                        instansi: purchaseOrder.instansi ?? "",
                        material: purchaseOrder.material,
                        baseColor: purchaseOrder.baseColor ?? purchaseOrder.color ?? "",
                        variationColor: purchaseOrder.variationColor ?? "",
                        orderDate: dateInputValue(purchaseOrder.orderDate),
                        sampleSize: purchaseOrder.sampleSize ?? "",
                        designNotes: purchaseOrder.designNotes ?? "",
                        notes: purchaseOrder.notes ?? "",
                        designDeadline: dateInputValue(purchaseOrder.designTask?.deadline ?? null),
                        depositRequired: purchaseOrder.depositRequired,
                        items: poItems.map((poItem, itemIndex) => {
                          const itemSizes = purchaseOrder.sizes.filter((size) => !purchaseOrder.items.length || size.itemId === poItem.id);
                          const itemRoster = purchaseOrder.rosterEntries.filter((entry) => !purchaseOrder.items.length || entry.itemId === poItem.id);
                          // Data lama menyimpan ukuran sebagai nama (sizeId null). Petakan lewat nama
                          // agar jumlah lama tidak hilang saat revisi; nama yang tidak ada di master
                          // dibiarkan apa adanya supaya form bisa memperingatkan, bukan diam jadi nol.
                          const sizeIdByName = new Map(sizeOptions.map((size) => [size.name.toLocaleLowerCase("id-ID"), size.id]));
                          const matrix: Record<string, number> = {};
                          for (const row of itemSizes) {
                            const sizeId = row.sizeId ?? findGarmentSizeByName(sizeIdByName, row.size) ?? row.size.toLocaleLowerCase("id-ID");
                            matrix[`${row.sleeveLength}:${sizeId}`] = Math.max(0, Math.trunc(row.quantity));
                          }
                          // Produk aksesori ditentukan per item (PO boleh campur kemeja + bendera),
                          // bukan dari garmentType header PO.
                          const itemGarmentType = poItem.garmentType
                            ?? categoryOptions.find((category) => category.id === poItem.productCategoryId)?.garmentType
                            ?? purchaseOrder.garmentType;
                          const accessoryQuantity = itemGarmentType === "AKSESORI"
                            ? String(itemSizes.reduce((sum, row) => sum + Math.max(0, Math.trunc(row.quantity)), 0) || "")
                            : "";
                          // Revisi desain diurutkan terbaru dulu; gambar acuan = versi terakhir produk ini.
                          const latestDesign = (purchaseOrder.designTask?.revisions ?? []).find((revision) => revision.itemId === poItem.id);
                          return {
                            key: poItem.id || `saved-${itemIndex}`,
                            name: poItem.name,
                            pola: poItem.pola ?? purchaseOrder.pola ?? "",
                            material: poItem.material ?? "",
                            baseColor: poItem.baseColor ?? "",
                            variationColor: poItem.variationColor ?? "",
                            productCategoryId: poItem.productCategoryId ?? "",
                            decorationMethods: poItem.decorationMethods,
                            designNotes: poItem.designNotes ?? "",
                            deadline: dateInputValue(poItem.deadline) || "",
                            designs: (latestDesign?.attachments ?? []).map((attachment) => ({ id: attachment.id, name: attachment.originalName })),
                            matrix,
                            rosterMode: (itemRoster.length ? "manual" : "none") as "none" | "manual" | "excel",
                            rosterExtraLabel: poItem.rosterExtraLabel ?? "",
                            roster: itemRoster.map((entry, entryIndex) => ({
                              key: `saved-${entryIndex}-${entry.memberId}`,
                              memberId: entry.memberId,
                              name: entry.name,
                              jabatan: entry.jabatan ?? "",
                              sizeId: entry.sizeId ?? findGarmentSizeByName(sizeIdByName, entry.size) ?? "",
                              sleeveLength: entry.sleeveLength,
                            })),
                            accessoryQuantity,
                          };
                        }),
                      };
                    })()}
                    // Nomor yang benar-benar terbentuk saat revisi berakhiran -R, bukan nomor dasar berikutnya.
                    purchaseOrderNoPreview={purchaseOrder.status === "SUPERSEDED" ? purchaseOrderNoPreview : formatPurchaseOrderRevisionNo(purchaseOrder.purchaseOrderNo, purchaseOrder.revision + 1)}
                    defaultInstansi={opportunity.customer.companyName ?? undefined}
                    defaultCustomerName={opportunity.customer.name}
                    canManageSizes={canManageSizes}
                    latestInChain={purchaseOrderIndex === 0}
                    // Masih ada invoice aktif → qty & ukuran dikunci di form Edit PO.
                    invoiceActive={opportunity.invoices.some(
                      (invoice) => invoice.purchaseOrderId === purchaseOrder.id && (invoice.status === "DRAFT" || invoice.status === "ISSUED"),
                    )}
                    designTaskId={purchaseOrder.designTask?.id ?? null}
                    penjahitItems={purchaseOrder.items.map((item) => ({
                      id: item.id,
                      name: item.name,
                      deadline: dateInputValue(item.penjahitDeadline) || null,
                      sampleQty: item.sampleQty,
                      sampleSize: item.sampleSize ?? null,
                      sampleSleeve: item.sampleSleeve ?? null,
                      sampleName: item.sampleName ?? null,
                      // Revisi: beberapa gambar per produk; fallback ke kolom tunggal lama.
                      designs: item.designs.length
                        ? item.designs.map((design) => ({ id: design.id, name: design.originalName }))
                        : item.penjahitDesignPath
                          ? [{ id: `legacy-${item.id}`, name: item.penjahitDesignName ?? "Desain penjahit" }]
                          : [],
                    }))}
                  >
                    <PurchaseOrderSnapshot purchaseOrder={purchaseOrder} />
                  </PurchaseOrderWorkflowSection>
                </section>
              ))}
              {canOperate && inNegotiation && opportunity.purchaseOrders.length === 0 ? <PurchaseOrderForm opportunityId={opportunity.id} sizeOptions={sizeOptions} categoryOptions={categoryOptions} purchaseOrderNoPreview={purchaseOrderNoPreview} defaultInstansi={opportunity.customer.companyName ?? undefined} defaultCustomerName={opportunity.customer.name} canManageSizes={canManageSizes} customerDesignsEditable={canOperate} /> : null}
            </div>
          )}
        </CardContent>
      </Card>
      </OpportunityProcessPanel>

      <OpportunityProcessPanel value="invoice">
      <Card id="invoices">
        <CardHeader>
          <CardTitle>Invoice konveksi</CardTitle>
          <CardDescription>Harga mengikuti ukuran dan jumlah pada PO Disepakati.</CardDescription>
          {invoiceDraft && canOperate && inNegotiation && agreedPo ? (
            <CardAction className="w-full pl-0 max-sm:col-span-2 max-sm:col-start-1 max-sm:row-start-3 max-sm:mt-3 max-sm:justify-self-stretch sm:w-auto sm:pl-4">
              <IssueInvoiceAction
                opportunityId={opportunity.id}
                invoiceId={invoiceDraft.id}
                version={invoiceDraft.version}
              />
            </CardAction>
          ) : null}
        </CardHeader>
        <CardContent>
          {!agreedPo && opportunity.invoices.length === 0 ? (
            <Empty className="p-8">
              <EmptyHeader>
                <EmptyMedia variant="icon"><FileDown aria-hidden="true" /></EmptyMedia>
                <EmptyTitle>Invoice belum dapat dibuat</EmptyTitle>
                <EmptyDescription>Sepakati PO customer terlebih dahulu.</EmptyDescription>
              </EmptyHeader>
            </Empty>
           ) : (
            <div className="flex min-w-0 max-w-full flex-col gap-6">
              {canOperate && inNegotiation && agreedPo && invoicePo && !invoiceDraft && !issuedInvoice ? (
                <InvoiceForm
                  opportunityId={opportunity.id}
                  purchaseOrder={invoicePo}
                  initialValues={carriedInvoiceValues}
                  paymentMethodOptions={paymentMethodOptions}
                />
              ) : null}
              {opportunity.invoices.map((invoice) => {
                const invoiceSourcePo = opportunity.purchaseOrders.find((item) => item.id === invoice.purchaseOrderId);
                const editableInvoicePo = invoice.purchaseOrderId === agreedPo?.id ? (invoicePo ?? null) : null;
                // Kwitansi tersedia untuk pembayaran yang sudah dibayar (awal + termin).
                const invoiceReceipts = invoice.salesOrder?.payment
                  ? [
                      ...(invoice.salesOrder.payment.transactions[0] ? [{ id: invoice.salesOrder.payment.transactions[0].id, label: "Lihat Kwitansi" }] : []),
                      ...invoice.salesOrder.payment.terms.flatMap((term) => (term.transactions[0] ? [{ id: term.transactions[0].id, label: `Lihat Kwitansi Termin ${term.position + 1}` }] : [])),
                    ]
                  : [];
                const hasNewerActiveRevision = opportunity.invoices.some((other) => other.id !== invoice.id && other.revision > invoice.revision
                  && (other.status === "DRAFT" || other.status === "ISSUED" || (invoice.status === "CANCELLED" && other.status === "CANCELLED")));
                const invoiceDraftValues = {
                  notes: invoice.notes ?? "",
                  paymentMethodLabel: invoice.snapshotPaymentMethodLabel ?? "",
                  dueAt: invoice.dueAt?.toISOString().slice(0, 10) ?? "",
                  schedule: invoice.pendingPayment
                    ? {
                        kind: invoice.pendingPayment.kind,
                        initialValueType: invoice.pendingPayment.initialValueType,
                        initialValue: invoice.pendingPayment.initialValue.toString(),
                        initialDueAt: invoice.pendingPayment.initialDueAt?.toISOString().slice(0, 10) ?? "",
                        terms: invoice.pendingPayment.terms.map((term) => ({ value: term.value.toString(), dueAt: term.dueAt?.toISOString().slice(0, 10) ?? "" })),
                      }
                    : undefined,
                  discountType: invoice.discountType,
                  discountPercent: invoice.discountValue.toString(),
                  discountNominal: invoice.discountNominal.toString(),
                  taxPercent: invoice.taxPercent?.toString() ?? "0",
                  // Invoice baru memakai Add On global; draft lama masih menyimpan Add On
                  // per baris, jadi keduanya diratakan ke section Add On saat revisi.
                  addons: [
                    ...invoice.addons.map((addon) => ({ label: addon.label, description: addon.description ?? "", amount: addon.unitAmount.toString(), qty: addon.qty })),
                    ...invoice.items.flatMap((item) => item.addons.map((addon) => ({ label: addon.label, description: addon.description ?? "", amount: addon.unitAmount.toString(), qty: addon.qty }))),
                  ],
                  items: invoice.items.map((item) => ({
                    purchaseOrderItemId: item.purchaseOrderItemId ?? "",
                    productName: item.productName ?? "",
                    description: item.description,
                    size: item.size,
                    sleeveLength: item.sleeveLength,
                    quantity: item.quantity,
                    unitPrice: item.unitPrice.toString(),
                    discountType: item.discountType,
                    discountPercent: item.discountPercent?.toString() ?? "0",
                    discountNominal: item.discountAmount?.toString() ?? "0",
                  })),
                };
                return (
                  <section key={`${invoice.id}-${invoice.version}`} aria-labelledby={`invoice-${invoice.id}`} className="min-w-0 rounded-lg border p-4">
                    <InvoiceWorkflowSection
                      opportunityId={opportunity.id}
                      invoiceId={invoice.id}
                      invoiceVersion={invoice.version}
                      invoiceStatus={invoice.status}
                      title={`${invoice.invoiceNo} · ${documentRevisionLabel(invoice.revision)}`}
                      description={`Berdasarkan ${invoiceSourcePo?.purchaseOrderNo ?? "PO"} · Dibuat ${formatDate(invoice.createdAt, true)}`}
                      canOperate={canOperate}
                      canCancel={canCancelDocuments}
                      cancelBlockedReason={invoiceSettledPaymentCount(invoice) > 0 ? "Pembayaran DP/Lunas sudah masuk. Invoice yang sudah dibayar tidak dapat dibatalkan." : null}
                      inNegotiation={inNegotiation}
                      purchaseOrder={editableInvoicePo}
                      hasSalesOrder={invoice.salesOrder?.status === "ACTIVE"}
                      hasCancelledSalesOrder={invoice.salesOrder?.status === "CANCELLED"}
                      hasNewerActiveRevision={hasNewerActiveRevision}
                      draftValues={invoiceDraftValues}
                      salesOrderHref={invoice.salesOrder ? `/sales-orders/${invoice.salesOrder.id}` : undefined}
                      salesOrderLabel={invoice.salesOrder ? `Lihat ${invoice.salesOrder.salesOrderNo}${invoice.salesOrder.status === "CANCELLED" ? " (dibatalkan)" : ""}` : undefined}
                      receipts={invoiceReceipts}
                      paymentMethodOptions={paymentMethodOptions}
                    >
                      <InvoiceSnapshot invoice={invoice} />
                    </InvoiceWorkflowSection>
                  </section>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>

        <Card id="complete-deal">
          <CardHeader>
            <CardTitle>Deal dan Sales Order</CardTitle>
            <CardDescription>Periksa kesiapan dokumen sebelum Admin mengonfirmasi pembayaran dan membentuk Sales Order.</CardDescription>
          </CardHeader>
          <CardContent className="flex min-w-0 max-w-full flex-col gap-6">
            {opportunity.stage === "DEAL" ? (
              <Alert>
                <AlertTitle>Peluang sudah Deal</AlertTitle>
                <AlertDescription>Sales Order yang terbentuk tersedia pada ringkasan di bawah.</AlertDescription>
              </Alert>
            ) : opportunity.stage === "LOST" ? (
              <Alert>
                <AlertTitle>Peluang berstatus Lost</AlertTitle>
                <AlertDescription>Proses Deal tidak tersedia karena peluang telah dibatalkan.</AlertDescription>
              </Alert>
            ) : !inNegotiation ? (
              <Alert>
                <AlertTitle>Negosiasi belum dimulai</AlertTitle>
                <AlertDescription>Pindahkan peluang ke Negosiasi sebelum menyusun PO, invoice, dan pembayaran.</AlertDescription>
              </Alert>
            ) : scheduledPayment ? (
              <Alert variant="success">
                <AlertTitle>Jadwal pembayaran sudah tersimpan</AlertTitle>
                <AlertDescription>Pembayaran awal {scheduledPayment.kind === "LUNAS" ? "Lunas" : scheduledPayment.kind === "DEPOSIT" ? "Deposit" : "DP"} sudah dijadwalkan. Catat pembayaran awal dari Detail Invoice untuk membentuk Sales Order dan Work Order.</AlertDescription>
              </Alert>
            ) : readyForDeal ? (
              <Alert>
                <AlertTitle>Jadwal pembayaran belum tersedia</AlertTitle>
                <AlertDescription>Invoice ini terbit tanpa jadwal pembayaran. Jadwal DP/Lunas disimpan bersama draft invoice melalui satu tombol simpan sebelum diterbitkan.</AlertDescription>
              </Alert>
            ) : (
              <Alert>
                <AlertTitle>Dokumen belum lengkap</AlertTitle>
                <AlertDescription>
                  PO harus berstatus Disepakati dan invoice terkait harus berstatus Terbit. Saat ini PO: {poTabStatus}; invoice: {invoiceTabStatus}.
                </AlertDescription>
              </Alert>
            )}
            {opportunity.salesOrders.length ? (
              <section aria-labelledby="deal-sales-orders" className="flex flex-col gap-3">
                <div>
                  <h3 id="deal-sales-orders" className="font-medium">Sales Order terbentuk</h3>
                  <p className="mt-1 text-sm text-muted-foreground">Buka dokumen untuk melihat pembayaran dan progres order.</p>
                </div>
                {opportunity.salesOrders.map((order) => (
                  <div key={order.id} className="flex flex-col gap-3 rounded-lg border p-4 sm:flex-row sm:items-center sm:justify-between">
                    <div className="min-w-0">
                      <Link href={`/sales-orders/${order.id}`} className="font-mono text-sm font-medium underline-offset-4 hover:underline focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                        {order.salesOrderNo}
                      </Link>
                      <p className="mt-1 text-xs text-muted-foreground">{formatCurrency(order.total)} · {order.payment?.kind ?? "-"}</p>
                    </div>
                    <SalesOrderStatusBadge status={order.status} />
                  </div>
                ))}
              </section>
            ) : null}
          </CardContent>
        </Card>
      </OpportunityProcessPanel>

      <OpportunityProcessPanel value="aktivitas">
        <DocumentRevisionHistory
          items={documentHistory.items}
          total={documentHistory.total}
          page={documentHistory.page}
          pageCount={documentHistory.pageCount}
          documents={documentHistory.documents}
          documentId={documentHistory.documentId}
          pathname={`/crm/peluang/${opportunity.id}`}
        />
      </OpportunityProcessPanel>
    </OpportunityProcessTabs>
  );
}

function PurchaseOrderSnapshot({ purchaseOrder }: { purchaseOrder: OpportunityDetail["purchaseOrders"][number] }) {
  const total = purchaseOrder.sizes.reduce((sum, item) => sum + item.quantity, 0);
  const isAccessory = purchaseOrder.garmentType === "AKSESORI";
  const sizeNames = [...new Set(purchaseOrder.sizes.map((item) => item.size))];
  const hasRosterJabatan = purchaseOrder.rosterEntries.some((entry) => entry.jabatan?.trim());
  // Tabel snapshot menggabungkan semua produk: satu label dipakai bila semua produk
  // berlabel sama, selain itu label generik (PDF per produk tetap memakai label masing-masing).
  const rosterExtraLabels = [...new Set(purchaseOrder.items.filter((item) => purchaseOrder.rosterEntries.some((entry) => entry.itemId === item.id)).map((item) => effectiveRosterExtraLabel(item.rosterExtraLabel)))];
  const rosterExtraLabel = rosterExtraLabels.length === 1 ? rosterExtraLabels[0] : effectiveRosterExtraLabel(null);
  return (
    <div className="flex flex-col gap-4">
      <dl className="grid gap-3 text-sm sm:grid-cols-2">
        <div><dt className="text-xs text-muted-foreground">Status</dt><dd className="mt-1">{PURCHASE_ORDER_STATUS_LABEL[purchaseOrder.status]}</dd></div>
        <div><dt className="text-xs text-muted-foreground">Jenis pakaian</dt><dd className="mt-1">{purchaseOrder.garmentType ? GARMENT_TYPE_LABEL[purchaseOrder.garmentType] : "-"}</dd></div>
        <div><dt className="text-xs text-muted-foreground">Kategori</dt><dd className="mt-1">{purchaseOrder.productCategory?.name ?? "-"}</dd></div>
        <div><dt className="text-xs text-muted-foreground">Instansi</dt><dd className="mt-1">{purchaseOrder.instansi ?? "-"}</dd></div>
        <div><dt className="text-xs text-muted-foreground">Pola</dt><dd className="mt-1">{purchaseOrder.items.length ? purchaseOrder.items.map((poItem) => `${poItem.name}: ${poItem.pola ?? purchaseOrder.pola ?? "-"}`).join(" · ") : purchaseOrder.pola ?? purchaseOrder.productName ?? "-"}</dd></div>
        <div><dt className="text-xs text-muted-foreground">Bahan</dt><dd className="mt-1">{purchaseOrder.material}</dd></div>
        <div><dt className="text-xs text-muted-foreground">Warna dasar</dt><dd className="mt-1">{purchaseOrder.items.length ? purchaseOrder.items.map((poItem) => `${poItem.name}: ${poItem.baseColor ?? purchaseOrder.baseColor ?? purchaseOrder.color ?? "-"}`).join(" · ") : purchaseOrder.baseColor ?? purchaseOrder.color ?? "-"}</dd></div>
        <div><dt className="text-xs text-muted-foreground">Warna variasi</dt><dd className="mt-1">{purchaseOrder.items.length ? purchaseOrder.items.map((poItem) => `${poItem.name}: ${poItem.variationColor ?? "-"}`).join(" · ") : purchaseOrder.variationColor ?? "-"}</dd></div>
        <div><dt className="text-xs text-muted-foreground">Deposit</dt><dd className="mt-1">{purchaseOrder.depositRequired ? "Perlu deposit" : "Tanpa deposit"}</dd></div>
        <div><dt className="text-xs text-muted-foreground">Metode dekorasi</dt><dd className="mt-1">{purchaseOrder.items.length ? purchaseOrder.items.map((poItem) => `${poItem.name}: ${decorationMethodsLabel(poItem.decorationMethods)}`).join(" · ") : decorationMethodsLabel(purchaseOrder.decorationMethods.length ? purchaseOrder.decorationMethods : (purchaseOrder.decorationMethod ? [purchaseOrder.decorationMethod] : []))}</dd></div>
        <div><dt className="text-xs text-muted-foreground">Deadline PO per produk</dt><dd className="mt-1">{purchaseOrder.items.length ? purchaseOrder.items.map((poItem) => `${poItem.name}: ${formatDate(poItem.deadline)}`).join(" · ") : formatDate(purchaseOrder.deadline)}</dd></div>
        <div><dt className="text-xs text-muted-foreground">Total jumlah</dt><dd className="mt-1 font-mono">{total}</dd></div>
        <div className="sm:col-span-2"><dt className="text-xs text-muted-foreground">Catatan desain</dt><dd className="mt-1 whitespace-pre-wrap">{purchaseOrder.designNotes ?? "-"}</dd></div>
        <div className="sm:col-span-2"><dt className="text-xs text-muted-foreground">Catatan lain</dt><dd className="mt-1 whitespace-pre-wrap">{purchaseOrder.notes ?? "-"}</dd></div>
      </dl>
      {purchaseOrder.items.length > 1 ? (
        <div className="flex flex-col gap-4">
          {purchaseOrder.items.map((poItem) => {
            const itemSizes = purchaseOrder.sizes.filter((row) => row.itemId === poItem.id);
            const itemSizeNames = [...new Set(itemSizes.map((row) => row.size))];
            const itemTotal = itemSizes.reduce((sum, row) => sum + row.quantity, 0);
            const itemIsAccessory = (poItem.garmentType ?? purchaseOrder.garmentType) === "AKSESORI";
            return (
              <div key={poItem.id} className="rounded-lg border-2 border-primary/25 bg-primary/[0.04] p-3">
                <div className="mb-3 flex flex-wrap items-center gap-2">
                  <span className="rounded-full bg-primary px-3 py-1 text-xs font-semibold text-primary-foreground">{poItem.name}</span>
                  <span className="text-xs text-muted-foreground">{decorationMethodsLabel(poItem.decorationMethods)} · Warna {poItem.baseColor ?? purchaseOrder.baseColor ?? purchaseOrder.color ?? "-"}{poItem.variationColor ? ` / ${poItem.variationColor}` : ""} · Deadline {formatDate(poItem.deadline)} · Total {itemTotal.toLocaleString("id-ID")}</span>
                </div>
                {itemIsAccessory ? (
                  <p className="text-sm">Jumlah produk: <span className="font-mono">{itemTotal.toLocaleString("id-ID")}</span></p>
                ) : (
                <Table containerClassName="rounded-lg border">
                  <TableHeader><TableRow><TableHead>Model</TableHead>{itemSizeNames.map((size) => <TableHead key={size} className="text-center">{size}</TableHead>)}<TableHead className="text-right">Total</TableHead></TableRow></TableHeader>
                  <TableBody>{(["PENDEK", "PANJANG"] as const).map((sleeve) => { const rows = itemSizes.filter((row) => row.sleeveLength === sleeve); return <TableRow key={sleeve}><TableCell>{sleeve === "PENDEK" ? "Pendek" : "Panjang"}</TableCell>{itemSizeNames.map((size) => <TableCell key={size} className="text-center font-mono">{rows.find((row) => row.size === size)?.quantity ?? 0}</TableCell>)}<TableCell className={numericCellClass(rows.reduce((sum, row) => sum + row.quantity, 0), "text-right font-mono")}>{rows.reduce((sum, row) => sum + row.quantity, 0)}</TableCell></TableRow>; })}</TableBody>
                </Table>
                )}
              </div>
            );
          })}
        </div>
      ) : isAccessory ? (
        <dl className="grid gap-3 text-sm sm:grid-cols-2">
          <div><dt className="text-xs text-muted-foreground">Jumlah produk</dt><dd className="mt-1 font-mono">{total.toLocaleString("id-ID")}</dd></div>
        </dl>
      ) : (
      <Table containerClassName="rounded-lg border">
        <TableHeader><TableRow><TableHead>Model</TableHead>{sizeNames.map((size) => <TableHead key={size} className="text-center">{size}</TableHead>)}<TableHead className="text-right">Total</TableHead></TableRow></TableHeader>
        <TableBody>{(["PENDEK", "PANJANG"] as const).map((sleeve) => { const rows = purchaseOrder.sizes.filter((item) => item.sleeveLength === sleeve); return <TableRow key={sleeve}><TableCell>{sleeve === "PENDEK" ? "Pendek" : "Panjang"}</TableCell>{sizeNames.map((size) => <TableCell key={size} className="text-center font-mono">{rows.find((item) => item.size === size)?.quantity ?? 0}</TableCell>)}<TableCell className={numericCellClass(rows.reduce((sum, item) => sum + item.quantity, 0), "text-right font-mono")}>{rows.reduce((sum, item) => sum + item.quantity, 0)}</TableCell></TableRow>; })}</TableBody>
      </Table>
      )}
      {purchaseOrder.rosterEntries.length ? <div><p className="mb-2 text-sm font-medium">Roster pemakai ({purchaseOrder.rosterEntries.length})</p><Table containerClassName="max-h-96 rounded-lg border"><TableHeader><TableRow><TableHead>ID</TableHead><TableHead>Nama</TableHead>{hasRosterJabatan ? <TableHead className="text-center">{rosterExtraLabel}</TableHead> : null}{purchaseOrder.items.length > 1 ? <TableHead>Produk</TableHead> : null}<TableHead>Ukuran</TableHead><TableHead>Lengan</TableHead></TableRow></TableHeader><TableBody>{purchaseOrder.rosterEntries.slice(0, 50).map((entry) => <TableRow key={entry.id}><TableCell className="font-mono">{entry.memberId}</TableCell><TableCell>{entry.name}</TableCell>{hasRosterJabatan ? <TableCell className="text-center">{entry.jabatan?.trim() || "-"}</TableCell> : null}{purchaseOrder.items.length > 1 ? <TableCell>{purchaseOrder.items.find((poItem) => poItem.id === entry.itemId)?.name ?? "-"}</TableCell> : null}<TableCell>{entry.size}</TableCell><TableCell>{entry.sleeveLength === "PENDEK" ? "Pendek" : "Panjang"}</TableCell></TableRow>)}</TableBody></Table>{purchaseOrder.rosterEntries.length > 50 ? <p className="mt-2 text-xs text-muted-foreground">Menampilkan 50 baris pertama. Seluruh roster tersedia di PDF PO.</p> : null}</div> : null}
      {purchaseOrder.attachments.length ? (
        <div className="grid gap-2 sm:grid-cols-2">
          {purchaseOrder.attachments.map((attachment) => (
            <Button
              key={attachment.id}
              size="sm"
              variant="outline"
              className="h-auto min-h-9 max-w-full shrink justify-start whitespace-normal py-2 text-left leading-5"
              render={<a href={`/api/crm/purchase-order/${purchaseOrder.id}/attachments/${attachment.id}`} download />}
              nativeButton={false}
            >
              <Paperclip data-icon="inline-start" aria-hidden="true" />
              <span className="min-w-0">{attachment.originalName}</span>
            </Button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function InvoiceSnapshot({ invoice }: { invoice: OpportunityDetail["invoices"][number] }) {
  // Dokumen lama menyimpan Add On di baris; invoice baru di level invoice.
  // Keduanya ditampilkan sebagai satu section Add On SETELAH semua produk.
  const addons = [...invoice.addons, ...invoice.items.flatMap((item) => item.addons)];
  // Data yang diisi saat invoice dibuat ditampilkan langsung agar admin tidak perlu
  // membuka "Buat versi revisi" hanya untuk melihat jadwal dan jatuh tempo.
  // Setelah invoice final, jadwal pindah dari pendingPayment ke pembayaran Sales Order.
  const pendingSchedule = invoice.pendingPayment;
  const salesOrderPayment = invoice.salesOrder?.payment ?? null;
  const paymentKind = pendingSchedule?.kind ?? salesOrderPayment?.kind ?? null;
  const initialAmount = pendingSchedule?.initialAmount ?? salesOrderPayment?.initialAmount ?? null;
  const initialDueAt = pendingSchedule?.initialDueAt ?? salesOrderPayment?.initialDueAt ?? null;
  const scheduleTerms = pendingSchedule?.terms ?? salesOrderPayment?.terms ?? [];
  const discountValue = Number(invoice.discountValue.toString());
  const totalDiscount = Number(invoice.totalDiscount.toString());
  const taxPercent = Number(invoice.taxPercent?.toString() ?? 0);
  const taxAmount = Number(invoice.taxAmount.toString());
  const discountText = totalDiscount > 0
    ? `${invoice.discountType === "NOMINAL" ? "Nominal" : "Persen"} ${invoice.discountType === "NOMINAL" ? formatCurrency(invoice.discountNominal) : `${discountValue.toLocaleString("id-ID")}%`} · ${formatCurrency(invoice.totalDiscount)}`
    : "Tidak ada";
  return (
    <div className="flex flex-col gap-4">
      <Table className="min-w-[42rem] table-fixed">
        <colgroup>
          <col className="w-[24%]" />
          <col className="w-[30%]" />
          <col className="w-[10%]" />
          <col className="w-[12%]" />
          <col className="w-[12%]" />
          <col className="w-[12%]" />
        </colgroup>
        <TableHeader><TableRow><TableHead>Produk</TableHead><TableHead>Deskripsi</TableHead><TableHead className="text-center">Qty</TableHead><TableHead>Harga</TableHead><TableHead className="text-left">Diskon</TableHead><TableHead className="text-right">Jumlah</TableHead></TableRow></TableHeader>
        <TableBody>
          {invoice.items.map((item) => {
            const legacyAddonTotal = item.addons.reduce((sum, addon) => sum + Number(addon.unitAmount.toString()) * addon.qty, 0);
            return <TableRow key={item.id}><TableCell className="whitespace-normal">{item.productName ?? "Produk"}</TableCell><TableCell className="whitespace-normal">{item.description || "-"}</TableCell><TableCell className={numericCellClass(item.quantity, "text-center font-mono")}>{item.quantity}</TableCell><TableCell className={numericCellClass(item.unitPrice, "text-left font-mono")}>{formatCurrency(item.unitPrice)}</TableCell><TableCell className="text-left font-mono">{formatCurrency(item.discountAmount)}</TableCell><TableCell className={numericCellClass(Number(item.subtotal.toString()) - legacyAddonTotal, "text-right font-mono")}>{formatCurrency(Number(item.subtotal.toString()) - legacyAddonTotal)}</TableCell></TableRow>;
          })}
          {addons.length ? <>
            <TableRow className="bg-info-surface hover:bg-info-surface">
              <TableCell colSpan={6} className="border-t-2 border-info/20 px-2 py-2.5">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant="info">Add On</Badge>
                  <span className="text-xs text-info-surface-foreground">Item tambahan di luar produk</span>
                </div>
              </TableCell>
            </TableRow>
            {addons.map((addon, index) => <TableRow key={`${addon.label}-${index}`} className="bg-info-surface/40 hover:bg-info-surface/60"><TableCell className="whitespace-normal">{addon.label}</TableCell><TableCell className="whitespace-normal">{addon.description?.trim() || "-"}</TableCell><TableCell className={numericCellClass(addon.qty, "text-center font-mono")}>{addon.qty}</TableCell><TableCell className={numericCellClass(addon.unitAmount, "text-left font-mono")}>{formatCurrency(addon.unitAmount)}</TableCell><TableCell className="text-left font-mono">-</TableCell><TableCell className={numericCellClass(Number(addon.unitAmount.toString()) * addon.qty, "text-right font-mono")}>{formatCurrency(Number(addon.unitAmount.toString()) * addon.qty)}</TableCell></TableRow>)}
          </> : null}
        </TableBody>
      </Table>
      <dl className="ml-auto grid w-full max-w-xs gap-2 text-sm">
        <div className="flex justify-between gap-4"><dt className="text-muted-foreground">Subtotal</dt><dd className="font-mono">{formatCurrency(invoice.subtotal)}</dd></div>
        <div className="flex justify-between gap-4"><dt className="text-muted-foreground">Diskon</dt><dd className="font-mono">{formatCurrency(invoice.totalDiscount)}</dd></div>
        <div className="flex justify-between gap-4 border-t pt-2 font-medium"><dt>Total</dt><dd className="font-mono">{formatCurrency(invoice.total)}</dd></div>
      </dl>
      <div className="rounded-lg border bg-muted/20 p-4">
        <p className="text-sm font-medium">Informasi invoice</p>
        <dl className="mt-3 grid gap-3 text-sm sm:grid-cols-2 xl:grid-cols-3">
          <div><dt className="text-xs text-muted-foreground">Status</dt><dd className="mt-1">{INVOICE_STATUS_LABEL[invoice.status]}</dd></div>
          <div><dt className="text-xs text-muted-foreground">Tgl. jatuh tempo</dt><dd className="mt-1">{formatDate(invoice.dueAt)}</dd></div>
          <div><dt className="text-xs text-muted-foreground">Jenis pembayaran</dt><dd className="mt-1">{paymentKind ? PAYMENT_KIND_LABEL[paymentKind] : "Belum diatur"}</dd></div>
          <div><dt className="text-xs text-muted-foreground">Diterbitkan</dt><dd className="mt-1">{formatDate(invoice.issuedAt, true)}</dd></div>
          <div><dt className="text-xs text-muted-foreground">Diskon total</dt><dd className="mt-1">{discountText}</dd></div>
          <div><dt className="text-xs text-muted-foreground">Pajak</dt><dd className="mt-1">{taxPercent > 0 ? `${taxPercent.toLocaleString("id-ID")}% · ${formatCurrency(taxAmount)}` : "Tidak ada"}</dd></div>
          <div className="sm:col-span-2 xl:col-span-3">
            <dt className="text-xs text-muted-foreground">Jadwal pembayaran</dt>
            <dd className="mt-1">
              {initialAmount !== null ? (
                <div className="flex flex-col gap-1">
                  <span>{paymentKind === "LUNAS" ? "Pelunasan" : "Pembayaran awal"}: <strong className="font-mono">{formatCurrency(initialAmount)}</strong>{initialDueAt ? ` · deadline ${formatDate(initialDueAt)}` : " · tanpa deadline"}</span>
                  {scheduleTerms.length ? (
                    <ul className="flex flex-col gap-1">
                      {scheduleTerms.map((term) => (
                        <li key={term.position}>Termin {term.position + 1}: <span className="font-mono">{formatCurrency(term.amount)}</span> · {term.dueAt ? `jatuh tempo ${formatDate(term.dueAt)}` : "tanpa deadline"}</li>
                      ))}
                    </ul>
                  ) : (
                    <span>Sisa tagihan dibayar penuh pada jatuh tempo.</span>
                  )}
                </div>
              ) : "Belum diatur"}
            </dd>
          </div>
          {invoice.notes ? <div className="sm:col-span-2 xl:col-span-3"><dt className="text-xs text-muted-foreground">Catatan</dt><dd className="mt-1 whitespace-pre-wrap">{invoice.notes}</dd></div> : null}
        </dl>
      </div>
    </div>
  );
}
