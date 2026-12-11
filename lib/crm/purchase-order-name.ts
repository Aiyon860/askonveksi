/**
 * Nama PO ramah customer/penjahit. Ini label dokumen, bukan pengganti nomor PO
 * sistem (`purchaseOrderNo`) yang tetap dipakai sebagai identitas unik.
 * Nilai yang sudah disimpan dipakai apa adanya — tidak digenerate ulang atau
 * dipotong; hanya slug untuk nama file yang dibatasi batas aman filesystem.
 */
export const PURCHASE_ORDER_FILENAME_MAX_LENGTH = 180;

export type PurchaseOrderNameVariant = "customer" | "penjahit";

export type PurchaseOrderNames = {
  namaPO: string;
  namaPOPenjahit: string;
};

export function buildPurchaseOrderName({ customerName, itemNames }: { customerName: string; itemNames: string[] }) {
  const customer = customerName.trim().replace(/\s+/g, " ") || "CUSTOMER";
  const items = itemNames.map((name) => name.trim()).filter(Boolean);
  return `PO CUST ${customer}${items.length ? `/${items.join(", ")}` : ""}`;
}

/** Default untuk sisi penjahit; isian user tetap menang begitu ia mengetik. */
export function buildPurchaseOrderPenjahitName({ customerName, itemNames }: { customerName: string; itemNames: string[] }) {
  const customer = customerName.trim().replace(/\s+/g, " ") || "CUSTOMER";
  const items = itemNames.map((name) => name.trim()).filter(Boolean);
  return `PO PENJAHIT ${customer}${items.length ? `/${items.join(", ")}` : ""}`;
}

/** Turunkan nama penjahit dari nama customer yang sudah diketik user. */
export function penjahitNameFromCustomer(namaPO: string) {
  const value = namaPO.trim();
  if (!value) return "";
  return value.replace(/^PO\s+CUST\s+/i, "PO PENJAHIT ");
}

/** Nama tersimpan per varian; fallback penjahit diambil dari nama customer. */
export function purchaseOrderNameForVariant(names: PurchaseOrderNames, variant: PurchaseOrderNameVariant) {
  if (variant === "customer") return names.namaPO.trim();
  return names.namaPOPenjahit.trim() || penjahitNameFromCustomer(names.namaPO);
}

/** Subject nama file: slug persis ketikan, tanpa tanggal; fallback hanya saat kosong/illegal. */
export function purchaseOrderFilenameSubject(namaPO: string, fallback: string) {
  const value = namaPO.trim();
  if (!value) return fallback;
  const slug = value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/gi, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, PURCHASE_ORDER_FILENAME_MAX_LENGTH);
  return slug || fallback;
}
