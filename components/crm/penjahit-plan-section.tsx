"use client";

/* eslint-disable @next/next/no-img-element -- Thumbnail desain penjahit diunggah user & disajikan rute API dinamis; <img> disengaja agar tidak memaksa width/height dan optimasi Next. */
import { useActionState, useState } from "react";
import { useRouter } from "next/navigation";
import { FileUp } from "lucide-react";

import { savePenjahitPlanAction } from "@/app/actions/crm";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, FieldGroup, FieldLabel, FieldLegend, FieldSet } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import { toast } from "@/components/ui/toast";

export type PenjahitPlanDesign = { id: string; name: string };
export type PenjahitPlanItem = {
  id: string;
  name: string;
  /** String "YYYY-MM-DD" dari server; null = belum diisi (tampil "-" di PDF penjahit). */
  deadline: string | null;
  /** Revisi: satu produk boleh punya beberapa gambar (maks 10); tiap gambar = 1 halaman PDF. */
  designs: PenjahitPlanDesign[];
  /** Sampel per produk — hanya tampil di NOTE PDF penjahit. */
  sampleQty: number;
  sampleSize: string | null;
  /** Lengan yang menerima qty sampel di tabel ukuran PDF penjahit; null = data lama. */
  sampleSleeve: "PENDEK" | "PANJANG" | null;
};

/** Batas gambar desain penjahit per produk — sinkron dengan `PENJAHIT_DESIGN_MAX_PER_ITEM` di action. */
const MAX_DESIGNS_PER_ITEM = 10;
const DESIGN_ACCEPT = "image/png,image/jpeg";

/** Produk dianggap punya sample bila ukuran tersimpan terisi dan QTY tersimpan > 0; selain itu tampil QTY 0 (tanpa sample). */
function hasStoredSample(item: PenjahitPlanItem) {
  return Boolean(item.sampleSize?.trim()) && (item.sampleQty ?? 1) > 0;
}

/** Sampel tersimpan yang benar-benar tampil di form; data lama tanpa lengan tetap dianggap tersimpan apa adanya. */
function storedSample(item: PenjahitPlanItem) {
  return hasStoredSample(item)
    ? { qty: item.sampleQty ?? 1, size: (item.sampleSize ?? "").trim(), sleeve: item.sampleSleeve ?? "" }
    : { qty: 0, size: "", sleeve: "" };
}

/**
 * Validasi sampel sebelum unggahan apa pun dikirim. Nilai yang sama persis dengan simpanan
 * dilewatkan — termasuk data lama tanpa lengan — supaya mengubah tanggal/gambar saja tidak
 * gagal hanya karena bagian sampel lama belum lengkap. Nilai yang diubah harus lengkap:
 * QTY > 0 mewajibkan ukuran & lengan, QTY 0 hanya sah bila ukuran & lengan kosong.
 */
function sampleValidationError(item: PenjahitPlanItem, qtyRaw: string, sizeRaw: string, sleeveRaw: string) {
  const qty = Number(qtyRaw);
  if (!Number.isInteger(qty) || qty < 0) return `QTY sample ${item.name} harus berupa bilangan bulat minimal 0.`;
  const size = sizeRaw.trim();
  const sleeve = sleeveRaw === "PENDEK" || sleeveRaw === "PANJANG" ? sleeveRaw : "";
  const stored = storedSample(item);
  if (qty === stored.qty && size === stored.size && sleeve === stored.sleeve) return null;
  if (qty > 0) {
    if (!size) return `Ukuran sample ${item.name} wajib diisi bila QTY lebih dari 0.`;
    if (!sleeve) return `Lengan sample ${item.name} wajib dipilih bila QTY lebih dari 0.`;
    return null;
  }
  if (size || sleeve) return `QTY sample ${item.name} harus lebih dari 0 bila ukuran atau lengan diisi. Kosongkan ukuran & lengan untuk produk tanpa sampel.`;
  return null;
}

/**
 * Section field penjahit — Deadline Penjahit per item, QTY & ukuran & lengan sample, dan desain
 * penjahit. Dipakai di dalam dialog Edit PO supaya semua koreksi pasca-sepakati berada di
 * satu tempat.
 *
 * Semua isian memakai `defaultValue` dari data server (bukan state yang diisi saat tombol
 * diklik), jadi nilai lama selalu tampil apa adanya saat dialog dibuka. Ukuran & lengan sample
 * selalu aktif agar urutan pengisian bebas; kelengkapan sampel divalidasi di submit. Dialog
 * me-remount section ini tiap kali dibuka sehingga input file & centang hapus ikut ter-reset.
 */
export function PenjahitPlanSection({
  purchaseOrderId,
  purchaseOrderNo,
  version,
  items,
  onSaved,
}: {
  purchaseOrderId: string;
  purchaseOrderNo?: string;
  version: number;
  items: PenjahitPlanItem[];
  /** Dipanggil setelah server menyimpan; dipakai dialog induk untuk menutup diri. */
  onSaved: () => void;
}) {
  const router = useRouter();
  const [fileNames, setFileNames] = useState<Record<string, string[]>>({});
  // QTY sample dikontrol sebagai state form; nilai awal mengikuti data server dan dialog
  // di-remount tiap dibuka sehingga state selalu segar.
  const [sampleQtys, setSampleQtys] = useState<Record<string, string>>(() =>
    Object.fromEntries(items.map((item) => [item.id, String(hasStoredSample(item) ? item.sampleQty ?? 1 : 0)])),
  );
  const sampleQtyValue = (item: PenjahitPlanItem) =>
    sampleQtys[item.id] ?? String(hasStoredSample(item) ? item.sampleQty ?? 1 : 0);

  const [state, formAction, pending] = useActionState(async (prevState: { error: string | null; success: boolean }, formData: FormData) => {
    // Notifikasi proses: upload desain bisa lama, jadi beri umpan balik toast
    // (tombol submit juga menampilkan spinner) sampai server selesai.
    const toastId = toast.add({
      type: "loading",
      title: "Menyimpan perubahan penjahit…",
      description: "Menunggu deadline, sampel, dan desain selesai disimpan.",
      timeout: 0,
    });
    // Validasi sampel dulu, sebelum gambar diunggah: kegagalan di sini tampil inline di
    // dialog (bukan layar error penuh) dan pengguna bisa langsung melengkapinya.
    const validationError = items
      .map((item) => sampleValidationError(
        item,
        String(formData.get(`sampleQty-${item.id}`) ?? ""),
        String(formData.get(`sampleSize-${item.id}`) ?? ""),
        String(formData.get(`sampleSleeve-${item.id}`) ?? ""),
      ))
      .find((message) => message !== null) ?? null;
    if (validationError) {
      toast.update(toastId, {
        type: "error",
        title: "Perubahan penjahit belum tersimpan",
        description: validationError,
        timeout: 8000,
      });
      return { error: validationError, success: false };
    }
    let result: Awaited<ReturnType<typeof savePenjahitPlanAction>>;
    try {
      result = await savePenjahitPlanAction(prevState, formData);
    } catch {
      // Kegagalan transport/server dilaporkan inline agar dialog tetap terbuka untuk
      // dicoba lagi — jangan dilempar ke error boundary halaman.
      toast.update(toastId, {
        type: "error",
        title: "Perubahan penjahit belum tersimpan",
        description: "Terjadi kesalahan saat menyimpan. Coba lagi.",
        timeout: 8000,
      });
      return { error: "Terjadi kesalahan saat menyimpan. Coba lagi.", success: false };
    }
    if (result.success) {
      toast.update(toastId, {
        type: "success",
        title: "Perubahan penjahit tersimpan",
        description: "Deadline, sampel, dan desain penjahit sudah diperbarui.",
        timeout: 6000,
      });
      // Sukses: tutup dialog + muat ulang data server (deadline & thumbnail ikut segar).
      // Di luar try simpan agar kegagalan refresh tidak menggagalkan simpanan yang sukses.
      onSaved();
      router.refresh();
    } else {
      toast.update(toastId, {
        type: "error",
        title: "Perubahan penjahit belum tersimpan",
        description: result.error ?? "Coba lagi.",
        timeout: 8000,
      });
    }
    return result;
  }, { error: null, success: false });

  return (
    <form action={formAction} className="rounded-lg border p-4">
      <input type="hidden" name="purchaseOrderId" value={purchaseOrderId} />
      <input type="hidden" name="version" value={version} />
      <FieldGroup>
        <FieldSet>
          <FieldLegend>PDF penjahit</FieldLegend>
          <p className="text-xs text-muted-foreground">
            {purchaseOrderNo ? `Deadline, sampel, dan desain penjahit ${purchaseOrderNo}.` : "Deadline, sampel, dan desain penjahit."} Deadline penjahit
            berbeda dari deadline customer; kosong tampil &quot;-&quot;. Satu produk boleh memuat beberapa gambar (maksimal{" "}
            {MAX_DESIGNS_PER_ITEM}), dan setiap gambar dicetak sebagai satu halaman PDF.
          </p>
          {items.length === 0 ? (
            <p className="text-sm text-muted-foreground">PO belum memiliki produk, jadi deadline penjahit belum bisa diisi.</p>
          ) : null}
          {items.map((item) => (
            <div key={item.id} className="rounded-lg border p-3">
              <p className="mb-2 text-sm font-medium">{item.name}</p>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field>
                  <FieldLabel htmlFor={`penjahit-deadline-${item.id}`}>Deadline penjahit (opsional)</FieldLabel>
                  <Input
                    id={`penjahit-deadline-${item.id}`}
                    name={`deadline-${item.id}`}
                    type="date"
                    defaultValue={item.deadline ?? ""}
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor={`penjahit-design-${item.id}`}>Desain penjahit</FieldLabel>
                  <div className="flex flex-wrap items-center gap-2">
                    <Input
                      id={`penjahit-design-${item.id}`}
                      className="sr-only"
                      type="file"
                      multiple
                      accept={DESIGN_ACCEPT}
                      name={`designs-${item.id}`}
                      onChange={(event) => {
                        // Tangkap nama file di luar updater setState — event.currentTarget
                        // sudah null saat updater dijalankan ulang oleh React.
                        const names = Array.from(event.currentTarget.files ?? []).map((file) => file.name);
                        setFileNames((prev) => ({ ...prev, [item.id]: names }));
                      }}
                    />
                    <Button variant="outline" size="sm" render={<label htmlFor={`penjahit-design-${item.id}`} />} nativeButton={false}>
                      <FileUp data-icon="inline-start" aria-hidden="true" />
                      Pilih gambar
                    </Button>
                    <span className="min-w-0 truncate text-xs text-muted-foreground">
                      {(fileNames[item.id] ?? []).length
                        ? `${fileNames[item.id].length} gambar dipilih`
                        : `Sisa ${Math.max(0, MAX_DESIGNS_PER_ITEM - item.designs.length)} slot`}
                    </span>
                  </div>
                  {(fileNames[item.id] ?? []).length ? (
                    <ul className="text-xs text-muted-foreground">
                      {fileNames[item.id].map((name, fileIndex) => <li key={`${fileIndex}-${name}`} className="truncate" title={name}>{name}</li>)}
                    </ul>
                  ) : null}
                  <p className="text-xs text-muted-foreground">PNG atau JPG, maksimal 5 MB per gambar. Gambar baru ditambahkan, bukan menimpa. Untuk hasil terbesar, buat di Canva 1680×2400 px (portrait, isi penuh frame tanpa margin putih); tiap gambar jadi satu halaman PDF.</p>
                </Field>
              </div>
              <div className="mt-3 grid gap-3 sm:grid-cols-3">
                <Field>
                  <FieldLabel htmlFor={`penjahit-sample-qty-${item.id}`}>QTY sample</FieldLabel>
                  <Input
                    id={`penjahit-sample-qty-${item.id}`}
                    name={`sampleQty-${item.id}`}
                    type="number"
                    inputMode="numeric"
                    min={0}
                    value={sampleQtyValue(item)}
                    onChange={(event) => {
                      // Tangkap nilai di luar updater setState — event.currentTarget sudah null
                      // saat updater dijalankan ulang oleh React (mis. ketikan cepat), sehingga
                      // membaca event.currentTarget.value di dalam updater melempar error.
                      const value = event.currentTarget.value;
                      setSampleQtys((prev) => ({ ...prev, [item.id]: value }));
                    }}
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor={`penjahit-sample-size-${item.id}`}>Ukuran sample</FieldLabel>
                  <Input
                    id={`penjahit-sample-size-${item.id}`}
                    name={`sampleSize-${item.id}`}
                    type="text"
                    maxLength={40}
                    defaultValue={storedSample(item).size}
                    placeholder="Mis. M"
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor={`penjahit-sample-sleeve-${item.id}`}>Lengan sample</FieldLabel>
                  <NativeSelect
                    id={`penjahit-sample-sleeve-${item.id}`}
                    name={`sampleSleeve-${item.id}`}
                    defaultValue={storedSample(item).sleeve}
                  >
                    <NativeSelectOption value="">Pilih lengan</NativeSelectOption>
                    <NativeSelectOption value="PENDEK">Pendek</NativeSelectOption>
                    <NativeSelectOption value="PANJANG">Panjang</NativeSelectOption>
                  </NativeSelect>
                </Field>
              </div>
              <p className="mt-1 text-xs text-muted-foreground">
                Isian boleh dimulai dari mana saja. Bila ada sampel, lengkapi ketiganya: QTY lebih dari 0, ukuran, dan lengan sample wajib diisi
                semua. QTY 0 berarti produk ini tanpa sample — kosongkan juga ukuran dan lengan, ketiganya tidak dicetak. Sampel tampil di NOTE
                PDF penjahit sebagai &quot;SAMPLE SIZE ... JML ...&quot; dan tidak dicetak di PDF customer. Lengan menentukan baris PENDEK/PANJANG
                di tabel ukuran yang menerima qty sampel.
              </p>
              {item.designs.length ? (
                <div className="mt-3 flex flex-wrap items-start gap-3">
                  {item.designs.map((design, index) => {
                    // Data lama (sebelum desain multi-gambar) memakai rute tunggal.
                    const src = design.id.startsWith("legacy-")
                      ? `/api/crm/purchase-order/${purchaseOrderId}/items/${item.id}/penjahit-design`
                      : `/api/crm/purchase-order/${purchaseOrderId}/items/${item.id}/penjahit-designs/${design.id}`;
                    return (
                      <div key={design.id} className="flex flex-col items-center gap-1">
                        <a href={src} target="_blank" rel="noopener noreferrer" title={design.name}>
                          <img
                            src={src}
                            alt={`Desain penjahit ${item.name} ${index + 1}`}
                            className="h-14 w-auto rounded border bg-muted"
                          />
                        </a>
                        <label className="flex items-center gap-2 text-xs text-muted-foreground">
                          <input type="checkbox" name={`removeDesign-${design.id}`} value="1" />
                          Hapus
                        </label>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <p className="mt-2 text-xs text-muted-foreground">Belum ada desain penjahit untuk produk ini.</p>
              )}
            </div>
          ))}
        </FieldSet>
        {state.error ? (
          <Alert variant="destructive">
            <AlertTitle>Perubahan penjahit belum tersimpan</AlertTitle>
            <AlertDescription>{state.error}</AlertDescription>
          </Alert>
        ) : null}
        <div className="flex justify-end">
          <Button type="submit" disabled={pending || items.length === 0}>
            {pending ? <Spinner data-icon="inline-start" aria-hidden="true" /> : null}
            {pending ? "Menyimpan..." : "Simpan penjahit"}
          </Button>
        </div>
      </FieldGroup>
    </form>
  );
}
