-- Label kolom tambahan roster per produk: nilai tetap di kolom jabatan lama,
-- kolom ini hanya mengatur teks judul kolomnya. Null pada data lama = label generik.
ALTER TABLE "PurchaseOrderItem" ADD COLUMN IF NOT EXISTS "rosterExtraLabel" VARCHAR(24);
