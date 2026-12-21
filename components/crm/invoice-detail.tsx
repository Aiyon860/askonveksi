"use client";

import { Check, Pencil, X } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type FormEvent, useActionState, useCallback, useEffect, useState, useTransition } from "react";

import { editInvoicePaymentTransactionAction, payInvoicePaymentTermAction, payPendingInitialPaymentAction, updateInvoiceInitialAmountAction, updateInvoicePaymentScheduleAction, voidInvoicePaymentTransactionAction } from "@/app/actions/crm";
import { invoiceDetailAction } from "@/app/actions/crm-details";
import { DocumentDetailTrigger } from "@/components/crm/document-detail-trigger";
import { FilePicker } from "@/components/file-picker";
import { MoneyInput } from "@/components/money-input";
import { PaymentProofPreview } from "@/components/payment-proof-preview";
import { InvoiceStatusBadge } from "@/components/status-badge";
import { DocumentPrintButton } from "@/components/crm/document-print-button";
import { InvoiceDeliveryActions } from "@/components/crm/invoice-delivery-actions";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { formatInvoiceCurrency, formatDate, toDateTimeLocalValue } from "@/lib/crm/format";
import { numericCellClass } from "@/lib/table-alignment";

type Detail = Awaited<ReturnType<typeof invoiceDetailAction>>;
type Payment = NonNullable<NonNullable<Detail>["salesOrder"]>;
type PendingPayment = NonNullable<NonNullable<Detail>["pendingPayment"]>;
type InvoiceDeposit = NonNullable<NonNullable<Detail>["purchaseOrder"]["deposit"]>;

export function InvoiceDetail({ id, children, triggerClassName, triggerVariant }: { id: string; children: React.ReactNode; triggerClassName?: string; triggerVariant?: "preview" | "table-row" }) {
  const router = useRouter();
  const [, startTransition] = useTransition();
  const [open, setOpen] = useState(false);
  const [detail, setDetail] = useState<Detail>();
  const [error, setError] = useState(false);

  // Identitas harus stabil: form pembayaran memanggil `onRecorded` dari useEffect, sehingga
  // fungsi yang dibuat ulang tiap render memicu pemuatan detail berulang tanpa henti.
  const loadDetail = useCallback(async () => {
    try {
      setDetail(await invoiceDetailAction(id));
      setError(false);
    } catch {
      setError(true);
    }
  }, [id]);

  // Catat pembayaran mengubah kolom status pada tabel CRM > Invoice, bukan hanya isi dialog.
  const reloadAfterMutation = useCallback(async () => {
    await loadDetail();
    startTransition(() => router.refresh());
  }, [loadDetail, router, startTransition]);

  function showDetail() {
    setOpen(true);
    if (!detail) void loadDetail();
  }

  // Kwitansi dibuat per pembayaran; tombolnya diletakkan di footer dialog (sebelum Lihat PDF).
  const receipts = detail?.salesOrder
    ? [
        ...(detail.salesOrder.initialTransaction ? [{ id: detail.salesOrder.initialTransaction.id, label: "Lihat Kwitansi" }] : []),
        ...detail.salesOrder.terms.flatMap((term) => (term.transaction ? [{ id: term.transaction.id, label: `Lihat Kwitansi Termin ${term.position + 1}` }] : [])),
      ]
    : [];
  // Add On baru berada di level invoice; dokumen lama masih menyimpannya per baris.
  const addons = detail ? [...detail.addons, ...detail.items.flatMap((item) => item.addons)] : [];

  return <>
    <DocumentDetailTrigger className={triggerClassName} onActivate={showDetail} variant={triggerVariant}>{children}</DocumentDetailTrigger>
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] min-w-0 overflow-x-hidden overflow-y-auto sm:max-w-5xl [&>*]:min-w-0">
        <DialogHeader><DialogTitle>Detail invoice</DialogTitle><DialogDescription>Nilai tagihan, jadwal pembayaran, dan status pelunasan.</DialogDescription></DialogHeader>
        {!detail && !error ? <div className="flex items-center justify-center gap-2 py-12" role="status"><Spinner /> Memuat detail...</div> : null}
        {error || detail === null ? <p className="py-8 text-center text-sm text-muted-foreground">Detail invoice tidak dapat dimuat.</p> : null}
        {detail ? <div className="flex min-w-0 flex-col gap-5">
          <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <Info label="No. Invoice" value={detail.invoiceNo} mono /><Info label="No. PO" value={detail.purchaseOrder.purchaseOrderNo} mono />
            <div><dt className="text-xs text-muted-foreground">Status</dt><dd className="mt-1"><InvoiceStatusBadge status={detail.status} /></dd></div>
            <Info label="Customer" value={detail.opportunity.customer.name ?? detail.snapshotCustomerName ?? detail.snapshotCompanyName} /><Info label="Tanggal dibuat" value={formatDate(detail.createdAt)} />
            {detail.pendingPayment || detail.salesOrder ? (() => {
              const deadline = detail.pendingPayment?.initialDueAt ?? detail.salesOrder?.initialDueAt ?? null;
              const deadlineText = deadline ? formatDate(deadline) : detail.dueAt ? `Ikut jatuh tempo (${formatDate(detail.dueAt)})` : "Belum diatur";
              return <Info label={`Deadline ${detail.pendingPayment?.kind ?? detail.salesOrder?.kind}`} value={deadlineText} />;
            })() : null}
          </dl>
          <Table className="min-w-[42rem] table-fixed">
            <colgroup>
              <col className="w-[24%]" />
              <col className="w-[28%]" />
              <col className="w-[8%]" />
              <col className="w-[13%]" />
              <col className="w-[14%]" />
              <col className="w-[13%]" />
            </colgroup>
            <TableHeader><TableRow><TableHead>Produk</TableHead><TableHead>Deskripsi</TableHead><TableHead className="text-right">Qty</TableHead><TableHead className="text-right">Harga</TableHead><TableHead className="text-right">Diskon</TableHead><TableHead className="text-right">Subtotal</TableHead></TableRow></TableHeader>
            <TableBody>
              {detail.items.map((item) => {
                const legacyAddonTotal = item.addons.reduce((sum, addon) => sum + Number(addon.unitAmount) * addon.qty, 0);
                return <TableRow key={item.id}><TableCell className="whitespace-normal font-medium">{item.productName ?? "-"}</TableCell><TableCell className="whitespace-normal">{item.description || "-"}</TableCell><TableCell className={numericCellClass(item.quantity, "text-right font-mono tabular-nums")}>{item.quantity}</TableCell><TableCell className={numericCellClass(item.unitPrice, "text-right tabular-nums")}>{formatInvoiceCurrency(item.unitPrice)}</TableCell><TableCell className={numericCellClass(item.discountAmount, "text-right tabular-nums")}><DiscountCell item={item} /></TableCell><TableCell className={numericCellClass(Number(item.subtotal) - legacyAddonTotal, "text-right tabular-nums")}>{formatInvoiceCurrency(Number(item.subtotal) - legacyAddonTotal)}</TableCell></TableRow>;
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
                {addons.map((addon, index) => <TableRow key={`${addon.label}-${index}`} className="bg-info-surface/40 hover:bg-info-surface/60"><TableCell className="whitespace-normal font-medium">{addon.label}</TableCell><TableCell className="whitespace-normal">{addon.description?.trim() || "-"}</TableCell><TableCell className={numericCellClass(addon.qty, "text-right font-mono tabular-nums")}>{addon.qty}</TableCell><TableCell className={numericCellClass(addon.unitAmount, "text-right tabular-nums")}>{formatInvoiceCurrency(addon.unitAmount)}</TableCell><TableCell className={numericCellClass(null, "text-right tabular-nums")}>-</TableCell><TableCell className={numericCellClass(Number(addon.unitAmount) * addon.qty, "text-right tabular-nums")}>{formatInvoiceCurrency(Number(addon.unitAmount) * addon.qty)}</TableCell></TableRow>)}
              </> : null}
            </TableBody>
          </Table>
          <dl className="ml-auto grid w-full gap-2 sm:max-w-xs"><Total label="Subtotal" value={formatInvoiceCurrency(detail.subtotal)} /><Total label="Diskon" value={formatInvoiceCurrency(detail.totalDiscount ?? "0")} />{Number(detail.taxPercent) ? <Total label={`Pajak (${Number(detail.taxPercent)}%)`} value={formatInvoiceCurrency(detail.taxAmount ?? "0")} /> : null}<Total label="Deposit" value={formatInvoiceCurrency(detail.purchaseOrder.depositAmount ?? "0")} /><Total label="Total" value={formatInvoiceCurrency(detail.total)} strong /></dl>
          {detail.salesOrder ? <PaymentSummary payment={detail.salesOrder} deposit={detail.purchaseOrder.deposit} invoiceId={detail.id} purchaseOrderId={detail.purchaseOrderId} initialDueAt={detail.salesOrder.initialDueAt} collectible={Math.max(0, Number(detail.total) - Number(detail.purchaseOrder.depositAmount ?? 0)).toString()} methods={detail.paymentMethods} canRecord={detail.canRecordPayment} onRecorded={reloadAfterMutation} /> : null}
          {!detail.salesOrder && detail.pendingPayment ? <PendingPaymentSummary invoiceId={detail.id} payment={detail.pendingPayment} collectible={Math.max(0, Number(detail.total) - Number(detail.purchaseOrder.depositAmount ?? 0)).toString()} methods={detail.paymentMethods} canRecord={detail.canRecordPayment && detail.status === "ISSUED"} issued={detail.status === "ISSUED"} productionDeadline={detail.purchaseOrder.deadline} onRecorded={reloadAfterMutation} /> : null}
          {!detail.salesOrder && !detail.pendingPayment ? <section className="rounded-lg border bg-muted/30 p-3 text-sm" aria-label="Status jadwal pembayaran"><Badge variant="secondary">Jadwal pembayaran belum diatur</Badge><p className="mt-2 text-muted-foreground">Atur jadwal pembayaran (DP/Lunas) dari tab Invoice sebelum invoice diterbitkan; tgl. jatuh tempo dan deadline diisi manual pada form draft.</p></section> : null}
          {detail.notes ? <Info label="Catatan" value={detail.notes} /> : null}
        </div> : null}
        {detail ? <DialogFooter className="flex-wrap"><DocumentPrintButton href={`/api/crm/invoice/${detail.id}/pdf`} label={`Print ${detail.invoiceNo}`} />{detail.status === "ISSUED" ? <InvoiceDeliveryActions invoiceId={detail.id} invoiceNo={detail.invoiceNo} receipts={receipts} /> : null}<Button nativeButton={false} render={<Link href={`/crm/peluang/${detail.opportunity.id}?tab=invoice`} />}>Kelola Invoice</Button></DialogFooter> : null}
      </DialogContent>
    </Dialog>
  </>;
}

function paymentKindLabel(kind: string) {
  return kind === "DP" ? "DP" : kind === "DEPOSIT" ? "Deposit" : kind === "LUNAS" ? "Lunas" : kind;
}

/** Satu hari penuh yang sudah lewat (pola yang sama dengan peringatan deadline di bawah). */
function isOverdue(dueAt: Date | string | null | undefined, unpaid: boolean) {
  if (!dueAt || !unpaid) return false;
  return new Date(dueAt).getTime() < new Date(new Date().toDateString()).getTime();
}

type DiscountItem = { discountPercent?: string | { toString(): string }; discountAmount?: string | { toString(): string } };

/** Nominal diskon baris (R6); persen ditampilkan terpisah supaya kolom sempit tidak meluber. */
function discountCellText(item: DiscountItem) {
  return Number(item.discountAmount ?? 0) > 0 ? formatInvoiceCurrency(item.discountAmount ?? "0") : "-";
}

/** Keterangan persen diskon baris, maks. dua desimal (mis. "6,67%"), kosong bila tanpa diskon. */
function discountCellPercent(item: DiscountItem) {
  const pct = Number(item.discountPercent ?? 0);
  if (!(Number(item.discountAmount ?? 0) > 0) || !(pct > 0)) return null;
  return `${new Intl.NumberFormat("id-ID", { maximumFractionDigits: 2 }).format(pct)}%`;
}

/** Sel diskon dua baris: nominal di atas, persen kecil di bawah (muat di kolom 14%). */
function DiscountCell({ item }: { item: DiscountItem }) {
  const percent = discountCellPercent(item);
  if (!percent) return <>{discountCellText(item)}</>;
  return <span className="flex flex-col items-end leading-tight"><span>{discountCellText(item)}</span><span className="text-xs text-muted-foreground">{percent}</span></span>;
}

/** Baris termin/DP yang terlambat diwarnai merah utuh: border + latar + teks deadline. */
const overdueRowClass = "border-destructive bg-destructive/10";

function PaymentSummary({ payment, deposit, invoiceId, purchaseOrderId, initialDueAt, collectible, methods, canRecord, onRecorded }: { payment: Payment; deposit: InvoiceDeposit | null; invoiceId: string; purchaseOrderId: string; initialDueAt: Date | null; collectible: string; methods: Array<{ id: string; name: string }>; canRecord: boolean; onRecorded: () => Promise<void> }) {
  const initialPaid = Boolean(payment.initialTransaction);
  // DP Rp 0: tidak ada pembayaran awal yang perlu dicatat — baris netral, tanpa peringatan telat (R7).
  const initialZero = !initialPaid && payment.kind === "DP" && Number(payment.initialAmount) === 0;
  const settled = Number(payment.outstandingAmount) <= 0;
  const statusLabel = settled ? "Lunas" : initialPaid ? paymentKindLabel(payment.kind) : "Belum Terbayar";
  const initialOverdue = isOverdue(initialDueAt, !initialPaid && !initialZero);
  return <section className="flex flex-col gap-3" aria-label="Pembayaran invoice">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h3 className="font-medium">Pembayaran</h3>
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant={settled ? "success" : "secondary"}>{statusLabel}</Badge>
        {canRecord ? <ScheduleEditButton invoiceId={invoiceId} kind={payment.kind} initialValueType={payment.initialValueType} initialValue={payment.initialValue} initialAmount={payment.initialAmount} collectible={collectible} initialDueAt={payment.initialDueAt} terms={payment.terms.map((term) => ({ id: term.id, position: term.position, amount: term.amount, dueAt: term.dueAt, paid: Boolean(term.transaction) }))} onSaved={onRecorded} /> : null}
      </div>
    </div>
    {deposit ? <DepositRow deposit={deposit} purchaseOrderId={purchaseOrderId} /> : null}
    <PaymentRow label={paymentKindLabel(payment.kind)} amount={payment.initialAmount} status={initialPaid} overdue={initialOverdue} neutral={initialZero ? "Tidak ada DP" : undefined} method={payment.initialTransaction?.paymentMethod?.name} transaction={payment.initialTransaction} salesOrderId={payment.id} methods={methods} canRecord={canRecord} onRecorded={onRecorded} />
    {payment.terms.map((term) => {
      const overdue = isOverdue(term.dueAt, !term.transaction);
      return <div key={term.id} className={`rounded-lg border p-3 text-sm${overdue ? ` ${overdueRowClass}` : ""}`}>
        <div className="flex flex-wrap items-center justify-between gap-3"><p className={`font-medium${overdue ? " text-destructive" : ""}`}>Termin {term.position + 1}</p><Badge variant={term.transaction ? "success" : overdue ? "destructive" : "secondary"}>{term.transaction ? "Sudah dibayar" : overdue ? "Terlambat" : "Belum dibayar"}</Badge></div>
        <dl className="mt-3 grid gap-2 sm:grid-cols-2"><Info label="Nominal" value={formatInvoiceCurrency(term.amount)} /><Info label={`Deadline Termin ${term.position + 1}`} value={formatDate(term.dueAt)} tone={overdue ? "destructive" : undefined} />{term.transaction ? <><Info label="Metode pembayaran" value={term.transaction.paymentMethod?.name ?? "-"} /><Info label="Dibayar pada" value={formatDate(term.transaction.paidAt, true)} /><Proof transaction={term.transaction} /></> : null}</dl>
        {!term.transaction && canRecord ? <InvoiceTermPaymentForm salesOrderId={payment.id} termId={term.id} methods={methods} onRecorded={onRecorded} /> : null}
        {term.transaction && canRecord ? <PaymentTransactionControls transaction={term.transaction} salesOrderId={payment.id} methods={methods} onRecorded={onRecorded} /> : null}
      </div>;
    })}
    <div className="flex items-center justify-between gap-4 rounded-lg bg-muted/50 p-3 text-sm"><span className="text-muted-foreground">Sisa pembayaran</span><strong className="font-mono tabular-nums">{formatInvoiceCurrency(payment.outstandingAmount)}</strong></div>
  </section>;
}

function PendingPaymentSummary({ invoiceId, payment, collectible, methods, canRecord, issued, productionDeadline, onRecorded }: { invoiceId: string; payment: PendingPayment; collectible: string; methods: Array<{ id: string; name: string }>; canRecord: boolean; issued: boolean; productionDeadline: Date | null; onRecorded: () => Promise<void> }) {
  // Deadline opsional: tanpa tanggal = tanpa batas, tanpa peringatan terlambat; draft belum menagih.
  const overdue = issued && isOverdue(payment.initialDueAt, true);
  const label = paymentKindLabel(payment.kind);
  return <section className="flex flex-col gap-3" aria-label="Jadwal pembayaran invoice">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h3 className="font-medium">Jadwal pembayaran</h3>
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant="secondary">{issued ? `Menunggu ${label}` : "Jadwal tersimpan"}</Badge>
        {canRecord ? <ScheduleEditButton invoiceId={invoiceId} kind={payment.kind} initialValueType={payment.initialValueType} initialValue={payment.initialValue} initialAmount={payment.initialAmount} collectible={collectible} initialDueAt={payment.initialDueAt} terms={payment.terms.map((term) => ({ id: term.id, position: term.position, amount: term.amount, dueAt: term.dueAt }))} onSaved={onRecorded} /> : null}
      </div>
    </div>
    {overdue ? <Alert variant="destructive"><AlertTitle>Deadline {label} terlewat</AlertTitle><AlertDescription>Belum ada pembayaran awal. Admin dapat menindaklanjuti atau menandai peluang Lost secara manual.</AlertDescription></Alert> : null}
    <div className={`rounded-lg border p-3 text-sm${overdue ? ` ${overdueRowClass}` : ""}`}><div className="flex flex-wrap items-center justify-between gap-3"><p className={`font-medium${overdue ? " text-destructive" : ""}`}>{label}</p><Badge variant={overdue ? "destructive" : "secondary"}>{overdue ? "Terlambat" : "Belum dibayar"}</Badge></div><dl className="mt-3 grid gap-2 sm:grid-cols-2"><EditableInitialAmount invoiceId={invoiceId} label={label} amount={payment.initialAmount} canEdit={canRecord && payment.kind !== "LUNAS"} onSaved={onRecorded} /><Info label={`Deadline ${label}`} value={payment.initialDueAt ? formatDate(payment.initialDueAt) : "Belum diatur"} tone={overdue ? "destructive" : undefined} /></dl>{canRecord ? <PendingInitialPaymentForm invoiceId={invoiceId} label={label} methods={methods} onRecorded={onRecorded} /> : null}</div>
    {payment.terms.map((term) => {
      const termOverdue = issued && isOverdue(term.dueAt, true);
      return <div key={term.id} className={`rounded-lg border p-3 text-sm${termOverdue ? ` ${overdueRowClass}` : ""}`}><div className="flex flex-wrap items-center justify-between gap-3"><p className={`font-medium${termOverdue ? " text-destructive" : ""}`}>Termin {term.position + 1}</p><Badge variant={termOverdue ? "destructive" : "secondary"}>{termOverdue ? "Terlambat" : "Belum dibayar"}</Badge></div><dl className="mt-3 grid gap-2 sm:grid-cols-2"><Info label="Nominal" value={formatInvoiceCurrency(term.amount)} /><Info label={`Deadline Termin ${term.position + 1}`} value={formatDate(term.dueAt)} tone={termOverdue ? "destructive" : undefined} /><Info label="Metode pembayaran" value="Dipilih saat pembayaran" /></dl>{productionDeadline && term.dueAt && term.dueAt > productionDeadline ? <p className="mt-3 text-xs text-muted-foreground">Melewati Deadline Produksi {formatDate(productionDeadline)}; produksi tetap berjalan setelah DP dan pengiriman menunggu lunas.</p> : null}</div>;
    })}
    <div className="flex items-center justify-between gap-4 rounded-lg bg-muted/50 p-3 text-sm"><span className="text-muted-foreground">Sisa pembayaran</span><strong className="font-mono tabular-nums">{formatInvoiceCurrency(payment.terms.reduce((sum, term) => sum + Number(term.amount), 0) + Number(payment.initialAmount))}</strong></div>
  </section>;
}

function jakartaMaxDateTimeLocal() {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jakarta", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }).formatToParts(new Date());
  const value = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  return `${value("year")}-${value("month")}-${value("day")}T${value("hour")}:${value("minute")}`;
}

function PendingInitialPaymentForm({ invoiceId, label, methods, onRecorded }: { invoiceId: string; label: string; methods: Array<{ id: string; name: string }>; onRecorded: () => Promise<void> }) {
  const [state, formAction, pending] = useActionState(payPendingInitialPaymentAction, { error: null, success: false });
  useEffect(() => { if (state.success) void onRecorded(); }, [onRecorded, state.success]);
  return <form action={formAction} className="mt-4 flex flex-col gap-3 border-t pt-3"><input type="hidden" name="invoiceId" value={invoiceId} /><div className="grid gap-3 sm:grid-cols-2"><Field><FieldLabel htmlFor="pending-payment-method" required>Metode pembayaran</FieldLabel><NativeSelect id="pending-payment-method" name="paymentMethodId" required defaultValue="" className="w-full"><NativeSelectOption value="" disabled>Pilih metode pembayaran</NativeSelectOption>{methods.map((method) => <NativeSelectOption key={method.id} value={method.id}>{method.name}</NativeSelectOption>)}</NativeSelect></Field><Field><FieldLabel htmlFor="pending-paid-at">Tanggal bayar</FieldLabel><Input id="pending-paid-at" name="paidAt" type="datetime-local" max={jakartaMaxDateTimeLocal()} /></Field></div><Field><FieldLabel>Bukti pembayaran</FieldLabel><FilePicker suppliedId="pending-payment-proof" /><p className="text-xs text-muted-foreground">Wajib untuk QRIS atau Bank.</p></Field>{state.error ? <Alert variant="destructive"><AlertTitle>Pembayaran belum tercatat</AlertTitle><AlertDescription>{state.error}</AlertDescription></Alert> : null}    <Button type="submit" className="self-start" disabled={pending}>{pending ? <Spinner data-icon="inline-start" /> : null}{pending ? "Mencatat..." : `Catat pembayaran ${label}`}</Button></form>;
}

/** Nominal DP di kartu jadwal: pensil → input + centang/silang, lalu simpan ke jadwal. */
function EditableInitialAmount({ invoiceId, label, amount, canEdit, onSaved }: { invoiceId: string; label: string; amount: string; canEdit: boolean; onSaved: () => Promise<void> }) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(amount);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formData = new FormData(event.currentTarget);
    setError(null);
    startTransition(async () => {
      const result = await updateInvoiceInitialAmountAction({ error: null, success: false }, formData);
      if (result.error) { setError(result.error); return; }
      setEditing(false);
      await onSaved();
    });
  }
  return <div>
    <dt className="text-xs text-muted-foreground">Nominal</dt>
    <dd className="mt-1">
      {editing ? <form onSubmit={handleSubmit} className="flex flex-wrap items-center gap-1.5">
        <input type="hidden" name="invoiceId" value={invoiceId} />
        <MoneyInput id={`initial-amount-${invoiceId}`} name="amount" min="0.01" step="0.01" required value={value} onChange={(event) => setValue(event.target.value)} aria-label={`Nominal ${label}`} className="h-8 w-40 font-mono tabular-nums" />
        <Button type="submit" size="icon-sm" aria-label={`Simpan nominal ${label}`} title="Simpan" disabled={pending}>{pending ? <Spinner /> : <Check aria-hidden="true" />}</Button>
        <Button type="button" size="icon-sm" variant="outline" aria-label={`Batal ubah nominal ${label}`} title="Batal" disabled={pending} onClick={() => { setEditing(false); setValue(amount); setError(null); }}><X aria-hidden="true" /></Button>
      </form> : <span className="flex flex-wrap items-center gap-1.5">
        <span className="font-mono tabular-nums">{formatInvoiceCurrency(amount)}</span>
        {canEdit ? <Button type="button" size="icon-sm" variant="ghost" aria-label={`Ubah nominal ${label}`} title={`Ubah nominal ${label}`} onClick={() => { setValue(amount); setError(null); setEditing(true); }}><Pencil aria-hidden="true" /></Button> : null}
      </span>}
    </dd>
    {editing && error ? <p className="mt-1 text-xs text-destructive" role="alert">{error}</p> : null}
  </div>;
}

/** Revisi nominal dan deadline jadwal pembayaran setelah invoice terbit. */
type EditableScheduleTerm = { id: string; position: number; amount: string; dueAt: Date | null; paid?: boolean };

function scheduleDateValue(value: Date | null) {
  return value ? value.toISOString().slice(0, 10) : "";
}

function ScheduleEditButton({ invoiceId, kind, initialValueType, initialValue, initialAmount, collectible, initialDueAt, terms, onSaved }: { invoiceId: string; kind: string; initialValueType: string; initialValue: string; initialAmount: string; collectible: string; initialDueAt: Date | null; terms: EditableScheduleTerm[]; onSaved: () => Promise<void> }) {
  const [open, setOpen] = useState(false);
  // Dialog dibuka sebagai child terpisah: state useActionState di-reset saat ditutup (unmount).
  const close = useCallback(() => setOpen(false), []);
  return <>
    <Button type="button" variant="outline" size="sm" onClick={() => setOpen(true)}>Ubah jadwal pembayaran</Button>
    {open ? <ScheduleEditDialog invoiceId={invoiceId} kind={kind} initialValueType={initialValueType} initialValue={initialValue} initialAmount={initialAmount} collectible={collectible} initialDueAt={initialDueAt} terms={terms} onSaved={onSaved} onClose={close} /> : null}
  </>;
}

function ScheduleEditDialog({ invoiceId, kind, initialValueType, initialValue, initialAmount, collectible, initialDueAt, terms, onSaved, onClose }: { invoiceId: string; kind: string; initialValueType: string; initialValue: string; initialAmount: string; collectible: string; initialDueAt: Date | null; terms: EditableScheduleTerm[]; onSaved: () => Promise<void>; onClose: () => void }) {
  const [state, formAction, pending] = useActionState(updateInvoicePaymentScheduleAction, { error: null, success: false });
  const isLunas = kind === "LUNAS";
  const [valueType, setValueType] = useState<"NOMINAL" | "PERCENTAGE">(() => (!isLunas && initialValueType === "PERCENTAGE" ? "PERCENTAGE" : "NOMINAL"));
  const [value, setValue] = useState(() => (!isLunas && initialValueType === "PERCENTAGE" ? initialValue : initialAmount));
  const [initialDue, setInitialDue] = useState(() => scheduleDateValue(initialDueAt));
  const [termAmounts, setTermAmounts] = useState(() => terms.map((term) => term.amount));
  const [termDues, setTermDues] = useState(() => terms.map((term) => scheduleDateValue(term.dueAt)));
  useEffect(() => { if (state.success) { onClose(); void onSaved(); } }, [onClose, onSaved, state.success]);
  const collectibleNumber = Number(collectible) || 0;
  const requested = Number(value) || 0;
  const computedInitial = isLunas ? collectibleNumber : valueType === "PERCENTAGE" ? Math.round((collectibleNumber * requested) / 100 * 100) / 100 : requested;
  const remaining = Math.max(0, collectibleNumber - computedInitial);
  const termTotal = termAmounts.reduce((sum, amount) => sum + (Number(amount) || 0), 0);
  const difference = termTotal - remaining;
  let lastEditable = -1;
  terms.forEach((term, index) => { if (!term.paid) lastEditable = index; });
  function fillRemaining() {
    if (lastEditable < 0) return;
    const otherTotal = termAmounts.reduce((sum, amount, index) => (index === lastEditable ? sum : sum + (Number(amount) || 0)), 0);
    const nextAmount = Math.max(0, remaining - otherTotal);
    setTermAmounts((current) => current.map((amount, index) => (index === lastEditable ? String(Math.round(nextAmount * 100) / 100) : amount)));
  }
  const initialLabel = isLunas ? "Pembayaran awal" : kind === "DP" ? "DP" : paymentKindLabel(kind);
  return <Dialog open onOpenChange={(next) => { if (!next) onClose(); }}>
    <DialogContent className="max-h-[calc(100dvh-2rem)] min-w-0 overflow-x-hidden overflow-y-auto sm:max-w-lg [&>*]:min-w-0">
      <DialogHeader><DialogTitle>Ubah jadwal pembayaran</DialogTitle><DialogDescription>Ubah nominal {initialLabel.toLowerCase()}, nominal termin, dan deadline. Pembayaran termin yang sudah tercatat nominalnya terkunci. Kosongkan tanggal untuk tanpa batas.</DialogDescription></DialogHeader>
      <form action={formAction} className="flex flex-col gap-4">
        <input type="hidden" name="invoiceId" value={invoiceId} />
        {isLunas ? (
          <>
            <input type="hidden" name="initialValueType" value="PERCENTAGE" />
            <input type="hidden" name="initialValue" value="100" />
            <p className="text-xs text-muted-foreground">Pembayaran Lunas: nominal mengikuti seluruh sisa tagihan ({formatInvoiceCurrency(collectible)}). Yang dapat diubah hanya deadline.</p>
          </>
        ) : (
          <div className="grid gap-4 sm:grid-cols-[10rem_minmax(0,1fr)]">
            <Field>
              <FieldLabel htmlFor={`schedule-type-${invoiceId}`}>Jenis nominal {initialLabel}</FieldLabel>
              <NativeSelect id={`schedule-type-${invoiceId}`} name="initialValueType" value={valueType} onChange={(event) => { const next = event.target.value as "NOMINAL" | "PERCENTAGE"; setValueType(next); setValue(""); }} className="w-full">
                <NativeSelectOption value="NOMINAL">Nominal (Rp)</NativeSelectOption>
                <NativeSelectOption value="PERCENTAGE">Persen (%)</NativeSelectOption>
              </NativeSelect>
            </Field>
            <Field>
              <FieldLabel htmlFor={`schedule-value-${invoiceId}`} required>{valueType === "PERCENTAGE" ? `${initialLabel} (%)` : `Nominal ${initialLabel}`}</FieldLabel>
              {valueType === "PERCENTAGE" ? (
                <Input id={`schedule-value-${invoiceId}`} name="initialValue" type="number" required min="0" max="100" step="0.01" inputMode="decimal" value={value} onChange={(event) => setValue(event.target.value)} />
              ) : (
                <MoneyInput id={`schedule-value-${invoiceId}`} name="initialValue" min="0" step="0.01" required value={value} onChange={(event) => setValue(event.target.value)} />
              )}
            </Field>
          </div>
        )}
        <Field>
          <FieldLabel htmlFor={`schedule-initial-due-${invoiceId}`}>Deadline {initialLabel}</FieldLabel>
          <Input id={`schedule-initial-due-${invoiceId}`} name="initialDueAt" type="date" value={initialDue} onChange={(event) => setInitialDue(event.target.value)} />
        </Field>
        {!isLunas ? (
          <>
            <div className="flex flex-wrap items-end justify-between gap-3 rounded-lg border bg-muted/40 p-3 text-sm">
              <div>
                <p>Sisa untuk termin: <strong className="font-mono tabular-nums">{formatInvoiceCurrency(remaining)}</strong></p>
                <p className="mt-1 text-xs text-muted-foreground">Total seluruh termin harus sama dengan sisa setelah {initialLabel.toLowerCase()} (dan deposit bila ada).</p>
              </div>
              {lastEditable >= 0 ? <Button type="button" variant="outline" size="sm" onClick={fillRemaining}>Isi sisa</Button> : null}
            </div>
            {Math.abs(difference) >= 0.005 ? (
              <Alert variant={difference < 0 ? "destructive" : "default"}>
                <AlertTitle>{difference < 0 ? "Total termin melebihi sisa tagihan" : "Total termin belum menutup sisa tagihan"}</AlertTitle>
                <AlertDescription>{difference < 0 ? `Kurangi termin sebesar ${formatInvoiceCurrency(Math.abs(difference))}.` : `Tambahkan termin sebesar ${formatInvoiceCurrency(difference)}.`}</AlertDescription>
              </Alert>
            ) : null}
          </>
        ) : null}
        {terms.map((term, index) => (
          <div key={term.id} className="grid gap-3 rounded-lg border bg-background p-3 sm:grid-cols-[minmax(0,1fr)_10rem]">
            <Field>
              <FieldLabel htmlFor={`schedule-term-amount-${term.id}`} required>{term.paid ? `Nominal Termin ${term.position + 1} (sudah dibayar)` : `Nilai Termin ${term.position + 1}`}</FieldLabel>
              {term.paid ? (
                <>
                  <input type="hidden" name="termAmount" value={term.amount} />
                  <p className="flex h-9 items-center rounded-md border bg-muted/50 px-3 font-mono text-sm tabular-nums">{formatInvoiceCurrency(term.amount)}</p>
                </>
              ) : (
                <MoneyInput id={`schedule-term-amount-${term.id}`} name="termAmount" min="0.01" step="0.01" required value={termAmounts[index]} onChange={(event) => setTermAmounts((current) => current.map((amount, itemIndex) => (itemIndex === index ? event.target.value : amount)))} />
              )}
            </Field>
            <Field>
              <FieldLabel htmlFor={`schedule-term-due-${term.id}`}>Deadline Termin {term.position + 1}</FieldLabel>
              <Input id={`schedule-term-due-${term.id}`} name="termDueAt" type="date" value={termDues[index]} onChange={(event) => setTermDues((current) => current.map((due, itemIndex) => (itemIndex === index ? event.target.value : due)))} />
            </Field>
          </div>
        ))}
        {state.error ? <Alert variant="destructive"><AlertTitle>Jadwal pembayaran belum diubah</AlertTitle><AlertDescription>{state.error}</AlertDescription></Alert> : null}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>Batal</Button>
          <Button type="submit" disabled={pending}>{pending ? <Spinner data-icon="inline-start" /> : null}{pending ? "Menyimpan..." : "Simpan jadwal"}</Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>;
}

function PaymentRow({ label, amount, status, overdue = false, neutral, method, transaction, salesOrderId, methods, canRecord, onRecorded }: { label: string; amount: string; status: boolean; overdue?: boolean; neutral?: string; method?: string; transaction: Payment["initialTransaction"]; salesOrderId: string; methods: Array<{ id: string; name: string }>; canRecord: boolean; onRecorded: () => Promise<void> }) {
  return <div className={`rounded-lg border p-3 text-sm${overdue ? ` ${overdueRowClass}` : ""}`}><div className="flex flex-wrap items-center justify-between gap-3"><p className={`font-medium${overdue ? " text-destructive" : ""}`}>{label}</p><Badge variant={neutral ? "secondary" : status ? "success" : overdue ? "destructive" : "secondary"}>{neutral ?? (status ? "Sudah dibayar" : overdue ? "Terlambat" : "Belum dibayar")}</Badge></div><dl className="mt-3 grid gap-2 sm:grid-cols-2"><Info label="Nominal" value={formatInvoiceCurrency(amount)} /><Info label="Metode pembayaran" value={method ?? "-"} />{transaction ? <Proof transaction={transaction} /> : null}</dl>{transaction && canRecord ? <PaymentTransactionControls transaction={transaction} salesOrderId={salesOrderId} methods={methods} onRecorded={onRecorded} /> : null}</div>;
}

/** Baris Deposit: uang sudah diterima lewat PO, tampilan hanya-baca (bukti tetap milik PO). */
function DepositRow({ deposit, purchaseOrderId }: { deposit: InvoiceDeposit; purchaseOrderId: string }) {
  return <div className="rounded-lg border p-3 text-sm"><div className="flex flex-wrap items-center justify-between gap-3"><p className="font-medium">Deposit</p><Badge variant="success">Sudah dibayar</Badge></div><dl className="mt-3 grid gap-2 sm:grid-cols-2"><Info label="Nominal" value={formatInvoiceCurrency(deposit.amount)} /><Info label="Metode pembayaran" value={deposit.paymentMethod?.name ?? "-"} /><Info label="Dibayar pada" value={formatDate(deposit.paidAt, true)} />{deposit.note ? <Info label="Catatan" value={deposit.note} /> : null}{deposit.proofFileName ? <div><dt className="text-xs text-muted-foreground">Bukti pembayaran</dt><dd className="mt-1 flex flex-wrap items-center gap-2"><PaymentProofPreview href={`/api/crm/purchase-order/${purchaseOrderId}/deposit/proof`} mimeType={deposit.proofMimeType} label="Bukti deposit" /><span className="min-w-0 truncate text-xs text-muted-foreground">{deposit.proofFileName}</span></dd></div> : null}</dl></div>;
}

function InvoiceTermPaymentForm({ salesOrderId, termId, methods, onRecorded }: { salesOrderId: string; termId: string; methods: Array<{ id: string; name: string }>; onRecorded: () => Promise<void> }) {
  const [state, formAction, pending] = useActionState(payInvoicePaymentTermAction, { error: null, success: false });
  useEffect(() => { if (state.success) void onRecorded(); }, [onRecorded, state.success]);
  return <form action={formAction} className="mt-4 flex flex-col gap-3 border-t pt-3"><input type="hidden" name="salesOrderId" value={salesOrderId} /><input type="hidden" name="paymentTermId" value={termId} />
    <div className="grid gap-3 sm:grid-cols-2"><Field><FieldLabel htmlFor={`invoice-term-method-${termId}`} required>Metode pembayaran</FieldLabel><NativeSelect id={`invoice-term-method-${termId}`} name="paymentMethodId" required defaultValue="" className="w-full"><NativeSelectOption value="" disabled>Pilih metode pembayaran</NativeSelectOption>{methods.map((method) => <NativeSelectOption key={method.id} value={method.id}>{method.name}</NativeSelectOption>)}</NativeSelect></Field><Field><FieldLabel htmlFor={`invoice-term-paid-${termId}`}>Tanggal bayar</FieldLabel><Input id={`invoice-term-paid-${termId}`} name="paidAt" type="datetime-local" max={jakartaMaxDateTimeLocal()} /></Field></div>
    <Field><FieldLabel>Bukti pembayaran</FieldLabel><FilePicker suppliedId={`invoice-term-proof-${termId}`} /><p className="text-xs text-muted-foreground">Wajib untuk QRIS atau Bank.</p></Field>{state.error ? <Alert variant="destructive"><AlertTitle>Pembayaran belum tercatat</AlertTitle><AlertDescription>{state.error}</AlertDescription></Alert> : null}
    <Button type="submit" className="self-start" disabled={pending}>{pending ? <Spinner data-icon="inline-start" /> : null}{pending ? "Mencatat..." : "Catat pembayaran"}</Button>
  </form>;
}

function PaymentTransactionControls({ transaction, salesOrderId, methods, onRecorded }: { transaction: NonNullable<Payment["initialTransaction"]>; salesOrderId: string; methods: Array<{ id: string; name: string }>; onRecorded: () => Promise<void> }) {
  const [editState, editAction, editing] = useActionState(editInvoicePaymentTransactionAction, { error: null, success: false });
  const [voidState, voidAction, voiding] = useActionState(voidInvoicePaymentTransactionAction, { error: null, success: false });
  useEffect(() => { if (editState.success || voidState.success) void onRecorded(); }, [editState.success, onRecorded, voidState.success]);
  return <div className="mt-4 flex flex-col gap-3 border-t pt-3"><details><summary className="w-fit cursor-pointer text-sm font-medium underline-offset-4 hover:underline">Koreksi pembayaran</summary><form action={editAction} className="mt-3 flex flex-col gap-3"><input type="hidden" name="salesOrderId" value={salesOrderId} /><input type="hidden" name="transactionId" value={transaction.id} /><input type="hidden" name="version" value={transaction.version} /><div className="grid gap-3 sm:grid-cols-2"><Field><FieldLabel htmlFor={`amount-${transaction.id}`} required>Nominal</FieldLabel><MoneyInput id={`amount-${transaction.id}`} name="amount" min="0.01" step="0.01" required defaultValue={transaction.amount} /></Field><Field><FieldLabel htmlFor={`paid-at-${transaction.id}`} required>Tanggal bayar</FieldLabel><Input id={`paid-at-${transaction.id}`} name="paidAt" type="datetime-local" required defaultValue={toDateTimeLocalValue(transaction.paidAt)} max={jakartaMaxDateTimeLocal()} /></Field><Field><FieldLabel htmlFor={`method-${transaction.id}`} required>Metode</FieldLabel><NativeSelect id={`method-${transaction.id}`} name="paymentMethodId" required defaultValue={transaction.paymentMethodId ?? ""} className="w-full"><NativeSelectOption value="" disabled>Pilih metode</NativeSelectOption>{methods.map((method) => <NativeSelectOption key={method.id} value={method.id}>{method.name}</NativeSelectOption>)}</NativeSelect></Field><Field><FieldLabel htmlFor={`reference-${transaction.id}`}>Referensi</FieldLabel><Input id={`reference-${transaction.id}`} name="reference" maxLength={120} defaultValue={transaction.reference ?? ""} /></Field></div><Field><FieldLabel htmlFor={`note-${transaction.id}`}>Catatan</FieldLabel><Textarea id={`note-${transaction.id}`} name="note" maxLength={1000} rows={2} defaultValue={transaction.note ?? ""} /></Field><Field><FieldLabel>Bukti pembayaran baru</FieldLabel><FilePicker suppliedId={`payment-proof-${transaction.id}`} /><p className="text-xs text-muted-foreground">Kosongkan untuk mempertahankan bukti lama.</p></Field>{editState.error ? <Alert variant="destructive"><AlertDescription>{editState.error}</AlertDescription></Alert> : null}<Button type="submit" className="self-start" disabled={editing}>{editing ? "Menyimpan..." : "Simpan koreksi"}</Button></form></details><form action={voidAction} className="flex flex-col gap-2"><input type="hidden" name="salesOrderId" value={salesOrderId} /><input type="hidden" name="transactionId" value={transaction.id} /><Textarea name="reason" required minLength={5} maxLength={1000} rows={2} placeholder="Alasan pembatalan pembayaran" />{voidState.error ? <Alert variant="destructive"><AlertDescription>{voidState.error}</AlertDescription></Alert> : null}<Button type="submit" variant="outline" className="self-start" disabled={voiding}>{voiding ? "Membatalkan..." : "Batalkan pembayaran"}</Button></form></div>;
}

function Proof({ transaction }: { transaction: NonNullable<Payment["initialTransaction"]> }) { return <div><dt className="text-xs text-muted-foreground">Bukti pembayaran</dt><dd className="mt-1 flex flex-wrap items-center gap-2"><PaymentProofPreview href={transaction.proofPath ? `/api/crm/payment-transactions/${transaction.id}/proof` : null} mimeType={transaction.proofMimeType} label="Bukti pembayaran invoice" /></dd></div>; }
function Info({ label, value, mono = false, tone }: { label: string; value: string; mono?: boolean; tone?: "destructive" }) { return <div><dt className="text-xs text-muted-foreground">{label}</dt><dd className={mono ? "mt-1 font-mono" : `mt-1 whitespace-pre-wrap${tone === "destructive" ? " font-medium text-destructive" : ""}`}>{value}</dd></div>; }
function Total({ label, value, strong = false }: { label: string; value: string; strong?: boolean }) { return <div className="flex justify-between gap-6"><dt className="text-muted-foreground">{label}</dt><dd className={strong ? "font-semibold tabular-nums" : "tabular-nums"}>{value}</dd></div>; }
