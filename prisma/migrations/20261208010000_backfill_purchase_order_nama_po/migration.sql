-- Isi nama PO untuk dokumen yang dibuat sebelum kolom namaPO ada.
-- Format mengikuti buildPurchaseOrderName(): PO CUST <customer>/<item, item, ...>, kapital, maks 120 karakter.
-- PO yang sudah punya nama tidak disentuh.
WITH generated AS (
  SELECT
    po."id" AS po_id,
    UPPER(
      'PO CUST ' || COALESCE(NULLIF(BTRIM(c."name"), ''), 'CUSTOMER') ||
      COALESCE('/' || NULLIF(items.nama, ''), '')
    ) AS nama
  FROM "PurchaseOrder" po
  JOIN "Opportunity" o ON o."id" = po."opportunityId"
  JOIN "Customer" c ON c."id" = o."customerId"
  LEFT JOIN LATERAL (
    SELECT STRING_AGG(NULLIF(BTRIM(i."name"), ''), ', ' ORDER BY i."position") AS nama
    FROM "PurchaseOrderItem" i
    WHERE i."purchaseOrderId" = po."id"
  ) items ON TRUE
  WHERE COALESCE(po."namaPO", '') = ''
)
UPDATE "PurchaseOrder" po
SET "namaPO" = CASE WHEN LENGTH(g.nama) > 120 THEN LEFT(g.nama, 117) || '...' ELSE g.nama END
FROM generated g
WHERE po."id" = g.po_id;
