import { bulkUpdateSalesPicsAction, createSalesPicAction, deleteSalesPicAction, importSalesPicsAction } from "@/app/actions/master-data";
import { MasterDataPage } from "@/components/master-data-page";
import { PageHeader } from "@/components/page-header";
import { PageMessage } from "@/components/page-message";
import { requireOwnerAreaPage } from "@/lib/auth/owner-area";
import { getSalesPics } from "@/lib/master-data";

export const revalidate = 60;

export default async function SalesPicsPage() {
  await requireOwnerAreaPage();
  const items = await getSalesPics();
  return (
    <>
      <PageHeader title="Sales/PIC" description="Kelola nama Sales/PIC yang dipakai pada customer dan prospek. Nama bebas, tidak harus akun pengguna." />
      <PageMessage />
      <MasterDataPage
        items={items}
        singularLabel="Sales/PIC"
        createDescription="Tambahkan nama Sales/PIC baru tanpa mengubah penugasan yang sudah ada."
        createAction={createSalesPicAction}
        bulkUpdateAction={bulkUpdateSalesPicsAction}
        deleteAction={deleteSalesPicAction}
        importAction={importSalesPicsAction}
        exportDataset="master-sales-pic"
        maxNameLength={120}
      />
    </>
  );
}
