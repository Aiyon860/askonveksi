"use client";

/* eslint-disable @next/next/no-img-element -- Pratinjau desain baru memakai object URL sisi klien, bukan aset Next. */

import { Fragment, useActionState, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { ArrowDown, ArrowUp, FileDown, ImageIcon, Plus, Trash2, XCircle } from "lucide-react";

import { createPurchaseOrderDraftAction, createPurchaseOrderRevisionAction } from "@/app/actions/crm";
import { ensureGarmentSizeAction } from "@/app/actions/master-data";
import { updatePurchaseOrderInPlaceAction } from "@/app/actions/purchase-order-correction";
import { ClearFormButton } from "@/components/crm/clear-form-button";
import { PaymentProofPreview } from "@/components/payment-proof-preview";
import { SubmitButton } from "@/components/submit-button";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { initialFormActionState } from "@/lib/actions/form-state";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { FilePicker } from "@/components/ui/file-picker";
import { Field, FieldDescription, FieldGroup, FieldLabel, FieldLegend, FieldSet } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Separator } from "@/components/ui/separator";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { numericCellClass } from "@/lib/table-alignment";
import { Textarea } from "@/components/ui/textarea";
import { DECORATION_METHOD_LABEL, DECORATION_METHODS, DEFAULT_ROSTER_EXTRA_LABEL, effectiveRosterExtraLabel, GARMENT_TYPE_LABEL } from "@/lib/crm/constants";
import { CUSTOM_PRODUCTION_DEADLINE_VALUE, isProductionDeadlinePreset, productionDeadlineOptions } from "@/lib/crm/production-deadline";
import { buildPurchaseOrderName, buildPurchaseOrderPenjahitName } from "@/lib/crm/purchase-order-name";
import { findGarmentSizeByName, normalizeGarmentSizeName } from "@/lib/crm/size-aliases";
import { defaultPoCustomSize, poSizeColumns, remapPoSizeColumn, savedPoCustomSize } from "@/lib/crm/po-size-columns";
import { cn } from "@/lib/utils";

type SizeOption = { id: string; name: string };
export type ProductCategoryOption = { id: string; name: string; garmentType: "JERSEY" | "NON_JERSEY" | "AKSESORI" };
type SleeveLength = "PENDEK" | "PANJANG";
type RosterMode = "none" | "manual" | "excel";
type RosterRow = { key: string; memberId: string; name: string; jabatan: string; sizeId: string; sleeveLength: SleeveLength | "" };

export type PurchaseOrderItemValues = {
  key: string;
  name: string;
  // Revisi: Pola per produk (wajib) — sebelumnya satu isian global di header PO.
  pola: string;
  // Revisi: Bahan per produk — satu PO boleh memuat beberapa bahan berbeda.
  material: string;
  // Revisi: warna mengikuti produk — satu PO boleh memuat beberapa warna berbeda.
  // Warna dasar wajib; warna variasi (list) opsional.
  baseColor: string;
  variationColor: string;
  productCategoryId: string;
  decorationMethods: string[];
  designNotes: string;
  /** Gambar desain customer versi terakhir (dipakai PDF). Diisi saat Edit PO disepakati. */
  designs?: Array<{ id: string; name: string }>;
  matrix: Record<string, number>;
  /** Kolom ukuran ke-8: 7 kolom lain tetap dari Data Master, kolom ini namanya boleh diganti. */
  customSize?: SizeOption | null;
  rosterMode: RosterMode;
  roster: RosterRow[];
  /** Label kolom tambahan roster produk ini; kosong = label generik. */
  rosterExtraLabel: string;
  accessoryQuantity: string;
};

type PurchaseOrderFormValues = {
  garmentType: "JERSEY" | "NON_JERSEY" | "AKSESORI" | null;
  productCategoryId: string | null;
  namaPO?: string;
  namaPOPenjahit?: string;
  instansi: string;
  material: string;
  baseColor: string;
  variationColor: string;
  orderDate: string;
  sampleSize: string;
  notes: string;
  deadline: string;
  designDeadline: string;
  depositRequired: boolean;
  items: PurchaseOrderItemValues[];
};

function jakartaToday() {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Jakarta", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts();
  return `${parts.find((part) => part.type === "year")?.value}-${parts.find((part) => part.type === "month")?.value}-${parts.find((part) => part.type === "day")?.value}`;
}

function emptyMatrix(sizeOptions: SizeOption[]) {
  return Object.fromEntries(
    (["PENDEK", "PANJANG"] as const).flatMap((sleeveLength) => sizeOptions.map((size) => [`${sleeveLength}:${size.id}`, 0])),
  );
}

function newItem(key: string, sizeOptions: SizeOption[], name = ""): PurchaseOrderItemValues {
  const customSize = defaultPoCustomSize(sizeOptions);
  return { key, name, pola: "", material: "", baseColor: "", variationColor: "", productCategoryId: "", decorationMethods: [], designNotes: "", matrix: emptyMatrix(poSizeColumns(sizeOptions, customSize, {})), customSize, rosterMode: "none", roster: [], rosterExtraLabel: "", accessoryQuantity: "" };
}

/**
 * Petakan matriks tersimpan ke kolom ukuran aktif. Revisi harus membawa isian lama apa adanya,
 * jadi sel dengan `sizeId` lama maupun nama ukuran (data impor seperti "All Size") tetap dicoba.
 * Jumlah yang benar-benar tidak punya pasangan di master dikembalikan sebagai `dropped` supaya
 * form bisa memperingatkan admin, bukan diam-diam menjadi nol.
 */
function resolveMatrix(matrix: Record<string, number>, sizeOptions: SizeOption[]) {
  const ids = new Set(sizeOptions.map((size) => size.id));
  const byName = new Map(sizeOptions.map((size) => [size.name.toLocaleLowerCase("id-ID"), size.id]));
  const resolved = emptyMatrix(sizeOptions);
  let dropped = 0;
  for (const [key, quantity] of Object.entries(matrix)) {
    const separator = key.indexOf(":");
    const sleeveLength = separator < 0 ? "" : key.slice(0, separator);
    const sizePart = separator < 0 ? "" : key.slice(separator + 1);
    const sizeId = ids.has(sizePart) ? sizePart : findGarmentSizeByName(byName, sizePart);
    const amount = Math.max(0, Math.trunc(Number(quantity) || 0));
    if (sizeId && (sleeveLength === "PENDEK" || sleeveLength === "PANJANG")) resolved[`${sleeveLength}:${sizeId}`] += amount;
    else dropped += amount;
  }
  return { matrix: resolved, dropped };
}

function buildDesiredRoster(columns: SizeOption[], source: Record<string, number>) {
  const desired: Array<{ sizeId: string; sleeveLength: SleeveLength }> = [];
  for (const size of columns) {
    for (const sleeveLength of ["PENDEK", "PANJANG"] as const) {
      const quantity = source[`${sleeveLength}:${size.id}`] ?? 0;
      for (let index = 0; index < quantity; index += 1) desired.push({ sizeId: size.id, sleeveLength });
    }
  }
  return desired;
}

function reconcileRoster(prev: RosterRow[], desired: Array<{ sizeId: string; sleeveLength: SleeveLength }>) {
  const signature = (rows: Array<{ sizeId: string; sleeveLength: string }>) =>
    rows.map((row) => `${row.sizeId}:${row.sleeveLength}`).join(",");
  if (signature(prev) === signature(desired)) {
    let needFix = prev.length !== desired.length;
    for (let index = 0; !needFix && index < prev.length; index += 1) {
      if (prev[index].memberId !== String(index + 1)) needFix = true;
    }
    if (!needFix) return prev;
    return prev.map((row, index) => (row.memberId === String(index + 1) ? row : { ...row, memberId: String(index + 1) }));
  }
  const queues = new Map<string, RosterRow[]>();
  for (const row of prev) {
    if (!row.sizeId || !row.sleeveLength) continue;
    const key = `${row.sizeId}:${row.sleeveLength}`;
    const queue = queues.get(key);
    if (queue) queue.push(row);
    else queues.set(key, [row]);
  }
  return desired.map((item, index) => {
    const reused = queues.get(`${item.sizeId}:${item.sleeveLength}`)?.shift();
    if (reused) {
      if (reused.memberId === String(index + 1) && reused.sizeId === item.sizeId && reused.sleeveLength === item.sleeveLength) return reused;
      return { ...reused, sizeId: item.sizeId, sleeveLength: item.sleeveLength, memberId: String(index + 1) };
    }
    return { key: `auto-${item.sizeId}-${item.sleeveLength}-${index}`, memberId: String(index + 1), name: "", jabatan: "", sizeId: item.sizeId, sleeveLength: item.sleeveLength };
  });
}

const AUTOSAVE_VERSION = 9;

export function PurchaseOrderForm({
  opportunityId,
  sizeOptions,
  categoryOptions,
  initialValues,
  sourcePurchaseOrderId,
  submitLabel,
  purchaseOrderNoPreview,
  defaultInstansi,
  defaultCustomerName,
  canManageSizes = false,
  inPlaceEdit = false,
  customerDesignsEditable = false,
  customerDesignTaskId = null,
  onCancelEdit,
  lockInvoiceQuantities = false,
  purchaseOrderVersion,
}: {
  opportunityId: string;
  sizeOptions: SizeOption[];
  categoryOptions?: ProductCategoryOption[];
  initialValues?: PurchaseOrderFormValues;
  sourcePurchaseOrderId?: string;
  submitLabel?: string;
  purchaseOrderNoPreview?: string;
  defaultInstansi?: string;
  /** Nama customer/prospek untuk nama PO default. */
  defaultCustomerName?: string;
  /** Role yang boleh membuka Data Master ukuran (Admin PO/Owner/Keuangan/Developer). */
  canManageSizes?: boolean;
  /** Simpan langsung ke PO yang sama (tanpa membuat versi revisi baru). */
  inPlaceEdit?: boolean;
  /** Satu-satunya pintu ubah desain customer: dipakai saat PO draft maupun disepakati. */
  customerDesignsEditable?: boolean;
  /** Tugas desain PO ini; dipakai membuka pratinjau gambar yang sudah tersimpan. */
  customerDesignTaskId?: string | null;
  /** Menutup form edit tanpa menyimpan. */
  onCancelEdit?: () => void;
  /** Masih ada invoice aktif: qty/ukuran/struktur produk dikunci karena dipakai invoice. */
  lockInvoiceQuantities?: boolean;
  purchaseOrderVersion?: number;
}) {
  const values = initialValues;
  const hasCategoryOptions = Boolean(categoryOptions?.length);
  const orderDate = values?.orderDate || jakartaToday();
  const fieldKey = sourcePurchaseOrderId ?? "new";
  const autosaveKey = `po-draft-v2:${opportunityId}:${fieldKey}`;
  const isNewForm = !values;
  // Jumlah lama yang ukurannya tidak ada di master (mis. impor "All Size") tidak bisa ditempatkan
  // otomatis; dilaporkan di atas matriks agar tidak hilang tanpa jejak saat revisi. Produk aksesori
  // memakai isian jumlah, bukan matriks ukuran, jadi tidak ikut dihitung.
  const droppedSizeQuantity = values?.items.reduce((sum, item) => {
    const itemGarment = categoryOptions?.find((category) => category.id === item.productCategoryId)?.garmentType ?? values.garmentType;
    return itemGarment === "AKSESORI" ? sum : sum + resolveMatrix(item.matrix, sizeOptions).dropped;
  }, 0) ?? 0;

  const [items, setItems] = useState<PurchaseOrderItemValues[]>(() => {
    if (values?.items.length) {
      return values.items.map((item, index) => {
        const customSize = item.customSize ?? savedPoCustomSize(sizeOptions, item.matrix);
        return {
          ...item,
          // Kategori produk pertama yang belum punya kategori sendiri mengikuti header PO,
          // agar select kategori per produk (semua posisi) terisi sejak awal.
          productCategoryId: item.productCategoryId || (index === 0 ? values.productCategoryId ?? "" : ""),
          // PO lama: bahan & warna masih tersimpan di header. Pindahkan ke produk pertama
          // supaya form lama tetap terisi (produk lain boleh diberi isi sendiri).
          material: item.material || (index === 0 ? values.material ?? "" : ""),
          baseColor: item.baseColor || (index === 0 ? values.baseColor ?? "" : ""),
          variationColor: item.variationColor || (index === 0 ? values.variationColor ?? "" : ""),
          rosterExtraLabel: item.rosterExtraLabel ?? "",
          customSize,
          matrix: resolveMatrix(item.matrix, poSizeColumns(sizeOptions, customSize, item.matrix)).matrix,
          roster: item.roster.map((row, index) => ({ ...row, jabatan: row.jabatan ?? "", key: row.key || `saved-${index}-${row.memberId}` })),
        };
      });
    }
    return [newItem(`item-${Date.now()}`, sizeOptions)];
  });
  // Nama PO mengikuti customer + daftar item sampai admin mengetik sendiri; tiap sisi berdiri sendiri.
  const initialItemNames = (values?.items ?? []).map((item) => item.name);
  const [namaPO, setNamaPO] = useState(() => values?.namaPO?.trim()
    || buildPurchaseOrderName({ customerName: defaultCustomerName ?? "", itemNames: initialItemNames }));
  const [namaPOTouched, setNamaPOTouched] = useState(() => Boolean(values?.namaPO?.trim()));
  const [namaPOPenjahit, setNamaPOPenjahit] = useState(() => values?.namaPOPenjahit?.trim()
    || buildPurchaseOrderPenjahitName({ customerName: defaultCustomerName ?? "", itemNames: initialItemNames }));
  const [namaPOPenjahitTouched, setNamaPOPenjahitTouched] = useState(() => Boolean(values?.namaPOPenjahit?.trim()));
  useEffect(() => {
    if (!isNewForm) return;
    const itemNames = items.map((item) => item.name);
    if (!namaPOTouched) setNamaPO(buildPurchaseOrderName({ customerName: defaultCustomerName ?? "", itemNames: itemNames }));
    if (!namaPOPenjahitTouched) setNamaPOPenjahit(buildPurchaseOrderPenjahitName({ customerName: defaultCustomerName ?? "", itemNames: itemNames }));
  }, [items, defaultCustomerName, namaPOTouched, namaPOPenjahitTouched, isNewForm]);
  const [restoredDraft, setRestoredDraft] = useState(false);
  const [header, setHeader] = useState(() => ({
    instansi: values?.instansi ?? defaultInstansi ?? "",
    sampleSize: values?.sampleSize ?? "",
    notes: values?.notes ?? "",
  }));
  const [garmentType, setGarmentType] = useState(values?.garmentType ?? "");
  const [productCategoryId, setProductCategoryId] = useState(() => {
    const saved = values?.productCategoryId;
    return saved && categoryOptions?.some((category) => category.id === saved) ? saved : "";
  });
  const selectedCategory = categoryOptions?.find((category) => category.id === productCategoryId);
  const effectiveGarmentType = hasCategoryOptions ? selectedCategory?.garmentType ?? "" : garmentType;
  const legacyCategory = hasCategoryOptions && Boolean(values?.garmentType) && !selectedCategory;
  const [selectedOrderDate, setSelectedOrderDate] = useState(orderDate);
  const [deadline, setDeadline] = useState(values?.deadline ?? "");
  const [deadlineMode, setDeadlineMode] = useState<"PRESET" | "CUSTOM">(() => (
    values?.deadline && !isProductionDeadlinePreset(values.deadline, orderDate) ? "CUSTOM" : "PRESET"
  ));
  const [designDeadline, setDesignDeadline] = useState(values?.designDeadline ?? "");
  // Checkbox Deposit: gate tombol Isi Deposit di tab PO; dapat dicentang sebelum draft terbuat.
  const [depositRequired, setDepositRequired] = useState(values?.depositRequired ?? false);
  const [hasChangedOrderDate, setHasChangedOrderDate] = useState(false);
  // Naikkan untuk me-remount input file (uncontrolled) saat formulir dikosongkan.
  const [clearVersion, setClearVersion] = useState(0);
  const [previewState, setPreviewState] = useState<Record<string, { loading: boolean; error: string | null }>>({});
  // Pratinjau gambar yang baru dipilih (belum tersimpan); URL dilepas saat diganti/hapus/unmount.
  const [designPreviews, setDesignPreviews] = useState<Record<string, string[]>>({});
  const designPreviewUrls = useRef<Record<string, string[]>>({});
  function clearAllDesignPreviews() {
    Object.values(designPreviewUrls.current).flat().forEach((url) => URL.revokeObjectURL(url));
    designPreviewUrls.current = {};
    setDesignPreviews({});
  }
  useEffect(() => () => {
    Object.values(designPreviewUrls.current).flat().forEach((url) => URL.revokeObjectURL(url));
  }, []);
  function setDesignPreviewUrlsFor(key: string, files: File[]) {
    designPreviewUrls.current[key]?.forEach((url) => URL.revokeObjectURL(url));
    const urls = files.map((file) => URL.createObjectURL(file));
    designPreviewUrls.current[key] = urls;
    setDesignPreviews((prev) => ({ ...prev, [key]: urls }));
  }
  function clearDesignPreviewUrls(key: string) {
    designPreviewUrls.current[key]?.forEach((url) => URL.revokeObjectURL(url));
    designPreviewUrls.current[key] = [];
    setDesignPreviews((prev) => ({ ...prev, [key]: [] }));
  }
  // Status ganti nama kolom ukuran ke-8, satu entri per produk.
  const [sizeColumnState, setSizeColumnState] = useState<Record<string, { saving: boolean; error: string | null }>>({});
  // Nama ukuran yang belum ada di Data Master: dibuat hanya setelah admin menekan "Tambahkan".
  const [pendingSizes, setPendingSizes] = useState<Record<string, string | undefined>>({});
  // Naikkan untuk mengembalikan isi input kolom ke-8 ke nama ukuran yang tersimpan (batal/typo).
  const [resetSizeColumn, setResetSizeColumn] = useState<Record<string, number | undefined>>({});
  const sizeNameListId = `po-size-names-${fieldKey}`;
  // Kolom REQ wajib ada di matriks. Kalau master belum memilikinya, buat sekali (idempoten,
  // tercatat audit) supaya kolom REQ tidak hilang dan matriks tetap bisa disimpan.
  const [ensuredRequestSize, setEnsuredRequestSize] = useState<SizeOption | null>(null);
  const allSizes = useMemo(
    () => (ensuredRequestSize && !sizeOptions.some((size) => size.id === ensuredRequestSize.id) ? [...sizeOptions, ensuredRequestSize] : sizeOptions),
    [sizeOptions, ensuredRequestSize],
  );
  useEffect(() => {
    if (sizeOptions.some((size) => normalizeGarmentSizeName(size.name) === "REQ")) return;
    void ensureGarmentSizeAction("REQ").then((result) => { if (result.ok) setEnsuredRequestSize(result.size); });
  }, [sizeOptions]);
  // Ukuran yang sudah ada di master; dipakai untuk memastikan typo tidak langsung tersimpan.
  const masterSizeByName = useMemo(
    () => new Map(allSizes.map((size) => [size.name.toLocaleLowerCase("id-ID"), size])),
    [allSizes],
  );
  const deadlineOptions = useMemo(
    () => productionDeadlineOptions(selectedOrderDate || jakartaToday(), hasChangedOrderDate ? undefined : values?.deadline),
    [hasChangedOrderDate, selectedOrderDate, values?.deadline],
  );
  const formRef = useRef<HTMLFormElement>(null);
  const failedSubmissionRef = useRef<FormData | null>(null);
  const serverAction = inPlaceEdit ? updatePurchaseOrderInPlaceAction : sourcePurchaseOrderId ? createPurchaseOrderRevisionAction : createPurchaseOrderDraftAction;
  const [formState, formAction] = useActionState(serverAction, initialFormActionState);

  // C4: pulihkan draft tersimpan (hanya form PO baru, file Excel perlu dilampirkan ulang).
  useEffect(() => {
    if (!isNewForm) return;
    try {
      const raw = localStorage.getItem(autosaveKey);
      if (!raw) return;
      const saved = JSON.parse(raw) as { v: number; header: typeof header; items: PurchaseOrderItemValues[]; depositRequired?: boolean; namaPO?: string; namaPOTouched?: boolean; namaPOPenjahit?: string; namaPOPenjahitTouched?: boolean };
      if (saved?.v !== AUTOSAVE_VERSION || !Array.isArray(saved.items) || !saved.items.length) return;
      setHeader((prev) => ({ ...prev, ...saved.header }));
      if (typeof saved.namaPO === "string") {
        setNamaPO(saved.namaPO);
        setNamaPOTouched(Boolean(saved.namaPOTouched));
      }
      if (typeof saved.namaPOPenjahit === "string") {
        setNamaPOPenjahit(saved.namaPOPenjahit);
        setNamaPOPenjahitTouched(Boolean(saved.namaPOPenjahitTouched));
      }
      setItems(saved.items.map((item, index) => {
        const restored = newItem(item.key || `item-${Date.now()}-${index}`, sizeOptions);
        const customSize = item.customSize ?? restored.customSize ?? null;
        return {
          ...restored,
          ...item,
          customSize,
          productCategoryId: item.productCategoryId ?? "",
          rosterExtraLabel: item.rosterExtraLabel ?? "",
          matrix: resolveMatrix(item.matrix, poSizeColumns(sizeOptions, customSize, item.matrix)).matrix,
          roster: (item.roster ?? []).map((row, rowIndex) => ({ ...row, jabatan: row.jabatan ?? "", key: row.key || `saved-${rowIndex}-${row.memberId}` })),
        };
      }));
      setDepositRequired(Boolean(saved.depositRequired));
      setRestoredDraft(true);
    } catch { /* Abaikan draft rusak. */ }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // C4: simpan otomatis tiap perubahan; hapus saat sudah tersimpan di server.
  useEffect(() => {
    if (formState.ok) {
      try { localStorage.removeItem(autosaveKey); } catch { /* Abaikan. */ }
      return;
    }
    const timer = setTimeout(() => {
      try {
        localStorage.setItem(autosaveKey, JSON.stringify({
          v: AUTOSAVE_VERSION,
          header,
          namaPO,
          namaPOTouched,
          namaPOPenjahit,
          namaPOPenjahitTouched,
          depositRequired,
          items: items.map(({ key, name, pola, baseColor, variationColor, productCategoryId, decorationMethods, designNotes, matrix, customSize, rosterMode, roster, rosterExtraLabel, accessoryQuantity }) => ({
            key, name, pola, baseColor, variationColor, productCategoryId, decorationMethods, designNotes, matrix, customSize, rosterMode, rosterExtraLabel,
            roster: roster.map(({ key: rowKey, memberId, name: rowName, jabatan, sizeId, sleeveLength }) => ({ key: rowKey, memberId, name: rowName, jabatan, sizeId, sleeveLength })),
            accessoryQuantity,
          })),
        }));
      } catch { /* Penyimpanan penuh, abaikan. */ }
    }, 800);
    return () => clearTimeout(timer);
  }, [header, items, namaPO, namaPOTouched, namaPOPenjahit, namaPOPenjahitTouched, depositRequired, formState.ok, autosaveKey]);

  function updateItem(key: string, patch: Partial<PurchaseOrderItemValues>) {
    setItems((current) => current.map((item) => (item.key === key ? { ...item, ...patch } : item)));
  }

  function addItem() {
    if (items.length >= 10) return;
    setItems((current) => {
      const prev = current[current.length - 1];
      const next = newItem(`item-${Date.now()}`, sizeOptions);
      // Ulangi data sebelumnya agar tinggal ubah yang beda (mis. desain berbeda).
      if (prev) {
        next.name = prev.name;
        next.decorationMethods = [...prev.decorationMethods];
      }
      // Produk 1 selalu ikut kategori PO; produk baru langsung terisi kategori PO.
      next.productCategoryId = productCategoryId;
      // Materialisasikan kategori produk pertama ke item-nya sendiri agar select
      // kategori per produk tampil terisi dan kategori ikut pindah saat reorder.
      const withFirstCategory = current.map((item, index) =>
        index === 0 && !item.productCategoryId ? { ...item, productCategoryId } : item,
      );
      return [...withFirstCategory, next];
    });
  }

  function removeItem(key: string) {
    setItems((current) => (current.length > 1 ? current.filter((item) => item.key !== key) : current));
  }

  /** Pindahkan satu produk ke posisi lain; seluruh isi produk (ukuran, roster, desain) ikut pindah. */
  function moveItem(key: string, toIndex: number) {
    const fromIndex = items.findIndex((item) => item.key === key);
    if (fromIndex < 0) return;
    const targetIndex = Math.min(Math.max(toIndex, 0), items.length - 1);
    if (targetIndex === fromIndex) return;
    // Snapshot submisi gagal dipetakan berdasarkan nama field per posisi (`item-0-*`, dst),
    // jadi snapshot lama tidak boleh diterapkan ulang setelah urutan berubah.
    failedSubmissionRef.current = null;
    const newFirst = targetIndex === 0 ? items[fromIndex] : items[0];
    setProductCategoryId(newFirst.productCategoryId || productCategoryId);
    setItems((current) => {
      const from = current.findIndex((item) => item.key === key);
      if (from < 0) return current;
      // Kategori produk pertama yang belum termaterialisasi mengikuti header saat ini.
      const materialized = current.map((item, index) =>
        index === 0 && !item.productCategoryId && productCategoryId ? { ...item, productCategoryId } : item,
      );
      const [moved] = materialized.splice(from, 1);
      if (!moved) return current;
      materialized.splice(targetIndex, 0, moved);
      return materialized;
    });
  }

  /**
   * Kosongkan seluruh isian di layar (belum menyentuh server) supaya PO yang berubah
   * total tidak perlu dihapus satu per satu. Saat invoice aktif, jumlah/ukuran tetap
   * dipertahankan karena angka itu dipakai invoice dan dikunci oleh server.
   */
  function clearForm() {
    setHeader({ instansi: "", sampleSize: "", notes: "" });
    setNamaPOTouched(false);
    setNamaPOPenjahitTouched(false);
    setGarmentType("");
    setProductCategoryId("");
    setSelectedOrderDate(jakartaToday());
    setDeadline("");
    setDeadlineMode("PRESET");
    setDesignDeadline("");
    setDepositRequired(false);
    setHasChangedOrderDate(false);
    setPreviewState({});
    clearAllDesignPreviews();
    setPendingSizes({});
    setSizeColumnState({});
    setClearVersion((version) => version + 1);
    setItems((current) => lockInvoiceQuantities
      ? current.map((item) => ({
          ...item,
          name: "",
          pola: "",
          material: "",
          baseColor: "",
          variationColor: "",
          designNotes: "",
          designs: [],
        }))
      : [newItem(`item-${Date.now()}`, sizeOptions)]);
  }

  /** Kolom ukuran satu produk: 7 tetap dari master, kolom ke-8 pilihan admin, plus ukuran PO lama. */
  function itemColumns(item: PurchaseOrderItemValues) {
    return poSizeColumns(allSizes, item.customSize ?? null, item.matrix);
  }

  /**
   * Ganti nama kolom ukuran ke-8. Nama yang sudah ada di Data Master langsung dipakai tanpa
   * menyentuh database; nama baru hanya diusulkan dan dibuat setelah admin menekan "Tambahkan"
   * (supaya typo tidak ikut tersimpan sebagai ukuran). Jumlah kedua lengan ikut pindah.
   */
  function resetCustomSizeInput(itemKey: string) {
    setPendingSizes((prev) => ({ ...prev, [itemKey]: undefined }));
    setResetSizeColumn((prev) => ({ ...prev, [itemKey]: (prev[itemKey] ?? 0) + 1 }));
  }

  function applyCustomSize(item: PurchaseOrderItemValues, nextSize: SizeOption) {
    const current = item.customSize ?? null;
    const clash = itemColumns(item).find((size) => size.id !== current?.id && normalizeGarmentSizeName(size.name) === normalizeGarmentSizeName(nextSize.name));
    if (clash) {
      resetCustomSizeInput(item.key);
      setSizeColumnState((prev) => ({ ...prev, [item.key]: { saving: false, error: `Ukuran ${nextSize.name} sudah ada di kolom lain tabel ini.` } }));
      return;
    }
    updateItem(item.key, {
      customSize: nextSize,
      matrix: remapPoSizeColumn(item.matrix, current?.id ?? "", nextSize.id),
      roster: item.roster.map((row) => (row.sizeId === current?.id ? { ...row, sizeId: nextSize.id } : row)),
    });
    setSizeColumnState((prev) => ({ ...prev, [item.key]: { saving: false, error: null } }));
    setPendingSizes((prev) => ({ ...prev, [item.key]: undefined }));
  }

  function handleCustomSizeCommit(item: PurchaseOrderItemValues, input: HTMLInputElement) {
    const rawName = input.value.trim();
    const current = item.customSize ?? null;
    if (!rawName) {
      resetCustomSizeInput(item.key);
      setSizeColumnState((prev) => ({ ...prev, [item.key]: { saving: false, error: "Nama ukuran tidak boleh kosong." } }));
      return;
    }
    if (normalizeGarmentSizeName(rawName) === normalizeGarmentSizeName(current?.name ?? "")) {
      resetCustomSizeInput(item.key);
      return;
    }
    const existing = findGarmentSizeByName(masterSizeByName, rawName);
    if (existing) {
      applyCustomSize(item, existing);
      return;
    }
    setSizeColumnState((prev) => ({ ...prev, [item.key]: { saving: false, error: null } }));
    setPendingSizes((prev) => ({ ...prev, [item.key]: rawName }));
  }

  async function confirmNewSize(item: PurchaseOrderItemValues, name: string) {
    setSizeColumnState((prev) => ({ ...prev, [item.key]: { saving: true, error: null } }));
    const result = await ensureGarmentSizeAction(name);
    if (!result.ok) {
      resetCustomSizeInput(item.key);
      setSizeColumnState((prev) => ({ ...prev, [item.key]: { saving: false, error: result.message } }));
      return;
    }
    applyCustomSize(item, result.size);
  }

  function syncRoster(item: PurchaseOrderItemValues, source: Record<string, number>) {
    const desired = buildDesiredRoster(poSizeColumns(allSizes, item.customSize ?? null, source), source);
    if (desired.length > 5_000) return;
    updateItem(item.key, { roster: reconcileRoster(item.roster, desired) });
  }

  function updateMatrixValue(item: PurchaseOrderItemValues, matrixKey: string, rawValue: string) {
    const parsed = Number(rawValue);
    const quantity = rawValue === "" || !Number.isFinite(parsed)
      ? 0
      : Math.min(10_000_000, Math.max(0, Math.trunc(parsed)));
    const next = { ...item.matrix, [matrixKey]: quantity };
    updateItem(item.key, { matrix: next });
    if (item.rosterMode === "manual") syncRoster({ ...item, matrix: next }, next);
  }

  function handleRosterModeChange(item: PurchaseOrderItemValues, next: RosterMode) {
    updateItem(item.key, { rosterMode: next });
    if (next === "manual") syncRoster(item, item.matrix);
  }

  function rowTotal(columns: SizeOption[], item: PurchaseOrderItemValues, sleeveLength: SleeveLength) {
    return columns.reduce((total, size) => total + (item.matrix[`${sleeveLength}:${size.id}`] ?? 0), 0);
  }

  function rosterTotal(columns: SizeOption[], item: PurchaseOrderItemValues) {
    return columns.reduce((total, size) => total + (item.matrix[`PENDEK:${size.id}`] ?? 0) + (item.matrix[`PANJANG:${size.id}`] ?? 0), 0);
  }

  function toggleDecoration(item: PurchaseOrderItemValues, method: string) {
    const next = item.decorationMethods.includes(method)
      ? item.decorationMethods.filter((value) => value !== method)
      : [...item.decorationMethods, method];
    updateItem(item.key, { decorationMethods: next });
  }

  // C3: pratinjau Excel → isi matriks otomatis sesuai isi file.
  async function previewRosterFile(item: PurchaseOrderItemValues, file: File) {
    setPreviewState((prev) => ({ ...prev, [item.key]: { loading: true, error: null } }));
    try {
      const body = new FormData();
      body.set("file", file);
      const response = await fetch("/api/crm/roster-preview", { method: "POST", body });
      const result = (await response.json()) as { ok: boolean; message?: string; counts?: Array<{ sleeveLength: SleeveLength; size: string; quantity: number }> };
      if (!result.ok) throw new Error(result.message || "File roster tidak valid.");
      const columns = itemColumns(item);
      const byName = new Map(columns.map((size) => [size.name.toLocaleLowerCase("id-ID"), size.id]));
      const next = emptyMatrix(columns);
      const unknown: string[] = [];
      for (const row of result.counts ?? []) {
        const id = findGarmentSizeByName(byName, row.size);
        if (!id) { unknown.push(row.size); continue; }
        next[`${row.sleeveLength}:${id}`] = (next[`${row.sleeveLength}:${id}`] ?? 0) + row.quantity;
      }
      updateItem(item.key, { matrix: next });
      setPreviewState((prev) => ({
        ...prev,
        [item.key]: { loading: false, error: unknown.length ? `Ukuran tidak ada di kolom tabel ini (tidak ikut terisi): ${[...new Set(unknown)].join(", ")}` : null },
      }));
    } catch (error) {
      setPreviewState((prev) => ({ ...prev, [item.key]: { loading: false, error: error instanceof Error ? error.message : "File roster tidak valid." } }));
    }
  }

  function handleRosterFileChange(item: PurchaseOrderItemValues, file: File | undefined) {
    if (file && item.rosterMode === "excel") void previewRosterFile(item, file);
  }

  function updateAccessoryQuantity(item: PurchaseOrderItemValues, rawValue: string) {
    if (rawValue === "") {
      updateItem(item.key, { accessoryQuantity: "" });
      return;
    }
    if (!/^\d+$/.test(rawValue.trim())) return;
    updateItem(item.key, { accessoryQuantity: String(Math.min(10_000_000, Math.max(0, Number(rawValue.trim())))) });
  }

  function handleCategoryChange(nextId: string) {
    setProductCategoryId(nextId);
    // Header PO adalah kategori produk pertama; samakan dengan item posisi pertama.
    setItems((current) =>
      current.map((item, index) => (index === 0 && item.productCategoryId !== nextId ? { ...item, productCategoryId: nextId } : item)),
    );
  }

  useEffect(() => {
    if (formState.ok || !failedSubmissionRef.current || !formRef.current) return;
    const savedValues = failedSubmissionRef.current;
    for (const [name, value] of savedValues.entries()) {
      if (typeof value !== "string") continue;
      const controls = formRef.current.elements.namedItem(name);
      if (!controls || controls instanceof RadioNodeList) continue;
      if (!(controls instanceof HTMLInputElement || controls instanceof HTMLSelectElement || controls instanceof HTMLTextAreaElement)) continue;
      controls.value = value;
    }
  }, [formState]);

  return (
    <form ref={formRef} action={formAction} onSubmit={(event) => { failedSubmissionRef.current = new FormData(event.currentTarget); }} className="min-w-0 max-w-full">
      <input type="hidden" name="opportunityId" value={opportunityId} />
      {/* Header tetap mengikuti bahan produk pertama untuk konsumsi data lama; isiannya ada di tiap produk. */}
      <input type="hidden" name="material" value={items[0]?.material ?? ""} />
      {sourcePurchaseOrderId && !inPlaceEdit ? <input type="hidden" name="sourcePurchaseOrderId" value={sourcePurchaseOrderId} /> : null}
      {inPlaceEdit && sourcePurchaseOrderId ? <input type="hidden" name="purchaseOrderId" value={sourcePurchaseOrderId} /> : null}
      {inPlaceEdit && purchaseOrderVersion !== undefined ? <input type="hidden" name="version" value={purchaseOrderVersion} /> : null}
      <FieldGroup>
        {lockInvoiceQuantities ? (
          <Alert>
            <AlertTitle>Qty &amp; ukuran produk dikunci</AlertTitle>
            <AlertDescription>
              Masih ada invoice aktif pada PO ini, jadi jumlah ukuran, jumlah produk, dan kategori produk tidak dapat diubah. Batalkan invoice tersebut
              terlebih dahulu bila qty memang harus berubah. Isian lain tetap bisa disimpan tanpa membatalkan invoice.
            </AlertDescription>
          </Alert>
        ) : null}
        {restoredDraft ? <Alert><AlertTitle>Draft tersimpan dipulihkan</AlertTitle><AlertDescription>Isian terakhir Anda dikembalikan otomatis. Lampirkan ulang file Excel bila memakai Impor Excel.</AlertDescription></Alert> : null}
        <FieldSet>
          <FieldLegend>Informasi pesanan</FieldLegend>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field><FieldLabel htmlFor={`po-reference-${fieldKey}`}>Nomor PO</FieldLabel><Input id={`po-reference-${fieldKey}`} value={purchaseOrderNoPreview ?? "Akan dibuat saat disimpan"} readOnly /></Field>
            <Field>
              <FieldLabel htmlFor={`po-nama-${fieldKey}`}>Nama PO Customer</FieldLabel>
              <Input
                id={`po-nama-${fieldKey}`}
                name="namaPO"
                value={namaPO}
                onChange={(event) => { setNamaPOTouched(true); setNamaPO(event.target.value); }}
                placeholder="PO CUST NamaCustomer/NamaItem"
              />
              <FieldDescription>Bebas diubah. Menjadi kop dan nama file PDF customer apa adanya.</FieldDescription>
            </Field>
            <Field>
              <FieldLabel htmlFor={`po-nama-penjahit-${fieldKey}`}>Nama PO Penjahit</FieldLabel>
              <Input
                id={`po-nama-penjahit-${fieldKey}`}
                name="namaPOPenjahit"
                value={namaPOPenjahit}
                onChange={(event) => { setNamaPOPenjahitTouched(true); setNamaPOPenjahit(event.target.value); }}
                placeholder="PO PENJAHIT NamaCustomer/NamaItem"
              />
              <FieldDescription>Bebas diubah. Menjadi kop dan nama file PDF penjahit apa adanya.</FieldDescription>
            </Field>
            {hasCategoryOptions ? (
              <Field>
                <FieldLabel htmlFor={`po-category-${fieldKey}`} required>Kategori produk</FieldLabel>
                <NativeSelect id={`po-category-${fieldKey}`} name="productCategoryId" required disabled={lockInvoiceQuantities || undefined} value={productCategoryId} onChange={(event) => handleCategoryChange(event.currentTarget.value)}>
                  <NativeSelectOption value="" disabled>Pilih kategori produk</NativeSelectOption>
                  {categoryOptions?.map((category) => (
                    <NativeSelectOption key={category.id} value={category.id}>{category.name}</NativeSelectOption>
                  ))}
                </NativeSelect>
                <input type="hidden" name="garmentType" value={selectedCategory?.garmentType ?? values?.garmentType ?? ""} />
                {selectedCategory ? <FieldDescription>Jenis: {GARMENT_TYPE_LABEL[selectedCategory.garmentType]}</FieldDescription> : null}
                {legacyCategory ? <FieldDescription>Kategori sebelumnya tidak tersedia. Pilih ulang kategori produk untuk PO ini.</FieldDescription> : null}
              </Field>
            ) : (
              <Field><FieldLabel htmlFor={`po-garment-${fieldKey}`} required>Jenis pakaian</FieldLabel><NativeSelect id={`po-garment-${fieldKey}`} name="garmentType" required disabled={lockInvoiceQuantities || undefined} value={garmentType} onChange={(event) => setGarmentType(event.currentTarget.value)}><NativeSelectOption value="" disabled>Pilih jenis pakaian</NativeSelectOption><NativeSelectOption value="JERSEY">Jersey</NativeSelectOption><NativeSelectOption value="NON_JERSEY">Non-jersey</NativeSelectOption></NativeSelect></Field>
            )}
            <Field><FieldLabel htmlFor={`po-instansi-${fieldKey}`} required>Perusahaan/Instansi</FieldLabel><Input id={`po-instansi-${fieldKey}`} name="instansi" required minLength={2} maxLength={160} value={header.instansi} onChange={(event) => setHeader((prev) => ({ ...prev, instansi: event.target.value }))} placeholder="Contoh: PT Maju / Dinas Pendidikan" /></Field>
            <Field><FieldLabel htmlFor={`po-order-date-${fieldKey}`}>Tanggal order</FieldLabel><Input id={`po-order-date-${fieldKey}`} name="orderDate" type="date" value={selectedOrderDate} onChange={(event) => { const nextOrderDate = event.currentTarget.value; setSelectedOrderDate(nextOrderDate); setDeadline(""); setDeadlineMode("PRESET"); setDesignDeadline((current) => current && current < nextOrderDate ? "" : current); setHasChangedOrderDate(true); }} /></Field>
            <Field>
              <FieldLabel htmlFor={`po-deadline-${fieldKey}`}>Deadline produksi (opsional)</FieldLabel>
              <NativeSelect
                id={`po-deadline-${fieldKey}`}
                value={deadlineMode === "CUSTOM" ? CUSTOM_PRODUCTION_DEADLINE_VALUE : deadline}
                onChange={(event) => {
                  const next = event.currentTarget.value;
                  if (next === CUSTOM_PRODUCTION_DEADLINE_VALUE) {
                    setDeadlineMode("CUSTOM");
                    setDeadline("");
                  } else {
                    setDeadlineMode("PRESET");
                    setDeadline(next);
                  }
                }}
                className="w-full"
              >
                <NativeSelectOption value="">Tanpa deadline</NativeSelectOption>
                {deadlineOptions.map((option) => (
                  <NativeSelectOption key={option.value} value={option.value}>{option.label}</NativeSelectOption>
                ))}
                <NativeSelectOption value={CUSTOM_PRODUCTION_DEADLINE_VALUE}>Tanggal kustom</NativeSelectOption>
              </NativeSelect>
              {deadlineMode === "CUSTOM" ? (
                <Input
                  id={`po-deadline-custom-${fieldKey}`}
                  name="deadline"
                  type="date"
                  min={selectedOrderDate || jakartaToday()}
                  value={deadline}
                  aria-label="Tanggal deadline produksi kustom"
                  onChange={(event) => setDeadline(event.currentTarget.value)}
                />
              ) : (
                <input type="hidden" name="deadline" value={deadline} />
              )}
              <FieldDescription>Opsional — biarkan “Tanpa deadline” bila belum ada tanggal; di dokumen tampil “-”. Dihitung dari tanggal order, atau pilih tanggal kustom.</FieldDescription>
            </Field>
            <Field><FieldLabel htmlFor={`po-design-deadline-${fieldKey}`} required>Deadline upload desain</FieldLabel><Input id={`po-design-deadline-${fieldKey}`} name="designDeadline" type="date" required min={selectedOrderDate || jakartaToday()} value={designDeadline} onChange={(event) => setDesignDeadline(event.currentTarget.value)} /></Field>
            <Field>
              <FieldLabel htmlFor={`po-deposit-required-${fieldKey}`}>Deposit</FieldLabel>
              <label className={cn("flex cursor-pointer items-center gap-3 rounded-md border px-3 py-2.5 text-sm transition-colors", depositRequired ? "border-primary bg-primary/10 font-medium" : "text-muted-foreground hover:bg-muted/50")}>
                <Checkbox checked={depositRequired} onCheckedChange={(checked) => setDepositRequired(checked)} aria-label="PO ini memerlukan deposit" />
                Perlu deposit
                <input id={`po-deposit-required-${fieldKey}`} type="checkbox" name="depositRequired" checked={depositRequired} readOnly className="sr-only" />
              </label>
              <FieldDescription>Centang bila customer membayar deposit desain. Tombol Isi Deposit di tab PO muncul hanya untuk PO yang dicentang.</FieldDescription>
            </Field>
            {effectiveGarmentType === "JERSEY" ? (
              <Field><FieldLabel htmlFor={`po-sample-size-${fieldKey}`}>Ukuran sampel</FieldLabel><NativeSelect id={`po-sample-size-${fieldKey}`} name="sampleSize" value={header.sampleSize} onChange={(event) => setHeader((prev) => ({ ...prev, sampleSize: event.target.value }))}><NativeSelectOption value="">Tanpa ukuran sampel</NativeSelectOption>{sizeOptions.map((size) => <NativeSelectOption key={size.id} value={size.name}>{size.name}</NativeSelectOption>)}</NativeSelect></Field>
            ) : null}
          </div>
        </FieldSet>

        {droppedSizeQuantity > 0 ? (
          <Alert>
            <AlertTitle>Sebagian jumlah ukuran tidak terbawa</AlertTitle>
            <AlertDescription>
              Dokumen ini memakai ukuran yang tidak ada di Data Master (mis. “All Size”), jadi {droppedSizeQuantity.toLocaleString("id-ID")} pcs tidak dapat
              ditempatkan otomatis. Lengkapi matriks ukuran sebelum menyimpan revisi.
            </AlertDescription>
          </Alert>
        ) : null}

        {items.map((item, index) => {
          const prefix = `item-${index}-`;
          const columns = itemColumns(item);
          const total = rosterTotal(columns, item);
          const sizeColumn = sizeColumnState[item.key];
          const pendingSizeName = pendingSizes[item.key];
          const itemCategory = categoryOptions?.find((category) => category.id === item.productCategoryId);
          const itemGarment = itemCategory?.garmentType ?? effectiveGarmentType;
          const itemIsAccessory = itemGarment === "AKSESORI";
          const rosterExtraLabel = effectiveRosterExtraLabel(item.rosterExtraLabel);
          return (
            <Fragment key={item.key}>
            <FieldSet className="rounded-xl border-2 border-primary/25 bg-primary/[0.04] p-4">
              <FieldLegend className="rounded-full bg-primary px-4 py-1 font-semibold text-primary-foreground">{items.length > 1 ? `Produk ${index + 1}${item.name ? ` — ${item.name}` : ""}` : "Produk"}</FieldLegend>
              <input type="hidden" name="itemKey" value={item.key} />
              {items.length > 1 ? (
                <div className="mb-4 flex flex-wrap items-center gap-2">
                  <span className="text-xs font-medium text-muted-foreground">Urutan produk</span>
                  <Button
                    type="button"
                    variant="outline"
                    size="icon-sm"
                    className="h-10 w-10"
                    onClick={() => moveItem(item.key, index - 1)}
                    disabled={index === 0 || undefined}
                    aria-label={`Pindahkan ${item.name.trim() || `produk ${index + 1}`} ke atas`}
                    title="Pindah ke atas"
                  >
                    <ArrowUp aria-hidden="true" />
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="icon-sm"
                    className="h-10 w-10"
                    onClick={() => moveItem(item.key, index + 1)}
                    disabled={index === items.length - 1 || undefined}
                    aria-label={`Pindahkan ${item.name.trim() || `produk ${index + 1}`} ke bawah`}
                    title="Pindah ke bawah"
                  >
                    <ArrowDown aria-hidden="true" />
                  </Button>
                  <NativeSelect
                    className="w-36"
                    value={String(index + 1)}
                    onChange={(event) => moveItem(item.key, Number(event.currentTarget.value) - 1)}
                    aria-label={`Posisi ${item.name.trim() || `produk ${index + 1}`}`}
                  >
                    {items.map((_item, optionIndex) => (
                      <NativeSelectOption key={optionIndex} value={String(optionIndex + 1)}>
                        Posisi {optionIndex + 1}
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                </div>
              ) : null}
              <div className="grid gap-4 sm:grid-cols-2">
                {/* Revisi: isian global "Nama Produk" dihapus — nama + pola kini sebaris per produk. */}
                <Field><FieldLabel htmlFor={`${prefix}name-${fieldKey}`} required>Nama produk</FieldLabel><Input id={`${prefix}name-${fieldKey}`} name={`${prefix}name`} required minLength={2} maxLength={120} value={item.name} onChange={(event) => updateItem(item.key, { name: event.target.value })} placeholder="Contoh: Jersey home" /></Field>
                <Field><FieldLabel htmlFor={`${prefix}pola-${fieldKey}`} required>Pola</FieldLabel><Input id={`${prefix}pola-${fieldKey}`} name={`${prefix}pola`} required minLength={2} maxLength={120} value={item.pola} onChange={(event) => updateItem(item.key, { pola: event.target.value })} placeholder="Contoh: Jaket komunitas" /></Field>
                {/* Revisi: bahan mengikuti produk — tiap produk boleh beda bahan dalam satu nomor PO. */}
                <Field><FieldLabel htmlFor={`${prefix}material-${fieldKey}`} required>Bahan</FieldLabel><Input id={`${prefix}material-${fieldKey}`} name={`${prefix}material`} required minLength={2} maxLength={120} value={item.material} onChange={(event) => updateItem(item.key, { material: event.target.value })} placeholder="Contoh: Cotton Combed 30s" aria-label={`Bahan produk ${index + 1}`} /></Field>
                {/* Revisi: warna mengikuti produk — tiap produk boleh beda warna dalam satu nomor PO. */}
                <Field>
                  <FieldLabel htmlFor={`${prefix}base-color-${fieldKey}`} required>Warna dasar</FieldLabel>
                  <Input
                    id={`${prefix}base-color-${fieldKey}`}
                    name={`${prefix}baseColor`}
                    required
                    maxLength={120}
                    value={item.baseColor}
                    onChange={(event) => updateItem(item.key, { baseColor: event.target.value })}
                    placeholder="Contoh: Based (Merah): M-727, Based (Biru): B-012"
                    aria-label={`Warna dasar produk ${index + 1}`}
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor={`${prefix}variation-color-${fieldKey}`}>Warna variasi</FieldLabel>
                  <Input
                    id={`${prefix}variation-color-${fieldKey}`}
                    name={`${prefix}variationColor`}
                    maxLength={240}
                    value={item.variationColor}
                    onChange={(event) => updateItem(item.key, { variationColor: event.target.value })}
                    placeholder="Opsional, contoh: Kuning (K-04)"
                    aria-label={`Warna variasi produk ${index + 1}`}
                  />
                </Field>
                {hasCategoryOptions && items.length > 1 ? (
                  <Field>
                    <FieldLabel htmlFor={`${prefix}category-${fieldKey}`} required>Kategori Produk {index + 1}</FieldLabel>
                    <NativeSelect
                      id={`${prefix}category-${fieldKey}`}
                      name={`${prefix}productCategoryId`}
                      required
                      disabled={lockInvoiceQuantities || undefined}
                      value={item.productCategoryId}
                      onChange={(event) => {
                        updateItem(item.key, { productCategoryId: event.currentTarget.value });
                        // Header PO mengikuti kategori produk di posisi pertama.
                        if (index === 0) setProductCategoryId(event.currentTarget.value);
                      }}
                      className="w-full"
                    >
                      <NativeSelectOption value="" disabled>Pilih kategori produk</NativeSelectOption>
                      {categoryOptions?.map((category) => (
                        <NativeSelectOption key={category.id} value={category.id}>{category.name}</NativeSelectOption>
                      ))}
                    </NativeSelect>
                    <FieldDescription>Beda jenis produk wajib beda kategori.</FieldDescription>
                  </Field>
                ) : null}
                <Field className="sm:col-span-2">
                  <FieldLabel required>Metode dekorasi</FieldLabel>
                  <div className="flex flex-wrap gap-2">
                    {DECORATION_METHODS.map((method) => (
                      <label key={method} className={cn("flex cursor-pointer items-center gap-2 rounded-md border px-3 py-2 text-sm transition-colors", item.decorationMethods.includes(method) ? "border-primary bg-primary/10 font-medium" : "text-muted-foreground hover:bg-muted/50")}>
                        <Checkbox checked={item.decorationMethods.includes(method)} onCheckedChange={() => toggleDecoration(item, method)} aria-label={`${DECORATION_METHOD_LABEL[method]} produk ${index + 1}`} />
                        {DECORATION_METHOD_LABEL[method]}
                        <input type="checkbox" name={`${prefix}decorationMethod`} value={method} checked={item.decorationMethods.includes(method)} readOnly className="sr-only" />
                      </label>
                    ))}
                  </div>
                </Field>
              </div>

              {itemIsAccessory ? (
                <div className="mt-4 grid gap-4 sm:max-w-xs">
                  <Field>
                    <FieldLabel htmlFor={`${prefix}accessory-${fieldKey}`} required>Jumlah produk</FieldLabel>
                    <input type="hidden" name={`${prefix}sizeId`} value={sizeOptions[0]?.id ?? ""} />
                    <input type="hidden" name={`${prefix}sleeveLength`} value="PENDEK" />
                    <input type="hidden" name={`${prefix}rosterMode`} value="none" />
                    <Input
                      id={`${prefix}accessory-${fieldKey}`}
                      name={`${prefix}sizeQuantity`}
                      type="number"
                      min={1}
                      max={10_000_000}
                      step={1}
                      inputMode="numeric"
                      required
                      disabled={lockInvoiceQuantities || undefined}
                      value={item.accessoryQuantity}
                      onFocus={(event) => event.currentTarget.select()}
                      onKeyDown={(event) => { if (["-", "+", ".", ",", "e", "E"].includes(event.key)) event.preventDefault(); }}
                      onChange={(event) => updateAccessoryQuantity(item, event.currentTarget.value)}
                      aria-label={`Jumlah produk ${item.name || index + 1}`}
                      className="w-full text-center font-mono tabular-nums disabled:opacity-100"
                    />
                  </Field>
                </div>
              ) : (
                <>
                  <FieldSet>
                    <FieldLegend>Matriks ukuran dan jumlah</FieldLegend>
                    <FieldDescription>
                      Isi nol untuk kombinasi yang tidak dipesan. Total roster, jika ada, harus sama per ukuran.
                      {" "}Kolom <span className="font-medium">REQ</span> selalu ada di kanan. Nama kolom ukuran ke-8 bisa diganti:
                      nama yang sudah ada di Data Master langsung dipakai, nama baru dikonfirmasi dulu sebelum ditambahkan.
                      {canManageSizes ? (
                        <>
                          {" "}Ukuran kolom 1–7 diatur di{" "}
                          <Link href="/master-data/garment-sizes" target="_blank" rel="noreferrer" className="font-medium text-primary underline underline-offset-4">
                            Data Master ukuran
                          </Link>{" "}
                          (muat ulang halaman ini setelah diubah).
                        </>
                      ) : null}
                    </FieldDescription>
                    <datalist id={sizeNameListId}>
                      {allSizes.map((size) => <option key={size.id} value={size.name} />)}
                    </datalist>
                    <Table containerClassName="max-w-full rounded-lg border">
                      <TableHeader><TableRow><TableHead>Model</TableHead>{columns.map((size) => {
                        const isCustom = size.id === item.customSize?.id;
                        return (
                          <TableHead key={size.id} className="min-w-[4.5rem] text-center">
                            {isCustom ? (
                              <Input
                                key={`${item.key}-${size.id}-${resetSizeColumn[item.key] ?? 0}`}
                                defaultValue={size.name}
                                maxLength={40}
                                list={sizeNameListId}
                                disabled={sizeColumn?.saving || lockInvoiceQuantities || undefined}
                                aria-label={`Nama ukuran kolom yang bisa diubah, produk ${index + 1}`}
                                title="Ganti nama ukuran kolom ini"
                                className="w-full min-w-0 text-center font-semibold"
                                onKeyDown={(event) => {
                                  if (event.key === "Enter") { event.preventDefault(); event.currentTarget.blur(); }
                                  if (event.key === "Escape") { resetCustomSizeInput(item.key); event.currentTarget.blur(); }
                                }}
                                onBlur={(event) => handleCustomSizeCommit(item, event.currentTarget)}
                              />
                            ) : size.name}
                          </TableHead>
                        );
                      })}<TableHead className="text-right">Total</TableHead></TableRow></TableHeader>
                      <TableBody>{(["PENDEK", "PANJANG"] as const).map((sleeveLength) => (
                        <TableRow key={sleeveLength}>
                          <TableCell className="font-medium">{sleeveLength === "PENDEK" ? "Pendek" : "Panjang"}</TableCell>
                          {columns.map((size) => {
                            const key = `${sleeveLength}:${size.id}`;
                            return <TableCell key={size.id} className="p-2"><input type="hidden" name={`${prefix}sizeId`} value={size.id} /><input type="hidden" name={`${prefix}sleeveLength`} value={sleeveLength} /><Input name={`${prefix}sizeQuantity`} type="number" min={0} max={10_000_000} step={1} inputMode="numeric" required disabled={lockInvoiceQuantities || undefined} value={item.matrix[key] ?? 0} onFocus={(event) => event.currentTarget.select()} onKeyDown={(event) => { if (["-", "+", ".", ",", "e", "E"].includes(event.key)) event.preventDefault(); }} onChange={(event) => updateMatrixValue(item, key, event.currentTarget.value)} aria-label={`${sleeveLength === "PENDEK" ? "Pendek" : "Panjang"} ukuran ${size.name} produk ${index + 1}`} className="w-full min-w-0 text-center font-mono tabular-nums disabled:opacity-100" /></TableCell>;
                          })}
                          <TableCell className={numericCellClass(rowTotal(columns, item, sleeveLength), "text-right font-mono font-medium tabular-nums")}>{rowTotal(columns, item, sleeveLength)}</TableCell>
                        </TableRow>
                      ))}</TableBody>
                    </Table>
                    {sizeColumn?.error ? <Alert variant="destructive"><AlertTitle>Nama ukuran kolom ke-8</AlertTitle><AlertDescription>{sizeColumn.error}</AlertDescription></Alert> : null}
                    {pendingSizeName ? (
                      <Alert>
                        <AlertTitle>Ukuran “{pendingSizeName}” belum ada di Data Master</AlertTitle>
                        <AlertDescription>
                          <div className="flex flex-wrap items-center gap-2">
                            <span>Typo? Batalkan dan ketik ulang. Jika memang ukuran baru, tambahkan ke Data Master.</span>
                            <Button type="button" size="sm" onClick={() => void confirmNewSize(item, pendingSizeName)} disabled={sizeColumn?.saving}>
                              {sizeColumn?.saving ? "Menyimpan..." : "Tambahkan ke Data Master"}
                            </Button>
                            <Button type="button" size="sm" variant="outline" onClick={() => resetCustomSizeInput(item.key)} disabled={sizeColumn?.saving}>
                              Batal
                            </Button>
                          </div>
                        </AlertDescription>
                      </Alert>
                    ) : null}
                  </FieldSet>

                  <FieldSet>
                    <FieldLegend>Roster pemakai</FieldLegend>
                    <FieldDescription>Opsional. Jika diisi, jumlah tiap ukuran dan panjang lengan harus sesuai matriks pesanan.</FieldDescription>
                    <div className="mt-3 flex flex-wrap gap-1 rounded-md border bg-muted/40 p-1" role="radiogroup" aria-label={`Cara mengisi roster produk ${index + 1}`}>
                      {([["none", "Tanpa roster"], ["manual", "Ketik manual"], ["excel", "Impor Excel"]] as const).map(([value, label]) => (
                        <label key={value} className={cn("relative cursor-pointer rounded-sm px-3 py-2 text-sm font-medium transition-colors focus-within:ring-2 focus-within:ring-ring", item.rosterMode === value ? "bg-primary text-primary-foreground shadow-sm" : "text-muted-foreground hover:bg-background hover:text-foreground")}>
                          <input type="radio" name={`${prefix}rosterMode`} value={value} checked={item.rosterMode === value} disabled={lockInvoiceQuantities || undefined} onChange={() => handleRosterModeChange(item, value)} className="sr-only" />{label}
                        </label>
                      ))}
                    </div>
                    {item.rosterMode !== "none" ? (
                      <Field className="mt-4 max-w-sm">
                        <FieldLabel htmlFor={`roster-extra-label-${item.key}-${fieldKey}`}>Label kolom roster</FieldLabel>
                        <Input
                          id={`roster-extra-label-${item.key}-${fieldKey}`}
                          name={`${prefix}rosterExtraLabel`}
                          maxLength={24}
                          value={item.rosterExtraLabel ?? ""}
                          placeholder={`${DEFAULT_ROSTER_EXTRA_LABEL} (default)`}
                          onChange={(event) => updateItem(item.key, { rosterExtraLabel: event.currentTarget.value })}
                        />
                        <FieldDescription>
                          Kosongkan bila tetap {DEFAULT_ROSTER_EXTRA_LABEL}. Bisa diganti, mis. Nama Punggung atau Posisi.
                          {item.rosterMode === "excel" ? " Header kolom ke-3 di Excel juga boleh diganti bebas." : ""}
                        </FieldDescription>
                      </Field>
                    ) : null}
                    {item.rosterMode === "manual" ? <div className="mt-4 flex min-w-0 flex-col gap-3">
                      <FieldDescription>{total > 0 ? `${total.toLocaleString("id-ID")} baris dibuat otomatis dari matriks · ID 1..${total.toLocaleString("id-ID")} · urut ukuran terkecil, Pendek dulu. Isi kolom Nama; ${rosterExtraLabel} opsional.` : "Isi matriks ukuran dulu, baris roster akan muncul otomatis di sini."}</FieldDescription>
                      {total > 5_000 ? <Alert variant="destructive"><AlertTitle>Roster melebihi 5.000 baris</AlertTitle><AlertDescription>Kurangi jumlah pada matriks atau gunakan Impor Excel.</AlertDescription></Alert> : null}
                      {item.roster.map((row) => <div key={row.key} className="grid gap-2 rounded-md border bg-muted/30 p-3 sm:grid-cols-[5rem_minmax(7rem,12rem)_minmax(0,1fr)_6rem_7rem] sm:items-end">
                        <Field><FieldLabel htmlFor={`roster-id-${item.key}-${row.key}`} required>ID</FieldLabel><Input id={`roster-id-${item.key}-${row.key}`} name={`${prefix}rosterMemberId`} required maxLength={80} value={row.memberId} readOnly className="bg-muted font-mono tabular-nums" /></Field>
                        <Field><FieldLabel htmlFor={`roster-name-${item.key}-${row.key}`} required>Nama</FieldLabel><Input id={`roster-name-${item.key}-${row.key}`} name={`${prefix}rosterName`} required minLength={2} maxLength={160} value={row.name} onChange={(event) => updateItem(item.key, { roster: item.roster.map((entry) => entry.key === row.key ? { ...entry, name: event.target.value } : entry) })} /></Field>
                        <Field><FieldLabel htmlFor={`roster-jabatan-${item.key}-${row.key}`}>{rosterExtraLabel}</FieldLabel><Input id={`roster-jabatan-${item.key}-${row.key}`} name={`${prefix}rosterJabatan`} maxLength={80} placeholder="Opsional" value={row.jabatan} onChange={(event) => updateItem(item.key, { roster: item.roster.map((entry) => entry.key === row.key ? { ...entry, jabatan: event.target.value } : entry) })} /></Field>
                        <Field><FieldLabel htmlFor={`roster-size-${item.key}-${row.key}`} required>Ukuran</FieldLabel><NativeSelect id={`roster-size-${item.key}-${row.key}`} value={row.sizeId} disabled aria-label={`Ukuran baris ${row.memberId}`}><NativeSelectOption value="" disabled>Pilih</NativeSelectOption>{columns.map((size) => <NativeSelectOption key={size.id} value={size.id}>{size.name}</NativeSelectOption>)}</NativeSelect><input type="hidden" name={`${prefix}rosterSizeId`} value={row.sizeId} /></Field>
                        <Field><FieldLabel htmlFor={`roster-sleeve-${item.key}-${row.key}`} required>Lengan</FieldLabel><NativeSelect id={`roster-sleeve-${item.key}`} value={row.sleeveLength} disabled aria-label={`Lengan baris ${row.memberId}`}><NativeSelectOption value="" disabled>Pilih</NativeSelectOption><NativeSelectOption value="PENDEK">Pendek</NativeSelectOption><NativeSelectOption value="PANJANG">Panjang</NativeSelectOption></NativeSelect><input type="hidden" name={`${prefix}rosterSleeveLength`} value={row.sleeveLength} /></Field>
                      </div>)}
                    </div> : null}
                    {item.rosterMode === "excel" ? <div className="mt-4 flex flex-col gap-3">
                      <Button size="sm" variant="outline" className="self-start" render={<a href="/api/crm/roster-template" download />} nativeButton={false}><FileDown data-icon="inline-start" aria-hidden="true" />Unduh template Excel</Button>
                      <Field><FieldLabel htmlFor={`${prefix}roster-file-${fieldKey}`}>File roster</FieldLabel><FilePicker key={formState.ok ? "ready" : "validation-error"} id={`${prefix}roster-file-${fieldKey}`} name={`${prefix}rosterFile`} accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" required disabled={lockInvoiceQuantities || undefined} onChange={(event) => handleRosterFileChange(item, event.currentTarget.files?.[0])} /><FieldDescription>Maksimal 2 MB dan 5.000 baris. Matriks produk ini terisi otomatis sesuai isi file.</FieldDescription></Field>
                      {previewState[item.key]?.loading ? <FieldDescription> Membaca file Excel…</FieldDescription> : null}
                      {previewState[item.key]?.error ? <Alert variant="destructive"><AlertTitle>Pratinjau roster</AlertTitle><AlertDescription>{previewState[item.key]?.error}</AlertDescription></Alert> : null}
                    </div> : null}
                  </FieldSet>
                </>
              )}

              <div className="grid gap-4 sm:grid-cols-2">
                <Field><FieldLabel htmlFor={`${prefix}design-${fieldKey}`}>Catatan desain{items.length > 1 ? ` produk ${index + 1}` : ""}</FieldLabel><Textarea id={`${prefix}design-${fieldKey}`} name={`${prefix}designNotes`} maxLength={4000} rows={3} value={item.designNotes} onChange={(event) => updateItem(item.key, { designNotes: event.target.value })} /></Field>
                {items.length > 1 && index > 0 ? (
                  <div className="flex items-end">
                    <Button type="button" variant="outline" className="border-destructive/30 text-destructive hover:bg-destructive/10 hover:text-destructive" onClick={() => removeItem(item.key)} disabled={lockInvoiceQuantities || undefined}>
                      <Trash2 data-icon="inline-start" aria-hidden="true" />Hapus produk ini
                    </Button>
                  </div>
                ) : null}
              </div>

              {customerDesignsEditable ? (
                <FieldSet className="mt-4 rounded-lg border-2 border-dashed bg-muted/20 p-4">
                  <FieldLegend>Desain customer{items.length > 1 ? ` produk ${index + 1}` : ""}</FieldLegend>
                  <div className="-mt-3 flex flex-wrap items-start justify-between gap-3">
                    <FieldDescription className="min-w-0 flex-1">
                      Gambar ini dipakai pada PDF customer. Mengunggah gambar baru membuat versi desain baru tanpa mengubah qty, harga, atau invoice.
                    </FieldDescription>
                    <span className="shrink-0 rounded-full border bg-background px-3 py-1 text-xs font-medium text-muted-foreground">
                      {item.designs?.length ? `${item.designs.length} gambar tersimpan` : "Belum ada gambar"}
                    </span>
                  </div>
                  {item.designs?.length ? (
                    <ul className="mt-3 grid w-full gap-3 sm:grid-cols-2 lg:grid-cols-3">
                      {item.designs.map((design) => (
                        <li key={design.id} className="flex min-w-0 flex-col gap-2 rounded-md border bg-background p-2">
                          {customerDesignTaskId ? (
                            <PaymentProofPreview
                              href={`/api/desain/${customerDesignTaskId}/attachments/${design.id}?inline=1`}
                              label={`Desain customer ${design.name}`}
                              thumbnailClassName="h-32 w-full bg-muted"
                              imageClassName="object-contain"
                              hoverLabel="Perbesar desain"
                            />
                          ) : (
                            <div className="flex h-32 w-full items-center justify-center rounded bg-muted">
                              <ImageIcon className="size-6 text-muted-foreground" aria-hidden="true" />
                            </div>
                          )}
                          <span className="flex min-w-0 items-center gap-1.5 text-xs">
                            <ImageIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                            <span className="min-w-0 flex-1 truncate" title={design.name}>{design.name}</span>
                          </span>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="mt-3 text-sm text-muted-foreground">Belum ada gambar desain customer untuk produk ini. Unggah sekarang agar ikut di PDF customer.</p>
                  )}
                  <Field className="mt-4 w-full">
                    <FieldLabel htmlFor={`${prefix}design-files-${fieldKey}`}>
                      {item.designs?.length ? "Ubah desain (unggah versi baru)" : "Upload desain customer"}
                    </FieldLabel>
                    <div className="w-full rounded-md border bg-background p-3">
                      <FilePicker
                        key={`${item.key}-${clearVersion}`}
                        id={`${prefix}design-files-${fieldKey}`}
                        name={`designFiles-${item.key}`}
                        multiple
                        accept=".png,.jpg,.jpeg,image/png,image/jpeg"
                        buttonLabel={item.designs?.length ? "Ubah Desain" : "Upload Desain"}
                        emptyLabel="Belum ada file baru dipilih"
                        onChange={(event) => setDesignPreviewUrlsFor(item.key, Array.from(event.currentTarget.files ?? []))}
                        onClear={() => clearDesignPreviewUrls(item.key)}
                      />
                    </div>
                    {designPreviews[item.key]?.length ? (
                      <ul className="mt-3 grid w-full grid-cols-3 gap-2 sm:grid-cols-4">
                        {designPreviews[item.key].map((src, previewIndex) => (
                          <li key={src} className="min-w-0 rounded-md border bg-background p-1">
                            <img src={src} alt={`Pratinjau desain ${item.name} ${previewIndex + 1}`} className="h-24 w-full rounded object-contain" />
                          </li>
                        ))}
                      </ul>
                    ) : null}
                    <FieldDescription>PNG atau JPG, maksimal 5 file dan 5 MB per file. Gambar versi terbaru yang dipakai di PDF customer. Untuk hasil terbesar di PDF, buat di Canva 2040×1600 px (landscape, isi penuh frame tanpa margin putih).</FieldDescription>
                  </Field>
                </FieldSet>
              ) : null}
            </FieldSet>
            {index < items.length - 1 ? (
              <div className="flex items-center gap-3" aria-hidden="true">
                <Separator className="flex-1" />
                <span className="text-xs font-semibold tracking-widest text-muted-foreground uppercase">Produk berikutnya</span>
                <Separator className="flex-1" />
              </div>
            ) : null}
            </Fragment>
          );
        })}

        <Button type="button" variant="default" className="self-start" onClick={addItem} disabled={lockInvoiceQuantities || items.length >= 10}>
          <Plus data-icon="inline-start" aria-hidden="true" />Tambah produk
        </Button>
        <FieldDescription>Setiap produk punya warna sendiri, jadi satu nomor PO boleh memuat beberapa warna berbeda. Warna dasar wajib diisi; warna variasi opsional.</FieldDescription>

        <Field><FieldLabel htmlFor={`po-notes-${fieldKey}`}>Catatan lain</FieldLabel><Textarea id={`po-notes-${fieldKey}`} name="notes" maxLength={4000} rows={4} value={header.notes} onChange={(event) => setHeader((prev) => ({ ...prev, notes: event.target.value }))} /></Field>
        {formState.ok === false && formState.message ? (
          <Alert variant="destructive">
            <AlertTitle>PO belum tersimpan</AlertTitle>
            <AlertDescription>{formState.message} Periksa jumlah produk, matriks ukuran, dan roster, lalu simpan ulang. Isian Anda tidak hilang.</AlertDescription>
          </Alert>
        ) : null}
        {/* Tiga aksi ditumpuk penuh selebar form: Simpan, Kosongkan, Batalkan. */}
        <div className="flex w-full flex-col gap-2">
          <SubmitButton className="w-full" pendingLabel="Menyimpan PO...">{submitLabel ?? "Buat draft PO"}</SubmitButton>
          {initialValues ? (
            <ClearFormButton
              className="w-full"
              onClear={clearForm}
              title="Kosongkan formulir PO?"
              description="Seluruh isian di layar akan dikosongkan, termasuk produk, ukuran, roster, dan catatan. Data PO baru berubah setelah Anda menekan Simpan."
            />
          ) : null}
          {onCancelEdit ? (
            <Button
              type="button"
              variant="outline"
              className="w-full border-destructive/30 text-destructive hover:bg-destructive/10 hover:text-destructive"
              onClick={onCancelEdit}
            >
              <XCircle data-icon="inline-start" aria-hidden="true" />
              Batalkan
            </Button>
          ) : null}
        </div>
      </FieldGroup>
    </form>
  );
}
