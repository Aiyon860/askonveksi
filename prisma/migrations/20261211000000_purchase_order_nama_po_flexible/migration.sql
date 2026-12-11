-- Nama PO menjadi teks bebas (nama file PDF mengikuti persis input user).
ALTER TABLE "PurchaseOrder"
  ALTER COLUMN "namaPO" TYPE TEXT,
  ADD COLUMN "namaPOPenjahit" TEXT NOT NULL DEFAULT '';

-- PO yang sudah punya nama: turunkan sisi penjahit dari sisi customer, awalan diganti.
UPDATE "PurchaseOrder"
SET "namaPOPenjahit" = CASE
  WHEN "namaPO" ~* '^PO[[:space:]]+CUST[[:space:]]+' THEN regexp_replace("namaPO", '^PO[[:space:]]+CUST[[:space:]]+', 'PO PENJAHIT ', 'i')
  ELSE 'PO PENJAHIT ' || "namaPO"
END
WHERE COALESCE("namaPO", '') <> '';
