"use client";

import dynamic from "next/dynamic";
import "@glideapps/glide-data-grid/dist/index.css";
import type { DataEditorProps } from "@glideapps/glide-data-grid";

export type { DataEditorProps };

// glide-data-grid menggambar ke canvas dan membaca ukuran layar, jadi tidak bisa
// dirender di server. Modulnya juga mengakses `window` saat dimuat, sehingga
// harus dimuat dinamis dengan `ssr: false`.
const DataEditor = dynamic(
  () => import("@glideapps/glide-data-grid").then((mod) => mod.DataEditor),
  {
    ssr: false,
    loading: () => <div aria-hidden="true" className="min-h-40 w-full" />,
  },
);

export default function GlideDataGrid(props: DataEditorProps) {
  return <DataEditor {...props} />;
}
