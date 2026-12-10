import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { landingPathForRole } from "../lib/auth/landing-path.ts";
import { canAccessPath } from "../lib/auth/page-access.ts";
import { APP_ROLES } from "../lib/auth/permissions.ts";
import { forcedBrandForRole } from "../lib/brand/config.ts";
import { resolveDashboardScope } from "../lib/crm/dashboard-scope.ts";

// Regresi: login pernah mengirim semua role non-ADMIN_PO ke /dashboard, sehingga
// Desainer mendarat di halaman yang menolaknya (403). Tujuan
// setelah login sekarang wajib lewat landingPathForRole dan tidak boleh menunjuk
// halaman yang tidak boleh dibuka role tersebut.

test("tujuan setelah login mengikuti role, bukan satu path untuk semua", () => {
  assert.equal(landingPathForRole("DESIGNER"), "/absensi");
  assert.equal(landingPathForRole("ADMIN_SAGA"), "/dashboard");
  assert.equal(landingPathForRole("ADMIN_PO"), "/produksi");
  assert.equal(landingPathForRole("ADMIN_CUSTOMER"), "/dashboard");
  assert.equal(landingPathForRole("KEUANGAN"), "/dashboard");
  assert.equal(landingPathForRole("OWNER"), "/dashboard");
  assert.equal(landingPathForRole("DEVELOPER"), "/dashboard");
});

test("Admin PO mengoperasikan CRM tanpa membuka WhatsApp", () => {
  assert.equal(canAccessPath("ADMIN_PO", "/crm"), true);
  assert.equal(canAccessPath("ADMIN_PO", "/crm/follow-up"), true);
  assert.equal(canAccessPath("ADMIN_PO", "/customers"), true);
  assert.equal(canAccessPath("ADMIN_PO", "/whatsapp"), false);
  assert.equal(canAccessPath("ADMIN_PO", "/campaigns"), false);
  assert.equal(canAccessPath("ADMIN_PO", "/master-data/whatsapp"), false);
  assert.equal(canAccessPath("DEVELOPER", "/whatsapp"), true);
  assert.equal(canAccessPath("DEVELOPER", "/campaigns"), true);
});

test("setiap role mendarat di halaman yang memang boleh dibukanya", () => {
  for (const role of APP_ROLES) {
    const landing = landingPathForRole(role);
    assert.equal(
      canAccessPath(role, landing),
      true,
      `${role} tidak boleh diarahkan ke ${landing} karena akan ditolak (403)`,
    );
  }
});

test("tujuan setelah login hanya ditentukan satu sumber", async () => {
  const files = ["../app/actions/auth.ts", "../app/login/page.tsx"];
  for (const file of files) {
    const source = await readFile(new URL(file, import.meta.url), "utf8");
    assert.doesNotMatch(source, /"\/(produksi|dashboard)"\s*:\s*"\/(produksi|dashboard)"/, `${file} masih memilih path tujuan sendiri`);
    assert.match(source, /landingPathForRole\(/, `${file} harus memakai landingPathForRole`);
  }
});

test("role khusus absen tidak pernah berhenti di halaman 403", async () => {
  const source = await readFile(new URL("../app/(app)/layout.tsx", import.meta.url), "utf8");
  assert.match(source, /isAttendanceOnly\(actor\.role\)/);
  assert.match(source, /redirect\(landingPathForRole\(actor\.role\)\)/);
});

test("Admin Saga memegang gabungan Admin Customer + Admin PO", () => {
  const allowed = [
    "/dashboard",
    "/crm",
    "/crm/follow-up",
    "/customers",
    "/sales-orders",
    "/whatsapp",
    "/whatsapp/jobs",
    "/campaigns",
    "/produksi",
    "/detail-desain",
    "/master-data/garment-sizes",
    "/master-data/whatsapp",
    "/absensi",
  ];
  for (const path of allowed) {
    assert.equal(canAccessPath("ADMIN_SAGA", path), true, `ADMIN_SAGA seharusnya boleh membuka ${path}`);
  }

  const denied = [
    "/keuangan",
    "/keuangan/pengeluaran",
    "/analytics",
    "/log-aktivitas",
    "/settings",
    "/admin/users",
    "/absensi/laporan",
    "/master-data",
    "/master-data/customer-types",
    "/master-data/product-categories",
  ];
  for (const path of denied) {
    assert.equal(canAccessPath("ADMIN_SAGA", path), false, `ADMIN_SAGA seharusnya tidak boleh membuka ${path}`);
  }
});

test("Desainer tetap attendance-only setelah Admin Saga keluar dari grupnya", () => {
  assert.equal(canAccessPath("DESIGNER", "/absensi"), true);
  assert.equal(canAccessPath("DESIGNER", "/dashboard"), false);
  assert.equal(canAccessPath("DESIGNER", "/crm"), false);
  assert.equal(canAccessPath("DESIGNER", "/produksi"), false);
});

test("scope dashboard Admin Saga adalah gabungan, bukan FULL", () => {
  assert.equal(resolveDashboardScope("ADMIN_SAGA"), "SAGA");
  assert.equal(resolveDashboardScope("ADMIN_CUSTOMER"), "CUSTOMER");
  assert.equal(resolveDashboardScope("ADMIN_PO"), "PRODUCTION");
  assert.equal(resolveDashboardScope("OWNER"), "FULL");
});

test("brand Admin Saga dikunci ke SAGA, role lain tidak dikunci", () => {
  assert.equal(forcedBrandForRole("ADMIN_SAGA"), "SAGA");
  assert.equal(forcedBrandForRole("ADMIN_CUSTOMER"), null);
  assert.equal(forcedBrandForRole("ADMIN_PO"), null);
  assert.equal(forcedBrandForRole("OWNER"), null);
});
