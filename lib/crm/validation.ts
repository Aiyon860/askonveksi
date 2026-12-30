import { z } from "zod";

import { DECORATION_METHODS } from "./constants.ts";
import { invoicePointPlainText } from "./invoice-setting-html.ts";
import { sanitizeInvoicePointHtml } from "./invoice-setting-sanitize.ts";

const optionalText = (max: number) =>
  z.preprocess(
    (value) => (value === null || (typeof value === "string" && value.trim() === "") ? undefined : value),
    z.string().trim().max(max).optional(),
  );

/** Nama PO bebas: panjang ditentukan user, batas hanya pengaman input. */
const optionalFreeText = z.preprocess(
  (value) => (value === null || (typeof value === "string" && value.trim() === "") ? undefined : value),
  z.string().trim().max(2000).optional(),
);

const requiredVersion = z.preprocess(
  (value) => Number(value),
  z.number().int().positive(),
);

export const entityIdSchema = z.string().trim().min(10).max(40);

const optionalEntityId = z.preprocess(
  (value) => (value === null || (typeof value === "string" && value.trim() === "") ? undefined : value),
  entityIdSchema.optional(),
);

const moneyValueSchema = z.string().trim().regex(/^\d{1,16}(?:\.\d{1,2})?$/, "Nominal tidak valid.");

/** Tanggal input type=date (YYYY-MM-DD); kosong → undefined (deadline boleh dibiarkan kosong). */
const optionalDateText = z.preprocess(
  (value) => (value === null || (typeof value === "string" && value.trim() === "") ? undefined : value),
  z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, "Tanggal tidak valid.").optional(),
);

export const customerFieldsSchema = z
  .object({
    name: z.string().trim().min(2, "Nama customer minimal 2 karakter.").max(160),
    companyName: optionalText(160),
    whatsapp: optionalText(32),
    email: z.preprocess(
      (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
      z.email("Format email tidak valid.").trim().max(320).optional(),
    ),
    instagram: optionalText(80),
    address: optionalText(2000),
    city: optionalText(120),
    notes: optionalText(4000),
    customerTypeId: entityIdSchema,
    leadSourceId: optionalEntityId,
    salesPicId: optionalEntityId,
  })
  .refine((value) => Boolean(value.whatsapp || value.email || value.instagram), {
    message: "Isi minimal satu kontak: WhatsApp, email, atau Instagram.",
  });

export const createCustomerSchema = customerFieldsSchema;

export const createProspectCustomerSchema = customerFieldsSchema.refine(
  (value) => Boolean(value.city && value.address),
  { message: "Kota dan asal wajib diisi." },
);

export const updateCustomerSchema = customerFieldsSchema.and(
  z.object({
    customerId: entityIdSchema,
    version: requiredVersion,
    orderReminderEnabled: z.enum(["true", "false"]).transform((value) => value === "true").optional(),
  }),
);

/** Edit prospek memakai aturan yang sama dengan tambah prospek: Kota dan Asal wajib. */
export const updateProspectSchema = createProspectCustomerSchema.and(
  z.object({
    customerId: entityIdSchema,
    opportunityId: entityIdSchema,
    version: requiredVersion,
  }),
);

export const deleteProspectSchema = z.object({
  opportunityId: entityIdSchema,
  version: requiredVersion,
});

export const deleteInvoiceSchema = z.object({
  invoiceId: entityIdSchema,
  version: requiredVersion,
});

export const archiveCustomerSchema = z.object({
  customerId: entityIdSchema,
  version: requiredVersion,
});

export const masterDataFieldsSchema = z.object({
  // Ukuran pakaian sah hanya satu karakter (S, M, L, XL), jadi minimalnya 1 karakter.
  name: z.string().trim().min(1, "Nama minimal 1 karakter.").max(80),
  description: optionalText(500),
  position: z.coerce.number().int().min(0).max(10_000),
});

export const sortableMasterDataFieldsSchema = masterDataFieldsSchema.omit({ position: true });

export const bulkUpdateMasterDataSchema = z
  .array(sortableMasterDataFieldsSchema.extend({ id: entityIdSchema }))
  .min(1, "Minimal satu data harus tersedia.")
  .max(1_000, "Terlalu banyak data untuk diperbarui sekaligus.");

export const INVOICE_SETTING_POINTS_MAX = 20;
export const INVOICE_SETTING_POINT_TEXT_MAX = 1000;
export const INVOICE_SETTING_POINT_HTML_MAX = 20_000;

const invoiceSettingPointSchema = z.object({
  id: optionalEntityId,
  text: z
    .string()
    .max(INVOICE_SETTING_POINT_HTML_MAX, `Poin maksimal ${INVOICE_SETTING_POINT_TEXT_MAX} karakter.`)
    .transform((value) => sanitizeInvoicePointHtml(value))
    .refine((value) => {
      const length = invoicePointPlainText(value).length;
      return length >= 2 && length <= INVOICE_SETTING_POINT_TEXT_MAX;
    }, { message: `Poin minimal 2 dan maksimal ${INVOICE_SETTING_POINT_TEXT_MAX} karakter.` }),
});

/** Payload satu form berisi dua kolom master: keterangan dan syarat & ketentuan. */
export const invoiceSettingsSchema = z.object({
  keterangan: z.array(invoiceSettingPointSchema).max(INVOICE_SETTING_POINTS_MAX, `Maksimal ${INVOICE_SETTING_POINTS_MAX} poin keterangan.`),
  syarat: z.array(invoiceSettingPointSchema).max(INVOICE_SETTING_POINTS_MAX, `Maksimal ${INVOICE_SETTING_POINTS_MAX} poin syarat & ketentuan.`),
  // Ukuran font diatur per fragmen teks (<fs pt="18">) di dalam poin, bukan satu nilai global.
  // Ukuran maksimal gambar tanda tangan (pt), bebas tapi dibatasi agar PDF tidak rusak.
  signatureWidth: z.number({ message: "Lebar tanda tangan harus berupa angka." }).finite().gt(0).lte(500).default(220),
  signatureHeight: z.number({ message: "Tinggi tanda tangan harus berupa angka." }).finite().gt(0).lte(500).default(64),
});

export const productCategoryFieldsSchema = z.object({
  name: masterDataFieldsSchema.shape.name,
  kind: z.enum(["JERSEY", "NON_JERSEY", "AKSESORI"], { message: "Jenis kategori wajib dipilih." }),
});

export const bulkUpdateProductCategoriesSchema = z
  .array(productCategoryFieldsSchema.extend({ id: entityIdSchema }))
  .min(1, "Minimal satu data harus tersedia.")
  .max(1_000, "Terlalu banyak data untuk diperbarui sekaligus.");

export const opportunityFieldsSchema = z.object({
  title: z.string().trim().min(3, "Judul peluang minimal 3 karakter.").max(180),
  leadSourceId: optionalEntityId,
  salesPicId: optionalEntityId,
  productName: optionalText(120),
  garmentType: z.preprocess(
    (value) => (value === null || value === "" ? undefined : value),
    z.enum(["JERSEY", "NON_JERSEY"]).optional(),
  ),
  productCategoryId: optionalEntityId,
  needPurpose: optionalText(500),
  specification: optionalText(2000),
  nextAction: optionalText(500),
  nextActionAt: optionalText(32),
}).superRefine((value, context) => {
  if (Boolean(value.nextAction) !== Boolean(value.nextActionAt)) {
    context.addIssue({
      code: "custom",
      path: value.nextAction ? ["nextActionAt"] : ["nextAction"],
      message: "Next action dan jadwal harus diisi bersamaan.",
    });
  }
});

export function validateOpenOpportunitySchedule(value: { nextAction?: string; nextActionAt?: string }) {
  if (!value.nextAction) return "Tindakan berikutnya wajib diisi.";
  if (!value.nextActionAt) return "Jadwal follow-up wajib diisi.";
  return null;
}

export const createOpportunitySchema = opportunityFieldsSchema.and(z.object({
  customerId: entityIdSchema,
}));

export const updateOpportunitySchema = opportunityFieldsSchema.and(z.object({
  opportunityId: entityIdSchema,
  version: requiredVersion,
}));

export const moveOpportunitySchema = z
  .object({
    opportunityId: entityIdSchema,
    version: requiredVersion,
    stage: z.enum(["FOLLOW_UP", "NEGOSIASI", "LOST"]),
    cancelReason: optionalText(1000),
  })
  .superRefine((value, context) => {
    if (value.stage === "LOST" && !value.cancelReason) {
      context.addIssue({ code: "custom", path: ["cancelReason"], message: "Alasan lost wajib diisi." });
    }
  });

export const setOpportunityPinSchema = z.object({
  opportunityId: entityIdSchema,
  pinned: z.enum(["true", "false"]),
});

export const recordFollowUpResultSchema = z.object({
  opportunityId: entityIdSchema,
  version: requiredVersion,
  content: z.string().trim().min(2, "Hasil follow-up terlalu pendek.").max(4000),
  contactedAt: z.string().trim().min(1, "Waktu kontak wajib diisi."),
  channel: z.enum(["WHATSAPP", "INSTAGRAM", "PHONE", "EMAIL", "MEETING", "OTHER"]),
  direction: z.enum(["INBOUND", "OUTBOUND"]),
  nextAction: optionalText(500),
  nextActionAt: optionalText(32),
  stage: z.enum(["FOLLOW_UP", "NEGOSIASI", "LOST"]),
  cancelReason: optionalText(1000),
}).superRefine((value, context) => {
  if (value.stage === "LOST") {
    if (!value.cancelReason) context.addIssue({ code: "custom", path: ["cancelReason"], message: "Alasan lost wajib diisi." });
    return;
  }
  if (!value.nextAction || !value.nextActionAt) {
    context.addIssue({ code: "custom", path: ["nextAction"], message: "Opportunity terbuka wajib memiliki next action dan jadwal." });
  }
});

export const publicLeadSchema = z.object({
  submissionKey: z.uuid(),
  name: z.string().trim().min(2).max(160),
  whatsapp: z.string().trim().min(8).max(32),
  productName: z.string().trim().min(2).max(120),
  city: optionalText(120),
  website: optionalText(200),
});

export const addCommunicationActivitySchema = z
  .object({
    context: z.enum(["customer", "opportunity"]),
    customerId: entityIdSchema,
    opportunityId: optionalEntityId,
    channel: z.enum(["INTERNAL_NOTE", "WHATSAPP", "INSTAGRAM", "PHONE", "EMAIL", "MEETING", "OTHER"]),
    direction: z.preprocess(
      (value) => (value === null || value === "" ? undefined : value),
      z.enum(["INBOUND", "OUTBOUND"]).optional(),
    ),
    occurredAt: z.string().trim().min(1, "Waktu aktivitas wajib diisi."),
    content: z.string().trim().min(2, "Ringkasan terlalu pendek.").max(4000),
  })
  .superRefine((value, context) => {
    if (value.context === "opportunity" && !value.opportunityId) {
      context.addIssue({ code: "custom", path: ["opportunityId"], message: "Peluang wajib tersedia." });
    }
    if (value.channel === "INTERNAL_NOTE" && value.direction) {
      context.addIssue({ code: "custom", path: ["direction"], message: "Catatan internal tidak memiliki arah komunikasi." });
    }
    if (value.channel !== "INTERNAL_NOTE" && !value.direction) {
      context.addIssue({ code: "custom", path: ["direction"], message: "Arah komunikasi wajib dipilih." });
    }
  });

export const invoiceDiscountTypeSchema = z.enum(["NONE", "NOMINAL", "PERCENTAGE"]);

export const invoiceAddonSchema = z.object({
  label: z.string().trim().min(2, "Keterangan add on minimal 2 karakter.").max(120),
  description: optionalText(240),
  unitAmount: z.string().trim().regex(/^\d{1,16}(?:\.\d{1,2})?$/, "Harga add on tidak valid."),
  qty: z.coerce.number().int().min(1, "Qty add on minimal 1.").default(1),
});

export const invoiceItemSchema = z.object({
  /** Produk PO sumber baris; kosong untuk data lama yang belum punya itemId. */
  purchaseOrderItemId: z.string().trim().max(64).default(""),
  productName: z.string().trim().min(2, "Produk minimal 2 karakter.").max(120),
  // Invoice tidak lagi membawa ukuran/lengan: satu baris = seluruh qty produk PO.
  size: z.string().trim().max(40).default(""),
  sleeveLength: z.enum(["PENDEK", "PANJANG"]).nullable().default(null),
  description: z.string().trim().max(240),
  quantity: z.preprocess(
    (value) => {
      if (typeof value === "string" && /^\d+$/.test(value.trim())) return Number(value.trim());
      return value;
    },
    z.number({ message: "Qty harus berupa bilangan bulat." })
      .int("Qty harus berupa bilangan bulat.")
      .min(1, "Qty minimal 1.")
      .max(10_000_000, "Qty terlalu besar."),
  ),
  unitPrice: z.string().trim().regex(/^\d{1,16}(?:\.\d{1,2})?$/, "Harga satuan tidak valid."),
  discountType: invoiceDiscountTypeSchema.default("PERCENTAGE"),
  discountPercent: z.preprocess(
    (v) => (v === undefined || v === null || v === "" ? "0" : v),
    z.string().trim().regex(/^\d{1,3}(?:\.\d{1,4})?$/, "Diskon per item tidak valid."),
  ),
  discountNominal: z.preprocess(
    (v) => (v === undefined || v === null || v === "" ? "0" : v),
    z.string().trim().regex(/^\d{1,16}(?:\.\d{1,2})?$/, "Diskon nominal per item tidak valid."),
  ),
});

export const invoiceScheduleTermSchema = z.object({
  valueType: z.enum(["NOMINAL", "PERCENTAGE"]),
  value: moneyValueSchema,
  dueAt: optionalDateText,
});

/** Jadwal DP/Lunas disimpan bersama draft invoice (satu tombol simpan); deadline bersifat opsional. */
export const invoiceScheduleSchema = z
  .object({
    kind: z.enum(["LUNAS", "DP", "DEPOSIT"]),
    initialValueType: z.enum(["NOMINAL", "PERCENTAGE"]),
    initialValue: moneyValueSchema,
    initialDueAt: optionalDateText,
    terms: z.array(invoiceScheduleTermSchema).max(12),
  })
  .superRefine((value, context) => {
    const isLunas = value.kind === "LUNAS" || (value.initialValueType === "PERCENTAGE" && Number(value.initialValue) === 100);
    if (isLunas && value.terms.length > 0) {
      context.addIssue({ code: "custom", path: ["terms"], message: "Pembayaran lunas tidak memakai termin." });
    }
    if (value.kind === "LUNAS" && value.initialDueAt) {
      context.addIssue({ code: "custom", path: ["initialDueAt"], message: "Deadline pembayaran Lunas mengikuti jatuh tempo invoice." });
    }
  });

export const invoiceDraftSchema = z.object({
  opportunityId: entityIdSchema,
  purchaseOrderId: entityIdSchema,
  invoiceId: entityIdSchema.optional(),
  version: requiredVersion.optional(),
  // Jatuh tempo diisi manual oleh admin (bukan otomatis H+7 saat terbit).
  dueAt: z.preprocess(
    (value) => (value === null || value === undefined || (typeof value === "string" && value.trim() === "") ? "" : value),
    z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Tgl. jatuh tempo wajib diisi."),
  ),
  discountType: invoiceDiscountTypeSchema.default("PERCENTAGE"),
  discountPercent: z.string().trim().regex(/^\d{1,3}(?:\.\d{1,4})?$/, "Persentase diskon tidak valid."),
  discountNominal: z.preprocess(
    (v) => (v === undefined || v === null || v === "" ? "0" : v),
    z.string().trim().regex(/^\d{1,16}(?:\.\d{1,2})?$/, "Diskon nominal tidak valid."),
  ),
  taxPercent: z.preprocess(
    (v) => (v === undefined || v === null || v === "" ? "0" : v),
    z.string().trim().regex(/^\d{1,3}(?:\.\d{1,4})?$/, "Persen pajak tidak valid."),
  ),
  notes: optionalText(2000),
  // Rekening tujuan: label dari Master Metode pembayaran, divalidasi lagi di action.
  paymentMethodLabel: z.string().trim().max(500).optional(),
  schedule: invoiceScheduleSchema.optional(),
  items: z.array(invoiceItemSchema).min(1, "Minimal satu item invoice.").max(200),
  addons: z.array(invoiceAddonSchema).max(20, "Maksimal 20 add on per invoice.").default([]),
});

export const invoiceIdSchema = z.object({
  invoiceId: entityIdSchema,
  version: requiredVersion,
});

const purchaseOrderSizeSchema = z.object({
  sizeId: entityIdSchema,
  sleeveLength: z.enum(["PENDEK", "PANJANG"]),
  quantity: z.preprocess(
    (value) => {
      if (value === "" || value === null || value === undefined) return undefined;
      if (typeof value === "string" && /^\d+$/.test(value.trim())) return Number(value);
      return value;
    },
    z.number({ message: "Jumlah harus berupa bilangan bulat nol atau lebih." })
      .int("Jumlah harus berupa bilangan bulat.")
      .min(0, "Jumlah tidak boleh negatif.")
      .max(10_000_000, "Jumlah terlalu besar."),
  ),
});

const purchaseOrderRosterSchema = z.object({
  memberId: z.string().trim().min(1, "ID anggota wajib diisi.").max(80),
  name: z.string().trim().min(2, "Nama anggota minimal 2 karakter.").max(160),
  // Jabatan opsional: tidak wajib diisi, tetapi bila diisi maksimal 80 karakter.
  jabatan: optionalText(80),
  sizeId: entityIdSchema,
  sleeveLength: z.enum(["PENDEK", "PANJANG"], { message: "Panjang lengan roster wajib dipilih." }),
});

const purchaseOrderItemSchema = z.object({
  key: z.string().trim().min(1).max(40),
  name: z.string().trim().min(2, "Nama produk wajib diisi.").max(120),
  // Revisi: Pola per produk (sebelumnya global di header PO).
  pola: z.string().trim().min(2, "Pola wajib diisi.").max(120),
  // Revisi: Bahan per produk (sebelumnya global di header PO).
  material: z.string().trim().min(2, "Bahan wajib diisi.").max(120),
  // Revisi: warna mengikuti produk — satu PO boleh memuat beberapa warna berbeda.
  // Warna dasar wajib per produk; warna variasi (list) tetap opsional.
  baseColor: z.string().trim().min(1, "Warna dasar wajib diisi.").max(120),
  variationColor: optionalText(240),
  productCategoryId: optionalEntityId,
  decorationMethods: z.array(z.enum(DECORATION_METHODS)).min(1, "Pilih minimal satu metode dekorasi.").max(7),
  designNotes: optionalText(4000),
  // Deadline PO per produk: opsional, kosong = tampil "-" di dokumen.
  deadline: optionalDateText,
  // Label kolom tambahan roster produk ini; kosong = label generik.
  rosterExtraLabel: optionalText(24),
  sizes: z.array(purchaseOrderSizeSchema).max(400),
  rosterMode: z.enum(["none", "manual", "excel"], { message: "Pilih cara mengisi roster." }),
  roster: z.array(purchaseOrderRosterSchema).max(5_000),
});

export const purchaseOrderDraftSchema = z.object({
  opportunityId: entityIdSchema,
  purchaseOrderId: entityIdSchema.optional(),
  version: requiredVersion.optional(),
  namaPO: optionalFreeText,
  namaPOPenjahit: optionalFreeText,
  garmentType: z.enum(["JERSEY", "NON_JERSEY", "AKSESORI"], { message: "Jenis pakaian wajib dipilih." }),
  productCategoryId: entityIdSchema.optional(),
  instansi: z.string().trim().min(2, "Instansi wajib diisi.").max(160),
  // Revisi: isian global "Nama Produk" dihapus dari form — kolom DB productName diisi otomatis
  // dari nama produk item pertama (tetap dibutuhkan label dokumen & data lama).
  material: z.string().trim().min(2, "Bahan wajib diisi.").max(120),
  baseColor: optionalText(120),
  variationColor: optionalText(240),
  orderDate: optionalText(10),
  sampleSize: optionalText(40),
  designNotes: optionalText(4000),
  notes: optionalText(4000),
  // Deadline produksi opsional (permintaan client): kosong = belum ada deadline, tampil "-" di dokumen.
  deadline: optionalDateText,
  designDeadline: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, "Deadline desain wajib dipilih."),
  // Checkbox Deposit: hanya PO yang dicentang yang menampilkan tombol Isi Deposit di tab PO.
  depositRequired: z.boolean(),
  items: z.array(purchaseOrderItemSchema).min(1, "Tambahkan minimal satu produk.").max(10),
}).superRefine((value, context) => {
  if (value.orderDate && value.designDeadline < value.orderDate) {
    context.addIssue({ code: "custom", path: ["designDeadline"], message: "Deadline desain tidak boleh lebih awal dari tanggal order." });
  }
  const keys = value.items.map((item) => item.key);
  if (new Set(keys).size !== keys.length) {
    context.addIssue({ code: "custom", path: ["items"], message: "Produk tidak boleh duplikat." });
  }
  value.items.forEach((item, index) => {
        if (!item.sizes.some((size) => size.quantity > 0)) {
      context.addIssue({ code: "custom", path: ["items", index, "sizes"], message: `Isi minimal satu jumlah pada matriks ${item.name || `produk ${index + 1}`}.` });
    }
    const matrixKeys = item.sizes.map((size) => `${size.sleeveLength}:${size.sizeId}`);
    if (new Set(matrixKeys).size !== matrixKeys.length) {
      context.addIssue({ code: "custom", path: ["items", index, "sizes"], message: `Baris matriks ${item.name || `produk ${index + 1}`} tidak boleh duplikat.` });
    }
    const rosterIds = item.roster.map((row) => row.memberId.toLocaleLowerCase("id-ID"));
    if (new Set(rosterIds).size !== rosterIds.length) {
      context.addIssue({ code: "custom", path: ["items", index, "roster"], message: `ID anggota roster ${item.name || `produk ${index + 1}`} tidak boleh duplikat.` });
    }
    if (item.rosterMode === "manual" && !item.roster.length) {
      context.addIssue({ code: "custom", path: ["items", index, "roster"], message: `Tambahkan minimal satu pemakai ${item.name || `produk ${index + 1}`} atau pilih Tanpa roster.` });
    }
    if (item.rosterMode !== "manual" && item.roster.length) {
      context.addIssue({ code: "custom", path: ["items", index, "roster"], message: "Roster manual hanya boleh diisi pada mode Ketik manual." });
    }
  });
});

export const purchaseOrderIdSchema = z.object({
  purchaseOrderId: entityIdSchema,
  version: requiredVersion,
});

/**
 * Ubah deadline (tanggal saja) pembayaran awal & termin setelah invoice terbit.
 * Nominal tidak boleh diubah lewat aksi ini; urutan deadline divalidasi di action.
 */
export const paymentDeadlineUpdateSchema = z.object({
  invoiceId: entityIdSchema,
  initialDueAt: optionalDateText,
  termDueAt: z.array(optionalDateText).max(12),
});

export const payPendingInitialPaymentSchema = z.object({
  invoiceId: entityIdSchema,
  paymentMethodId: entityIdSchema,
  // Form pembayaran awal tidak mengirim nominal: kosong/null = pakai nominal jadwal DP.
  amount: z.preprocess(
    (value) => (value === null || (typeof value === "string" && value.trim() === "") ? undefined : value),
    moneyValueSchema.optional(),
  ),
  paidAt: optionalText(32),
  reference: optionalText(120),
  note: optionalText(1000),
});

/** Edit nominal DP langsung dari kartu jadwal pembayaran (termin disesuaikan otomatis di action). */
export const invoiceInitialAmountUpdateSchema = z.object({
  invoiceId: entityIdSchema,
  amount: moneyValueSchema,
});

/**
 * Revisi nominal dan deadline jadwal pembayaran setelah invoice terbit.
 * Nominal DP/pembayaran awal boleh persen atau rupiah; total termin divalidasi di action.
 */
export const paymentScheduleUpdateSchema = z.object({
  invoiceId: entityIdSchema,
  initialValueType: z.enum(["NOMINAL", "PERCENTAGE"]),
  initialValue: moneyValueSchema,
  initialDueAt: optionalDateText,
  termAmount: z.array(moneyValueSchema).max(12),
  termDueAt: z.array(optionalDateText).max(12),
});

export const purchaseOrderDepositSchema = z.object({
  purchaseOrderId: entityIdSchema,
  amount: moneyValueSchema.refine((value) => Number(value) > 0, "Nominal deposit harus lebih dari 0."),
  paymentMethodId: entityIdSchema,
  paidAt: z.string().trim().min(1, "Tanggal deposit wajib diisi."),
  reference: optionalText(120),
  note: optionalText(1000),
});

export const PURCHASE_ORDER_ATTACHMENT_MAX_BYTES = 5 * 1024 * 1024;
export const PURCHASE_ORDER_ATTACHMENT_MAX_FILES = 5;
export const PURCHASE_ORDER_ROSTER_MAX_BYTES = 2 * 1024 * 1024;
export const PURCHASE_ORDER_ROSTER_MAX_ROWS = 5_000;

/**
 * Koreksi data PO setelah disepakati (termasuk saat invoice sudah terbit).
 * Hanya field yang tidak dipakai perhitungan invoice: identitas dokumen, deadline
 * produksi (disinkronkan ke Work Order), deadline desain, pola per produk, dan
 * identitas roster. Ukuran, jumlah, dan harga tetap terkunci.
 */
const purchaseOrderCorrectionItemSchema = z.object({
  id: entityIdSchema,
  pola: optionalText(120),
});

const purchaseOrderCorrectionRosterSchema = z.object({
  id: entityIdSchema,
  memberId: z.string().trim().min(1, "ID anggota wajib diisi.").max(80),
  name: z.string().trim().min(2, "Nama anggota minimal 2 karakter.").max(160),
  jabatan: optionalText(80),
});

export const purchaseOrderCorrectionSchema = z.object({
  purchaseOrderId: entityIdSchema,
  version: requiredVersion,
  instansi: z.string().trim().min(2, "Instansi minimal 2 karakter.").max(160),
  customerReference: optionalText(120),
  // Deadline produksi opsional: kosong berarti PO tanpa deadline ("-" di dokumen).
  deadline: optionalDateText,
  // PO yang belum punya tugas desain mengirim string kosong.
  designDeadline: optionalDateText,
  reason: optionalText(2000),
  items: z.array(purchaseOrderCorrectionItemSchema).max(10),
  roster: z.array(purchaseOrderCorrectionRosterSchema).max(PURCHASE_ORDER_ROSTER_MAX_ROWS),
});

/**
 * Edit PO inline saat masih ada invoice aktif. Qty/ukuran tidak ikut dikirim sebagai
 * nilai yang boleh diubah: hanya identitas, tanggal, catatan, dan isi per produk yang
 * bersifat deskriptif. Ukuran, jumlah, dan harga tetap seperti PO yang dipakai invoice.
 */
const purchaseOrderInPlaceRosterSchema = z.object({
  memberId: z.string().trim().min(1, "ID anggota wajib diisi.").max(80),
  name: z.string().trim().min(2, "Nama anggota minimal 2 karakter.").max(160),
  jabatan: optionalText(80),
});

const purchaseOrderInPlaceItemSchema = z.object({
  // Identitas item submitting form (ID item PO) — pencocokan server berbasis ID, bukan posisi,
  // supaya reorder hanya mengubah position, bukan menukar isi antar produk.
  key: z.string().trim().min(1).max(40),
  name: z.string().trim().min(2, "Nama produk wajib diisi.").max(120),
  pola: z.string().trim().min(2, "Pola wajib diisi.").max(120),
  material: z.string().trim().min(2, "Bahan wajib diisi.").max(120),
  baseColor: z.string().trim().min(1, "Warna dasar wajib diisi.").max(120),
  variationColor: optionalText(240),
  designNotes: optionalText(4000),
  // Deadline PO per produk: opsional, kosong = tampil "-" di dokumen.
  deadline: optionalDateText,
  // Label kolom tambahan roster produk ini; kosong = label generik.
  rosterExtraLabel: optionalText(24),
  roster: z.array(purchaseOrderInPlaceRosterSchema).max(PURCHASE_ORDER_ROSTER_MAX_ROWS),
});

export const purchaseOrderInPlaceEditSchema = z.object({
  purchaseOrderId: entityIdSchema,
  version: requiredVersion,
  namaPO: optionalFreeText,
  namaPOPenjahit: optionalFreeText,
  instansi: z.string().trim().min(2, "Instansi minimal 2 karakter.").max(160),
  orderDate: optionalText(10),
  // Deadline produksi opsional: kosong berarti PO tanpa deadline ("-" di dokumen).
  deadline: optionalDateText,
  designDeadline: optionalDateText,
  sampleSize: optionalText(40),
  notes: optionalText(4000),
  depositRequired: z.boolean(),
  items: z.array(purchaseOrderInPlaceItemSchema).min(1, "Tambahkan minimal satu produk.").max(10),
}).superRefine((value, context) => {
  value.items.forEach((item, index) => {
    const rosterIds = item.roster.map((row) => row.memberId.toLocaleLowerCase("id-ID"));
    if (new Set(rosterIds).size !== rosterIds.length) {
      context.addIssue({ code: "custom", path: ["items", index, "roster"], message: `ID anggota roster ${item.name || `produk ${index + 1}`} tidak boleh duplikat.` });
    }
  });
});

export const reverseSalesOrderSchema = z.object({
  salesOrderId: entityIdSchema,
  cancelReason: z.string().trim().min(5, "Alasan pembatalan minimal 5 karakter.").max(2000),
});

const cancelReasonSchema = z.string().trim().min(5, "Alasan pembatalan minimal 5 karakter.").max(2000);

export const cancelPurchaseOrderSchema = z.object({
  purchaseOrderId: entityIdSchema,
  version: requiredVersion,
  cancelReason: cancelReasonSchema,
});

export const cancelInvoiceSchema = z.object({
  invoiceId: entityIdSchema,
  version: requiredVersion,
  cancelReason: cancelReasonSchema,
});

export const payPaymentTermSchema = z.object({
  salesOrderId: entityIdSchema,
  paymentTermId: entityIdSchema,
  paymentMethodId: entityIdSchema,
  paidAt: z.string().trim().min(1, "Tanggal pembayaran wajib diisi."),
  reference: optionalText(120),
  note: optionalText(1000),
});

export const payInvoicePaymentTermSchema = z.object({
  salesOrderId: entityIdSchema,
  paymentTermId: entityIdSchema,
  paymentMethodId: entityIdSchema,
  paidAt: optionalText(32),
});

export const recordInitialPaymentSchema = z.object({
  salesOrderId: entityIdSchema,
  paymentMethodId: entityIdSchema,
  paidAt: z.string().trim().min(1, "Tanggal pembayaran wajib diisi."),
  reference: optionalText(120),
  note: optionalText(1000),
});

export const voidPaymentTransactionSchema = z.object({
  salesOrderId: entityIdSchema,
  transactionId: entityIdSchema,
  reason: z.string().trim().min(5, "Alasan pembatalan minimal 5 karakter.").max(1000),
});

export const editPaymentTransactionSchema = z.object({
  salesOrderId: entityIdSchema,
  transactionId: entityIdSchema,
  version: requiredVersion,
  paymentMethodId: entityIdSchema,
  amount: moneyValueSchema,
  paidAt: z.string().trim().min(1, "Tanggal pembayaran wajib diisi."),
  reference: optionalText(120),
  note: optionalText(1000),
});

export const businessProfileSchema = z.object({
  version: requiredVersion,
  name: z.string().trim().min(2, "Nama perusahaan minimal 2 karakter.").max(160),
  phone: optionalText(32),
  email: z.preprocess(
    (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
    z.email("Format email perusahaan tidak valid.").trim().max(320).optional(),
  ),
  address: optionalText(2000),
  signatureName: optionalText(160),
  signatureTitle: optionalText(120),
  invoiceNotes: optionalText(2000),
});

export const loginSchema = z.object({
  email: z.email("Email tidak valid.").trim().max(320),
  password: z.string().min(1).max(128),
});

export const strongPasswordSchema = z
  .string()
  .min(1, "Password wajib diisi.")
  .max(128);

export const updatePasswordSchema = z
  .object({
    password: strongPasswordSchema,
    confirmPassword: z.string(),
  })
  .refine((value) => value.password === value.confirmPassword, {
    path: ["confirmPassword"],
    message: "Konfirmasi password tidak sama.",
  });

export const createUserSchema = z.object({
  name: z.string().trim().min(2).max(120),
  email: z.email("Email tidak valid.").trim().max(320),
  role: z.enum(["DEVELOPER", "OWNER", "ADMIN_CUSTOMER", "ADMIN_PO", "KEUANGAN", "DESIGNER", "ADMIN_SAGA"]),
  brand: z.enum(["ASKONVEKSI", "SAGA"]),
  password: strongPasswordSchema,
});

export const updateUserSchema = z.object({
  userId: entityIdSchema,
  updatedAt: z.string().datetime(),
  name: z.string().trim().min(2, "Nama minimal 2 karakter.").max(120),
  email: z.email("Email tidak valid.").trim().max(320),
  role: z.enum(["DEVELOPER", "OWNER", "ADMIN_CUSTOMER", "ADMIN_PO", "KEUANGAN", "DESIGNER", "ADMIN_SAGA"]),
  brand: z.enum(["ASKONVEKSI", "SAGA"]),
  password: z.preprocess(
    (value) => (typeof value === "string" && value === "" ? undefined : value),
    strongPasswordSchema.optional(),
  ),
  confirmPassword: z.preprocess((value) => value ?? "", z.string().max(128)),
}).refine((value) => !value.password || value.password === value.confirmPassword, {
  path: ["confirmPassword"],
  message: "Konfirmasi password tidak sama.",
});

export const toggleUserSchema = z.object({
  userId: entityIdSchema,
  isActive: z.enum(["true", "false"]).transform((value) => value === "true"),
});

export function firstValidationMessage(error: z.ZodError) {
  return error.issues[0]?.message ?? "Data yang dikirim tidak valid.";
}
