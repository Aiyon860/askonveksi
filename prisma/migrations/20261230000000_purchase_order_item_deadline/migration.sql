-- Deadline PO per produk: opsional, dicetak di PDF customer & dipakai Work Order item ini.
ALTER TABLE "PurchaseOrderItem" ADD COLUMN IF NOT EXISTS "deadline" DATE;

-- Backfill data lama: item PO yang belum punya deadline mewarisi deadline header PO
-- supaya dokumen lama tidak berubah menjadi "-".
UPDATE "PurchaseOrderItem" item
SET "deadline" = po."deadline"
FROM "PurchaseOrder" po
WHERE item."purchaseOrderId" = po."id"
  AND item."deadline" IS NULL
  AND po."deadline" IS NOT NULL;
