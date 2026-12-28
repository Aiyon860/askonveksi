-- Tujuan:
--   1. Hapus PERMANEN invoice INV-AS-2026-00289 (Draft) beserta seluruh data turunannya.
--   2. Pulihkan invoice INV-AS-2026-00137 (Dibatalkan) ke status sebelum dibatalkan.
--
-- Jalankan di Supabase SQL Editor. Semua langkah ada di dalam satu transaksi.
-- Kalau hasil pemeriksaan tidak sesuai, ketik ROLLBACK; (jangan COMMIT).

-- ============================================================
-- LANGKAH 1 — PERIKSA DATA (jalankan dulu, belum mengubah apa pun)
-- ============================================================
SELECT i."invoiceNo", i.status, i.revision, i.total, i."createdAt",
       i."opportunityId", i."purchaseOrderId",
       (SELECT count(*) FROM "InvoiceItem" x WHERE x."invoiceId" = i.id)          AS item,
       (SELECT count(*) FROM "InvoiceAddon" x WHERE x."invoiceId" = i.id)         AS addon,
       (SELECT count(*) FROM "PendingDealPayment" x WHERE x."invoiceId" = i.id)   AS jadwal_bayar,
       (SELECT count(*) FROM "SalesOrder" x WHERE x."invoiceId" = i.id)           AS sales_order,
       (SELECT count(*) FROM "WhatsAppAutomationJob" x WHERE x."invoiceId" = i.id) AS wa_job
FROM "Invoice" i
WHERE i."invoiceNo" IN ('INV-AS-2026-00289', 'INV-AS-2026-00137')
ORDER BY i."createdAt";

-- Status asal invoice yang dibatalkan (dipakai untuk memulihkan status):
SELECT a."createdAt", a.metadata->>'previousStatus' AS status_sebelum_batal,
       a.metadata->>'cancelReason' AS alasan_batal
FROM "AuditEvent" a
JOIN "Invoice" i ON i.id = a."entityId"
WHERE a."entityType" = 'Invoice'
  AND a.action = 'INVOICE_CANCELLED'
  AND i."invoiceNo" = 'INV-AS-2026-00137'
ORDER BY a."createdAt" DESC;

-- ============================================================
-- LANGKAH 2 — EKSEKUSI (hapus draft, pulihkan invoice batal)
-- ============================================================
BEGIN;

DO $$
DECLARE
  v_draft_id text;
  v_lama_id  text;
BEGIN
  SELECT id INTO v_draft_id FROM "Invoice" WHERE "invoiceNo" = 'INV-AS-2026-00289';
  SELECT id INTO v_lama_id  FROM "Invoice" WHERE "invoiceNo" = 'INV-AS-2026-00137';

  IF v_draft_id IS NULL THEN
    RAISE EXCEPTION 'Invoice draft INV-AS-2026-00289 tidak ditemukan.';
  END IF;
  IF v_lama_id IS NULL THEN
    RAISE EXCEPTION 'Invoice INV-AS-2026-00137 tidak ditemukan.';
  END IF;

  -- Jangan hapus kalau draft sudah punya Sales Order (data produksi/pembayaran bisa ikut hilang).
  IF EXISTS (SELECT 1 FROM "SalesOrder" WHERE "invoiceId" = v_draft_id) THEN
    RAISE EXCEPTION 'Invoice draft punya Sales Order. Batalkan/bereskan Sales Order-nya dulu secara manual.';
  END IF;

  -- Job WhatsApp: batalkan, lalu lepas tautannya supaya tidak menagih invoice yang sudah tidak ada.
  UPDATE "WhatsAppMessage" m
     SET status = 'CANCELLED', "errorMessage" = 'Invoice draft dihapus.'
    FROM "WhatsAppAutomationJob" j
   WHERE m."automationJobId" = j.id
     AND j."invoiceId" = v_draft_id
     AND m.status IN ('QUEUED', 'SENDING');

  UPDATE "WhatsAppAutomationJob"
     SET status = 'CANCELLED', "nextAttemptAt" = NULL, "leaseOwner" = NULL,
         "leaseExpiresAt" = NULL, "lastError" = 'Invoice draft dihapus.', "invoiceId" = NULL
   WHERE "invoiceId" = v_draft_id;

  -- Jadwal pembayaran.
  DELETE FROM "PendingPaymentTerm" t
   USING "PendingDealPayment" p
   WHERE t."pendingPaymentId" = p.id AND p."invoiceId" = v_draft_id;
  DELETE FROM "PendingDealPayment" WHERE "invoiceId" = v_draft_id;

  -- Baris produk + addon.
  DELETE FROM "InvoiceItemAddon" a
   USING "InvoiceItem" i
   WHERE a."invoiceItemId" = i.id AND i."invoiceId" = v_draft_id;
  DELETE FROM "InvoiceItem"  WHERE "invoiceId" = v_draft_id;
  DELETE FROM "InvoiceAddon" WHERE "invoiceId" = v_draft_id;

  -- Invoice-nya sendiri.
  DELETE FROM "Invoice" WHERE id = v_draft_id;

  -- Riwayat audit milik invoice yang dihapus.
  DELETE FROM "AuditEvent" WHERE "entityType" = 'Invoice' AND "entityId" = v_draft_id;

  RAISE NOTICE 'Invoice draft dihapus: %', v_draft_id;
END $$;

-- Pulihkan status invoice: kembali ke status sebelum dibatalkan (dari audit),
-- kalau tidak ada riwayat audit dipakai ISSUED. Ganti 'ISSUED' jadi 'DRAFT' bila perlu.
UPDATE "Invoice" i
   SET status = COALESCE(
         (SELECT (a.metadata->>'previousStatus')::"InvoiceStatus"
            FROM "AuditEvent" a
           WHERE a."entityType" = 'Invoice' AND a."entityId" = i.id
             AND a.action = 'INVOICE_CANCELLED'
             AND a.metadata->>'previousStatus' IN ('DRAFT', 'ISSUED')
           ORDER BY a."createdAt" DESC
           LIMIT 1),
         'ISSUED'::"InvoiceStatus"),
       version = i.version + 1,
       "updatedAt" = now()
 WHERE i."invoiceNo" = 'INV-AS-2026-00137'
   AND i.status = 'CANCELLED';

-- Aktifkan kembali Sales Order milik invoice yang dipulihkan (kalau ada dan ikut dibatalkan).
UPDATE "SalesOrder" so
   SET status = 'ACTIVE', "cancelledAt" = NULL, "cancelledById" = NULL, "cancelReason" = NULL
  FROM "Invoice" i
 WHERE so."invoiceId" = i.id
   AND i."invoiceNo" = 'INV-AS-2026-00137'
   AND so.status = 'CANCELLED';

-- Kembalikan peluang ke stage Deal bila sebelumnya turun ke Negosiasi karena pembatalan.
UPDATE "Opportunity" o
   SET stage = 'DEAL', "stageEnteredAt" = now(), "cancelReason" = NULL,
       version = o.version + 1
  FROM "Invoice" i
 WHERE o.id = i."opportunityId"
   AND i."invoiceNo" = 'INV-AS-2026-00137'
   AND o.stage = 'NEGOSIASI';

-- ============================================================
-- LANGKAH 3 — PERIKSA HASIL
-- ============================================================
SELECT i."invoiceNo", i.status, i.version, i.total
FROM "Invoice" i
WHERE i."invoiceNo" = 'INV-AS-2026-00137';

-- Jika hasil sudah benar:
COMMIT;
-- Jika belum benar:
-- ROLLBACK;

-- Catatan:
-- - Kartu produksi (ProductionWorkOrder) milik Sales Order lama TIDAK diaktifkan lagi.
--   Buka halaman produksi dan periksa bila perlu.
-- - File di Supabase Storage (tanda tangan/gambar invoice draft) tidak dihapus oleh SQL ini.
