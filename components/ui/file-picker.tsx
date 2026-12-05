"use client";

import { useRef, useState, type ComponentProps } from "react";
import { FileUp, X } from "lucide-react";

import { Button } from "@/components/ui/button";

type FilePickerProps = Omit<ComponentProps<"input">, "type" | "value"> & {
  emptyLabel?: string;
  /** Label tombol pemicu; dipakai saat aksinya bukan sekadar memilih file baru. */
  buttonLabel?: string;
  /** Dipanggil saat tombol hapus file ditekan, supaya pratinjau pihak pemanggil ikut dibersihkan. */
  onClear?: () => void;
};

export function FilePicker({
  id,
  emptyLabel = "Belum ada file",
  buttonLabel = "Pilih file",
  disabled,
  onChange,
  onClear,
  ...props
}: FilePickerProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [fileName, setFileName] = useState<string | null>(null);

  function clearFile() {
    if (inputRef.current) inputRef.current.value = "";
    setFileName(null);
    onClear?.();
    triggerRef.current?.focus();
  }

  return (
    <div className="grid min-w-0 gap-2 sm:grid-cols-[auto_minmax(0,1fr)_auto] sm:items-center">
      <input
        ref={inputRef}
        id={id}
        type="file"
        disabled={disabled}
        className="sr-only"
        onChange={(event) => {
          onChange?.(event);
          setFileName(event.currentTarget.files?.[0]?.name ?? null);
        }}
        {...props}
      />
      <Button ref={triggerRef} type="button" variant="outline" disabled={disabled} className="min-h-11 sm:min-h-9" onClick={() => inputRef.current?.click()}>
        <FileUp data-icon="inline-start" aria-hidden="true" />
        {buttonLabel}
      </Button>
      <p className="min-w-0 truncate text-sm text-muted-foreground" title={fileName ?? emptyLabel} aria-live="polite">
        {fileName ?? emptyLabel}
      </p>
      {fileName ? (
        <Button type="button" variant="ghost" size="icon" className="size-11 justify-self-start sm:size-9" aria-label={`Hapus file ${fileName}`} onClick={clearFile}>
          <X aria-hidden="true" />
        </Button>
      ) : null}
    </div>
  );
}
