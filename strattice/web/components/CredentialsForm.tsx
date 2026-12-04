"use client";
import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  saveCredentialsAction,
  removeCredentialsAction,
} from "@/app/actions";
import { useToast } from "@/components/Toast";
import { Spinner } from "@/components/Spinner";
import { EXCHANGES, EXCHANGE_META, type Exchange } from "@/lib/exchanges";

const inputClass =
  "w-full rounded-md border border-line bg-inset px-3 py-2 text-sm text-fg placeholder-faint focus:border-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent";
const labelClass = "block text-sm font-medium text-dim";

// Per-exchange detailed onboarding steps, shown for whichever venue is selected.
const STEPS: Record<
  Exchange,
  readonly { title: string; detail: string }[]
> = {
  coindcx: [
    {
      title: "Open CoinDCX API Dashboard",
      detail:
        "Sign in to CoinDCX and go to Profile → API Dashboard → Create API Key (use the link below the form to jump straight there).",
    },
    {
      title: "Enable Spot Trading only — never Withdrawals",
      detail:
        "Grant permission to read balances and place/cancel orders. Leave withdrawal permissions completely OFF so funds can never leave your account.",
    },
    {
      title: "Complete CoinDCX 2FA / OTP & keep your keys visible",
      detail:
        "CoinDCX shows the API Key and Secret Key only once after confirmation. Leave IP restriction unset if your setup uses cloud-managed workers.",
    },
    {
      title: "Paste your API Key & Secret below",
      detail:
        "Make sure CoinDCX (INR pairs) is selected above, give it a nickname if you like, and click Link CoinDCX. Keys are encrypted with AES-256-GCM at rest.",
    },
    {
      title: "Pick a strategy and start in DRY_RUN",
      detail:
        "Add at least one strategy on Strategies, then flip Bot active ON below. Bots default to simulated DRY_RUN mode so you can verify fills on the Dashboard before ever enabling LIVE.",
    },
  ],
  binance: [
    {
      title: "Create a System-Generated API Key on Binance",
      detail:
        "Sign in to Binance and go to Profile → API Management → Create API → System generated (use the link below the form to open it directly).",
    },
    {
      title: "Enable Reading + Spot & Margin Trading only",
      detail:
        "Check Enable Reading and Enable Spot & Margin Trading. Keep Enable Withdrawals, Futures, and Internal Transfers OFF — Strattice trades spot, long-only.",
    },
    {
      title: "Review IP Access & 90-day Binance expiry",
      detail:
        "If prompted for IP restrictions, select Unrestricted unless you run a dedicated static-IP host. Note: Binance automatically disables trading permissions on unrestricted keys after 90 days, so refresh keys here if trading pauses.",
    },
    {
      title: "Paste your API Key & Secret Key below",
      detail:
        "Confirm Binance (USDT pairs) is selected above and click Link Binance. Your secret is encrypted before storage and never displayed back.",
    },
    {
      title: "Pick a strategy and test in DRY_RUN first",
      detail:
        "Enable at least one strategy on Strategies, switch Bot active ON below in simulated DRY_RUN mode, inspect paper performance on Dashboard, and switch to LIVE only when ready.",
    },
  ],
};

function ConnectionStepsList({ exchange }: { exchange: Exchange }) {
  return (
    <ol className="space-y-3">
      {STEPS[exchange].map((step, i) => (
        <li key={step.title} className="flex gap-3">
          <span className="mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-sm bg-white/5 font-mono text-[10px] text-faint">
            {i + 1}
          </span>
          <div>
            <div className="text-sm font-medium text-fg">{step.title}</div>
            <div className="mt-0.5 text-xs leading-relaxed text-muted">
              {step.detail}
            </div>
          </div>
        </li>
      ))}
    </ol>
  );
}

export function CredentialsForm({
  linked,
  exchange: linkedExchange,
}: {
  linked: boolean;
  exchange: Exchange;
}) {
  const [pending, start] = useTransition();
  // Already-linked users land on a "Replace keys?" button, not the raw form -
  // a fat-fingered submit shouldn't be one click away from overwriting a working key.
  const [showForm, setShowForm] = useState(!linked);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [exchange, setExchange] = useState<Exchange>(linkedExchange);
  const toast = useToast();
  const formRef = useRef<HTMLFormElement>(null);
  const router = useRouter();
  const meta = EXCHANGE_META[exchange];
  const switching = linked && exchange !== linkedExchange;

  function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    fd.set("exchange", exchange);
    start(async () => {
      try {
        await saveCredentialsAction(fd);
        toast(
          switching
            ? `Switched to ${meta.label} - the bot is back in DRY_RUN`
            : linked
              ? "API keys replaced"
              : `${meta.label} linked — next, pick a strategy and turn your bot on`,
          "success",
        );
        formRef.current?.reset();
        setShowForm(false);
        router.refresh();
      } catch (err: any) {
        toast(err?.message ?? "Couldn't save keys. Please try again.", "error");
      }
    });
  }

  function removeKeys() {
    start(async () => {
      try {
        await removeCredentialsAction();
        setConfirmRemove(false);
        setShowForm(true);
        toast("API keys removed and bot stopped", "success");
        router.refresh();
      } catch (err: any) {
        toast(err?.message ?? "Couldn't remove keys. Please try again.", "error");
      }
    });
  }

  if (linked && !showForm) {
    return (
      <div className="mt-4 space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setShowForm(true)}
            className="rounded-md bg-white/5 px-3 py-1.5 text-sm font-medium text-dim transition-colors hover:bg-white/10 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            Replace keys or switch exchange
          </button>
          {!confirmRemove ? (
            <button
              type="button"
              disabled={pending}
              onClick={() => setConfirmRemove(true)}
              className="rounded-md bg-loss/10 px-3 py-1.5 text-sm font-medium text-loss transition-colors hover:bg-loss/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-loss disabled:opacity-50"
            >
              Remove keys
            </button>
          ) : (
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={pending}
                onClick={removeKeys}
                className="rounded-md bg-loss px-3 py-1.5 text-sm font-medium text-white transition-colors hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-loss disabled:opacity-50"
              >
                {pending ? "Removing…" : "Confirm remove"}
              </button>
              <button
                type="button"
                disabled={pending}
                onClick={() => setConfirmRemove(false)}
                className="rounded-md px-2.5 py-1.5 text-sm text-muted hover:text-fg"
              >
                Cancel
              </button>
            </div>
          )}
        </div>

        <details className="rounded-lg border border-line bg-inset/60 px-3.5 py-2.5 text-xs">
          <summary className="cursor-pointer select-none font-medium text-dim hover:text-fg">
            How to create or rotate {EXCHANGE_META[linkedExchange].label} API keys
          </summary>
          <div className="mt-3 space-y-3">
            <a
              href={EXCHANGE_META[linkedExchange].keysUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-block font-mono text-[11px] text-accent hover:underline"
            >
              Open {EXCHANGE_META[linkedExchange].label} API settings ↗
            </a>
            <ConnectionStepsList exchange={linkedExchange} />
          </div>
        </details>
      </div>
    );
  }

  return (
    <div className="mt-4 max-w-xl space-y-5">
      <fieldset>
        <legend className={labelClass}>Exchange</legend>
        <div
          role="radiogroup"
          aria-label="Exchange"
          className="mt-1.5 grid grid-cols-2 gap-1 rounded-lg border border-line bg-inset p-1"
        >
          {EXCHANGES.map((ex) => {
            const on = ex === exchange;
            return (
              <button
                key={ex}
                type="button"
                role="radio"
                aria-checked={on}
                onClick={() => setExchange(ex)}
                className={`rounded-md px-3 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
                  on
                    ? "bg-accent/15 text-fg ring-1 ring-accent/50"
                    : "text-muted hover:bg-white/5 hover:text-fg"
                }`}
              >
                <span className="block text-sm font-medium">
                  {EXCHANGE_META[ex].label}
                </span>
                <span className="block font-mono text-[10px] text-faint">
                  {EXCHANGE_META[ex].quote} pairs · ~
                  {EXCHANGE_META[ex].frictionPct}% round trip
                </span>
              </button>
            );
          })}
        </div>
        <p className="mt-1.5 text-xs text-muted">{meta.costNote}</p>
        {switching && (
          <p className="mt-2 rounded-md border border-warn/30 bg-warn/10 px-3 py-2 text-xs text-warn">
            Switching moves your bot to {meta.label}: your strategies are
            re-pointed at {meta.quote} pairs and live trading turns off until
            you confirm it again. Close any open positions on{" "}
            {EXCHANGE_META[linkedExchange].label} first.
          </p>
        )}
      </fieldset>

      <div className="rounded-lg border border-line bg-inset/60 p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <span className="font-mono text-[11px] uppercase tracking-[0.15em] text-faint">
            How to connect {meta.label}
          </span>
          <a
            href={meta.keysUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="font-mono text-[11px] text-accent hover:underline"
          >
            Open {meta.label} API settings ↗
          </a>
        </div>
        <ConnectionStepsList exchange={exchange} />
      </div>

      <form ref={formRef} onSubmit={submit} className="space-y-4">
        <div className="space-y-1.5">
          <label htmlFor="ak-label" className={labelClass}>
            Label
          </label>
          <input
            id="ak-label"
            name="label"
            placeholder={`My ${meta.label} key`}
            className={inputClass}
          />
        </div>
        <div className="space-y-1.5">
          <label htmlFor="ak-key" className={labelClass}>
            API key
          </label>
          <input
            id="ak-key"
            name="apiKey"
            required
            autoComplete="off"
            className={`${inputClass} font-mono`}
          />
        </div>
        <div className="space-y-1.5">
          <label htmlFor="ak-secret" className={labelClass}>
            API secret
          </label>
          <input
            id="ak-secret"
            name="secret"
            required
            type="password"
            autoComplete="off"
            placeholder="••••••••••••••••"
            className={`${inputClass} font-mono`}
          />
          <p className="text-xs text-muted">
            Stored encrypted. We never display your secret back to you.{" "}
            <a
              href={meta.keysUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="text-accent hover:underline"
            >
              Open {meta.label} API settings ↗
            </a>
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            disabled={pending}
            className="inline-flex items-center justify-center gap-2 rounded-md bg-accent px-4 py-2 text-sm font-medium text-accent-ink transition-colors hover:bg-accent-hi focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-50"
          >
            {pending && <Spinner className="h-4 w-4" />}
            {pending
              ? "Saving…"
              : switching
                ? `Switch to ${meta.label}`
                : linked
                  ? "Replace keys"
                  : `Link ${meta.label}`}
          </button>
          {linked && (
            <button
              type="button"
              disabled={pending}
              onClick={() => {
                setShowForm(false);
                setExchange(linkedExchange);
              }}
              className="rounded-md px-3 py-2 text-sm text-muted transition-colors hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-50"
            >
              Cancel
            </button>
          )}
        </div>
      </form>
    </div>
  );
}
