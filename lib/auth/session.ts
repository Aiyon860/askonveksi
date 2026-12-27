import "server-only";

import type { AppRole } from "@prisma/client";
import { cookies } from "next/headers";
import { forbidden, unstable_rethrow } from "next/navigation";
import { cache } from "react";

import { BRAND_COOKIE, canSwitchBrand, forcedBrandForRole, type Brand } from "@/lib/brand/config";
import { setBrandContext } from "@/lib/brand/context";
import { parseBrandCookie } from "@/lib/brand/cookie";
import { getPrismaClient } from "@/lib/prisma";
import { createClient } from "@/lib/supabase/server";

import { CRM_ROLES, hasRole } from "./permissions";

export type Actor = {
  id: string;
  authUserId: string;
  email: string;
  name: string;
  role: AppRole;
  /** Brand asal akun. Role non-switcher selalu memakai brand ini. */
  homeBrand: Brand;
  /** Brand yang sedang aktif (cookie untuk Owner/Keuangan/Developer). */
  brand: Brand;
  /** True hanya untuk OWNER, KEUANGAN, dan DEVELOPER. */
  canSwitchBrand: boolean;
};

/** Ditolak karena role, bukan karena sesi habis. Dipetakan ke 403, bukan 500. */
export class AccessDeniedError extends Error {
  // Pesan dipertahankan "UNAUTHORIZED" agar pemeriksaan lama di route/aksi
  // (yang memetakannya ke 403) tetap bekerja tanpa diubah satu per satu.
  constructor(message = "UNAUTHORIZED") {
    super(message);
    this.name = "AccessDeniedError";
  }
}

const resolveCurrentActor = cache(async (): Promise<Actor | null> => {
  let authUserId: string | undefined;
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.auth.getClaims();
    authUserId = data?.claims?.sub;
    if (error) authUserId = undefined;
  } catch (error) {
    // Error internal Next (mis. cookies() saat prerender) harus diteruskan agar
    // rute ditandai dinamis; jangan dianggap sesi kosong.
    unstable_rethrow(error);
    // Gangguan sesaat ke Supabase/JWKS diperlakukan seperti belum masuk,
    // bukan error 500 yang merobohkan halaman.
    return null;
  }

  if (typeof authUserId !== "string") {
    return null;
  }

  // Gangguan sesaat ke pooler (timeout/connect) tidak boleh merobohkan halaman:
  // kontrak fungsi ini Actor | null, jadi kegagalan baca = anggap belum masuk.
  let actor: { id: string; authUserId: string; email: string; name: string; role: AppRole; brand: Brand; isActive: boolean } | null;
  try {
    actor = await getPrismaClient().appUser.findUnique({
      where: { authUserId },
      select: {
        id: true,
        authUserId: true,
        email: true,
        name: true,
        role: true,
        brand: true,
        isActive: true,
      },
    });
  } catch (error) {
    unstable_rethrow(error);
    return null;
  }

  if (!actor?.isActive) {
    return null;
  }

  const switcher = canSwitchBrand(actor.role);
  let rememberedBrand: Brand | null = null;
  if (switcher) {
    try {
      const cookieStore = await cookies();
      rememberedBrand = parseBrandCookie(cookieStore.get(BRAND_COOKIE)?.value, actor.authUserId);
    } catch (error) {
      unstable_rethrow(error);
      rememberedBrand = null;
    }
  }

  return {
    id: actor.id,
    authUserId: actor.authUserId,
    email: actor.email,
    name: actor.name,
    role: actor.role,
    homeBrand: actor.brand,
    brand: forcedBrandForRole(actor.role) ?? rememberedBrand ?? actor.brand,
    canSwitchBrand: switcher,
  };
});

/**
 * Actor + brand efektif. Brand hasil resolusi ini menjadi sumber kebenaran
 * untuk semua query Prisma pada request, sehingga akun non-switcher tidak
 * pernah membaca brand lain meski cookie lamanya masih ada (mis. setelah
 * role-nya diubah).
 */
export const getCurrentActor = async (): Promise<Actor | null> => {
  const actor = await resolveCurrentActor();
  if (actor) setBrandContext(actor.brand);
  return actor;
};

export async function requireActor(
  allowedRoles: readonly AppRole[] = CRM_ROLES,
) {
  const actor = await getCurrentActor();

  if (!actor || !hasRole(actor.role, allowedRoles)) {
    throw new AccessDeniedError();
  }

  // Pastikan konteks brand sudah terpasang untuk query berikutnya di fungsi
  // pemanggil, termasuk saat actor berasal dari cache request.
  setBrandContext(actor.brand);
  return actor;
}

/**
 * Guard untuk Server Component / halaman: kegagalan akses dirender sebagai
 * halaman 403 buatan sendiri (bukan error bawaan Next).
 */
export async function requirePageActor(
  allowedRoles: readonly AppRole[] = CRM_ROLES,
) {
  try {
    return await requireActor(allowedRoles);
  } catch (error) {
    if (error instanceof AccessDeniedError) forbidden();
    throw error;
  }
}

export async function requireDeveloperActor() {
  const actor = await getCurrentActor();

  if (!actor || actor.role !== "DEVELOPER") {
    throw new AccessDeniedError();
  }

  return actor;
}
