"use client";

import { ArrowLeft } from "lucide-react";
import { useRouter } from "next/navigation";
import type { ComponentProps } from "react";

import { Button } from "@/components/ui/button";

type BackButtonProps = {
  fallbackHref: string;
  label?: string;
} & Pick<ComponentProps<typeof Button>, "variant" | "size" | "className">;

/**
 * Tombol kembali yang mengikuti halaman sebelumnya (riwayat browser).
 * `fallbackHref` hanya dipakai bila halaman dibuka langsung tanpa riwayat.
 */
export function BackButton({
  fallbackHref,
  label = "Kembali",
  variant = "ghost",
  size = "sm",
  className,
}: BackButtonProps) {
  const router = useRouter();

  function goBack() {
    if (window.history.length > 1) {
      router.back();
      return;
    }
    if (document.referrer) {
      try {
        const referrer = new URL(document.referrer);
        if (referrer.origin === window.location.origin) {
          router.push(`${referrer.pathname}${referrer.search}${referrer.hash}`);
          return;
        }
      } catch {
        // Referrer tidak valid: pakai fallback.
      }
    }
    router.push(fallbackHref);
  }

  return (
    <Button type="button" variant={variant} size={size} onClick={goBack} className={className}>
      <ArrowLeft data-icon="inline-start" aria-hidden="true" />
      {label}
    </Button>
  );
}
