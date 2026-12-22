-- Nama sample per produk: opsional, dipakai di tabel roster PDF penjahit saja.
ALTER TABLE "PurchaseOrderItem" ADD COLUMN IF NOT EXISTS "sampleName" VARCHAR(160);
