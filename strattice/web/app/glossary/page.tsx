import type { Metadata } from "next";
import Link from "next/link";
import { CryptoGlossarySection } from "@/components/CryptoGlossarySection";
import { JsonLd } from "@/components/JsonLd";
import { GLOSSARY_ENTRIES } from "@/lib/glossary";
import { breadcrumbSchema, glossarySchema } from "@/lib/seo";

export const metadata: Metadata = {
  title: "Glossary",
  description:
    "Plain-English definitions of crypto trading, indicator, strategy, and risk terms used across Strattice.",
  alternates: { canonical: "/glossary" },
};

export default function GlossaryPage() {
  return (
    <div className="space-y-6">
      <JsonLd
        schema={breadcrumbSchema([
          ["Home", "/"],
          ["Glossary", "/glossary"],
        ])}
      />
      <JsonLd schema={glossarySchema(GLOSSARY_ENTRIES)} />
      <Link
        href="/strategies"
        className="inline-block font-mono text-[11px] text-muted underline-offset-2 hover:text-fg hover:underline"
      >
        ← Strategies
      </Link>
      <CryptoGlossarySection />
    </div>
  );
}
