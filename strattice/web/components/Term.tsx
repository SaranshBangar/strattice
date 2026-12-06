import type { ReactNode } from "react";
import Link from "next/link";
import { GLOSSARY_BY_KEY, type GlossaryKey } from "@/lib/glossary";

/**
 * Interactive glossary term link with a hover/focus overview popover.
 * Clicking opens its deep-dive card in /strategies#learn-<slug>.
 * Never nest <Term> inside an interactive <button> or <a>.
 */
export function Term({
  k,
  children,
  flip = false,
}: {
  k: GlossaryKey;
  children: ReactNode;
  flip?: boolean;
}) {
  const entry = GLOSSARY_BY_KEY[k];
  return (
    <span className="tip-wrap tip-term">
      <Link
        href={`/strategies#learn-${entry.slug}`}
        className="term focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
      >
        {children}
      </Link>
      <span role="tooltip" className={`tip${flip ? " tip-left" : ""}`}>
        <span className="mb-0.5 block font-semibold text-fg">{entry.term}</span>
        <span>{entry.summary}</span>
        <span className="mt-1 block text-[10px] text-accent">
          Click to open in glossary →
        </span>
      </span>
    </span>
  );
}
