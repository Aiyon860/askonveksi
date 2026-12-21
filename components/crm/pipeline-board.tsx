"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useActionState, useEffect, useOptimistic, useState, useTransition } from "react";
import { DndContext, DragOverlay, KeyboardSensor, PointerSensor, useDraggable, useDroppable, useSensor, useSensors, type DragEndEvent, type DragStartEvent } from "@dnd-kit/core";
import { CalendarClock, CheckCircle2, ChevronLeft, ChevronRight, Clock, FilePlus2, NotebookText, Star, XCircle } from "lucide-react";
import type { AppRole, OpportunityStage } from "@prisma/client";

import { moveOpportunityStageOptimisticAction, payPendingInitialPaymentAction, setOpportunityPinAction } from "@/app/actions/crm";
import { invoiceDetailAction } from "@/app/actions/crm-details";
import { FilePicker } from "@/components/file-picker";
import { STAGE_ICON, STAGE_SURFACE_CLASS, STAGE_TEXT_CLASS } from "@/components/crm/stage-theme";
import { InvoiceStatusBadge, PurchaseOrderStatusBadge } from "@/components/status-badge";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import { toast } from "@/components/ui/toast";
import { Textarea } from "@/components/ui/textarea";
import { CRM_OPERATOR_ROLES, DEAL_ROLES, hasRole } from "@/lib/auth/permissions";
import { canOpenOpportunityDetail, canPinOpportunity, PIPELINE_STAGES, STAGE_LABEL } from "@/lib/crm/constants";
import type { PipelineOpportunity } from "@/lib/crm/data";
import { formatDate, formatInvoiceCurrency } from "@/lib/crm/format";
import { cn } from "@/lib/utils";

type PendingMove = { opportunity: PipelineOpportunity; stage: OpportunityStage };
type RecentMove = { id: string; stage: OpportunityStage };
type BoardAction =
  | { type: "move"; opportunityId: string; stage: OpportunityStage }
  | { type: "pin"; opportunityId: string; pinnedAt: string | null };

const DROP_ANIMATION = { duration: 180, easing: "cubic-bezier(0.16, 1, 0.3, 1)" };

const STAGE_ORDER: Record<OpportunityStage, number> = {
  LEAD_BARU: 0,
  FOLLOW_UP: 1,
  NEGOSIASI: 2,
  DEAL: 3,
  LOST: 4,
};

// Maju = stage tujuan lebih depan. DEAL (alur pembayaran) dan LOST (wajib alasan)
// selalu memakai dialog, bukan perpindahan langsung.
function isForwardMove(from: OpportunityStage, to: OpportunityStage) {
  if (to === "DEAL" || to === "LOST") return false;
  return STAGE_ORDER[to] > STAGE_ORDER[from];
}

// Kartu yang di-pin naik ke atas (yang paling lama di-pin lebih dulu), sisanya
// diurutkan dari peluang yang paling baru dibuat (createdAt menurun).
function compareStageItems(a: PipelineOpportunity, b: PipelineOpportunity) {
  if (a.pinnedAt && b.pinnedAt) return a.pinnedAt < b.pinnedAt ? -1 : a.pinnedAt > b.pinnedAt ? 1 : 0;
  if (a.pinnedAt !== b.pinnedAt) return a.pinnedAt ? -1 : 1;
  return a.createdAt > b.createdAt ? -1 : a.createdAt < b.createdAt ? 1 : 0;
}

function stageAgeLabel(opportunity: PipelineOpportunity) {
  const enteredAt = opportunity.stageEnteredAt ?? opportunity.createdAt;
  const elapsed = Date.now() - new Date(enteredAt).getTime();
  const days = Number.isNaN(elapsed) ? 0 : Math.max(0, Math.floor(elapsed / 86_400_000));
  return `${days} hari di ${STAGE_LABEL[opportunity.stage]}`;
}

export function PipelineBoard({ opportunities, actorRole }: { opportunities: PipelineOpportunity[]; actorRole: AppRole }) {
  const router = useRouter();
  const [boardOpportunities, applyBoardAction] = useOptimistic(
    opportunities,
    (current, action: BoardAction) => current.map((item) => {
      if (item.id !== action.opportunityId) return item;
      return action.type === "move" ? { ...item, stage: action.stage } : { ...item, pinnedAt: action.pinnedAt };
    }),
  );
  const [pendingMove, setPendingMove] = useState<PendingMove | null>(null);
  const [previewMove, setPreviewMove] = useState<PendingMove | null>(null);
  const [isMoving, startMoving] = useTransition();
  const [, startPinning] = useTransition();
  const [activeId, setActiveId] = useState<string | null>(null);
  const [recentMove, setRecentMove] = useState<RecentMove | null>(null);
  // Semua kolom terbuka saat pertama dibuka; hanya tahap yang ditekan yang tertutup.
  const [collapsedStages, setCollapsedStages] = useState<Set<OpportunityStage>>(() => new Set());
  const reducedMotion = useReducedMotion();
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor),
  );
  const canOperate = hasRole(actorRole, CRM_OPERATOR_ROLES);
  const canCompleteDeal = hasRole(actorRole, DEAL_ROLES);
  const activeOpportunity = activeId ? boardOpportunities.find((item) => item.id === activeId) ?? null : null;

  useEffect(() => {
    if (!recentMove) return;
    const timeout = window.setTimeout(() => setRecentMove(null), 240);
    return () => window.clearTimeout(timeout);
  }, [recentMove]);

  function toggleStage(stage: OpportunityStage) {
    setCollapsedStages((current) => {
      const next = new Set(current);
      if (next.has(stage)) next.delete(stage);
      else next.add(stage);
      return next;
    });
  }

  function executeMove(opportunity: PipelineOpportunity, stage: OpportunityStage, formData: FormData) {
    startMoving(async () => {
      setRecentMove({ id: opportunity.id, stage });
      applyBoardAction({ type: "move", opportunityId: opportunity.id, stage });
      setPreviewMove(null);
      const result = await moveOpportunityStageOptimisticAction(formData);
      if (!result.ok) {
        setRecentMove(null);
        toast.add({ title: "Status tidak berubah", description: result.message, type: result.kind });
        return;
      }
      toast.add({ title: "Status diperbarui", description: `${opportunity.opportunityNo} dipindahkan ke ${STAGE_LABEL[stage]}.`, type: "success" });
      router.refresh();
    });
  }

  function runMove(opportunity: PipelineOpportunity, stage: OpportunityStage, cancelReason?: string) {
    const formData = new FormData();
    formData.set("opportunityId", opportunity.id);
    formData.set("version", String(opportunity.version));
    formData.set("stage", stage);
    if (cancelReason) formData.set("cancelReason", cancelReason);
    executeMove(opportunity, stage, formData);
  }

  function requestMove(opportunity: PipelineOpportunity, stage: OpportunityStage, preview = false) {
    if (!canOperate) return;
    if (opportunity.stage === stage) return;
    if (isForwardMove(opportunity.stage, stage)) {
      runMove(opportunity, stage);
      return;
    }
    if (preview) setPreviewMove({ opportunity, stage });
    setPendingMove({ opportunity, stage });
  }

  function togglePin(opportunity: PipelineOpportunity) {
    if (!canOperate || !canPinOpportunity(opportunity.stage)) return;
    const nextPinnedAt = opportunity.pinnedAt ? null : new Date().toISOString();
    startPinning(async () => {
      applyBoardAction({ type: "pin", opportunityId: opportunity.id, pinnedAt: nextPinnedAt });
      const formData = new FormData();
      formData.set("opportunityId", opportunity.id);
      formData.set("pinned", nextPinnedAt ? "true" : "false");
      const result = await setOpportunityPinAction(formData);
      if (!result.ok) {
        toast.add({ title: "Sematan tidak berubah", description: result.message, type: result.kind });
        return;
      }
      router.refresh();
    });
  }

  function handleDragStart(event: DragStartEvent) {
    setActiveId(String(event.active.id));
  }

  function handleDragEnd(event: DragEndEvent) {
    setActiveId(null);
    if (!event.over) return;
    const opportunity = boardOpportunities.find((item) => item.id === event.active.id);
    if (opportunity) requestMove(opportunity, event.over.id as OpportunityStage, true);
  }

  function confirmMove(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!pendingMove) return;

    const data = new FormData(event.currentTarget);
    const { opportunity, stage } = pendingMove;
    setPendingMove(null);
    executeMove(opportunity, stage, data);
  }

  return (
    <>
      <div className="relative">
        {isMoving ? (
          <div className="fixed right-4 top-4 z-50 flex w-[calc(100%-2rem)] max-w-sm animate-in fade-in-0 slide-in-from-top-2 items-center gap-3 rounded-lg border bg-popover p-4 text-sm text-popover-foreground shadow-lg" role="status">
            <Spinner /> Memindahkan status...
          </div>
        ) : null}
        <DndContext
          sensors={sensors}
          onDragStart={handleDragStart}
          onDragCancel={() => setActiveId(null)}
          onDragEnd={handleDragEnd}
          accessibility={{ screenReaderInstructions: { draggable: "Tekan spasi untuk mengambil kartu. Gunakan tombol panah untuk memilih kolom tujuan, lalu tekan spasi lagi untuk meletakkan." } }}
        >
        <div className="flex snap-x snap-proximity items-stretch gap-3 overflow-x-auto overscroll-x-contain pb-3">
          {PIPELINE_STAGES.map((stage) => {
            const items = boardOpportunities
              .filter((opportunity) => (previewMove?.opportunity.id === opportunity.id ? previewMove.stage : opportunity.stage) === stage)
              .sort(compareStageItems);
            const collapsed = collapsedStages.has(stage);
            return (
              <PipelineStageColumn
                key={stage}
                stage={stage}
                canDrop={Boolean(activeOpportunity && activeOpportunity.stage !== stage)}
                collapsed={collapsed}
                count={items.length}
                onToggle={() => toggleStage(stage)}
              >
                <div className="flex flex-col gap-2">
                {items.length ? items.map((opportunity) => {
                  const canOpenDetail = canOpenOpportunityDetail(opportunity.stage);
                  const pinnable = canOperate && canPinOpportunity(opportunity.stage);
                  return (
                  <DraggablePipelineCard
                    key={opportunity.id}
                    opportunity={opportunity}
                    draggable={canOperate && !isMoving && !previewMove && opportunity.stage !== "DEAL"}
                    entering={recentMove?.id === opportunity.id && recentMove.stage === stage}
                    previewing={previewMove?.opportunity.id === opportunity.id}
                  >
                    {(drag) => <Card size="sm" className={cn("relative border shadow-xs transition-colors", drag.draggable ? "cursor-grab active:cursor-grabbing" : "cursor-default", canOpenDetail ? "hover:border-primary/40" : "border-muted-foreground/25 bg-muted/60")}>
                    {drag.draggable ? (
                      // Area geser transparan di 1/3 atas kartu: tidak menutupi isi
                      // mana pun, tetapi seluruh bagian atas bisa dipakai menggeser.
                      <div
                        ref={drag.setActivatorNodeRef}
                        {...drag.attributes}
                        {...drag.listeners}
                        aria-label={`Geser kartu ${opportunity.customer.name}`}
                        className="absolute inset-x-0 top-0 z-10 h-1/3 touch-none cursor-grab select-none bg-transparent active:cursor-grabbing"
                      />
                    ) : null}
                    {pinnable ? (
                      <button
                        type="button"
                        onClick={() => togglePin(opportunity)}
                        aria-pressed={Boolean(opportunity.pinnedAt)}
                        aria-label={opportunity.pinnedAt ? `Lepas sematan ${opportunity.customer.name}` : `Sematkan ${opportunity.customer.name}`}
                        title={opportunity.pinnedAt ? "Lepas sematan" : "Sematkan di atas kolom"}
                        className="absolute top-1.5 right-1.5 z-30 flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-warning focus-visible:ring-3 focus-visible:ring-ring/50"
                      >
                        <Star aria-hidden="true" className={cn("size-4 transition-colors", opportunity.pinnedAt ? "fill-warning text-warning" : "hover:text-warning")} />
                      </button>
                    ) : null}
                    <CardHeader className={cn("gap-1", pinnable && "pr-9")}>
                      <CardTitle className="font-bold text-base leading-tight">
                        {canOpenDetail ? (
                          <Link href={`/crm/peluang/${opportunity.id}`} className="relative z-20 font-bold text-foreground hover:text-primary transition-colors underline-offset-4 hover:underline focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50">
                            {opportunity.customer.name}
                          </Link>
                        ) : (
                          <span className="text-muted-foreground">{opportunity.customer.name}</span>
                        )}
                      </CardTitle>
                      <CardDescription className="font-semibold text-foreground/70">{opportunity.title}{opportunity.customer.companyName ? ` · ${opportunity.customer.companyName}` : ""}</CardDescription>
                    </CardHeader>
                    <CardContent>
                      <div className="flex flex-wrap items-center gap-2">
                        {opportunity.origin === "PROSPEK_FORM" ? <Badge variant="info" className="font-bold">Prospek</Badge> : null}
                        <span className="font-mono text-xs font-bold text-muted-foreground">{opportunity.opportunityNo}</span>
                      </div>
                      <dl className="grid gap-2 text-xs text-muted-foreground">
                        {opportunity.customer.notes?.trim() ? (
                          <div className="grid gap-1 rounded-md bg-muted/60 p-2">
                            <dt className="text-[0.7rem] font-semibold text-muted-foreground">Catatan</dt>
                            <dd className="whitespace-pre-wrap break-words text-xs leading-relaxed text-foreground">{opportunity.customer.notes}</dd>
                          </div>
                        ) : null}
                        {opportunity.nextActionAt ? (
                          <div className="flex items-start gap-2">
                            <CalendarClock aria-hidden="true" className="size-3.5" />
                            <dd>{opportunity.nextAction} · {formatDate(opportunity.nextActionAt, true)}</dd>
                          </div>
                        ) : null}
                        {opportunity.salesPic ? <div className="flex justify-between gap-3"><dt>PIC</dt><dd>{opportunity.salesPic.name}</dd></div> : null}
                        <div className="flex items-center gap-2">
                          <NotebookText aria-hidden="true" className="size-3.5" />
                          <dd>{opportunity.activityCount} aktivitas</dd>
                        </div>
                        {canPinOpportunity(opportunity.stage) ? (
                          <div className="flex items-center gap-2">
                            <Clock aria-hidden="true" className="size-3.5" />
                            <dd>{stageAgeLabel(opportunity)}</dd>
                          </div>
                        ) : null}
                        {opportunity.stage === "NEGOSIASI" || opportunity.stage === "DEAL" ? (
                          <div className="grid gap-1.5 border-t pt-2">
                            <div className="flex items-center justify-between gap-3">
                              <dt>PO</dt>
                              <dd className="flex min-w-0 items-center gap-1.5">
                                {opportunity.purchaseOrder ? (
                                  <>
                                    <span className="truncate font-mono text-[0.7rem] text-foreground">{opportunity.purchaseOrder.purchaseOrderNo}</span>
                                    <PurchaseOrderStatusBadge status={opportunity.purchaseOrder.status} />
                                  </>
                                ) : <Badge variant="outline">Belum ada</Badge>}
                              </dd>
                            </div>
                            <div className="flex items-center justify-between gap-3">
                              <dt>Invoice</dt>
                              <dd className="flex min-w-0 items-center gap-1.5">
                                {opportunity.invoice ? (
                                  <>
                                    <span className="truncate font-mono text-[0.7rem] text-foreground">{opportunity.invoice.invoiceNo}</span>
                                    <InvoiceStatusBadge status={opportunity.invoice.status} />
                                  </>
                                ) : <Badge variant="outline">Belum ada</Badge>}
                              </dd>
                            </div>
                            {opportunity.invoice?.pendingPayment ? <div className="flex justify-between gap-3"><dt>{opportunity.invoice.pendingPayment.initialDueAt && new Date(opportunity.invoice.pendingPayment.initialDueAt).getTime() < new Date(new Date().toDateString()).getTime() ? `Deadline ${opportunity.invoice.pendingPayment.kind} terlewat` : `Menunggu ${opportunity.invoice.pendingPayment.kind}`}</dt><dd className="text-right text-foreground">{opportunity.invoice.pendingPayment.initialDueAt ? formatDate(opportunity.invoice.pendingPayment.initialDueAt) : "-"}</dd></div> : null}
                            {opportunity.salesOrder ? <div className="flex justify-between gap-3"><dt>Pembayaran</dt><dd className="text-foreground">{opportunity.salesOrder.paymentKind ?? "-"}</dd></div> : null}
                          </div>
                        ) : null}
                      </dl>
                      {canOperate && opportunity.stage === "NEGOSIASI" && !opportunity.purchaseOrder ? (
                        <Button variant="outline" size="sm" className="w-full" render={<Link href={`/crm/peluang/${opportunity.id}?tab=po`} />} nativeButton={false}>
                          <FilePlus2 data-icon="inline-start" aria-hidden="true" />Tambah PO
                        </Button>
                      ) : null}
                      {canOperate && opportunity.stage === "NEGOSIASI" && opportunity.purchaseOrder?.status === "AGREED" && (!opportunity.invoice || opportunity.invoice.status === "SUPERSEDED") ? (
                        <Button variant="outline" size="sm" className="w-full" render={<Link href={`/crm/peluang/${opportunity.id}?tab=invoice`} />} nativeButton={false}>
                          <FilePlus2 data-icon="inline-start" aria-hidden="true" />Tambah invoice
                        </Button>
                      ) : null}
                    </CardContent>
                  </Card>}</DraggablePipelineCard>
                  );
                }) : (
                  <Empty className="min-h-32 p-4">
                    <EmptyHeader>
                      <EmptyTitle className="text-sm">Belum ada peluang</EmptyTitle>
                      <EmptyDescription>Tarik kartu ke kolom ini untuk memindahkan status.</EmptyDescription>
                    </EmptyHeader>
                  </Empty>
                )}
                </div>
              </PipelineStageColumn>
            );
          })}
        </div>
        <DragOverlay dropAnimation={reducedMotion ? null : DROP_ANIMATION}>{activeOpportunity ? <PipelineDragPreview opportunity={activeOpportunity} /> : null}</DragOverlay>
        </DndContext>
      </div>

      <Dialog open={Boolean(pendingMove)} onOpenChange={(open) => { if (!open) { setPendingMove(null); setPreviewMove(null); } }}>
        <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-3xl">
          <DialogHeader>
            <DialogTitle>Konfirmasi perubahan status</DialogTitle>
            <DialogDescription>
              {pendingMove ? `${pendingMove.opportunity.opportunityNo} · ${pendingMove.opportunity.title}` : "Pilih status tujuan."}
            </DialogDescription>
          </DialogHeader>
          {pendingMove ? (
            pendingMove.stage === "DEAL" ? (
              !canCompleteDeal ? (
                <Alert>
                  <AlertTitle>Deal memerlukan Owner atau Admin</AlertTitle>
                  <AlertDescription>Sales dapat menyiapkan PO dan invoice. Owner atau Admin mencatat pembayaran dan memindahkan peluang ke Deal.</AlertDescription>
                </Alert>
              ) : (
                <DealMovePanel
                  opportunity={pendingMove.opportunity}
                  onClose={() => {
                    setPendingMove(null);
                    setPreviewMove(null);
                  }}
                  onMoved={() => {
                    const moved = pendingMove.opportunity;
                    setPendingMove(null);
                    setPreviewMove(null);
                    toast.add({ title: "Status diperbarui", description: `${moved.opportunityNo} dipindahkan ke ${STAGE_LABEL.DEAL}. Pembayaran awal tercatat dan Sales Order terbentuk.`, type: "success" });
                    router.refresh();
                  }}
                />
              )
            ) : (
              <form onSubmit={confirmMove}>
                <input type="hidden" name="opportunityId" value={pendingMove.opportunity.id} />
                <input type="hidden" name="version" value={pendingMove.opportunity.version} />
                <FieldGroup>
                  <Field>
                    <FieldLabel htmlFor="stage" required>Status tujuan</FieldLabel>
                    <NativeSelect
                      id="stage"
                      name="stage"
                      required
                      value={pendingMove.stage}
                      onChange={(event) => {
                        const stage = event.target.value as OpportunityStage;
                        setPendingMove({ ...pendingMove, stage });
                        if (previewMove) setPreviewMove({ ...previewMove, stage });
                      }}
                      className="w-full"
                    >
                      {PIPELINE_STAGES.map((stage) => (
                        <NativeSelectOption key={stage} value={stage} disabled={stage === "DEAL"}>{STAGE_LABEL[stage]}{stage === "DEAL" ? " · melalui invoice" : ""}</NativeSelectOption>
                      ))}
                    </NativeSelect>
                  </Field>
                  {pendingMove.stage === "LOST" ? (
                    <Field>
                      <FieldLabel htmlFor="cancelReason" required>Alasan lost</FieldLabel>
                      <Textarea id="cancelReason" name="cancelReason" required minLength={2} maxLength={1000} rows={4} defaultValue={pendingMove.opportunity.cancelReason ?? ""} />
                    </Field>
                  ) : null}
                  <Button type="submit">Konfirmasi pindah status</Button>
                </FieldGroup>
              </form>
            )
          ) : null}
        </DialogContent>
      </Dialog>
    </>
  );
}

type InvoiceDetail = Awaited<ReturnType<typeof invoiceDetailAction>>;

function DealMovePanel({ opportunity, onClose, onMoved }: { opportunity: PipelineOpportunity; onClose: () => void; onMoved: () => void }) {
  const invoiceId = opportunity.invoice?.id;
  const [detail, setDetail] = useState<InvoiceDetail>();
  const [loadError, setLoadError] = useState(false);

  useEffect(() => {
    if (!invoiceId) return;
    let cancelled = false;
    invoiceDetailAction(invoiceId)
      .then((result) => { if (!cancelled) setDetail(result); })
      .catch(() => { if (!cancelled) setLoadError(true); });
    return () => { cancelled = true; };
  }, [invoiceId]);

  const purchaseOrder = opportunity.purchaseOrder;
  const invoice = opportunity.invoice;
  const requirements = [
    { key: "stage", label: "Peluang masih di Negosiasi", ok: opportunity.stage === "NEGOSIASI" },
    { key: "po", label: "PO sudah Disepakati", ok: purchaseOrder?.status === "AGREED" },
    { key: "invoice", label: "Invoice sudah Terbit dan terhubung ke PO", ok: Boolean(invoice && invoice.status === "ISSUED" && purchaseOrder && invoice.purchaseOrderId === purchaseOrder.id) },
    { key: "schedule", label: "Jadwal pembayaran (DP/Lunas) sudah tersimpan", ok: Boolean(invoice?.pendingPayment) },
    { key: "garment", label: "Jenis pakaian PO sudah ditentukan", ok: Boolean(purchaseOrder?.garmentType) },
    { key: "deadline", label: "Deadline produksi PO sudah ditentukan", ok: Boolean(purchaseOrder?.deadline) },
  ];
  const missing = requirements.filter((requirement) => !requirement.ok);

  if (missing.length) {
    const needsPo = missing.some((item) => item.key === "stage" || item.key === "po" || item.key === "garment" || item.key === "deadline");
    return <div className="flex flex-col gap-4">
      <Alert variant="destructive">
        <AlertTitle>Belum dapat dipindahkan ke Deal</AlertTitle>
        <AlertDescription>Lengkapi data berikut untuk membuat Sales Order:</AlertDescription>
      </Alert>
      <ul className="flex flex-col gap-2 text-sm" aria-label="Kelengkapan data Sales Order">
        {requirements.map((requirement) => (
          <li key={requirement.key} className="flex items-start gap-2">
            {requirement.ok
              ? <CheckCircle2 aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-success" />
              : <XCircle aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-destructive" />}
            <span className={requirement.ok ? "text-muted-foreground" : "font-medium"}>{requirement.label}</span>
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap gap-2">
        <Button render={<Link href={`/crm/peluang/${opportunity.id}?tab=${needsPo ? "po" : "invoice"}`} />} nativeButton={false}>Buka detail peluang</Button>
        <Button type="button" variant="outline" onClick={onClose}>Tutup</Button>
      </div>
    </div>;
  }

  if (loadError || detail === null) {
    return <div className="flex flex-col gap-4">
      <Alert variant="destructive">
        <AlertTitle>Detail invoice tidak dapat dimuat</AlertTitle>
        <AlertDescription>Muat ulang halaman lalu coba geser lagi ke Deal.</AlertDescription>
      </Alert>
      <div className="flex flex-wrap gap-2">
        <Button render={<Link href={`/crm/peluang/${opportunity.id}?tab=invoice`} />} nativeButton={false}>Buka tab Invoice</Button>
        <Button type="button" variant="outline" onClick={onClose}>Tutup</Button>
      </div>
    </div>;
  }

  if (!detail) {
    return <div className="flex items-center justify-center gap-2 py-8 text-sm" role="status"><Spinner /> Memuat data pembayaran awal...</div>;
  }

  if (!detail.pendingPayment) {
    return <div className="flex flex-col gap-4">
      <Alert variant="destructive">
        <AlertTitle>Jadwal pembayaran belum tersedia</AlertTitle>
        <AlertDescription>Invoice ini terbit tanpa jadwal pembayaran. Jadwal DP/Lunas disimpan bersama draft invoice sebelum diterbitkan.</AlertDescription>
      </Alert>
      <Button render={<Link href={`/crm/peluang/${opportunity.id}?tab=invoice`} />} nativeButton={false}>Buka tab Invoice</Button>
    </div>;
  }

  if (!detail.canRecordPayment) {
    return <Alert>
      <AlertTitle>Deal memerlukan Owner atau Admin</AlertTitle>
      <AlertDescription>Pembayaran awal hanya dapat dicatat oleh Owner atau Admin.</AlertDescription>
    </Alert>;
  }

  const label = detail.pendingPayment.kind === "LUNAS" ? "Lunas" : detail.pendingPayment.kind === "DEPOSIT" ? "Deposit" : "DP";
  return <div className="flex flex-col gap-4">
    <Alert variant="success">
      <AlertTitle>Data Sales Order sudah lengkap</AlertTitle>
      <AlertDescription>Catat pembayaran awal {label} di sini. Peluang otomatis pindah ke Deal dan Sales Order serta Work Order langsung terbentuk.</AlertDescription>
    </Alert>
    <dl className="grid gap-2 rounded-lg border bg-muted/30 p-3 text-sm sm:grid-cols-3">
      <div><dt className="text-xs text-muted-foreground">Pembayaran awal</dt><dd className="mt-1 font-semibold tabular-nums">{formatInvoiceCurrency(detail.pendingPayment.initialAmount)}</dd></div>
      <div><dt className="text-xs text-muted-foreground">Jenis</dt><dd className="mt-1 font-medium">{label}</dd></div>
      <div><dt className="text-xs text-muted-foreground">Deadline</dt><dd className="mt-1">{detail.pendingPayment.initialDueAt ? formatDate(detail.pendingPayment.initialDueAt) : "Belum diatur"}</dd></div>
    </dl>
    <DealInitialPaymentForm invoiceId={detail.id} label={label} methods={detail.paymentMethods} onMoved={onMoved} onClose={onClose} />
  </div>;
}

function DealInitialPaymentForm({ invoiceId, label, methods, onMoved, onClose }: { invoiceId: string; label: string; methods: Array<{ id: string; name: string }>; onMoved: () => void; onClose: () => void }) {
  const [state, formAction, pending] = useActionState(payPendingInitialPaymentAction, { error: null, success: false });
  useEffect(() => { if (state.success) onMoved(); }, [onMoved, state.success]);
  return <form action={formAction} className="flex flex-col gap-3 border-t pt-3">
    <input type="hidden" name="invoiceId" value={invoiceId} />
    <div className="grid gap-3 sm:grid-cols-2">
      <Field>
        <FieldLabel htmlFor="deal-payment-method" required>Metode pembayaran</FieldLabel>
        <NativeSelect id="deal-payment-method" name="paymentMethodId" required defaultValue="" className="w-full">
          <NativeSelectOption value="" disabled>Pilih metode pembayaran</NativeSelectOption>
          {methods.map((method) => <NativeSelectOption key={method.id} value={method.id}>{method.name}</NativeSelectOption>)}
        </NativeSelect>
      </Field>
      <Field>
        <FieldLabel htmlFor="deal-paid-at">Tanggal bayar</FieldLabel>
        <Input id="deal-paid-at" name="paidAt" type="datetime-local" max={jakartaMaxDateTimeLocal()} />
      </Field>
    </div>
    <Field>
      <FieldLabel>Bukti pembayaran</FieldLabel>
      <FilePicker suppliedId="deal-payment-proof" />
      <p className="text-xs text-muted-foreground">Wajib untuk QRIS atau Bank.</p>
    </Field>
    {state.error ? <Alert variant="destructive"><AlertTitle>Pembayaran belum tercatat</AlertTitle><AlertDescription>{state.error}</AlertDescription></Alert> : null}
    <div className="flex flex-wrap gap-2">
      <Button type="submit" disabled={pending}>{pending ? <Spinner data-icon="inline-start" /> : null}{pending ? "Mencatat..." : `Catat pembayaran ${label} & jadikan Deal`}</Button>
      <Button type="button" variant="outline" onClick={onClose} disabled={pending}>Batal</Button>
    </div>
  </form>;
}

function jakartaMaxDateTimeLocal() {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jakarta", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }).formatToParts(new Date());
  const value = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  return `${value("year")}-${value("month")}-${value("day")}T${value("hour")}:${value("minute")}`;
}

function PipelineStageColumn({
  stage,
  canDrop,
  collapsed,
  count,
  onToggle,
  children,
}: {
  stage: OpportunityStage;
  canDrop: boolean;
  collapsed: boolean;
  count: number;
  onToggle: () => void;
  children: React.ReactNode;
}) {
  const { isOver, setNodeRef } = useDroppable({ id: stage, disabled: !canDrop });
  const Icon = STAGE_ICON[stage];
  const title = stage === "DEAL" ? "Deal (SO)" : STAGE_LABEL[stage];

  return (
    <section
      ref={setNodeRef}
      aria-label={`${title}, ${count} peluang`}
      data-collapsed={collapsed || undefined}
      className={cn(
        "flex h-[clamp(24rem,calc(100svh-18rem),44rem)] snap-start flex-col overflow-hidden rounded-lg border p-2 transition-[width] duration-200",
        collapsed ? "w-12 shrink-0" : "min-w-[20rem] flex-1",
        STAGE_SURFACE_CLASS[stage],
        isOver && "bg-primary/5 ring-2 ring-primary/20",
      )}
    >
      {collapsed ? (
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={false}
          aria-label={`Buka kolom ${title}`}
          className={cn(
            "flex h-full flex-col items-center gap-2 rounded-md py-1 outline-none transition-colors hover:bg-foreground/5 focus-visible:ring-3 focus-visible:ring-ring/50",
            STAGE_TEXT_CLASS[stage],
          )}
        >
          <ChevronRight aria-hidden="true" className="size-4 shrink-0" />
          <Icon aria-hidden="true" className="size-4 shrink-0" />
          <span className="font-mono text-xs font-bold tabular-nums">{count}</span>
          <span className="mt-1 text-sm font-bold tracking-tight" style={{ writingMode: "vertical-rl" }}>{title}</span>
        </button>
      ) : (
        <>
          <div className="flex shrink-0 items-center justify-between gap-2 px-2 py-2">
            <h2 id={`stage-${stage}`} className={cn("flex min-w-0 items-center gap-2 text-sm font-bold tracking-tight", STAGE_TEXT_CLASS[stage])}>
              <Icon aria-hidden="true" className="size-4 shrink-0" />
              <span className="truncate">{title}</span>
            </h2>
            <div className="flex shrink-0 items-center gap-1">
              <span key={count} className="animate-in fade-in-0 duration-150 font-mono text-xs font-bold tabular-nums text-foreground/80">{count}</span>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                onClick={onToggle}
                aria-expanded
                aria-label={`Tutup kolom ${title}`}
                title={`Tutup kolom ${title}`}
                className="text-muted-foreground"
              >
                <ChevronLeft aria-hidden="true" />
              </Button>
            </div>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-y-contain">
            {children}
          </div>
        </>
      )}
    </section>
  );
}

function DraggablePipelineCard({ opportunity, draggable, entering, previewing, children }: { opportunity: PipelineOpportunity; draggable: boolean; entering: boolean; previewing: boolean; children: (drag: Pick<ReturnType<typeof useDraggable>, "attributes" | "listeners" | "setActivatorNodeRef"> & { draggable: boolean }) => React.ReactNode }) {
  const { attributes, isDragging, listeners, setActivatorNodeRef, setNodeRef } = useDraggable({ id: opportunity.id, disabled: !draggable });
  return <div ref={setNodeRef} className={cn(isDragging && "opacity-35", previewing && "opacity-50", entering && "animate-in fade-in-0 slide-in-from-left-2 duration-200")}>{children({ attributes, listeners, setActivatorNodeRef, draggable })}</div>;
}

function PipelineDragPreview({ opportunity }: { opportunity: PipelineOpportunity }) {
  return <Card size="sm" className="w-[20rem] scale-[1.02] shadow-lg"><CardHeader><CardTitle>{opportunity.customer.name}</CardTitle><CardDescription>{opportunity.title}</CardDescription></CardHeader><CardContent><div className="flex flex-wrap gap-2">{opportunity.origin === "PROSPEK_FORM" ? <Badge variant="info">Prospek</Badge> : null}<span className="font-mono text-xs text-muted-foreground">{opportunity.opportunityNo}</span></div></CardContent></Card>;
}

function useReducedMotion() {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReduced(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  return reduced;
}
