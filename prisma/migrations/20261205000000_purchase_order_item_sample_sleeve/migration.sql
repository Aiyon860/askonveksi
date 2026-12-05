-- Sampel per produk: pilihan lengan (PENDEK/PANJANG) menentukan baris size chart
-- PDF penjahit yang menerima qty sampel. Null = data lama sebelum pilihan ini ada.
ALTER TABLE "PurchaseOrderItem" ADD COLUMN IF NOT EXISTS "sampleSleeve" "SleeveLength";
