-- Deadline produksi boleh kosong saat PO disepakati (permintaan client).
-- Constraint lama masih mewajibkan deadline NOT NULL sehingga agreePurchaseOrderAction gagal.
ALTER TABLE "PurchaseOrder"
  DROP CONSTRAINT "PurchaseOrder_agreed_production_data_required";

ALTER TABLE "PurchaseOrder"
  ADD CONSTRAINT "PurchaseOrder_agreed_production_data_required"
  CHECK ("status" <> 'AGREED' OR "garmentType" IS NOT NULL);
