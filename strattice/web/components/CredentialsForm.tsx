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

const OUTBOUND_STATIC_IPS = (process.env.NEXT_PUBLIC_OUTBOUND_STATIC_IPS ?? "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);
const STATIC_IPS_TEXT = OUTBOUND_STATIC_IPS.join(", ");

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
      title:
        OUTBOUND_STATIC_IPS.length > 0
          ? "Whitelist Strattice's static IPs & complete 2FA"
          : "Handle CoinDCX's IP binding field & 2FA",
      detail:
        OUTBOUND_STATIC_IPS.length > 0
          ? `CoinDCX requires IP whitelisting when creating a key: paste our permanent outbound IPv4 address(es) (${STATIC_IPS_TEXT}) in the IP allowlist box below and complete 2FA/OTP. CoinDCX shows the Secret only once.`
          : "CoinDCX requires an IP address when creating a key and shows the Secret only once after 2FA/OTP. Strattice currently runs on dynamic cloud IPs (no single static IPv4 yet): for DRY_RUN practice mode, Strattice never calls signed CoinDCX endpoints so you can bind your own IP to test strategies immediately. For LIVE spot trading without a static IP, use Binance (unrestricted IP access supported) until static outbound IPs are enabled for CoinDCX.",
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
        OUTBOUND_STATIC_IPS.length > 0
          ? `Recommended: select Restrict access to trusted IPs only and add our permanent outbound IPv4 address(es) (${STATIC_IPS_TEXT}) so your key doesn't hit Binance's 90-day unrestricted-key expiry.`
          : "If prompted for IP restrictions, select Unrestricted unless you run a dedicated static-IP host. Note: Binance automatically disables trading permissions on unrestricted keys after 90 days, so refresh keys here if trading pauses.",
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

const COMMON_FAQ: readonly { q: string; a: string }[] = [
  {
    q: "What static outbound IP should I whitelist for CoinDCX?",
    a:
      OUTBOUND_STATIC_IPS.length > 0
        ? `Whitelist these permanent static outbound IPv4 address(es) in your CoinDCX (or Binance) API key settings: ${STATIC_IPS_TEXT}. All authenticated order and balance requests route through them.`
        : "Strattice currently runs on dynamic cloud infrastructure and does not yet expose a fixed static IPv4 for CoinDCX live IP whitelisting. In DRY_RUN practice mode, the engine only reads public market candles and never hits authenticated CoinDCX endpoints — so you can bind your own IP on CoinDCX to link keys and test strategies right away. If you want to run LIVE trades today without a static IP, Binance allows unrestricted-IP keys (renewed every 90 days) with withdrawals disabled.",
  },
  {
    q: "My bot is ON, why does Dashboard say 'Engine has not reported yet'?",
    a: "The worker supervisor reconciles active bots every 60 seconds, so allow 1–2 minutes after turning Bot active ON for the first heartbeat to appear. Also verify that at least one strategy is enabled on Strategies and check above for any amber warning banner asking you to re-save your keys.",
  },
  {
    q: "Why are there zero DRY_RUN fills even though my bot is running?",
    a: "DRY_RUN evaluates live market candles in real time and only records a simulated trade when your strategy's entry rule actually triggers (e.g., a breakout or crossover). A pulsing green status dot and a recent 'last engine heartbeat' on Dashboard confirm your engine is running normally while waiting for a signal.",
  },
];

function StaticIpBox() {
  const [copied, setCopied] = useState(false);
  if (OUTBOUND_STATIC_IPS.length === 0) return null;

  async function copyIps() {
    try {
      await navigator.clipboard.writeText(STATIC_IPS_TEXT);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {}
  }

  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-line bg-panel px-3 py-2">
      <div>
        <div className="font-mono text-[10px] uppercase tracking-[0.15em] text-faint">
          Static outbound IPv4{OUTBOUND_STATIC_IPS.length > 1 ? "s" : ""} (whitelist these)
        </div>
        <code className="mt-0.5 block font-mono text-xs text-fg">
          {STATIC_IPS_TEXT}
        </code>
      </div>
      <button
        type="button"
        onClick={copyIps}
        className="rounded-md bg-white/5 px-2.5 py-1 font-mono text-[11px] text-dim transition-colors hover:bg-white/10 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
      >
        {copied ? "Copied" : "Copy IPs"}
      </button>
    </div>
  );
}

function ConnectionStepsList({ exchange }: { exchange: Exchange }) {
  return (
    <div className="space-y-4">
      <StaticIpBox />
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
      <div className="border-t border-line pt-3">
        <div className="mb-2.5 font-mono text-[11px] uppercase tracking-[0.15em] text-faint">
          Common onboarding questions
        </div>
        <dl className="space-y-2.5">
          {COMMON_FAQ.map((item) => (
            <div key={item.q}>
              <dt className="text-xs font-medium text-fg">{item.q}</dt>
              <dd className="mt-0.5 text-xs leading-relaxed text-muted">
                {item.a}
              </dd>
            </div>
          ))}
        </dl>
      </div>
    </div>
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
