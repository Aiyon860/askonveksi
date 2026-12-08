-- Nama PO ramah customer/penjahit; nomor PO sistem tetap dipakai sebagai identitas unik.
-- Baris lama sengaja dikosongkan supaya PDF dan nama file jatuh ke nomor PO sistem.
ALTER TABLE "PurchaseOrder" ADD COLUMN "namaPO" VARCHAR(120) NOT NULL DEFAULT '';
