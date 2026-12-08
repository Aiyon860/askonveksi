/**
 * Nama PO yang ramah dibaca customer/penjahit. Ini label dokumen, bukan pengganti
 * nomor PO sistem (`purchaseOrderNo`) yang tetap dipakai sebagai identitas unik.
 */
export const PURCHASE_ORDER_NAME_MAX_LENGTH = 120;
export const PURCHASE_ORDER_FILENAME_MAX_LENGTH = 70;

export type PurchaseOrderNameVariant = "customer" | "penjahit";

function truncate(value: string, max: number) {
  return value.length <= max ? value : `${value.slice(0, max - 3).trimEnd()}...`;
}

export function buildPurchaseOrderName({ customerName, itemNames }: { customerName: string; itemNames: string[] }) {
  const customer = customerName.trim().replace(/\s+/g, " ") || "CUSTOMER";
  const items = itemNames.map((name) => name.trim()).filter(Boolean);
  return truncate(`PO CUST ${customer}${items.length ? `/${items.join(", ")}` : ""}`, PURCHASE_ORDER_NAME_MAX_LENGTH).toLocaleUpperCase("id-ID");
}

/** Varian penjahit memakai pola yang sama; hanya awalan PO CUST yang diganti. */
export function penjahitPurchaseOrderName(namaPO: string) {
  const rest = namaPO.trim().replace(/^PO\s+CUST\s*/i, "");
  return truncate(`PO PENJAHIT${rest ? ` ${rest}` : ""}`, PURCHASE_ORDER_NAME_MAX_LENGTH).toLocaleUpperCase("id-ID");
}

export function purchaseOrderNameForVariant(namaPO: string, variant: PurchaseOrderNameVariant) {
  return variant === "penjahit" ? penjahitPurchaseOrderName(namaPO) : namaPO;
}

/** Subject nama file: dipotong sebelum `downloadFilename` menambah tanggal dan ekstensi. */
export function purchaseOrderFilenameSubject(namaPO: string, fallback: string, variant: PurchaseOrderNameVariant) {
  const resolved = namaPO.trim() ? purchaseOrderNameForVariant(namaPO.trim(), variant) : fallback;
  return resolved.slice(0, PURCHASE_ORDER_FILENAME_MAX_LENGTH);
}
