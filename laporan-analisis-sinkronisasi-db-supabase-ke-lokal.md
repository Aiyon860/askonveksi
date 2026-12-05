# Laporan Analisis: Sinkronisasi Database Supabase (Production) → Database Lokal

Status: **SELESAI — analisis dan sinkronisasi data sudah dijalankan & diverifikasi.**
Tanggal analisis & eksekusi: 2 Desember 2026.
Backup sebelum eksekusi: `data/backups/askonveksi_local_sebelum_sync_20261202-225731.dump`.

## 1. Identitas database

| | Supabase (sumber kebenaran) | Lokal (target) |
|---|---|---|
| Host | `aws-0-ap-southeast-2.pooler.supabase.com:5432` (session mode) | `localhost:54322` (Supabase stack Docker) |
| Database | `postgres` (project `jiefrvsgusenjnfzuzfc`) | `askonveksi_local` |
| Versi | PostgreSQL 17.6 | PostgreSQL 17.6 |
| Tabel `public` | 57 | 57 |

Catatan: `.env` saat ini menunjuk ke lokal (`54322/askonveksi_local`). Kredensial prod diambil dari `.env.cloud-bak`
(`DIRECT_URL`). Container `crm-postgres` di port 5432 hanya berisi `askonveksi_broadcast_test` — **tidak disentuh**.

Metode: koneksi read-only `pg` + `psql`. Perbandingan isi baris memakai hash `md5(row_to_json(...))`
dengan `timezone UTC` dan urutan kolom tetap, jadi perbedaan isi terdeteksi akurat (bukan cuma nama kolom).
57/57 tabel punya primary key dan semuanya bisa dibandingkan baris-per-baris.

## 2. Skema: hampir identik, ada 1 migrasi tertinggal

- Daftar tabel: identik (tidak ada tabel hanya di salah satu sisi).
- Daftar kolom, tipe, nullable, enum, index: **identik**.
- Constraint: satu perbedaan kosmetik — CHECK `BusinessProfile.repeatOrderIntervals` ditulis dengan
  kurung berbeda tapi artinya sama (bukan drift).
- **Migrasi tertinggal di lokal: `20261127060000_invoice_setting_signature_template_size`**
  (prod 104 migrasi unik, lokal 103). Isinya hanya:
  - default `InvoiceSetting.signatureWidth` 220 → 57
  - default `InvoiceSetting.signatureHeight` 64 → 50
  - `UPDATE` baris yang masih memakai 220×64
  → Itu sebabnya 2 baris `InvoiceSetting` di lokal masih `220×64` sementara prod `57×50`.

Tabel `_prisma_migrations` tidak bisa disamakan persis: masing-masing sisi punya 12 baris percobaan migrasi
yang gagal/rollback dengan UUID acak sendiri (total prod 116, lokal 115). Acuan yang benar adalah
**daftar `migration_name`**, bukan UUID-nya.

## 3. Ringkasan isi data

| Kategori | Jumlah |
|---|---|
| Baris hanya ada di prod → harus **diimpor** ke lokal | **3.502 baris** (25 tabel) |
| Baris hanya ada di lokal → harus **dihapus** | **401 baris** (19 tabel) |
| Baris ada di dua sisi tapi **isinya berbeda** → ikut prod | **206 baris** (9 tabel) |

Total baris per sisi jauuuh dari "database dummy": lokal sudah berisi ±90% data prod.

## 4. Rincian baris yang hanya ada di PROD (impor)

| Tabel | Baris | Isi |
|---|---|---|
| `AiApiEvent` | 1.932 | log pemakaian API analitik/AI (lokal belum pernah dipakai) |
| `AuditEvent` | 748 | riwayat aksi staf di VPS |
| `PurchaseOrderSize` | 196 | semuanya milik 22 PO yang belum ada di lokal (konsisten, tidak ada PO "setengah") |
| `Attendance` | 93 | absensi 5 karyawan (lokal 21 baris, semuanya sudah ada di prod) |
| `Customer` | 67 | customer baru (termasuk KOV HEADLEAD/LAB/FACTORY) |
| `Opportunity` | 67 | peluang milik customer baru tersebut |
| `CommunicationActivity` | 61 | aktivitas komunikasi |
| `DesignAttachment` / `DesignRevision` | 55 / 55 | revisi desain |
| `PurchaseOrderItem` | 50 | item PO |
| `PurchaseOrderItemDesign` | 40 | desain item PO |
| `PurchaseOrderRosterEntry` | 31 | roster PO prod |
| `DesignTask` | 22 | task desainer |
| `PurchaseOrder` | 22 | PO baru (status AGREED/SUPERSEDED) |
| `SequenceCounter` | 19 | counter per-PO untuk peluang yang baru diimpor |
| `InvoiceSettingPoint` | 17 | 17 poin invoice ASKONVEKSI versi rich-text terbaru |
| `InvoiceAddon` / `InvoiceItem` / `Invoice` | 6 / 4 / 4 | termasuk 3 invoice yang di lokal ada duplikatnya (lihat §6) |
| `PendingDealPayment` / `PendingPaymentTerm` | 4 / 2 | tagihan pending |
| `WhatsAppAutomationJob` | 3 | antrean WA (semua berstatus `RETRY`, tidak ada yang `QUEUED`/`PROCESSING`) |
| `GarmentSize` | 2 | ukuran 3XL & REQ dengan ID cuid kanonik prod |
| `AiApiToken`, `PublicRateLimitBucket` | 1 / 1 | token analitik + rate limit |

## 5. Rincian baris yang hanya ada di LOKAL (hapus)

Mayoritas adalah sisa skenario uji (dummy) bertema "Syaza/Veronica Test":

| Tabel | Baris | Identifikasi |
|---|---|---|
| `PurchaseOrderRosterEntry` | 180 | 6 PO × 30 nama roster identik ("Adib (Wakil Ketua OSIS Bidang SDM Umum)") — jelas template dummy |
| `AuditEvent` | 63 | jejak aksi dummy |
| `PurchaseOrderSize` | 41 | milik 11 PO dummy (5 ukuran per PO) |
| `InvoiceSettingPoint` | 17 | **duplikat** 17 poin prod dengan ID berbeda (lihat §6) |
| `DesignAttachment` / `DesignRevision` | 13 / 13 | revisi desain dummy |
| `CommunicationActivity` | 13 | aktivitas dummy |
| `PurchaseOrder` | 11 | revisi dummy: `PO-AS-SYA091126-1-R5..R10`, `PO-AS-VER091126-1`, `-R2..-R5` (semua nomor ini **tidak ada** di prod) |
| `PurchaseOrderItem` | 11 | 1 item per PO di atas |
| `DesignTask` | 11 | task desainer dummy |
| `Invoice` | 7 | `INV-AS-2026-00015..00018` (dummy murni) + `00261/262/263` (**duplikat** prod) |
| `InvoiceItem` | 7 | milik invoice di atas |
| `InvoiceAddon` | 4 | addon "Test" |
| `PurchaseOrderItemDesign` | 4 | desain item PO dummy |
| `WhatsAppAutomationJob` | 2 | job dummy |
| `GarmentSize` | 2 | `cmul9l896…` (2XL) dan `cmwao1d9w…` (REQ) — **duplikat** nama prod, 0 referensi |
| `Customer` + `Opportunity` | 1 + 1 | `CUS-AS-000027 KOV HERITAGE (ZAKKY)` — **perlu keputusan** (§7) |

Catatan penting: **tidak ada** baris prod yang bergantung pada baris lokal yang akan dihapus (foreign key aman).
Anak dari semua PO/invoice dummy di atas juga 100% baris lokal, jadi tidak ada data prod yang ikut terhapus.

## 6. Duplikat semantik (ID beda, data sama) — prod yang dipertahankan

1. **3 invoice** dengan `invoiceNo` sama tapi ID dan isi berbeda:
   | invoiceNo | Prod | Lokal (akan dihapus) |
   |---|---|---|
   | INV-AS-2026-00261 | ISSUED, Rp 9.570.000, Bima | CANCELLED, Rp 400.000 |
   | INV-AS-2026-00262 | DRAFT, Rp 4.197.000, Syaza | CANCELLED, Rp 3.000.000 |
   | INV-AS-2026-00263 | ISSUED, Rp 4.575.000, Hega | CANCELLED, Rp 3.600.000 |
2. **17 InvoiceSettingPoint** lokal: semua cocok `brand+section+position` dengan prod tapi ID lokal berpola hash
   (mis. `c16a7f5d...mw8oiawi`) vs cuid prod. 4 teks berbeda dan **versi prod lebih baru** (rich text):
   - KETERANGAN|5: prod `<strong><u>…<fs pt="14">BNI 0780791332` vs lokal teks polos "rekening resmi:"
   - SYARAT|3: `±5 - 10%` vs `±5–10%`
   - SYARAT|6 dan |9: prod memakai `&amp;` (escape HTML benar), lokal `&` mentah
3. **3 GarmentSize** — ID lokal tergeser satu posisi:
   | Nama | Prod (dipertahankan) | Lokal (dihapus) |
   |---|---|---|
   | 2XL | `garment-size-3xl` | `cmul9l8960004hcsbypxkqeos` |
   | 3XL | `cmw99u3ef00016vsbbbf88fo1` | `garment-size-3xl` (nama 3XL, posisi 6) |
   | REQ | `cmw9bvzrw001jd7z7lyu43m86` | `cmwao1d9w0000g0sb3v48oxxx` |
   Ketiga baris lokal ini **0 referensi** di `PurchaseOrderSize`/`PurchaseOrderRosterEntry`/`InvoiceItem`,
   jadi aman dihapus tanpa remap. Baris `garment-size-3xl` akan ditimpa prod menjadi nama "2XL".

## 7. Baris berbeda isi (ditimpa versi prod)

| Tabel | Baris | Yang berbeda |
|---|---|---|
| `WhatsAppAutomationJob` | 178 | teks `payload` ("Arthasagara" vs "Artha Sagara"), `nextAttemptAt`, `updatedAt`, `attempts` |
| `SequenceCounter` | 9 | 3 nilai counter lebih kecil di lokal (lihat §8), 6 hanya `updatedAt` |
| `Customer` | 7 | `poCustomerCode` prod terisi (EZA, SHI, HEG, IND, YAS, HAI), lokal `null`; + `updatedAt` |
| `GarmentSize` | 3 | `garment-size-3xl` (2XL vs 3XL), 2 lainnya hanya `updatedAt` |
| `Opportunity` | 4 | 1 baris nyata: `cmw983s9z…` prod `NEGOSIASI` vs lokal `FOLLOW_UP` (version 2 vs 3); 3 hanya `updatedAt` |
| `InvoiceSetting` | 2 | ukuran tanda tangan 57×50 vs 220×64 (karena migrasi tertinggal) |
| `PurchaseOrderItem` | 1 | prod punya data penjahit (path desain, deadline) + `sampleQty 1` vs lokal 2 |
| `PurchaseOrder` | 1 | `79a215bb…`: prod `AGREED` (19 Nov) vs lokal `SUPERSEDED`; snapshot nama bisnis lama |
| `BusinessProfile` (`id=default`) | 1 | prod: "Artha Sagara", phone `+62 878-3800-6655`, email asli, alamat lengkap, `signatureTitle "Finance"`, path tanda tangan; lokal: "Arthasagara", `00000000`, `owner@example.com`, `signatureTitle "Admin PO"` |

## 8. Risiko yang wajib ditangani saat migrasi

1. **SequenceCounter tidak boleh turun.** Nilai lokal lebih kecil dari prod:
   `ASKONVEKSI:customer` 33 vs **114**, `ASKONVEKSI:opportunity` 22 vs **103**,
   `ASKONVEKSI:invoice:2026` 263 vs **264**.
   Kalau data prod diimpor tanpa menaikkan counter, pembuatan customer/invoice/PO berikutnya akan
   menabrak nomor yang sudah dipakai (unique constraint). Amannya: **counter lokal = nilai prod** (bukan sebaliknya).
2. **`Customer CUS-AS-000027 "KOV HERITAGE (ZAKKY)"` + peluangnya (stage NEGOSIASI)** hanya ada di lokal.
   Prod tidak punya `customerNo` itu, tetapi punya customer serupa (`CUS-AS-000094 "KOV HEADLEAD HERITAGE (Zakky)"`,
   `CUS-AS-000095 "KOV HEADLEAD Factory"`, dst.) yang dibuat 26 Nov. Ini kemungkinan **prospek nyata**, bukan dummy.
   Sesuai aturan "yang tidak ada di Supabase = dummy" baris ini akan dihapus — **mohon konfirmasi** sebelum eksekusi.
3. **Antrean WhatsApp.** Semua 181 job prod berstatus `RETRY`, tidak ada `QUEUED`/`PROCESSING`/lease aktif,
   dan 2 job lokal `CANCELLED` akan terhapus. Tetap disarankan worker WA **dimatikan** saat migrasi agar
   job `RETRY` (yang `nextAttemptAt`-nya sudah lewat) tidak langsung dieksekusi.
4. **File storage tidak ikut pindah.** `ERP_STORAGE_DRIVER=local` di `.env`, jadi seluruh path yang dirujuk
   DB prod tidak ada di disk lokal: **235 path unik, 0 file ada** — `Attendance.photoPath` (114),
   `DesignAttachment.path` (48), `PurchaseOrderItemDesign.path` (32), `PurchaseOrderItem.penjahitDesignPath` (31),
   logo/tanda tangan `BusinessProfile` (2), snapshot logo/tanda tangan PO & Invoice (8).
   DB akan identik tapi gambar bukti/desain/tanda tangan akan blank sampai file disalin dari VPS/Supabase Storage.
5. **Auth.** `AppUser` kedua sisi sudah identik (8 baris, hash sama), jadi tidak ada perubahan login.
   Namun `AiApiToken` yang diimpor terikat ke `AppUser` prod — pastikan `authUserId`-nya ada di auth lokal
   (karena AppUser identik, ini aman).
6. `_prisma_migrations`: jangan pernah dibandingkan per-UUID (§2). Verifikasi pakai daftar `migration_name`.

## 9. Rencana eksekusi yang diusulkan (belum dijalankan)

1. **Backup penuh lokal** dulu: `pg_dump -Fc askonveksi_local` → `data/backups/askonveksi_local_<ts>.dump`.
   (Opsional: snapshot Docker volume.) Ini satu-satunya jalan pulang kalau ada yang salah.
2. **Terapkan migrasi yang tertinggal** di lokal (bukan `migrate resolve`): jalankan SQL
   `ALTER … SET DEFAULT 57/50` + `UPDATE`, lalu catat di `_prisma_migrations`. Ini otomatis membereskan
   2 baris `InvoiceSetting` dan perbedaan default kolom.
3. **Hapus 401 baris lokal-saja**, urut anak → induk:
   `InvoiceItem` → `InvoiceAddon` → `DesignAttachment` → `DesignRevision` → `DesignTask` →
   `CommunicationActivity` → `PurchaseOrderItemDesign` → `PurchaseOrderRosterEntry` → `PurchaseOrderSize` →
   `PurchaseOrderItem` → `Invoice` → `PurchaseOrder` → `Opportunity` → `Customer` → `AuditEvent` →
   `InvoiceSettingPoint` → `GarmentSize` → `WhatsAppAutomationJob`.
   Semua di dalam satu transaksi.
4. **Impor 3.502 baris prod**, urut induk → anak (kebalikan daftar di atas), memakai
   `INSERT … ON CONFLICT (id) DO NOTHING` agar aman diulang.
5. **Timpa 206 baris berbeda** dengan `INSERT … ON CONFLICT (id) DO UPDATE` per tabel.
6. **Samakan `SequenceCounter`** ke nilai prod, lalu `ANALYZE`.
7. **Verifikasi**: jalankan ulang skrip diff; target `localOnly = 0`, `prodOnly = 0`, `mutated = 0`
   untuk 56 tabel (kecuali `_prisma_migrations`, yang diverifikasi lewat daftar nama migrasi).
   Plus cek khusus: tidak ada `invoiceNo` ganda, tidak ada `customerNo` ganda.

Rencana teknis: dump prod per tabel (`COPY … TO STDOUT`) → `COPY … FROM STDIN` ke lokal, atau
`pg_dump --data-only -t` + `psql`. Ukuran data kecil (±7 ribu baris), jadi bisa selesai dalam hitungan detik.

## 10. Artefak analisis

Tersimpan di `data/tmp-dbsync/` (read-only, tidak dipakai aplikasi):

- `stage1-schema.mjs` / `stage1.json` — tabel, migrasi, kolom, enum, index, constraint, jumlah baris
- `stage2-data.mjs` / `stage2-data.json` — diff per baris (PK + hash) untuk 57 tabel
- `stage3-business-keys.mjs` / `stage3-bisnis.json` — identitas bisnis row lokal-saja, sample isi
- `stage4-detail.mjs` / `stage4-detail.json` — kolom berbeda per baris, benturan natural key, FK ukuran
- `stage5-risiko.mjs` / `stage5-risiko.json` — pemakaian ukuran, antrean WA, FK, total hapus/insert

## 11. Keputusan yang dipakai saat eksekusi

1. **`CUS-AS-000027 KOV HERITAGE (ZAKKY)` + peluangnya disimpan** (prospek nyata, bukan dummy).
   Data prod tetap tidak ada yang dihapus/diubah — sinkronisasi hanya satu arah prod → lokal.
2. **`AuditEvent` disamakan persis dengan prod** (63 baris lokal-saja dihapus, 748 baris prod diimpor).
3. **File storage tidak disalin** (235 path tetap menunjuk file yang tidak ada di disk lokal; disengaja).

## 12. Hasil eksekusi & verifikasi

Yang dijalankan (`data/tmp-dbsync/sync.mjs`):

1. Backup `pg_dump -Fc` database lokal.
2. Migrasi tertinggal diterapkan: default `signatureWidth=57`, `signatureHeight=50`.
3. **408 baris lokal-saja dihapus** (anak→induk, satu transaksi): 180 roster, 63 audit, 41 PO size,
   17 invoice setting point, 13 attachment + 13 revision + 11 design task + 13 communication,
   11 PO + 11 item PO, 7 invoice + 7 item + 4 addon, 4 item design, 2 garment size, 2 WA job, 9 baris migrasi lama.
4. **Seluruh 57 tabel di-upsert dari prod** (induk→anak, via `COPY` CSV + `ON CONFLICT DO UPDATE`),
   termasuk 3.502 baris yang sebelumnya tidak ada dan 206 baris yang isinya berbeda.
5. `ANALYZE`.

Hasil verifikasi ulang (hash baris per baris, `timezone UTC`):

| Pemeriksaan | Hasil |
|---|---|
| Tabel hanya di satu sisi | 0 |
| Baris hanya di prod | **0** |
| Baris hanya di lokal | **2** (sengaja: KOV customer `CUS-AS-000027` + peluangnya) |
| Baris berbeda isi | **2** di `WhatsAppAutomationJob` (lihat catatan) |
| `_prisma_migrations` | identik, 116 baris; `npx prisma migrate status` → *Database schema is up to date!* (104 migrasi) |
| Default `InvoiceSetting` | prod = lokal: 57 / 50; 2 baris `InvoiceSetting` = 57×50 |
| `SequenceCounter` | sama: customer 114, opportunity 103, invoice 2026 → 264 |
| Duplikat `invoiceNo` / `customerNo` / `purchaseOrderNo` | 0 |
| Foreign key yatim | 0 |
| KOV | utuh: customer + peluang stage `NEGOSIASI` |

Catatan `WhatsAppAutomationJob`: 2 baris terakhir masih berbeda karena **worker WhatsApp di VPS masih aktif
me-retry job** (`nextAttemptAt`/`updatedAt` berubah tiap ±5 menit). Tabel ini antrean hidup, bukan data historis;
setiap kali dibandingkan akan selalu ada selisih kecil selama worker prod berjalan. Isi lain (payload, customer,
invoice, status) sudah sama.

Sisa yang **belum** sama dan disengaja: berkas fisik 235 path (foto absensi, desain, tanda tangan) tidak ada di lokal.
