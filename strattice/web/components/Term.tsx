"use client";
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { GLOSSARY_BY_KEY, type GlossaryKey } from "@/lib/glossary";
import { useLearningMode } from "@/components/LearningModeProvider";

interface TipPos {
  top: number;
  left: number;
  width: number;
  placeBelow: boolean;
}

/**
 * Interactive glossary term link with a viewport-clamped portal popover.
 * Rendering into document.body avoids clipping from overflow-hidden ancestor
 * cards and viewport edges. Never nest <Term> inside a <button> or <a>.
 */
export function Term({
  k,
  children,
}: {
  k: GlossaryKey;
  children: ReactNode;
  flip?: boolean;
}) {
  const { enabled } = useLearningMode();
  const entry = GLOSSARY_BY_KEY[k];
  const tipId = useId();
  const linkRef = useRef<HTMLAnchorElement>(null);
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<TipPos | null>(null);

  const hide = useCallback(() => setOpen(false), []);

  const show = useCallback(() => {
    const el = linkRef.current;
    if (!el || typeof window === "undefined") return;
    const rect = el.getBoundingClientRect();
    const width = Math.min(264, window.innerWidth - 24);
    const idealLeft = rect.left + rect.width / 2 - width / 2;
    const left = Math.max(
      12,
      Math.min(idealLeft, window.innerWidth - width - 12),
    );
    const placeBelow = rect.top < 150;
    const top = placeBelow ? rect.bottom + 8 : rect.top - 8;
    setPos({ top, left, width, placeBelow });
    setOpen(true);
  }, []);

  useEffect(() => {
    if (!open) return;
    window.addEventListener("scroll", hide, { passive: true, capture: true });
    window.addEventListener("resize", hide, { passive: true });
    return () => {
      window.removeEventListener("scroll", hide, true);
      window.removeEventListener("resize", hide);
    };
  }, [open, hide]);

  if (!enabled) {
    return <span>{children}</span>;
  }

  return (
    <>
      <Link
        ref={linkRef}
        href={`/strategies#learn-${entry.slug}`}
        aria-describedby={open ? tipId : undefined}
        onMouseEnter={show}
        onMouseLeave={hide}
        onFocus={show}
        onBlur={hide}
        className="term focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
      >
        {children}
      </Link>
      {open &&
        pos &&
        typeof document !== "undefined" &&
        createPortal(
          <span
            id={tipId}
            role="tooltip"
            style={{
              position: "fixed",
              top: pos.top,
              left: pos.left,
              width: pos.width,
              transform: pos.placeBelow
                ? "translateY(0)"
                : "translateY(-100%)",
            }}
            className="pointer-events-none z-[9999] rounded-lg border border-white/15 bg-[#121622] px-3 py-2 text-left font-mono text-[11px] leading-relaxed text-[#aeb6c8] shadow-[0_12px_32px_-8px_rgba(0,0,0,0.85)]"
          >
            <span className="mb-0.5 block font-semibold text-fg">
              {entry.term}
            </span>
            <span className="block">{entry.summary}</span>
            <span className="mt-1 block text-[10px] text-accent">
              Click to open in glossary →
            </span>
          </span>,
          document.body,
        )}
    </>
  );
}
