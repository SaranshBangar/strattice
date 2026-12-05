"use client";
import * as Accordion from "@radix-ui/react-accordion";

// Accessible FAQ accordion powered by Radix UI (@radix-ui/react-accordion)
// with custom cubic-bezier height/opacity transitions and morphing + / - icon.
export function FaqList({
  items,
}: {
  items: readonly (readonly [string, string])[];
}) {
  return (
    <Accordion.Root
      type="single"
      collapsible
      defaultValue="faq-0"
      className="space-y-2.5"
    >
      {items.map(([question, answer], i) => {
        const idx = String(i + 1).padStart(2, "0");
        return (
          <Accordion.Item
            key={question}
            value={`faq-${i}`}
            className="group relative card overflow-hidden border border-transparent transition-[background-color,border-color] duration-200 hover:bg-white/[0.025] data-[state=open]:border-accent/25 data-[state=open]:bg-white/[0.045]"
          >
            <span
              aria-hidden="true"
              className="absolute inset-y-0 left-0 w-[2px] origin-top scale-y-0 bg-accent transition-transform duration-200 ease-[cubic-bezier(0.23,1,0.32,1)] group-data-[state=open]:scale-y-100 motion-reduce:transition-none"
            />
            <Accordion.Header asChild>
              <h3>
                <Accordion.Trigger className="flex w-full cursor-pointer items-center justify-between gap-4 px-5 py-4 text-left text-sm font-medium text-fg transition-[color,transform] duration-150 hover:text-white active:scale-[0.995] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent">
                  <span className="flex items-baseline gap-3">
                    <span
                      aria-hidden="true"
                      className="shrink-0 font-mono text-[11px] tabular-nums text-faint transition-colors duration-200 group-data-[state=open]:text-accent"
                    >
                      {idx}
                    </span>
                    <span>{question}</span>
                  </span>
                  <span
                    aria-hidden="true"
                    className="relative grid h-6 w-6 shrink-0 place-items-center rounded-md bg-white/[0.04] transition-colors duration-200 group-data-[state=open]:bg-accent/15"
                  >
                    <span className="h-[1.5px] w-2.5 rounded-full bg-faint transition-colors duration-200 group-data-[state=open]:bg-accent" />
                    <span className="absolute h-2.5 w-[1.5px] rounded-full bg-faint transition-[transform,opacity,background-color] duration-200 ease-[cubic-bezier(0.23,1,0.32,1)] group-data-[state=open]:rotate-90 group-data-[state=open]:scale-75 group-data-[state=open]:opacity-0 motion-reduce:transition-none" />
                  </span>
                </Accordion.Trigger>
              </h3>
            </Accordion.Header>
            <Accordion.Content className="overflow-hidden data-[state=closed]:animate-accordion-up data-[state=open]:animate-accordion-down motion-reduce:animate-none">
              <div className="px-5 pb-4 pl-12 pt-0">
                <p className="max-w-xl text-sm leading-relaxed text-muted">
                  {answer}
                </p>
              </div>
            </Accordion.Content>
          </Accordion.Item>
        );
      })}
    </Accordion.Root>
  );
}
