"use client";
import { useEffect, useMemo, useState } from "react";
import {
  GLOSSARY_CATEGORY_LABELS,
  GLOSSARY_ENTRIES,
  type GlossaryCategory,
  type GlossaryEntry,
} from "@/lib/glossary";
import { STRATEGY_META } from "@/lib/strategies";
import { LearningModeToggle } from "@/components/LearningModeProvider";

const CATEGORIES: ("all" | GlossaryCategory)[] = [
  "all",
  "basics",
  "indicators",
  "strategy",
  "risk",
];

export function CryptoGlossarySection() {
  const [category, setCategory] = useState<"all" | GlossaryCategory>("all");
  const [query, setQuery] = useState("");
  const [activeSlug, setActiveSlug] = useState<string | null>(null);

  useEffect(() => {
    let clearTimer: ReturnType<typeof setTimeout> | undefined;

    function syncHash() {
      const hash = window.location.hash;
      if (!hash.startsWith("#learn-")) return;
      const slug = hash.slice("#learn-".length);
      if (!GLOSSARY_ENTRIES.some((e) => e.slug === slug)) return;

      setCategory("all");
      setQuery("");
      setActiveSlug(slug);

      requestAnimationFrame(() => {
        const el = document.getElementById(`learn-${slug}`);
        el?.scrollIntoView({ behavior: "smooth", block: "center" });
      });

      if (clearTimer) clearTimeout(clearTimer);
      clearTimer = setTimeout(() => setActiveSlug(null), 2600);
    }

    syncHash();
    window.addEventListener("hashchange", syncHash);
    return () => {
      window.removeEventListener("hashchange", syncHash);
      if (clearTimer) clearTimeout(clearTimer);
    };
  }, []);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (GLOSSARY_ENTRIES as readonly GlossaryEntry[]).filter((entry) => {
      if (category !== "all" && entry.category !== category) return false;
      if (!q) return true;
      return (
        entry.term.toLowerCase().includes(q) ||
        entry.summary.toLowerCase().includes(q) ||
        entry.example.toLowerCase().includes(q) ||
        entry.aliases.some((a) => a.toLowerCase().includes(q))
      );
    });
  }, [category, query]);

  return (
    <section id="learn" className="scroll-mt-20 space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <span className="font-mono text-[10px] uppercase tracking-[0.16em] text-accent">
            crypto &amp; strategy glossary
          </span>
          <h2 className="mt-1 font-display text-xl font-semibold tracking-tight text-fg">
            Learn the terms before you risk a rupee
          </h2>
          <p className="mt-1 max-w-2xl text-sm text-muted">
            Hover any dotted term anywhere on Strattice for a quick summary, or
            click it to jump straight to its full explanation and example here.
          </p>
        </div>
        <LearningModeToggle />
      </div>

      <div className="card space-y-4 p-4 sm:p-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div
            className="flex flex-wrap gap-1.5"
            role="tablist"
            aria-label="Glossary categories"
          >
            {CATEGORIES.map((cat) => {
              const active = category === cat;
              return (
                <button
                  key={cat}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setCategory(cat)}
                  className={[
                    "rounded-md px-2.5 py-1.5 font-mono text-[11px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent",
                    active
                      ? "bg-accent/15 text-accent ring-1 ring-accent/40"
                      : "bg-inset text-muted hover:text-fg",
                  ].join(" ")}
                >
                  {cat === "all"
                    ? `All (${GLOSSARY_ENTRIES.length})`
                    : GLOSSARY_CATEGORY_LABELS[cat]}
                </button>
              );
            })}
          </div>

          <div className="relative w-full sm:w-64">
            <label htmlFor="glossary-search" className="sr-only">
              Search glossary terms
            </label>
            <input
              id="glossary-search"
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search SMA, volatility, TDS..."
              className="w-full rounded-md border border-line bg-inset px-3 py-1.5 text-xs text-fg placeholder-faint focus:border-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            />
          </div>
        </div>

        {filtered.length === 0 ? (
          <p className="rounded-md bg-inset px-4 py-6 text-center text-xs text-muted">
            No matching terms found for &ldquo;{query}&rdquo;.
          </p>
        ) : (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {filtered.map((entry) => {
              const highlighted = activeSlug === entry.slug;
              const tplMeta = entry.relatedTemplate
                ? STRATEGY_META[entry.relatedTemplate]
                : null;
              return (
                <article
                  key={entry.key}
                  id={`learn-${entry.slug}`}
                  className={[
                    "scroll-mt-24 flex flex-col justify-between rounded-lg border p-4 transition-colors",
                    highlighted
                      ? "border-accent bg-accent/10 ring-1 ring-accent/60"
                      : "border-line bg-inset/60",
                  ].join(" ")}
                >
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <h3 className="font-display text-sm font-semibold text-fg">
                        {entry.term}
                      </h3>
                      <span className="shrink-0 rounded-sm bg-white/[0.04] px-1.5 py-0.5 font-mono text-[9px] uppercase tracking-wider text-faint">
                        {GLOSSARY_CATEGORY_LABELS[entry.category]}
                      </span>
                    </div>
                    <p className="mt-2 text-xs leading-relaxed text-dim">
                      {entry.summary}
                    </p>
                  </div>

                  <div className="mt-3 space-y-2 border-t border-line/70 pt-2.5">
                    <p className="text-[11px] leading-relaxed text-muted">
                      <span className="font-mono text-[10px] uppercase tracking-wider text-faint">
                        Example:{" "}
                      </span>
                      {entry.example}
                    </p>
                    {tplMeta && (
                      <a
                        href="#strategy-picker"
                        className="inline-block font-mono text-[11px] text-accent underline-offset-2 hover:underline"
                      >
                        Try in {tplMeta.label} ↑
                      </a>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}
