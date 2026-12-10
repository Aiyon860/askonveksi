import { createSalesPicAction, deleteSalesPicAction, updateSalesPicPositionAction } from "@/app/actions/master-data";
import { PageHeader } from "@/components/page-header";
import { PageMessage } from "@/components/page-message";
import { SubmitButton } from "@/components/submit-button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { requireOwnerAreaPage } from "@/lib/auth/owner-area";
import { ROLE_LABEL } from "@/lib/crm/constants";
import { getSalesPicCandidates, getSalesPicMaster } from "@/lib/master-data";
import { Database, Trash2 } from "lucide-react";

export default async function SalesPicsPage() {
  await requireOwnerAreaPage();
  const [pics, candidates] = await Promise.all([getSalesPicMaster(), getSalesPicCandidates()]);

  return (
    <>
      <PageHeader
        title="Sales/PIC"
        description="Daftar user yang boleh dipilih sebagai Sales/PIC customer. Urutan teratas tampil pertama di dropdown."
      />
      <PageMessage />
      <div className="grid min-w-0 max-w-full gap-6 overflow-x-clip xl:grid-cols-[minmax(0,1fr)_24rem]">
        <section aria-label="Daftar Sales/PIC" className="flex min-w-0 flex-col overflow-hidden rounded-lg border bg-card">
          {pics.length ? (
            <ul className="divide-y">
              {pics.map((pic) => (
                <li key={pic.id} className="flex flex-wrap items-end gap-3 p-4">
                  <div className="min-w-0 flex-1">
                    <p className="font-medium">{pic.name}</p>
                    <p className="text-sm text-muted-foreground">
                      {pic.email} · {ROLE_LABEL[pic.role]}
                      {!pic.isActive ? " · akun nonaktif" : ""}
                    </p>
                  </div>
                  <form action={updateSalesPicPositionAction} className="flex items-end gap-2">
                    <input type="hidden" name="userId" value={pic.id} />
                    <Field>
                      <FieldLabel htmlFor={`sales-pic-position-${pic.id}`}>Urutan</FieldLabel>
                      <Input
                        id={`sales-pic-position-${pic.id}`}
                        name="position"
                        type="number"
                        min={0}
                        max={10000}
                        defaultValue={pic.salesPicPosition}
                        className="w-24"
                      />
                    </Field>
                    <SubmitButton variant="secondary" pendingLabel="Menyimpan...">Simpan</SubmitButton>
                  </form>
                  <form action={deleteSalesPicAction}>
                    <input type="hidden" name="userId" value={pic.id} />
                    <SubmitButton variant="destructive" pendingLabel="Menghapus...">
                      <Trash2 data-icon="inline-start" />
                      Hapus dari master
                    </SubmitButton>
                  </form>
                </li>
              ))}
            </ul>
          ) : (
            <Empty className="min-h-112">
              <EmptyHeader>
                <EmptyMedia variant="icon"><Database aria-hidden="true" /></EmptyMedia>
                <EmptyTitle>Belum ada Sales/PIC</EmptyTitle>
                <EmptyDescription>Tambahkan user melalui formulir di samping.</EmptyDescription>
              </EmptyHeader>
            </Empty>
          )}
        </section>

        <Card>
          <CardHeader>
            <CardTitle>Tambah Sales/PIC</CardTitle>
            <CardDescription>Pilih user aktif yang akan muncul di dropdown Sales/PIC form customer dan prospek.</CardDescription>
          </CardHeader>
          <CardContent>
            <form action={createSalesPicAction}>
              <FieldGroup>
                <Field>
                  <FieldLabel htmlFor="sales-pic-user" required>Pengguna</FieldLabel>
                  <NativeSelect id="sales-pic-user" name="userId" required disabled={!candidates.length}>
                    <NativeSelectOption value="" disabled>
                      {candidates.length ? "Pilih pengguna" : "Tidak ada kandidat"}
                    </NativeSelectOption>
                    {candidates.map((candidate) => (
                      <NativeSelectOption key={candidate.id} value={candidate.id}>
                        {candidate.name} · {ROLE_LABEL[candidate.role]}
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                  <FieldDescription>Pengguna nonaktif tidak bisa ditambahkan. Menghapus PIC dari master tidak menghapus penugasan lama.</FieldDescription>
                </Field>
                <SubmitButton pendingLabel="Menambahkan..." disabled={!candidates.length}>Tambahkan</SubmitButton>
              </FieldGroup>
            </form>
          </CardContent>
        </Card>
      </div>
    </>
  );
}
