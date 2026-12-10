"use server";

import { Prisma } from "@prisma/client";
import { revalidatePath } from "next/cache";

import { flashMessagePath, UserFacingError, runRedirectingAction } from "@/lib/actions/response";
import { USER_ADMIN_ROLES } from "@/lib/auth/permissions";
import { requireActor } from "@/lib/auth/session";
import { forcedBrandForRole } from "@/lib/brand/config";
import { createUserSchema, firstValidationMessage, toggleUserSchema, updateUserSchema } from "@/lib/crm/validation";
import { getPrismaClient } from "@/lib/prisma";
import { createAdminClient } from "@/lib/supabase/admin";

// Pooler Supabase bisa lambat (ratusan ms per query). Default Prisma
// (maxWait 2s / timeout 5s) bisa berakhir P2028 "melewati batas waktu".
const USERS_TRANSACTION_OPTIONS = {
  isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
  maxWait: 10_000,
  timeout: 20_000,
} as const;

function usersReturnPath(value: FormDataEntryValue | null) {
  if (typeof value !== "string" || value.length > 1_000) return "/admin/users";

  try {
    const url = new URL(value, "http://localhost");
    if (url.origin !== "http://localhost" || url.pathname !== "/admin/users") return "/admin/users";
    return `${url.pathname}${url.search}`;
  } catch {
    return "/admin/users";
  }
}

function assertCanManageDeveloper(actor: { role: string }, role: string) {
  if (role === "DEVELOPER" && actor.role !== "DEVELOPER") {
    throw new UserFacingError("Akun Developer tidak tersedia untuk role Anda.");
  }
}

export async function createUserAction(formData: FormData) {
  return runRedirectingAction("/admin/users", async () => {
    const actor = await requireActor(USER_ADMIN_ROLES);
    const parsed = createUserSchema.safeParse({
      name: formData.get("name"),
      email: formData.get("email"),
      role: formData.get("role"),
      brand: formData.get("brand"),
      password: formData.get("password"),
    });

    if (!parsed.success) throw new UserFacingError(firstValidationMessage(parsed.error));
    assertCanManageDeveloper(actor, parsed.data.role);
    const brand = forcedBrandForRole(parsed.data.role) ?? parsed.data.brand;

    const admin = createAdminClient();
    const email = parsed.data.email.toLowerCase();
    const { data, error } = await admin.auth.admin.createUser({
      email,
      password: parsed.data.password,
      email_confirm: true,
    });

    if (error || !data.user) {
      throw new UserFacingError("Akun Auth tidak dapat dibuat. Pastikan email belum terdaftar.");
    }

    try {
      const prisma = getPrismaClient();
      await prisma.$transaction(async (tx) => {
        const created = await tx.appUser.create({
          data: {
            authUserId: data.user.id,
            email,
            name: parsed.data.name,
            role: parsed.data.role,
            brand,
            isActive: true,
          },
          select: { id: true },
        });

        await tx.auditEvent.create({
          data: {
            actorId: actor.id,
            entityType: "AppUser",
            entityId: created.id,
            action: "USER_CREATED",
            changedFields: ["email", "name", "role", "brand", "isActive", "password"],
            metadata: { role: parsed.data.role, brand },
          },
        });
      }, USERS_TRANSACTION_OPTIONS);
    } catch (databaseError) {
      await admin.auth.admin.deleteUser(data.user.id);
      throw databaseError;
    }

    return flashMessagePath("/admin/users", "notice", "Pengguna berhasil dibuat.");
  });
}

export async function updateUserAction(formData: FormData) {
  const returnTo = usersReturnPath(formData.get("returnTo"));

  return runRedirectingAction(returnTo, async () => {
    const actor = await requireActor(USER_ADMIN_ROLES);
    const parsed = updateUserSchema.safeParse({
      userId: formData.get("userId"),
      updatedAt: formData.get("updatedAt"),
      name: formData.get("name"),
      email: formData.get("email"),
      role: formData.get("role"),
      brand: formData.get("brand"),
      password: formData.get("password"),
      confirmPassword: formData.get("confirmPassword"),
    });

    if (!parsed.success) throw new UserFacingError(firstValidationMessage(parsed.error));

    const prisma = getPrismaClient();
    const target = await prisma.appUser.findUnique({
      where: { id: parsed.data.userId },
      select: {
        id: true,
        authUserId: true,
        email: true,
        name: true,
        role: true,
        brand: true,
        isActive: true,
        updatedAt: true,
      },
    });
    if (!target) throw new UserFacingError("Pengguna tidak ditemukan.");
    assertCanManageDeveloper(actor, target.role);
    assertCanManageDeveloper(actor, parsed.data.role);
    if (target.updatedAt.toISOString() !== parsed.data.updatedAt) {
      throw new UserFacingError("Data pengguna sudah berubah. Muat ulang lalu coba lagi.");
    }
    const brand = forcedBrandForRole(parsed.data.role) ?? parsed.data.brand;

    const email = parsed.data.email.toLowerCase();
    const changedFields = [
      ...(target.name !== parsed.data.name ? ["name"] : []),
      ...(target.email !== email ? ["email"] : []),
      ...(target.role !== parsed.data.role ? ["role"] : []),
      ...(target.brand !== brand ? ["brand"] : []),
      ...(parsed.data.password ? ["password"] : []),
    ];
    if (!changedFields.length) return flashMessagePath(returnTo, "notice", "Tidak ada perubahan pengguna.");

    if (target.email !== email) {
      const duplicate = await prisma.appUser.findUnique({ where: { email }, select: { id: true } });
      if (duplicate && duplicate.id !== target.id) throw new UserFacingError("Email sudah digunakan pengguna lain.");
    }

    const roleWillChange = target.role !== parsed.data.role;
    const brandWillChange = target.brand !== brand;
    const emailWillChange = target.email !== email;
    const passwordWillChange = Boolean(parsed.data.password);
    const admin = emailWillChange || passwordWillChange ? createAdminClient() : null;

    if (admin) {
      const { error } = await admin.auth.admin.updateUserById(target.authUserId, {
        ...(emailWillChange ? { email } : {}),
        ...(passwordWillChange ? { password: parsed.data.password } : {}),
      });
      if (error) throw new UserFacingError("Akun Auth tidak dapat diperbarui. Pastikan email belum digunakan dan coba lagi.");
    }

    try {
      await prisma.$transaction(
        async (tx) => {
          if (target.role === "OWNER" && target.isActive && parsed.data.role !== "OWNER") {
            const activeOwners = await tx.appUser.count({ where: { role: "OWNER", isActive: true } });
            if (activeOwners <= 1) throw new UserFacingError("Minimal satu Owner harus tetap aktif.");
          }

          const updated = await tx.appUser.updateMany({
            where: { id: target.id, updatedAt: target.updatedAt },
            data: { name: parsed.data.name, email, role: parsed.data.role, brand },
          });
          if (updated.count !== 1) throw new UserFacingError("Data pengguna sudah berubah. Muat ulang lalu coba lagi.");

          await tx.auditEvent.create({
            data: {
              actorId: actor.id,
              entityType: "AppUser",
              entityId: target.id,
              action: "USER_UPDATED",
              changedFields,
              ...(roleWillChange || brandWillChange ? { metadata: { ...(roleWillChange ? { previousRole: target.role, role: parsed.data.role } : {}), ...(brandWillChange ? { previousBrand: target.brand, brand } : {}) } } : {}),
            },
          });
        },
        USERS_TRANSACTION_OPTIONS,
      );
    } catch (databaseError) {
      if (admin) await admin.auth.admin.updateUserById(target.authUserId, { email: target.email });
      throw databaseError;
    }

    return flashMessagePath(returnTo, "notice", "Pengguna berhasil diperbarui.");
  });
}

export async function toggleUserActiveAction(formData: FormData) {
  const returnTo = usersReturnPath(formData.get("returnTo"));

  return runRedirectingAction(returnTo, async () => {
    const actor = await requireActor(USER_ADMIN_ROLES);
    const parsed = toggleUserSchema.safeParse({
      userId: formData.get("userId"),
      isActive: formData.get("isActive"),
    });

    if (!parsed.success) throw new UserFacingError(firstValidationMessage(parsed.error));
    if (parsed.data.userId === actor.id && !parsed.data.isActive) {
      throw new UserFacingError("Anda tidak dapat menonaktifkan akun sendiri.");
    }

    const prisma = getPrismaClient();
    await prisma.$transaction(
      async (tx) => {
        const target = await tx.appUser.findUnique({
          where: { id: parsed.data.userId },
          select: { id: true, role: true, isActive: true },
        });
        if (!target) throw new UserFacingError("Pengguna tidak ditemukan.");
        assertCanManageDeveloper(actor, target.role);

        if (target.role === "OWNER" && target.isActive && !parsed.data.isActive) {
          const activeOwners = await tx.appUser.count({ where: { role: "OWNER", isActive: true } });
          if (activeOwners <= 1) throw new UserFacingError("Minimal satu Owner harus tetap aktif.");
        }

        await tx.appUser.update({
          where: { id: target.id },
          data: { isActive: parsed.data.isActive },
        });
        await tx.auditEvent.create({
          data: {
            actorId: actor.id,
            entityType: "AppUser",
            entityId: target.id,
            action: parsed.data.isActive ? "USER_ACTIVATED" : "USER_DEACTIVATED",
            changedFields: ["isActive"],
            metadata: { isActive: parsed.data.isActive },
          },
        });
      },
      USERS_TRANSACTION_OPTIONS,
    );

    return flashMessagePath(returnTo, "notice", parsed.data.isActive ? "Pengguna diaktifkan." : "Pengguna dinonaktifkan.");
  });
}

export async function resetTestingDataAction(formData: FormData) {
  return runRedirectingAction("/admin/users", async () => {
    const actor = await requireActor(["DEVELOPER"]);
    if (actor.role !== "DEVELOPER") throw new UserFacingError("Reset data hanya tersedia untuk role Developer.");
    if (formData.get("confirmation") !== "RESET DATA UJI") throw new UserFacingError("Ketik RESET DATA UJI untuk melanjutkan.");

    await getPrismaClient().$transaction(async (tx) => {
      await tx.$executeRaw(Prisma.sql`TRUNCATE TABLE "Opportunity", "WhatsAppConversation", "AuditEvent", "PublicRateLimitBucket" RESTART IDENTITY CASCADE`);
      await tx.auditEvent.create({
        data: { actorId: actor.id, entityType: "System", entityId: "testing-data", action: "TESTING_DATA_RESET", changedFields: ["operationalData"], metadata: { preserved: ["Customer", "AppUser", "MasterData"] } },
      });
    }, USERS_TRANSACTION_OPTIONS);

    ["/dashboard", "/crm", "/customers", "/produksi", "/whatsapp", "/keuangan", "/analytics"].forEach((path) => revalidatePath(path));
    return flashMessagePath("/admin/users", "notice", "Data uji telah direset. Customer, akun, dan data master tetap tersimpan.");
  });
}
