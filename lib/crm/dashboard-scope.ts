// Cakupan data dashboard per peran. FULL = Owner/Developer/Keuangan,
// CUSTOMER = Admin Customer (data pelanggan & CRM), PRODUCTION = Admin PO
// (data order, produk, dan produksi), SAGA = Admin Saga (gabungan CUSTOMER +
// PRODUCTION untuk brand SAGA). Nilai uang tetap disamarkan lewat
// maskFinancialData untuk semua role non-Keuangan.
export type DashboardScope = "FULL" | "CUSTOMER" | "PRODUCTION" | "SAGA";

export function resolveDashboardScope(role: string): DashboardScope {
  if (role === "ADMIN_CUSTOMER") return "CUSTOMER";
  if (role === "ADMIN_PO") return "PRODUCTION";
  if (role === "ADMIN_SAGA") return "SAGA";
  return "FULL";
}
