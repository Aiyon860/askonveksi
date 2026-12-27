import { notFound } from "next/navigation";

import { BackButton } from "@/components/back-button";
import { CmsEditor } from "@/components/cms/cms-editor";
import { productEditor } from "@/lib/cms/editors";
import { readSiteContent } from "@/lib/cms/store";

export default async function CmsProductEditorPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const content = await readSiteContent();
  const index = content.products.findIndex((product) => product.id === slug);
  if (index === -1) notFound();

  return (
    <main className="flex flex-col gap-4">
      <BackButton fallbackHref="/cms/produk" className="w-fit text-muted-foreground" />
      <CmsEditor page={productEditor(content, index)} initialContent={content} productId={slug} />
    </main>
  );
}
