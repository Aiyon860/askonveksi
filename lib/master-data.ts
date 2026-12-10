import "server-only";

import { unstable_cache } from "next/cache";

import type { Brand } from "@/lib/brand/config";
import { CRM_VIEW_ROLES, GARMENT_SIZE_ROLES, MASTER_DATA_ADMIN_ROLES, MASTER_DATA_ROLES } from "@/lib/auth/permissions";
import { requireActor } from "@/lib/auth/session";
import { sortProductCategoryRows } from "@/lib/crm/constants";
import { sortGarmentSizeRows } from "@/lib/crm/size-aliases";
import { getPrismaClient } from "@/lib/prisma";

const getCachedCustomerFormOptions = unstable_cache(
  async () => {
    const prisma = getPrismaClient();
    const [customerTypes, leadSources, salesUsers] = await Promise.all([
      prisma.customerType.findMany({
        select: { id: true, name: true },
        orderBy: [{ position: "asc" }, { name: "asc" }],
      }),
      prisma.leadSource.findMany({
        select: { id: true, name: true },
        orderBy: [{ position: "asc" }, { name: "asc" }],
      }),
      prisma.appUser.findMany({
        where: { isSalesPic: true, isActive: true },
        select: { id: true, name: true },
        orderBy: [{ salesPicPosition: "asc" }, { name: "asc" }, { id: "asc" }],
      }),
    ]);
    return { customerTypes, leadSources, salesUsers };
  },
  ["customer-form-options"],
  { tags: ["customer-form-options"], revalidate: 60 },
);

export async function getCustomerFormOptions() {
  await requireActor(CRM_VIEW_ROLES);
  return getCachedCustomerFormOptions();
}

export async function getCustomerTypes() {
  await requireActor(MASTER_DATA_ROLES);
  return getPrismaClient().customerType.findMany({
    select: { id: true, name: true, description: true, position: true, _count: { select: { customers: true } } },
    orderBy: [{ position: "asc" }, { name: "asc" }],
  });
}

export async function getLeadSources() {
  await requireActor(MASTER_DATA_ROLES);
  return getPrismaClient().leadSource.findMany({
    select: { id: true, name: true, description: true, position: true, _count: { select: { customers: true } } },
    orderBy: [{ position: "asc" }, { name: "asc" }],
  });
}

/** Daftar PIC saat ini (master Sales/PIC), termasuk user yang sudah nonaktif agar urutan/koreksi tetap bisa dikelola Owner. */
export async function getSalesPicMaster() {
  await requireActor(MASTER_DATA_ADMIN_ROLES);
  return getPrismaClient().appUser.findMany({
    where: { isSalesPic: true },
    select: { id: true, name: true, email: true, role: true, isActive: true, salesPicPosition: true },
    orderBy: [{ salesPicPosition: "asc" }, { name: "asc" }, { id: "asc" }],
  });
}

/** Kandidat PIC: user aktif yang belum ada di master Sales/PIC. */
export async function getSalesPicCandidates() {
  await requireActor(MASTER_DATA_ADMIN_ROLES);
  return getPrismaClient().appUser.findMany({
    where: { isSalesPic: false, isActive: true },
    select: { id: true, name: true, email: true, role: true },
    orderBy: [{ name: "asc" }, { id: "asc" }],
  });
}

export async function getGarmentSizes() {
  // Admin PO ikut mengelola ukuran pakaian, jadi gate-nya bukan MASTER_DATA_ROLES.
  await requireActor(GARMENT_SIZE_ROLES);
  const items = await getPrismaClient().garmentSize.findMany({
    select: {
      id: true,
      name: true,
      description: true,
      position: true,
      _count: { select: { purchaseRows: true, rosterEntries: true, invoiceItems: true } },
    },
    orderBy: [{ position: "asc" }, { name: "asc" }],
  });
  // Urutan tampilan selalu XS…N-XL…REQ, bukan sekadar position mentah.
  return sortGarmentSizeRows(
    items.map((item) => ({
      ...item,
      _count: { customers: item._count.purchaseRows + item._count.rosterEntries + item._count.invoiceItems },
    })),
  );
}

export async function getProductCategories() {
  await requireActor(MASTER_DATA_ROLES);
  const items = await getPrismaClient().productCategory.findMany({
    select: { id: true, name: true, garmentType: true, position: true, _count: { select: { purchaseOrders: true } } },
    orderBy: [{ position: "asc" }, { name: "asc" }],
  });
  return sortProductCategoryRows(
    items.map((item) => ({
      id: item.id,
      name: item.name,
      kind: item.garmentType,
      position: item.position,
      _count: { customers: item._count.purchaseOrders },
    })),
    (item) => item.kind,
  );
}

export async function getActiveProductCategories() {
  await requireActor(CRM_VIEW_ROLES);
  const items = await getPrismaClient().productCategory.findMany({
    where: { isActive: true },
    select: { id: true, name: true, garmentType: true, position: true },
    orderBy: [{ position: "asc" }, { name: "asc" }],
  });
  // Satu nama per jenis: cegah chip dobel (mis. "Lainnya" dua kali) bila
  // dua baris brand bocor ke query yang sama.
  const seen = new Set<string>();
  const unique = items.filter((item) => {
    const key = `${item.garmentType}:${item.name.toLocaleLowerCase("id")}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return sortProductCategoryRows(unique, (item) => item.garmentType);
}

export async function getPaymentMethods() {
  await requireActor(MASTER_DATA_ROLES);
  const items = await getPrismaClient().paymentMethod.findMany({
    select: { id: true, name: true, description: true, position: true, _count: { select: { paymentTransactions: true, expenses: true } } },
    orderBy: [{ position: "asc" }, { name: "asc" }],
  });
  return items.map((item) => ({ ...item, _count: { customers: item._count.paymentTransactions + item._count.expenses } }));
}

export async function getActivePaymentMethods() {
  await requireActor(CRM_VIEW_ROLES);
  return getPrismaClient().paymentMethod.findMany({
    where: { isActive: true },
    select: { id: true, name: true },
    orderBy: [{ position: "asc" }, { name: "asc" }],
  });
}

/**
 * Rekening tujuan invoice: metode pembayaran aktif yang punya deskripsi (nomor rekening).
 * Metode tanpa deskripsi (mis. "Tunai") sengaja tidak muncul sebagai rekening.
 */
export async function getInvoicePaymentMethodOptions() {
  await requireActor(CRM_VIEW_ROLES);
  const methods = await getPrismaClient().paymentMethod.findMany({
    where: { isActive: true },
    select: { name: true, description: true },
    orderBy: [{ position: "asc" }, { name: "asc" }],
  });
  return methods.filter((method) => method.description?.trim()).map((method) => `${method.name} — ${method.description!.trim()}`);
}

export async function getActiveGarmentSizes() {
  await requireActor(CRM_VIEW_ROLES);
  const items = await getPrismaClient().garmentSize.findMany({
    where: { isActive: true },
    select: { id: true, name: true },
    orderBy: [{ position: "asc" }, { name: "asc" }],
  });
  // Matriks PO: kolom kanan = ukuran terbesar / custom (lalu REQ jika ada).
  return sortGarmentSizeRows(items);
}

/** Poin master "Pengaturan invoice" untuk halaman editor (dua kolom, urutan manual). */
export async function getInvoiceSettingPoints() {
  await requireActor(MASTER_DATA_ROLES);
  return getPrismaClient().invoiceSettingPoint.findMany({
    select: { id: true, section: true, text: true, position: true },
    orderBy: [{ section: "asc" }, { position: "asc" }],
  });
}

/** Ukuran maksimal gambar tanda tangan untuk halaman editor. */
export async function getInvoiceSetting(brand: Brand = "ASKONVEKSI") {
  await requireActor(MASTER_DATA_ROLES);
  const setting = await getPrismaClient().invoiceSetting.findUnique({
    where: { brand },
    select: { signatureWidth: true, signatureHeight: true },
  });
  return {
    signatureWidth: setting?.signatureWidth ?? 57,
    signatureHeight: setting?.signatureHeight ?? 50,
  };
}

export async function getBusinessProfile() {
  await requireActor(MASTER_DATA_ROLES);
  return getPrismaClient().businessProfile.findFirst({ where: {} });
}
