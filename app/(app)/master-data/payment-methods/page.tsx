import { bulkUpdatePaymentMethodsAction, createPaymentMethodAction, deletePaymentMethodAction, importPaymentMethodsAction } from "@/app/actions/master-data";
import { MasterDataPage } from "@/components/master-data-page";
import { PageHeader } from "@/components/page-header";
import { PageMessage } from "@/components/page-message";
import { requireOwnerAreaPage } from "@/lib/auth/owner-area";
import { getPaymentMethods } from "@/lib/master-data";

export default async function PaymentMethodsPage() {
  await requireOwnerAreaPage();
  const items = await getPaymentMethods();
  return (
    <>
      <PageHeader title="Metode pembayaran" description="Kelola kanal penerimaan uang yang dipilih saat mencatat pembayaran invoice dan pengeluaran. Metode yang deskripsinya diisi nomor rekening otomatis muncul sebagai pilihan Rekening tujuan di form invoice." />
      <PageMessage />
      <MasterDataPage
        items={items}
        singularLabel="Metode pembayaran"
        usageLabel="Transaksi"
        createDescription="Metode baru langsung tersedia saat Admin mencatat pembayaran atau pengeluaran berikutnya. Isi deskripsi dengan nomor rekening bila metode ini boleh dipilih sebagai Rekening tujuan invoice."
        createAction={createPaymentMethodAction}
        bulkUpdateAction={bulkUpdatePaymentMethodsAction}
        deleteAction={deletePaymentMethodAction}
        importAction={importPaymentMethodsAction}
        exportDataset="master-metode-pembayaran"
      />
    </>
  );
}
