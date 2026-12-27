import { createServerClient } from "@supabase/ssr";
import { type NextRequest, NextResponse } from "next/server";

import { getSupabasePublicConfig } from "@/lib/supabase/config";

/**
 * Halaman area aplikasi yang wajib punya sesi login. Dipakai untuk mengalihkan
 * request RSC (navigasi client-side) yang sesinya sudah tidak valid ke /login;
 * layout `(app)` tidak ikut dirender ulang saat navigasi client-side, sehingga
 * tanpa ini halaman melempar AccessDeniedError dan menampilkan error boundary.
 */
const PROTECTED_PAGE_PREFIXES = [
  "/dashboard",
  "/absensi",
  "/keuangan",
  "/crm",
  "/customers",
  "/sales-orders",
  "/whatsapp",
  "/campaigns",
  "/produksi",
  "/detail-desain",
  "/analytics",
  "/log-aktivitas",
  "/admin",
  "/settings",
  "/master-data",
  "/account",
  "/cms",
] as const;

function isProtectedPage(pathname: string) {
  const normalized = pathname.length > 1 && pathname.endsWith("/") ? pathname.slice(0, -1) : pathname;
  return PROTECTED_PAGE_PREFIXES.some((prefix) => normalized === prefix || normalized.startsWith(`${prefix}/`));
}

/**
 * Path dan auth user id diteruskan ke Server Component lewat header.
 * `x-pathname` dipakai layout `(app)` untuk aturan akses halaman (403);
 * `x-user-id` dipakai mesin scoping brand (cookie brand terikat ke user).
 */
function nextWithRequestContext(request: NextRequest, userId: string | null) {
  const headers = new Headers(request.headers);
  headers.set("x-pathname", request.nextUrl.pathname);
  if (userId) headers.set("x-user-id", userId);
  else headers.delete("x-user-id");
  return NextResponse.next({ request: { headers } });
}

export default async function middleware(request: NextRequest) {
  const { url, publishableKey } = getSupabasePublicConfig();
  const refreshedCookies: Array<{ name: string; value: string; options?: Parameters<NextResponse["cookies"]["set"]>[2] }> = [];

  const supabase = createServerClient(url, publishableKey, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet) {
        for (const { name, value, options } of cookiesToSet) {
          // Perbarui cookie request agar Server Component pada request ini
          // membaca sesi hasil refresh, lalu simpan untuk ditempel ke response final.
          request.cookies.set(name, value);
          refreshedCookies.push({ name, value, options });
        }
      },
    },
  });

  let userId: string | null = null;
  try {
    const { data } = await supabase.auth.getClaims();
    const claimsUserId = data?.claims?.sub;
    userId = typeof claimsUserId === "string" ? claimsUserId : null;
  } catch {
    userId = null;
  }

  if (!userId && isProtectedPage(request.nextUrl.pathname)) {
    const loginUrl = request.nextUrl.clone();
    loginUrl.pathname = "/login";
    loginUrl.search = "";
    const redirectResponse = NextResponse.redirect(loginUrl);
    for (const { name, value, options } of refreshedCookies) {
      redirectResponse.cookies.set(name, value, options);
    }
    return redirectResponse;
  }

  const response = nextWithRequestContext(request, userId);
  // Cookie hasil refresh WAJIB ikut ke browser. Tanpa ini browser terus
  // mengirim token lama dan sesi tampak putus-putus (kadang bisa, kadang tidak).
  for (const { name, value, options } of refreshedCookies) {
    response.cookies.set(name, value, options);
  }
  return response;
}

export const config = {
  // Kecualikan landing/login/health dari getClaims agar hemat CPU 1vCPU untuk traffic publik + polling SWR.
  matcher: ["/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$|$|login|\\.well-known|api/(?:whatsapp/health|ai|mcp)).*)"],
};
