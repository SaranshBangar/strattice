"use client";
import * as Accordion from "@radix-ui/react-accordion";
import { GlossaryText } from "@/components/GlossaryText";

function AccordionSection({
  value,
  title,
  items,
  footer,
}: {
  value: string;
  title: string;
  items: readonly (readonly [string, string])[];
  footer: string;
}) {
  return (
    <Accordion.Item
      value={value}
      className="group card overflow-hidden border border-transparent transition-[background-color,border-color] duration-200 hover:bg-white/[0.025] data-[state=open]:border-white/10"
    >
      <Accordion.Header asChild>
        <h2>
          <Accordion.Trigger className="flex w-full cursor-pointer items-center justify-between gap-3 px-4 py-3 text-left font-mono text-[11px] uppercase tracking-[0.15em] text-dim transition-colors hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent">
            <span>{title}</span>
            <span
              aria-hidden="true"
              className="relative grid h-5 w-5 shrink-0 place-items-center rounded bg-white/[0.04] transition-colors duration-200 group-data-[state=open]:bg-accent/15"
            >
              <span className="h-[1.5px] w-2.5 rounded-full bg-faint transition-colors duration-200 group-data-[state=open]:bg-accent" />
              <span className="absolute h-2.5 w-[1.5px] rounded-full bg-faint transition-[transform,opacity,background-color] duration-200 ease-[cubic-bezier(0.23,1,0.32,1)] group-data-[state=open]:rotate-90 group-data-[state=open]:scale-75 group-data-[state=open]:opacity-0 motion-reduce:transition-none" />
            </span>
          </Accordion.Trigger>
        </h2>
      </Accordion.Header>
      <Accordion.Content className="overflow-hidden data-[state=closed]:animate-accordion-up data-[state=open]:animate-accordion-down motion-reduce:animate-none">
        <dl className="divide-y divide-line/60 border-t border-line/60">
          {items.map(([k, v]) => (
            <div key={k} className="px-4 py-3">
              <dt className="font-mono text-[10px] uppercase tracking-[0.15em] text-faint">
                {k}
              </dt>
              <dd className="mt-1 text-xs leading-relaxed text-dim">
                <GlossaryText text={v} />
              </dd>
            </div>
          ))}
        </dl>
        <p className="bg-white/[0.03] px-4 py-2.5 font-mono text-[11px] leading-relaxed text-faint">
          {footer}
        </p>
      </Accordion.Content>
    </Accordion.Item>
  );
}

export function AccountSafetyAccordion({
  keyFacts,
  guardrails,
}: {
  keyFacts: readonly (readonly [string, string])[];
  guardrails: readonly (readonly [string, string])[];
}) {
  return (
    <Accordion.Root type="multiple" className="space-y-3">
      <AccordionSection
        value="keys-safe"
        title="How your keys stay safe"
        items={keyFacts}
        footer="Turning the bot off stops new trades within a minute; any open trade is still safely managed until it closes."
      />
      <AccordionSection
        value="safety-limits"
        title="Built-in safety limits"
        items={guardrails}
        footer="Checked automatically before every trade, so you don't need to remember to turn them on."
      />
    </Accordion.Root>
  );
}
