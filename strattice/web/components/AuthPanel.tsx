// Server-rendered side rail for the auth pages: the guarantees that matter at the
// exact moment someone is about to hand over an email address. Mono ledger styling
// to match the landing page's signature panel.
const GUARANTEES: [string, string][] = [
  ["custody", "Funds stay in your own CoinDCX or Binance account."],
  ["keys", "Encrypted at rest; secrets are never shown back."],
  ["withdrawals", "Turned off on the API key, so we cannot withdraw funds."],
  ["default mode", "Practice Mode first. Nothing trades live until you switch."],
  ["exit", "Stop anytime from Account; keys can be deleted in one click."],
];

export function AuthPanel() {
  return (
    <div className="hidden lg:block">
      <div className="overflow-hidden card">
        <div className="px-4 py-2.5">
          <span className="font-mono text-[11px] uppercase tracking-[0.15em] text-faint">
            Safety guarantees
          </span>
        </div>
        <dl>
          {GUARANTEES.map(([k, v]) => (
            <div key={k} className="px-4 py-3">
              <dt className="font-mono text-[10px] uppercase tracking-[0.15em] text-faint">
                {k}
              </dt>
              <dd className="mt-1 text-sm leading-relaxed text-dim">{v}</dd>
            </div>
          ))}
        </dl>
      </div>
    </div>
  );
}
