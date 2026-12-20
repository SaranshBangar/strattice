"use client";
import Link from "next/link";
import { useEffect, useState, useTransition } from "react";
import { setBotAction, goLiveAction } from "@/app/actions";
import { useToast } from "@/components/Toast";
import { GO_LIVE_PHRASE, GUARDRAILS } from "@/lib/risk";

export function BotControls({
  initial,
  linked = true,
  enabledStrategies = 0,
  exchangeLabel = "exchange",
  isPro = true,
  pricingEnforced = false,
}: {
  initial: { active: boolean; live: boolean };
  linked?: boolean;
  enabledStrategies?: number;
  /** Display name of the linked exchange (CoinDCX / Binance). */
  exchangeLabel?: string;
  isPro?: boolean;
  pricingEnforced?: boolean;
}) {
  const [active, setActive] = useState(initial.active);
  const [live, setLive] = useState(initial.live);

  useEffect(() => {
    setActive(initial.active);
    setLive(initial.live);
  }, [initial.active, initial.live]);
  const [confirming, setConfirming] = useState(false);
  const [phrase, setPhrase] = useState("");
  const [ackRisk, setAckRisk] = useState(false);
  const [pending, start] = useTransition();
  const toast = useToast();

  function update(patch: { active?: boolean; live?: boolean }) {
    // Optimistic; revert to the prior values if the server rejects. Only used for
    // the bot on/off switch and for turning live OFF - never for arming live.
    const prev = { active, live };
    if (patch.active !== undefined) setActive(patch.active);
    if (patch.live !== undefined) setLive(patch.live);
    start(async () => {
      try {
        await setBotAction(patch);
        toast(
          patch.active !== undefined
            ? patch.active
              ? "Bot turned on"
              : "Bot turned off"
            : "Switched to Practice Mode",
          "success",
        );
      } catch (e) {
        setActive(prev.active);
        setLive(prev.live);
        toast(
          e instanceof Error && e.message
            ? e.message
            : "Couldn't update bot settings. Please try again.",
          "error",
        );
      }
    });
  }

  // Arming live is never optimistic: the UI only shows LIVE after the server confirms.
  function confirmGoLive() {
    start(async () => {
      try {
        await goLiveAction(phrase);
        setLive(true);
        setConfirming(false);
        setPhrase("");
        setAckRisk(false);
        toast("Live trading enabled", "success");
      } catch (e) {
        toast(
          e instanceof Error && e.message
            ? e.message
            : "Couldn't enable live trading.",
          "error",
        );
      }
    });
  }

  const canGoLive = linked && enabledStrategies > 0;

  return (
    <div className="card p-5">
      <h2 className="font-display text-sm font-semibold tracking-tight text-dim">
        Step 2 · Start your bot
      </h2>

      {!linked && (
        <p className="mt-3 rounded-md bg-inset px-3 py-2 text-sm text-muted">
          Practice Mode works immediately without exchange keys. Link your CoinDCX or Binance keys above whenever you are ready for Real Money trading.
        </p>
      )}
      {enabledStrategies === 0 && (
        <p className="mt-3 rounded-md border border-accent/30 bg-accent/10 px-3 py-2 text-sm text-dim">
          Next,{" "}
          <Link
            href="/strategies"
            className="font-medium text-accent underline-offset-2 hover:underline"
          >
            add and enable at least one strategy
          </Link>{" "}
          to start receiving trades.
        </p>
      )}

      <div className="mt-4 space-y-4">
        <div className="flex items-center justify-between gap-4">
          <div>
            <div className="text-sm font-medium text-fg">Bot active</div>
            <div className="text-sm text-muted">
              Run your chosen strategies automatically 24/7.
            </div>
          </div>
          <Toggle
            checked={active}
            disabled={pending}
            onClick={() => update({ active: !active })}
            label="Toggle bot active"
            accent="gain"
          />
        </div>

        <div className="pt-4">
          <div className="flex items-center justify-between gap-4">
            <div>
              <div className="flex items-center gap-2 text-sm font-medium text-fg">
                Live trading
                <span
                  className={[
                    "rounded-sm px-1.5 py-0.5 font-mono text-[11px] font-semibold tracking-wide",
                    live ? "bg-warn/15 text-warn" : "bg-inset text-muted",
                  ].join(" ")}
                >
                  {live ? "Real Money" : "Practice Mode"}
                </span>
              </div>
              <div className="text-sm text-muted">
                {live
                  ? "Placing real orders on your exchange account."
                  : "Using virtual money: no real orders are placed."}
              </div>
            </div>
            <Toggle
              checked={live}
              disabled={pending || !linked || (!live && confirming)}
              onClick={() => {
                if (live) {
                  update({ live: false });
                  setConfirming(false);
                  setAckRisk(false);
                } else setConfirming(true);
              }}
              label="Toggle live trading"
              accent="warn"
            />
          </div>

          {/* Going live is a real-money decision: show exactly what changes and what
              protects the account, and require the phrase - same double-lock idea the
              engine itself uses (DRY_RUN=false + LIVE_TRADING_CONFIRM). */}
          {!live && confirming && (
            <div className="mt-3 space-y-3 rounded-md border border-warn/30 bg-warn/5 p-4">
              <p className="text-sm text-fg">
                <span className="font-semibold text-warn">
                  You are about to trade real money.
                </span>{" "}
                Bots will place real buy/sell orders against your {exchangeLabel}{" "}
                balance within a minute. Past or practice results never guarantee
                real-money ones.
              </p>
              <ul className="space-y-1.5">
                {GUARDRAILS.map(([k, v]) => (
                  <li
                    key={k}
                    className="flex gap-2 text-xs leading-relaxed text-muted"
                  >
                    <span
                      aria-hidden="true"
                      className="mt-1.5 h-1 w-1 shrink-0 bg-warn/70"
                    />
                    <span>
                      <span className="font-medium text-dim">{k}.</span> {v}
                    </span>
                  </li>
                ))}
              </ul>
              {!canGoLive && (
                <p className="rounded-md bg-inset px-3 py-2 text-xs text-muted">
                  {linked
                    ? "Enable at least one strategy before going live - there is nothing to run yet."
                    : "Link your exchange API keys before going live."}
                </p>
              )}
              <label
                htmlFor="go-live-ack"
                className="flex cursor-pointer items-start gap-2.5 text-xs leading-relaxed text-muted"
              >
                <input
                  id="go-live-ack"
                  type="checkbox"
                  checked={ackRisk}
                  onChange={(e) => setAckRisk(e.target.checked)}
                  className="mt-0.5 h-4 w-4 shrink-0 rounded border border-line bg-inset accent-warn focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-warn"
                />
                <span>
                  I understand Strattice is a software tool, not financial
                  advice. Stop-losses run on daily closes and cannot prevent all
                  losses, and I trade real money at my own risk under the{" "}
                  <Link
                    href="/terms"
                    className="text-accent underline-offset-2 hover:underline"
                  >
                    Terms of Service
                  </Link>
                  .
                </span>
              </label>
              <div className="flex flex-wrap items-center gap-2">
                <label htmlFor="go-live-phrase" className="sr-only">
                  Type {GO_LIVE_PHRASE} to confirm
                </label>
                <input
                  id="go-live-phrase"
                  type="text"
                  value={phrase}
                  onChange={(e) => setPhrase(e.target.value)}
                  placeholder={`type ${GO_LIVE_PHRASE} to confirm`}
                  autoComplete="off"
                  spellCheck={false}
                  className="w-48 rounded-md border border-line bg-inset px-3 py-1.5 font-mono text-sm text-fg placeholder:text-faint focus:outline-none focus:ring-2 focus:ring-warn"
                />
                <button
                  type="button"
                  disabled={
                    pending ||
                    !canGoLive ||
                    !ackRisk ||
                    phrase.trim().toUpperCase() !== GO_LIVE_PHRASE
                  }
                  onClick={confirmGoLive}
                  className="rounded-md bg-warn px-3 py-1.5 text-sm font-semibold text-bg transition-colors hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-warn"
                >
                  Enable live trading
                </button>
                <button
                  type="button"
                  disabled={pending}
                  onClick={() => {
                    setConfirming(false);
                    setPhrase("");
                    setAckRisk(false);
                  }}
                  className="rounded-md bg-white/5 px-3 py-1.5 text-sm text-muted transition-colors hover:bg-white/10 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                >
                  Stay in Practice Mode
                </button>
              </div>
            </div>
          )}

          {live && (
            <p
              role="alert"
              className="mt-3 rounded-md border border-warn/30 bg-warn/10 px-3 py-2 text-sm text-warn"
            >
              <span className="font-semibold">Live mode is on.</span> Bots will
              place real buy/sell orders using your {exchangeLabel} balance. Turning
              live off is instant and never asks questions.
            </p>
          )}
        </div>
      </div>
    </div>
  );
}

function Toggle({
  checked,
  disabled,
  onClick,
  label,
  accent,
}: {
  checked: boolean;
  disabled?: boolean;
  onClick: () => void;
  label: string;
  accent: "gain" | "warn";
}) {
  const on = accent === "warn" ? "bg-warn" : "bg-gain";
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      className={[
        "relative inline-flex h-6 w-11 shrink-0 items-center rounded-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-offset-panel",
        checked ? on : "bg-line",
        accent === "warn"
          ? "focus-visible:ring-warn"
          : "focus-visible:ring-gain",
        disabled ? "cursor-not-allowed opacity-50" : "",
      ].join(" ")}
    >
      <span
        className={[
          "inline-block h-5 w-5 transform rounded-[2px] bg-white shadow transition-transform",
          checked ? "translate-x-5" : "translate-x-0.5",
        ].join(" ")}
      />
    </button>
  );
}
