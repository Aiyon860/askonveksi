"use client";

import { Trash2 } from "lucide-react";

import { deleteInvoiceAction } from "@/app/actions/crm";
import { ConfirmSubmitButton } from "@/components/confirm-submit-button";

export function DeleteInvoiceButton({
  invoiceId,
  invoiceNo,
  version,
}: {
  invoiceId: string;
  invoiceNo: string;
  version: number;
}) {
  return (
    <form action={deleteInvoiceAction}>
      <input type="hidden" name="invoiceId" value={invoiceId} />
      <input type="hidden" name="version" value={version} />
      <ConfirmSubmitButton
        variant="destructive"
        size="icon-sm"
        title={`Hapus permanen ${invoiceNo}`}
        aria-label={`Hapus permanen invoice ${invoiceNo}`}
        pendingLabel="Menghapus..."
        confirmTitle={`Hapus permanen invoice ${invoiceNo}?`}
        confirmDescription={`Invoice ${invoiceNo} beserta Sales Order, seluruh pencatatan keuangan (pembayaran, transaksi, pengeluaran), work order produksi, pengingat, pesan WhatsApp, dan riwayatnya akan dihapus permanen. Peluang kembali ke tahap Negosiasi seolah invoice ini belum pernah dibuat. Tindakan ini tidak bisa dibatalkan.`}
        confirmLabel="Ya, hapus permanen"
      >
        <Trash2 aria-hidden="true" />
      </ConfirmSubmitButton>
    </form>
  );
}
