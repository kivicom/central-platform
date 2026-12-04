import Link from "next/link";
import { notFound } from "next/navigation";
import { requireOwner } from "@/modules/auth/guards";
import { findVersion } from "@/modules/catalog/query";
import { Nav } from "../../../../nav";

export default async function VersionPage({ params }: PageProps<"/products/[slug]/versions/[version]">) {
  await requireOwner();
  const { slug, version } = await params;
  const row = await findVersion(slug, version);
  if (!row) notFound();

  return (
    <>
      <Nav />
      <main>
        <h1>{slug} {version}</h1>
        <p><Link href={`/products/${slug}`}>← До продукту</Link></p>
        <p>SHA-256: <code>{row.sha256}</code></p>
        <pre className="scroll">{JSON.stringify(row.manifest, null, 2)}</pre>
      </main>
    </>
  );
}
