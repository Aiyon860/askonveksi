# Analisis & Rencana Import Data Keuangan November 2026

Sumber: `data-keuangan/PROJECT AS BULAN NOVEMBER 2026.xlsx`
Target: **database lokal** `askonveksi_local` (localhost:54322) — **production tidak disentuh**.
Status: analisis selesai, **belum ada data yang ditulis**. Dokumen ini adalah rencana eksekusi + daftar keputusan yang dibutuhkan.

> ⚠️ **Dokumen ini sudah digantikan oleh `LAPORAN-AUDIT-SUPABASE-VS-EXCEL-NOV-OKT-2026.md`.**
> Audit terbaru dilakukan langsung ke **Supabase production** (PO November ternyata ada di sana, bukan hanya di lokal),
> dan lingkupnya diperluas ke sheet **PROJECT OKTOBER**. Angka & keputusan di dokumen lama tetap berlaku sebagai rujukan,
> tetapi target eksekusi sekarang adalah Supabase, bukan database lokal.

---

## 1. Angka kunci dari Excel

| Komponen | Nilai |
|---|---|
| Order (baris PROJECT bernomor) | **34 order**, 52 baris produk |
| Total invoice | **Rp 325.493.700** |
| Total HPP (KAIN+VARIASI+JAHIT+PRES+DTF+BORDIR+LAIN) | **Rp 242.440.076** |
| Laba kotor | **Rp 83.053.624** (margin 25,5%) |
| Pengeluaran (sheet PENGELUARAN, 189 baris) | **Rp 220.835.959** |
| Pengeluaran operasional (rekap sheet OPERASIONAL) | **Rp 16.451.447** |
| Material/produksi (220.835.959 − 16.451.447) | **Rp 204.384.512** |
| Salary karyawan AS (bukan di PENGELUARAN) | **Rp 33.800.000** |
| Penerimaan kas (SALDO AKHIR, 76 baris) | **Rp 272.151.450** |
| Pengeluaran kas (SALDO AKHIR, 28 baris) | **Rp 218.452.959** |

Verifikasi internal Excel: jumlah kolom HPP per order **persis** sama dengan TOTAL HPP tiap order; total 34 order = 325.493.700 = baris total di sheet PROJECT. Jadi angka Excel konsisten.

Komposisi order:
- **17 order sudah punya PO** di sistem (total invoice Rp 81.980.700).
- **17 order belum punya PO** (total invoice **Rp 243.513.000 = 74,8% omzet**): 9 order KOV, Adnan, PT Nesta, Willy Magenta, dan 5 order SAGA.
- Dari 17 yang punya PO: **3 sudah ada invoice** (Bima cocok, Hega selisih Rp 200.000, Syaza masih DRAFT), **14 belum ada invoice**.
- **0 Sales Order** dan **0 Project (pemasukan)** untuk November.
- **0 Expense** untuk November (expense terakhir di DB: 28 Sep 2026).

---

## 2. Alur data di aplikasi (wajib dipahami sebelum import)

Halaman **Keuangan → Pemasukan** bukan tabel sendiri. Isinya adalah `SalesOrder` yang:

1. berstatus `ACTIVE`,
2. punya `Invoice` berstatus `ISSUED`,
3. punya `DealPayment` + minimal satu `PaymentTransaction` aktif,
4. menampilkan HPP dari `SalesOrderCost` (agregat) dan `SalesOrderProductCost` (per produk); **Total HPP & Laba hanya dihitung bila `hppComplete = true`**.

Artinya untuk satu order agar muncul benar di Project, harus lengkap:

```
Customer → Opportunity → PurchaseOrder (AGREED) → Invoice (ISSUED)
        → SalesOrder (ACTIVE) + DealPayment + PaymentTransaction
        → SalesOrderProductCost per produk + SalesOrderCost (hppComplete)
        → Expense kategori PROJECT per produk per jenis HPP (konvensi data lama)
```

Konvensi HPP yang sudah dipakai di DB (1.124 baris `Expense` kategori `PROJECT`, total Rp 1,665 M):
`purpose = "HPP <Jenis> · <Customer> · <Produk> · <NoInvoice>"`, `hppKey` = kain/zipper/jahit/pres/dtfPlastisol/bordir/lainnya, satu baris per jenis.
Jadi **HPP di aplikasi = pengeluaran proyek**, bukan kolom terpisah.

Konsekuensi penting: `PENGELUARAN` (kas) dan `HPP` (akrual) **tidak akan sama angkanya** (204,4 jt kas material vs 242,4 jt HPP). Material yang dibeli sebelum November / belum dibayar menjelaskan selisih Rp 38.055.564. Ini normal, tetapi harus diputuskan cara mencatatnya agar tidak dobel (lihat D5).

---

## 3. Kondisi database lokal (hasil audit, terbaca langsung dari DB)

| Data | Jumlah |
|---|---|
| Customer | 617 |
| Opportunity | 483 |
| PurchaseOrder | 433 |
| Invoice | 411 (410 ISSUED, 1 DRAFT) |
| SalesOrder | 407 (terakhir accepted 29 Sep 2026) |
| Expense aktif | 1.795 (terakhir 28 Sep 2026) |
| Invoice tanpa SalesOrder | 4 (INV 261–264, semua November) |
| Sequence invoice 2026 | 264 → invoice berikutnya 265 |
| Sequence customer | 114 |
| Sequence opportunity | 103 |
| Payment method | Tunai, Mandiri, BNI, Transfer |
| Brand | ASKONVEKSI (AS) dan SAGA (SG) |

Temuan data yang memengaruhi import:

1. **Tidak ada invoice Oktober 2026 sama sekali** (lompat dari INV-2026-00260 tertanggal 25 Sep ke INV-262/263/264 November). Padahal SALDO AKHIR November berisi pelunasan order Oktober (Najwa 10.467.500, Tommy 5.310.000, Bu Desi 2.350.000, Leo 450.000, Dafam 3.392.500, Abhi 4.107.000, Kayla 3.095.000, Momo 1.007.750, KOV Headlead 6.080.000, dll). Pembayaran ini **tidak bisa dicatat** tanpa invoice/Sales Order Oktober lebih dulu.
2. **15 customer placeholder KOV** dibuat 26 Nov (CUS-AS-000099 s/d 000113), semuanya bernama "KOV LAB"/"KOV FACTORY" + catatan produk (Kemeja Barista, Tshirt Kitchen 1 & 2, dst), tanpa PO. Order KOV di Excel hanya 9. Perlu konsolidasi/mapping.
3. **PO gabungan**: `PO-AS-VER221126-1` memuat Jas 22 + Name Tag 26; `PO-AS-HAI111126-1` memuat Jas 22 + Lanyard 23. Padanan November di Excel hanya Name Tag (390.000) dan Lanyard (572.700); Jas-nya order Oktober yang dibayar November. Satu PO tidak bisa diinvoice sebagian tanpa keputusan.
4. **Selisih kuantitas PO vs Excel** (karena add-on/pecah produk):
   - Yasmin: PO 57 vs Excel 58
   - Bu Eza: PO 21 vs Excel 19
   - Mamah Nada: PO 15 vs Excel 14
   - Komo: PO 195 vs Excel 192, komposisi produk berbeda (PO ada TOPI 27 + KEMEJA ZIPPER 24; Excel ada Bordir 24)
   - Bima: PO 45 vs Excel 46 (add-on UPP/REQ menjelaskan)
   - Syaza: PO 30 vs Excel 60 (30 jersey + 30 lanyard sebagai add-on invoice)
5. **Hega**: invoice terbit 4.575.000, Excel 4.775.000 → **selisih Rp 200.000**.
6. Invoice `INV-AS-2026-00262` (Syaza) masih **DRAFT** padahal customer sudah bayar 4.200.000.
7. `INV-AS-2026-00264` (Vest Semesta, kak Erwin, 2.325.000) sudah terbit tetapi **tidak ada** di laporan Excel November. Jangan dihapus; hanya dicatat sebagai selisih lingkup.

---

## 4. Tabel kesesuaian 34 order

Legenda: ✅ PO+invoice · 🟡 PO ada, invoice belum · 🔴 PO belum ada.

| # | Order (Excel) | Produk (qty) | Invoice | HPP | PO di DB | Invoice di DB | Status |
|---|---|---|---|---|---|---|---|
| 1 | Kak Hega | Jaket 22 | 4.775.000 | 3.061.060 | PO-AS-HEG091126-1-R2 | INV-AS-2026-00263 ISSUED 4.575.000 (selisih −200.000) | ✅ |
| 2 | Yasmin | Workjaket 58 | 9.145.000 | 7.464.500 | PO-AS-YAS111126-1-R2 | — | 🟡 |
| 3 | Bu Eza | Jersey 19 | 2.340.000 | 1.423.300 | PO-AS-EZA101126-1 | — | 🟡 |
| 4 | Kak Bima | Jaket 46 | 9.570.000 | 7.470.164 | PO-AS-BIM111126-1 | INV-AS-2026-00261 ISSUED 9.570.000 (cocok) | ✅ |
| 5 | Kak Shinta | Tshirt 18 | 1.865.000 | 1.580.630 | PO-AS-SHI091126-1-R2 | — | 🟡 |
| 6 | Kak Veronica | Name Tag 26 | 390.000 | 134.169 | PO-AS-VER221126-1 (Jas + Name Tag) | — | 🟡 |
| 7 | Kak Indah Lyfe | Tshirt 48 | 4.032.000 | 2.106.725 | PO-AS-IND101126-1 | — | 🟡 |
| 8 | Kak Haifa | Landyard 23 | 572.700 | 278.480 | PO-AS-HAI111126-1 (Jas + Lanyard) | — | 🟡 |
| 9 | Kak Frakha | Kemeja 6 | 990.000 | 744.000 | PO-AS-FRA101126-1 | — | 🟡 |
| 10 | Kak Farel | Jersey 42 | 5.060.000 | 3.311.300 | PO-AS-FAR111126-1 | — | 🟡 |
| 11 | Kak Rani | Jersey 25 | 2.575.000 | 1.538.300 | PO-AS-RAN261126-1 | — | 🟡 |
| 12 | Telaga kencana mamah nada | Tshirt 14 | 1.430.000 | 832.800 | PO-AS-MAN221126-1 | — | 🟡 |
| 13 | Arco iris | Jaket 6, Kemeja 12, Tshirt 16, Hoodie 8 | 5.270.000 | 3.721.125 | PO-AS-ZAS221126-1 | — | 🟡 |
| 14 | Komo Coffe | Kemeja 72, Tshirt 36, Polo 24, Apron 12, Vest 24, Bordir 24 | 23.064.000 | 12.223.509 | PO-AS-KOC261126-1-R2 | — | 🟡 |
| 15 | Kak Inara | Workjaket 31 | 5.450.000 | 4.214.000 | PO-AS-INA261126-1 | — | 🟡 |
| 16 | KOV Pastry | Kemeja 44, Vest 22, Kaos 22 | 12.400.000 | 7.803.500 | — | — | 🔴 |
| 17 | Kak Syaza | Jersey 30, Landyard 30 | 4.197.000 | 2.047.799 | PO-AS-SYA091126-1-R4 | INV-AS-2026-00262 DRAFT 4.197.000 (belum terbit) | ✅ |
| 18 | KOV Factory kitchen | Tshirt 126 | 10.054.000 | 7.113.000 | — | — | 🔴 |
| 19 | KOV Factory Barista | Kemeja 47 | 7.365.000 | 3.570.000 | — | — | 🔴 |
| 20 | KOV Factory Barista | Tshirt 102 | 8.187.000 | 6.738.350 | — | — | 🔴 |
| 21 | KOV Lab | Kemeja 45 | 8.170.000 | 4.947.850 | — | — | 🔴 |
| 22 | KOV Lab KITCHEN | Tshirt 136 | 12.964.000 | 9.499.000 | — | — | 🔴 |
| 23 | KOV Lab BARISTA | Tshirt 132 | 12.690.000 | 9.720.160 | — | — | 🔴 |
| 24 | KOV Lab Pastry LAB | Kemeja 46, Tshirt 23 | 9.773.000 | 6.364.510 | — | — | 🔴 |
| 25 | KOV Lab Pastry LAB | Vest 23 | 3.227.000 | 1.857.000 | — | — | 🔴 |
| 26 | Kak Adnan | Workjaket 34, Kemeja 34 | 12.128.000 | 7.051.000 | — | — | 🔴 |
| 27 | Kak Wily Magenta | Headband 850, Jersey 60 | 24.920.000 | 18.592.448 | — | — | 🔴 |
| 28 | PT Nesta Indo Media azalia | Kemeja 90, Polo 12 | 13.515.000 | 10.248.898 | — | — | 🔴 |
| 29 | Kak Irgy adani | Tshirt 15 | 1.255.000 | 680.330 | PO-AS-KIA261126-1 | — | 🟡 |
| 30 | (SAGA) Kak Agil | Celana 5 | 335.000 | 269.630 | — | — | 🔴 |
| 31 | (SAGA) Kak naufal | Jersey 29 | 3.310.000 | 2.244.792 | — | — | 🔴 |
| 32 | (SAGA) Kak Kevin | Jersey 85 | 8.730.000 | 5.977.100 | — | — | 🔴 |
| 33 | (SAGA) Womenpreneur | Jersey 1 | 130.000 | 124.000 | — | — | 🔴 |
| 34 | (SAGA) Kak monica allste | Jersey 1015, Medali 790, Tas 450, BIB 805 | 95.615.000 | 87.486.647 | — | — | 🔴 |
| | **TOTAL** | | **325.493.700** | **242.440.076** | | | |

Catatan: untuk order 6 & 8, PO di DB juga memuat Jas order Oktober; angka Excel hanya bagian November. Untuk order 30–34 (SAGA) belum ada customer/PO November sama sekali.

---

## 5. Keputusan yang saya butuhkan sebelum menulis data (blocking)

**D1. Harga satuan per produk di invoice.**
Excel hanya memberi **total per order**, bukan harga per produk. Invoice butuh `unitPrice` per baris. Untuk order multi-produk (Arco, Komo, KOV Pastry, Adnan, Willy, Nesta, Monica) harga tidak bisa ditebak tanpa risiko salah dokumen customer.
Pilihan:
- (a) **Client mengirim rincian harga per item** (dari PO/invoice asli) — paling aman.
- (b) Satu baris invoice per order: `"Paket <order> — <rincian produk>"`, qty total, harga satuan = total/qty dibulatkan, selisih diserap baris penyesuaian.
- (c) Alokasi proporsional (tidak disarankan: harga jadi tidak wajar).
**Rekomendasi: (a); bila belum ada, pakai (b) sementara dan tandai `notes` "harga menunggu rincian".**

**D2. Hega Rp 200.000.** Invoice terbit 4.575.000 vs Excel 4.775.000. Mana yang benar? Bila Excel benar, invoice 263 harus di-`SUPERSEDED` dan dibuat invoice baru 4.775.000 (tidak bisa edit invoice terbit).

**D3. PO gabungan Veronica & Haifa.** Invoice November hanya untuk Name Tag 390.000 / Lanyard 572.700, atau sekaligus Jas (order Oktober) dalam satu invoice? Rekomendasi: invoice November hanya bagian November; Jas dibuatkan invoice Oktober terpisah (lihat D6).

**D4. Quantity PO beda dari Excel** (Yasmin 57 vs 58, Eza 21 vs 19, Mamah 15 vs 14, Komo 195 vs 192). Rekomendasi: **Excel = kebenaran**; buat invoice sesuai qty Excel, lalu revisi PO hanya bila owner setuju (PO berstatus AGREED, revisi akan menambah nomor R3).

**D5. Hubungan HPP vs pengeluaran kas (agar tidak dobel).**
- Opsi A (**rekomendasi**): HPP per produk dari sheet PROJECT dicatat sebagai `SalesOrderProductCost` + `Expense` kategori `PROJECT` (mengikuti konvensi data lama). Dari sheet PENGELUARAN hanya baris **operasional** (16.451.447) yang diimport; baris pembelian material **tidak** diimport lagi karena sudah terwakili HPP. Total expense November = 242.440.076 + 16.451.447 (+ salary bila dipilih).
- Opsi B: import 189 baris kas sebagai expense, HPP dihitung dari expense (hasil HPP ≠ Excel, laba per order melenceng).
- Opsi C: keduanya + baris penyeimbang sintetis (tidak disarankan).
Konsekuensi A: total kas di jurnal pengeluaran tidak akan sama dengan mutasi bank; ini akrual vs kas dan harus disepakati.

**D6. Pelunasan order Oktober** (≈ Rp 41 jt lebih dari SALDO AKHIR) tidak bisa dicatat karena invoice/Sales Order Oktober tidak ada. Pilihan:
- (a) import juga 34 order Oktober dari sheet `PROJECT OKT` lebih dulu (menambah lingkup ±2×),
- (b) catat hanya order November; penerimaan Oktober dicatat sebagai **selisih rekonsiliasi** di laporan, bukan di sistem.
**Rekomendasi: (b) untuk tahap ini, (a) sebagai fase berikutnya.**

**D7. Salary Rp 33.800.000 & baris "Project Oktober" Rp 83.053.624.**
Belum ada modul payroll. Rekomendasi: salary dicatat sebagai `Expense` kategori `LAINNYA`/`DLL` tanggal 30 Nov dengan purpose "Salary karyawan AS November 2026" — atau **di luar sistem** bila owner ingin P&L sistem = laba sebelum salary. Baris "Project Oktober" hanyalah laba kotor yang disalin; tidak perlu dicatat.

**D8. KOV & SAGA.**
- KOV: 15 customer placeholder (CUS-AS-000099..113) vs 9 order. Perlu keputusan: konsolidasi ke satu customer per headlead (SULA/HERITAGE/FACTORY/MONTRE/MOTION/LAB) atau tetap 1 customer per order. Rekomendasi: pakai customer headlead yang sudah ada + 9 opportunity/PO terpisah; placeholder yang tidak terpakai diarsipkan (bukan dihapus) setelah dipastikan tidak punya data.
- SAGA: 5 order memakai brand **SAGA** (PO-SG, INV-SG, customer scope SAGA). Konfirmasi Monica Allste masuk SAGA (di Excel berlabel "(SAGA)").

**D9. Deposit tanpa order** (Bariq 100.000, Abrar 100.000, PT School 100.000, Arka 100.000, Setioko 3.000.000, Garapung 1.110.000, SIS 1.070.000, Pangestu 2.520.000, Azizah 60.000, Ratna 545.000, Jersey event SAGA 815.000, salah TF 1.571.000). Model data tidak punya "deposit umum" tanpa order. Rekomendasi: daftar ini dikembalikan ke client untuk dipetakan ke order; sementara dicatat sebagai item terbuka, **tidak** dibuatkan invoice fiktif.

---

## 6. Rencana eksekusi (todo rinci)

### F0 — Pengamanan (wajib, sebelum menulis)
1. `pg_dump -Fc askonveksi_local` ke `data/backups/` + catat ukuran.
2. Catat baseline: jumlah 9 tabel inti, sequence counter, total invoice/SO/expense.
3. Pastikan `.env` menunjuk **localhost:54322/askonveksi_local** (bukan pooler Supabase).
4. Buat branch kerja / commit dokumen ini; jalankan `npx prisma migrate status` (harus "up to date").
5. Simpan dataset Excel→JSON di `data/tmp-finance/` (sudah: `excel-orders.json`, `table.md`).

### F1 — Dataset kanonik (belum menulis DB)
1. `orders.json`: 34 order × 52 produk; field: nama customer, brand, jenis, qty, HPP per kolom, total invoice, HPP total.
2. `customers.json`: mapping nama Excel → `customerNo` yang ada / tandai "buat baru".
3. `payments.json`: hasil ekstraksi SALDO AKHIR (76 baris) + BELUM_TERBAYAR (9 order) → order, tanggal, nominal, metode, jenis (DP/LUNAS/DEPOSIT), status terpetakan/terbuka.
4. `expenses.json`: 189 baris PENGELUARAN → kategori, tipe (operasional/material), tanggal, nominal, metode, order terkait.
5. Review bersama owner: 4 file ini adalah kontrak data; setelah disetujui barulah menulis.

### F2 — Putuskan D1–D9
Tanpa keputusan ini, F5 (invoice) dan F8 (expense) tidak boleh dijalankan.

### F3 — Master customer
1. Buat customer yang belum ada (terutama 5 order SAGA + KOV Pastry/Factory/Lab bila tidak memakai placeholder).
2. Set `customerTypeId`, `leadSourceId`, `brandScope` (SAGA/ASKONVEKSI), `salesPicId`, `lifecycle = CUSTOMER`.
3. Petakan 15 placeholder KOV ke 9 order; arsipkan yang tidak terpakai (`archivedAt`), jangan hapus.
4. Verifikasi: tidak ada customer baru ganda; jumlah customer bertambah sesuai daftar.

### F4 — Purchase Order (17 order baru + verifikasi 17 yang ada)
1. Untuk 17 order 🔴: buat PO `AGREED` via logika nomor PO aplikasi (prefix AS/SG), `orderDate`, `deadline`, `garmentType`, `productCategoryId`, items per JENIS, `PurchaseOrderSize.quantity` per item, `agreedAt`.
2. Untuk 17 order 🟡/✅: verifikasi item & qty; **jangan revisi** kecuali D4 disetujui.
3. PO gabungan (Veronica/Haifa): biarkan apa adanya; invoice memilih item yang relevan.
4. Verifikasi: 34 order punya tepat 1 PO final `AGREED` (boleh ada versi SUPERSEDED).

### F5 — Invoice
1. Terbitkan `INV-AS-2026-00262` (Syaza) — total 4.197.000, `issuedAt` = tanggal bayar (15 Nov).
2. Buat 31 invoice baru (14 order 🟡 + 17 order 🔴 setelah PO-nya ada).
3. Item invoice: qty & produk dari Excel; harga per D1; `subtotal`/`total` **wajib sama persis** dengan kolom TOTAL INVOICE Excel (selisih 0).
4. `issuedAt` memakai tanggal pembayaran pertama (SALDO AKHIR) atau tanggal order bila belum ada pembayaran; `dueAt` dari PO.
5. Status `ISSUED`; jangan membuat `PendingDealPayment` bila langsung membuat Sales Order (dihindari agar tidak ada sisa draft).
6. Hega: tunggu D2; bila perlu revisi, `SUPERSEDED` + invoice baru.
7. Verifikasi: sum `Invoice.total` 34 order = **325.493.700**; tidak ada nomor ganda.

### F6 — Sales Order + pembayaran
1. Buat `SalesOrder` per invoice: snapshot customer, `acceptedAt` (tanggal bayar pertama), item, `cost` + `productCosts` kosong dulu (diisi F7).
2. `DealPayment`: `kind` = `LUNAS` bila lunas, `DP` bila ada sisa, `DEPOSIT` bila hanya deposit; `initialAmount` + `PaymentTerm` untuk sisa.
3. `PaymentTransaction` dari `payments.json` (tanggal, nominal, metode Tunai/BNI/Mandiri, catatan). Transaksi harus konsisten dengan BELUM_TERBAYAR; bila beda, tampilkan daftar konflik untuk dikonfirmasi.
4. Update `Opportunity.stage = DEAL`, `stageEnteredAt`; `Customer.lifecycle = CUSTOMER`; audit event.
5. Work Order: karena semua order historis sudah selesai, buat WO lalu set `status = COMPLETED`, `completedAt`, agar tidak memenuhi kanban produksi. Bila owner tidak ingin WO historis, lewati dan catat di laporan.
6. Jangan membuat reminder otomatis untuk data historis.
7. Verifikasi per order: `paid + remaining = invoice.total`; status pembayaran sama dengan BELUM_TERBAYAR.

### F7 — HPP per produk
1. Buat `SalesOrderProductCost` per baris produk (nama sesuai invoice), isi kain, **lainnya = VARIASI + LAIN LAIN** (gabung, jelaskan di deskripsi), jahit, pres, dtfPlastisol, bordir.
2. Buat `Expense` kategori `PROJECT` per produk per jenis (hanya yang > 0), `hppKey` sesuai kolom, `spentAt` dari pembelian yang teridentifikasi di PENGELUARAN atau tanggal akhir order, `paymentMethodId` Tunai (kecuali bukti lain), purpose mengikuti konvensi `HPP <Jenis> · <Customer> · <Produk> · <Invoice>`.
3. Agregasi `SalesOrderCost` dari seluruh produk; set `hppComplete = true`.
4. Verifikasi: HPP per order = Excel (selisih 0); total = **242.440.076**; laba kotor = **83.053.624**.
5. Perhatikan: `SalesOrderProductCost` tidak punya kolom `variasi`; penggabungan ke `lainnya` harus konsisten dan didokumentasikan.

### F8 — Pengeluaran operasional
1. Klasifikasi 189 baris: buang baris yang sudah menjadi HPP (material), buang kolom MANDIRI (transfer antar rekening, bukan biaya), buang pasangan "Salah TF"/koreksi.
2. Map kategori: Wifi→WIFI, ADS→ADS, Cicilan laptop→CICILAN_LAPTOP, Free pick→FREE_PICK, Ongkir cust→ONGKIR_CUST, Ongkir admin produksi→ONGKIR_ADMIN_PRODUKSI, Listrik depan/belakang, ATK/perlengkapan→PERALATAN_KANTOR, Sampel→SAMPEL, Konten→KONTEN, Meeting/Gocar/Bensin→MEETING, Service AC/Karpet/Papan tulis→PERALATAN_KANTOR atau DLL, Jasa bersih2→DLL, Lembur→LEMBUR, sisanya DLL/LAINNYA.
3. Import tanpa file bukti (kolom `proofPath` null) — catat sebagai keterbatasan; UI mewajibkan bukti untuk entri baru, jadi edit via UI nanti akan meminta file.
4. Target total operasional = **16.451.447** (cocokkan dengan rekap OPERASIONAL).
5. Salary: tunggu D7.

### F9 — Verifikasi & laporan
1. Query verifikasi: jumlah & total per tabel, per order (invoice, HPP, pembayaran), tidak ada duplikat nomor, tidak ada FK yatim.
2. Cek UI lokal: `/keuangan/pemasukan` (34 baris, total 325.493.700, laba 83.053.624), `/keuangan/pengeluaran` (operasional 16.451.447 + HPP), `/keuangan/laporan`.
3. Bandingkan export workbook aplikasi dengan Excel (kolom invoice, HPP, laba, DP, lunas, sisa).
4. Tulis laporan hasil: yang diimport, yang sengaja tidak, daftar selisih & item terbuka (deposit tanpa order, order Oktober, Hega, PO gabungan).
5. Baru tawarkan commit.

---

## 7. Aturan pemetaan kolom

| Excel | DB |
|---|---|
| PROJECT.NAMA ORDER | `Customer` (match nama/company) → `Opportunity` → `PurchaseOrder` |
| PROJECT.JENIS | `PurchaseOrderItem.name`, `InvoiceItem.productName`, `SalesOrderProductCost.productName` |
| PROJECT.JML | `PurchaseOrderSize.quantity`, `InvoiceItem.quantity` |
| PROJECT.KAIN | `*.kain` |
| PROJECT.VARIASI + LAIN LAIN | `*.lainnya` (digabung; `variasi` tidak punya kolom) |
| PROJECT.JAHIT / PRES / DTF / BORDIR | `jahit` / `pres` / `dtfPlastisol` / `bordir` |
| PROJECT.TOTAL INVOICE | `Invoice.total` (dan `subtotal` bila tanpa diskon/pajak) |
| PENGELUARAN.TANGGAL | `Expense.spentAt` |
| PENGELUARAN.PENGELUARAN | `Expense.purpose` |
| PENGELUARAN.TOTAL (kolom C) | `Expense.amount` |
| PENGELUARAN kolom MANDIRI | **diabaikan** (transfer antar rekening) |
| BELUM_TERBAYAR.Terbayar | `PaymentTransaction.amount` |
| SALDO AKHIR pemasukan | `PaymentTransaction` (tanggal, nominal) |
| SALDO AKHIR pengeluaran | pembanding `Expense`, bukan sumber utama |
| CATATAN (lembur/potongan) | **di luar lingkup** (belum ada modul payroll) |
| KOV / EVENT_ALLSTE | pembanding komposisi HPP, bukan sumber baru |

Normalisasi nama customer (contoh): `Kak Shinta` → `Shinta / Home Schooling N-Ergy`; `Kak Indah Lyfe` → `Indah / LYFE`; `Kak Frakha` → `Frakha / CV. Pulung`; `Kak Haifa` → `Haifa / SMP Semesta`; `Kak Bima` → `Bima / SPS Travel`; `Kak Farel` → `Farrel / UNAKI`; `Telaga kencana mamah nada` → `Mama Nada / Arisan Tulip`; `Arco iris` → `Zaskia / Arco Iris Glass`; `Kak Wily Magenta` → `Willy Magenta / RAWAPENING RUN`; `PT Nesta Indo Media azalia` → `PT. NESTA INDO MEDIA`; `Kak Irgy adani` → `kak Irgy Adani / Tennis Club Citra Grand`.

---

## 8. Kriteria selesai (angka target)

| Pemeriksaan | Target |
|---|---|
| Order November di halaman Pemasukan | 34 |
| Sum invoice 34 order | 325.493.700 |
| Sum HPP 34 order | 242.440.076 |
| Laba kotor / margin | 83.053.624 / 25,5% |
| Sum expense operasional November | 16.451.447 |
| Expense HPP (PROJECT) November | 242.440.076 |
| Sales Order baru | 34 |
| Invoice baru dibuat | 31 (14 order ber-PO + 17 order tanpa PO) |
| Invoice DRAFT diterbitkan | 1 (INV-AS-2026-00262 Syaza) |
| Invoice Hega direvisi | 1 bila D2 memilih angka Excel |
| Duplikat nomor invoice/PO | 0 |
| FK yatim | 0 |
| `prisma migrate status` | up to date |
| Sequence counter | bertambah tepat sesuai dokumen baru |

*(34 order − 3 yang sudah punya invoice (261 Bima, 263 Hega, 262 Syaza) = 31 invoice baru; Hega dihitung sudah ada, revisi hanya bila D2 menghendaki.)*

---

## 9. Rollback & keamanan

- Semua penulisan hanya ke DB lokal; `.env.cloud-bak` tidak dipakai.
- Backup `pg_dump` F0 menjadi titik balik; restore bila verifikasi gagal.
- Setiap baris hasil import diberi penanda di `notes`/`purpose`: `IMPORT-NOV-2026`, sehingga bisa dihapus selektif:
  `DELETE ... WHERE notes LIKE '%IMPORT-NOV-2026%'` (urutan anak→induk).
- Script import idempoten: `--dry-run` (default), `--apply`, `--verify`; upsert berdasarkan mapping file, bukan nama bebas.
- Transaksi per order; bila satu order gagal, tidak ada setengah data.
- Jangan pernah menjalankan `--apply` sebelum F1–F2 disetujui.

---

## 10. Estimasi volume

| Objek | Jumlah |
|---|---|
| Customer baru/mapping | ± 10–15 |
| PO baru + item + size | 17 PO, ± 30 item, ± 60 baris size |
| Invoice baru + item | 31 invoice, ± 50 item |
| Sales Order + payment + transaksi | 34 SO, 34 payment, ± 70 transaksi |
| SalesOrderProductCost | 52 baris |
| Expense HPP (PROJECT) | ± 200 baris |
| Expense operasional | ± 150 baris (dari 189, setelah buang material/transfer) |
| Total baris ditulis | ± 700–900 |

---

## 11. Di luar lingkup (diusulkan fase berikutnya)

1. Import order & invoice **Oktober 2026** (sheet PROJECT OKT) agar pelunasan Oktober bisa dicatat.
2. Modul/penanganan **salary & lembur** (saat ini hanya bisa jadi Expense biasa).
3. Pemetaan **deposit tanpa order** (D9).
4. Lampiran bukti pembayaran/pengeluaran (file tidak ada di Excel).
5. Rekonsiliasi saldo bank (SALDO AKHIR vs BNI/Mandiri) — butuh mutasi rekening.
