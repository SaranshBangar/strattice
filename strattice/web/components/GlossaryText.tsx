import { findGlossarySegments } from "@/lib/glossary";
import { Term } from "@/components/Term";

/** Renders plain prose with known crypto & indicator terms automatically
 *  linked to their hover tooltip and deep-dive glossary card. */
export function GlossaryText({ text }: { text: string }) {
  const segments = findGlossarySegments(text);
  return (
    <>
      {segments.map((seg, i) =>
        typeof seg === "string" ? (
          seg
        ) : (
          <Term key={`${seg.key}-${i}`} k={seg.key}>
            {seg.text}
          </Term>
        ),
      )}
    </>
  );
}
