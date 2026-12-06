"use client";
import { useEffect, useState, useTransition } from "react";
import {
  adminGetEmailOverviewAction,
  adminPreviewMassEmailAction,
  adminResetEmailSettingsAction,
  adminSaveEmailSettingsAction,
  adminSendMassEmailAction,
  adminSendTestEmailAction,
  adminSendWeeklyDigestNowAction,
  adminSetUserEmailSuppressionAction,
} from "@/app/actions";
import {
  APPS_SCRIPT_SNIPPET,
  STRATTICE_EMAIL_TEMPLATES,
  type AdminEmailKind,
  type AdminEmailSegment,
  type EmailProvider,
  type PredefinedEmailTemplate,
} from "@/lib/email-admin";
import type { RedactedEmailOverview } from "@/lib/email";
import type { AdminEmailLogRow, AdminEmailRecipient } from "@/lib/queries";
import { Select } from "@/components/Select";
import { Spinner } from "@/components/Spinner";
import { useToast } from "@/components/Toast";

const inputClass =
  "w-full rounded-md border border-line bg-inset px-3 py-2 text-xs text-fg placeholder-faint focus:border-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent";
const labelClass = "block text-xs font-medium text-dim";

const SEGMENT_OPTS: { value: AdminEmailSegment; label: string }[] = [
  { value: "", label: "All active users (not suppressed)" },
  { value: "verified", label: "Verified emails only" },
  { value: "linked", label: "Exchange keys linked" },
  { value: "no_keys", label: "No exchange keys yet" },
  { value: "linked_bot_off", label: "Linked keys, bot currently off" },
  { value: "bot_active", label: "Bot currently active" },
  { value: "bot_practice", label: "Active in Practice Mode" },
  { value: "bot_live", label: "Active in Real Money mode" },
  { value: "suppressed", label: "Suppressed (removed from broadcasts)" },
];

const EXCHANGE_OPTS = [
  { value: "", label: "All exchanges" },
  { value: "coindcx", label: "CoinDCX" },
  { value: "binance", label: "Binance" },
];

const TIER_OPTS = [
  { value: "", label: "All plans" },
  { value: "free", label: "Free" },
  { value: "pro", label: "Pro" },
];

const PROVIDER_LABELS: Record<EmailProvider, string> = {
  smtp: "SMTP",
  resend: "Resend / Brevo API",
  webhook: "Apps Script / Webhook",
};

export function AdminEmailService({
  adminEmail,
  initialOverview,
  initialLogs,
}: {
  adminEmail: string;
  initialOverview: RedactedEmailOverview;
  initialLogs: AdminEmailLogRow[];
}) {
  const toast = useToast();

  // --- Mass Email Composer state ---
  const [selectedTemplateId, setSelectedTemplateId] = useState<string>(
    STRATTICE_EMAIL_TEMPLATES[0].id,
  );
  const [kind, setKind] = useState<AdminEmailKind>(
    STRATTICE_EMAIL_TEMPLATES[0].kind,
  );
  const [eyebrow, setEyebrow] = useState(STRATTICE_EMAIL_TEMPLATES[0].eyebrow);
  const [subject, setSubject] = useState(STRATTICE_EMAIL_TEMPLATES[0].subject);
  const [body, setBody] = useState(STRATTICE_EMAIL_TEMPLATES[0].body);
  const [ctaLabel, setCtaLabel] = useState(
    STRATTICE_EMAIL_TEMPLATES[0].ctaLabel,
  );
  const [ctaUrl, setCtaUrl] = useState(STRATTICE_EMAIL_TEMPLATES[0].ctaUrl);
  const [footerNote, setFooterNote] = useState(
    STRATTICE_EMAIL_TEMPLATES[0].footerNote,
  );
  const [personalizeGreeting, setPersonalizeGreeting] = useState(true);

  // Audience filters
  const [segment, setSegment] = useState<AdminEmailSegment>("");
  const [exchange, setExchange] = useState<"" | "coindcx" | "binance">("");
  const [tier, setTier] = useState<"" | "free" | "pro">("");
  const [query, setQuery] = useState("");
  const [excludedUsers, setExcludedUsers] = useState<
    { id: string; label: string }[]
  >([]);

  const [preview, setPreview] = useState<{
    total: number;
    recipients: AdminEmailRecipient[];
  } | null>(null);
  const [previewLoading, setPreviewLoading] = useState(true);
  const [recipientsOpen, setRecipientsOpen] = useState(false);
  const [layoutPreviewOpen, setLayoutPreviewOpen] = useState(false);
  const [confirmSend, setConfirmSend] = useState(false);
  const [sending, startSend] = useTransition();
  const [testingDraft, startTestDraft] = useTransition();
  const [sendResult, setSendResult] = useState<string | null>(null);

  // --- Email Delivery Settings state ---
  const [overview, setOverview] =
    useState<RedactedEmailOverview>(initialOverview);
  const [logs, setLogs] = useState<AdminEmailLogRow[]>(initialLogs);
  const [settingsOpen, setSettingsOpen] = useState(!initialOverview.configured);
  const [provider, setProvider] = useState<EmailProvider>(
    initialOverview.provider,
  );
  const [smtpHost, setSmtpHost] = useState(
    initialOverview.host || "smtp.gmail.com",
  );
  const [smtpPort, setSmtpPort] = useState(
    String(initialOverview.port || 587),
  );
  const [smtpUser, setSmtpUser] = useState(
    initialOverview.username || adminEmail,
  );
  const [smtpPassword, setSmtpPassword] = useState("");
  const [smtpFrom, setSmtpFrom] = useState(
    initialOverview.fromAddress || adminEmail,
  );
  const [smtpFromName, setSmtpFromName] = useState(
    initialOverview.fromName || "Strattice",
  );
  const [resendApiKey, setResendApiKey] = useState("");
  const [webhookUrl, setWebhookUrl] = useState("");
  const [snippetCopied, setSnippetCopied] = useState(false);
  const [savingSettings, startSaveSettings] = useTransition();
  const [testingConfig, startTestConfig] = useTransition();
  const [sendingDigest, startSendDigest] = useTransition();

  function triggerWeeklyDigest() {
    startSendDigest(async () => {
      try {
        const res = await adminSendWeeklyDigestNowAction();
        if (res.ok) {
          toast(
            `Weekly digest sent to ${res.to} (+${res.newUsers7d} users, +${res.newPaying7d} paying).`,
            "success",
          );
          const fresh = await adminGetEmailOverviewAction();
          setLogs(fresh.logs);
        } else {
          toast(res.error || "Could not send weekly digest.", "error");
        }
      } catch (e) {
        toast(
          e instanceof Error ? e.message : "Could not send weekly digest.",
          "error",
        );
      }
    });
  }

  const excludedKey = excludedUsers.map((u) => u.id).join(",");

  useEffect(() => {
    let alive = true;
    const t = setTimeout(async () => {
      setPreviewLoading(true);
      try {
        const res = await adminPreviewMassEmailAction({
          segment,
          exchange,
          tier,
          q: query,
          excludedUserIds: excludedUsers.map((u) => u.id),
        });
        if (alive) setPreview(res);
      } catch {
        if (alive) setPreview(null);
      } finally {
        if (alive) setPreviewLoading(false);
      }
    }, 180);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [segment, exchange, tier, query, excludedKey, excludedUsers]);

  async function refreshOverviewAndPreview() {
    try {
      const [ov, pv] = await Promise.all([
        adminGetEmailOverviewAction(),
        adminPreviewMassEmailAction({
          segment,
          exchange,
          tier,
          q: query,
          excludedUserIds: excludedUsers.map((u) => u.id),
        }),
      ]);
      setOverview(ov.status);
      setLogs(ov.logs);
      setPreview(pv);
    } catch {
      /* ignore transient refresh failure */
    }
  }

  function applyTemplate(tpl: PredefinedEmailTemplate) {
    setSelectedTemplateId(tpl.id);
    setKind(tpl.kind);
    setEyebrow(tpl.eyebrow);
    setSubject(tpl.subject);
    setBody(tpl.body);
    setCtaLabel(tpl.ctaLabel);
    setCtaUrl(tpl.ctaUrl);
    setFooterNote(tpl.footerNote);
    if (tpl.recommendedSegment !== undefined) {
      setSegment(tpl.recommendedSegment);
    }
    setConfirmSend(false);
  }

  const hasFilters = Boolean(
    segment || exchange || tier || query.trim() || excludedUsers.length > 0,
  );
  const count = preview?.total ?? 0;

  function clearFilters() {
    setSegment("");
    setExchange("");
    setTier("");
    setQuery("");
    setExcludedUsers([]);
    setConfirmSend(false);
  }

  function draftPayload() {
    return {
      kind,
      eyebrow: eyebrow.trim() || undefined,
      subject: subject.trim(),
      body: body.trim(),
      ctaLabel: ctaLabel.trim() || undefined,
      ctaUrl: ctaUrl.trim() || undefined,
      footerNote: footerNote.trim() || undefined,
      personalizeGreeting,
    };
  }

  function sendDraftTest() {
    if (!subject.trim() || !body.trim()) {
      toast("Enter a subject and body before sending a test.", "error");
      return;
    }
    startTestDraft(async () => {
      try {
        const res = await adminSendTestEmailAction(draftPayload());
        if (res.ok) {
          toast(
            `Test email sent to ${res.recipient} via ${PROVIDER_LABELS[res.provider]}`,
            "success",
          );
        } else {
          toast(res.error || "Test email failed to deliver.", "error");
        }
      } catch (e) {
        toast(
          e instanceof Error ? e.message : "Could not send test email.",
          "error",
        );
      }
    });
  }

  function executeBroadcast() {
    setSendResult(null);
    startSend(async () => {
      try {
        const res = await adminSendMassEmailAction(
          {
            segment,
            exchange,
            tier,
            q: query,
            excludedUserIds: excludedUsers.map((u) => u.id),
          },
          draftPayload(),
        );
        setConfirmSend(false);
        if (res.delivered > 0 && res.failed === 0) {
          const msg = `Delivered ${res.delivered} of ${res.matched} email(s) via ${PROVIDER_LABELS[res.provider]}.`;
          setSendResult(msg);
          toast(msg, "success");
        } else if (res.delivered > 0) {
          const msg = `Delivered ${res.delivered}, failed ${res.failed}. ${res.errors[0] ?? ""}`;
          setSendResult(msg);
          toast(msg, "info");
        } else {
          const msg = res.errors[0] || "Could not deliver broadcast emails.";
          setSendResult(msg);
          toast(msg, "error");
        }
        await refreshOverviewAndPreview();
      } catch (e) {
        const msg =
          e instanceof Error ? e.message : "Broadcast failed. Try again.";
        setSendResult(msg);
        toast(msg, "error");
      }
    });
  }

  async function toggleSuppression(r: AdminEmailRecipient) {
    const nextSuppressed = !r.email_suppressed;
    try {
      await adminSetUserEmailSuppressionAction(
        r.id,
        nextSuppressed,
        nextSuppressed ? "Suppressed via admin composer" : undefined,
      );
      toast(
        nextSuppressed
          ? `${r.email} removed from routine broadcasts`
          : `${r.email} allowed in broadcasts again`,
        "success",
      );
      await refreshOverviewAndPreview();
    } catch (e) {
      toast(
        e instanceof Error ? e.message : "Couldn't update suppression.",
        "error",
      );
    }
  }

  function saveSettings(e: React.FormEvent) {
    e.preventDefault();
    startSaveSettings(async () => {
      try {
        const next = await adminSaveEmailSettingsAction({
          provider,
          smtpHost,
          smtpPort: Number(smtpPort) || 587,
          smtpUser,
          smtpPassword: smtpPassword || undefined,
          smtpFrom,
          smtpFromName,
          resendApiKey: resendApiKey || undefined,
          webhookUrl: webhookUrl || undefined,
        });
        setOverview(next);
        setSmtpPassword("");
        setResendApiKey("");
        setWebhookUrl("");
        toast("Email delivery settings saved.", "success");
      } catch (err) {
        toast(
          err instanceof Error
            ? err.message
            : "Couldn't save email settings.",
          "error",
        );
      }
    });
  }

  function resetToEnv() {
    startSaveSettings(async () => {
      try {
        const next = await adminResetEmailSettingsAction();
        setOverview(next);
        setProvider(next.provider);
        setSmtpHost(next.host);
        setSmtpPort(String(next.port));
        setSmtpUser(next.username);
        setSmtpFrom(next.fromAddress);
        setSmtpFromName(next.fromName);
        toast("Reverted to environment variable configuration.", "success");
      } catch (err) {
        toast(
          err instanceof Error ? err.message : "Couldn't reset settings.",
          "error",
        );
      }
    });
  }

  function runDiagnosticTest() {
    startTestConfig(async () => {
      try {
        const res = await adminSendTestEmailAction();
        if (res.ok) {
          toast(
            `Diagnostic email delivered to ${res.recipient} (${PROVIDER_LABELS[res.provider]})`,
            "success",
          );
        } else {
          toast(res.error || "Diagnostic test failed.", "error");
        }
      } catch (err) {
        toast(
          err instanceof Error ? err.message : "Test email failed.",
          "error",
        );
      }
    });
  }

  async function copySnippet() {
    try {
      await navigator.clipboard.writeText(APPS_SCRIPT_SNIPPET);
      setSnippetCopied(true);
      setTimeout(() => setSnippetCopied(false), 2000);
    } catch {}
  }

  const previewGreetingName =
    preview?.recipients[0]?.name?.trim().split(/\s+/)[0] || "Trader";

  return (
    <div className="space-y-6">
      {/* 1. Mass Email Composer */}
      <section className="card p-5 space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="font-display text-base font-semibold tracking-tight text-fg">
              Broadcast &amp; Targeted Email Composer
            </h2>
            <p className="mt-1 text-xs text-muted">
              Target users by onboarding status, exchange, bot state, or search,
              preview matching recipients, and send branded Strattice emails.
            </p>
          </div>
          <button
            type="button"
            disabled={testingDraft || sending || !subject.trim() || !body.trim()}
            onClick={sendDraftTest}
            className="inline-flex items-center gap-1.5 rounded-md bg-white/5 px-3 py-1.5 text-xs font-medium text-dim transition-colors hover:bg-white/10 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-40"
          >
            {testingDraft && <Spinner className="h-3.5 w-3.5" />}
            Send test to {adminEmail}
          </button>
        </div>

        {/* Preset template selector */}
        <div>
          <div className="mb-2 font-mono text-[10px] uppercase tracking-[0.16em] text-faint">
            Quick templates
          </div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {STRATTICE_EMAIL_TEMPLATES.map((tpl) => {
              const active = selectedTemplateId === tpl.id;
              return (
                <button
                  key={tpl.id}
                  type="button"
                  onClick={() => applyTemplate(tpl)}
                  className={`rounded-lg border p-3 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
                    active
                      ? "border-accent/60 bg-accent/10"
                      : "border-line bg-inset/60 hover:border-line hover:bg-inset"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-fg">
                      {tpl.label}
                    </span>
                    <span className="rounded-sm bg-white/5 px-1.5 py-0.5 font-mono text-[9px] uppercase text-faint">
                      {tpl.kind}
                    </span>
                  </div>
                  <p className="mt-1 text-[11px] leading-relaxed text-muted">
                    {tpl.description}
                  </p>
                </button>
              );
            })}
          </div>
        </div>

        {/* Audience filters */}
        <div className="space-y-3 rounded-lg border border-line bg-inset/40 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-mono text-[10px] uppercase tracking-[0.16em] text-faint">
              Audience filters
            </span>
            {hasFilters && (
              <button
                type="button"
                onClick={clearFilters}
                className="text-xs text-accent underline-offset-2 hover:underline"
              >
                Reset filters
              </button>
            )}
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div className="space-y-1">
              <span className={labelClass}>Segment</span>
              <Select
                size="sm"
                ariaLabel="Audience segment"
                value={segment}
                onChange={(v) => {
                  setSegment(v as AdminEmailSegment);
                  setConfirmSend(false);
                }}
                options={SEGMENT_OPTS}
              />
            </div>
            <div className="space-y-1">
              <span className={labelClass}>Exchange</span>
              <Select
                size="sm"
                ariaLabel="Filter by exchange"
                value={exchange}
                onChange={(v) => {
                  setExchange(v as "" | "coindcx" | "binance");
                  setConfirmSend(false);
                }}
                options={EXCHANGE_OPTS}
              />
            </div>
            <div className="space-y-1">
              <span className={labelClass}>Plan tier</span>
              <Select
                size="sm"
                ariaLabel="Filter by plan tier"
                value={tier}
                onChange={(v) => {
                  setTier(v as typeof tier);
                  setConfirmSend(false);
                }}
                options={TIER_OPTS}
              />
            </div>
            <label className="space-y-1">
              <span className={labelClass}>Name or email</span>
              <input
                type="search"
                maxLength={100}
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setConfirmSend(false);
                }}
                placeholder="Optional search…"
                className={inputClass}
              />
            </label>
          </div>

          {/* Matching recipient summary */}
          <div
            className="rounded-md border border-line bg-panel px-3.5 py-2.5"
            aria-live="polite"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="font-semibold text-fg">
                {previewLoading
                  ? "Calculating matching audience…"
                  : `${count.toLocaleString("en-IN")} matching ${count === 1 ? "recipient" : "recipients"}`}
              </span>
              {preview && preview.recipients.length > 0 && (
                <button
                  type="button"
                  onClick={() => setRecipientsOpen((o) => !o)}
                  className="font-mono text-[11px] text-accent underline-offset-2 hover:underline"
                >
                  {recipientsOpen ? "Hide recipient list" : "Preview & exclude recipients"}
                </button>
              )}
            </div>

            {excludedUsers.length > 0 && (
              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] text-muted">
                  Excluded ({excludedUsers.length}):
                </span>
                {excludedUsers.map((item) => (
                  <span
                    key={item.id}
                    className="inline-flex items-center gap-1.5 rounded-full border border-line bg-inset px-2.5 py-0.5 text-[11px] text-dim"
                  >
                    {item.label}
                    <button
                      type="button"
                      onClick={() =>
                        setExcludedUsers((prev) =>
                          prev.filter((u) => u.id !== item.id),
                        )
                      }
                      className="text-accent hover:underline"
                    >
                      Restore
                    </button>
                  </span>
                ))}
              </div>
            )}

            {recipientsOpen && preview && preview.recipients.length > 0 && (
              <ul className="mt-3 max-h-64 divide-y divide-line overflow-y-auto border-t border-line pt-1 text-xs">
                {preview.recipients.map((r) => (
                  <li
                    key={r.id}
                    className="flex flex-wrap items-center justify-between gap-2 py-2"
                  >
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-fg">{r.email}</span>
                        {r.name && (
                          <span className="text-muted">({r.name})</span>
                        )}
                        {r.email_suppressed ? (
                          <span className="rounded-sm bg-warn/15 px-1.5 py-0.5 font-mono text-[10px] text-warn">
                            Suppressed
                          </span>
                        ) : null}
                      </div>
                      <div className="font-mono text-[10px] text-faint">
                        {r.linked
                          ? `${r.exchange ?? "linked"} · ${r.bot_active ? (r.bot_live ? "bot LIVE" : "bot Practice") : "bot off"}`
                          : "no keys"}{" "}
                        · {r.tier}
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() =>
                          setExcludedUsers((prev) => [
                            ...prev,
                            { id: r.id, label: r.email },
                          ])
                        }
                        className="rounded bg-white/5 px-2 py-1 font-mono text-[11px] text-muted hover:bg-white/10 hover:text-fg"
                      >
                        Exclude once
                      </button>
                      <button
                        type="button"
                        onClick={() => void toggleSuppression(r)}
                        className="rounded bg-white/5 px-2 py-1 font-mono text-[11px] text-dim hover:bg-white/10 hover:text-fg"
                      >
                        {r.email_suppressed ? "Unsuppress" : "Suppress broadcasts"}
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>

        {/* Compose fields */}
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            {(["notification", "promotional"] as const).map((k) => {
              const on = kind === k;
              return (
                <button
                  key={k}
                  type="button"
                  onClick={() => setKind(k)}
                  className={`rounded-md border px-3 py-1.5 text-xs font-medium transition-colors ${
                    on
                      ? "border-accent bg-accent/15 text-fg"
                      : "border-line bg-inset text-muted hover:text-fg"
                  }`}
                >
                  {k === "notification"
                    ? "Notification / Service Update"
                    : "Announcement / Promotional"}
                </button>
              );
            })}
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <label className="space-y-1 sm:col-span-2">
              <span className={labelClass}>Subject</span>
              <input
                type="text"
                maxLength={160}
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                placeholder="Clear, concise headline"
                className={inputClass}
              />
            </label>
            <label className="space-y-1">
              <span className={labelClass}>Eyebrow badge (optional)</span>
              <input
                type="text"
                maxLength={60}
                value={eyebrow}
                onChange={(e) => setEyebrow(e.target.value)}
                placeholder="PRODUCT UPDATE"
                className={inputClass}
              />
            </label>
          </div>

          <div className="space-y-1">
            <div className="flex items-center justify-between">
              <label htmlFor="email-body-input" className={labelClass}>
                Message body
              </label>
              <span className="font-mono text-[10px] text-faint">
                {body.length} / 4000
              </span>
            </div>
            <textarea
              id="email-body-input"
              rows={5}
              maxLength={4000}
              value={body}
              onChange={(e) => setBody(e.target.value)}
              placeholder="Write in clear paragraphs separated by blank lines…"
              className={`${inputClass} resize-y leading-relaxed`}
            />
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <label className="space-y-1">
              <span className={labelClass}>Button label (optional)</span>
              <input
                type="text"
                maxLength={60}
                value={ctaLabel}
                onChange={(e) => setCtaLabel(e.target.value)}
                placeholder="Open Strattice"
                className={inputClass}
              />
            </label>
            <label className="space-y-1">
              <span className={labelClass}>Button link (path or https://)</span>
              <input
                type="text"
                maxLength={300}
                value={ctaUrl}
                onChange={(e) => setCtaUrl(e.target.value)}
                placeholder="/account"
                className={inputClass}
              />
            </label>
            <label className="space-y-1">
              <span className={labelClass}>Closing note (optional)</span>
              <input
                type="text"
                maxLength={300}
                value={footerNote}
                onChange={(e) => setFooterNote(e.target.value)}
                placeholder="Questions? Reply to this email."
                className={inputClass}
              />
            </label>
          </div>

          <label className="flex cursor-pointer items-center gap-2 text-xs text-dim">
            <input
              type="checkbox"
              checked={personalizeGreeting}
              onChange={(e) => setPersonalizeGreeting(e.target.checked)}
              className="h-3.5 w-3.5 accent-accent"
            />
            {`Greet each recipient by first name (e.g. "Hi ${previewGreetingName},")`}
          </label>
        </div>

        {/* Live HTML email card preview */}
        <div className="rounded-lg border border-line bg-inset/40">
          <button
            type="button"
            onClick={() => setLayoutPreviewOpen((o) => !o)}
            className="flex w-full items-center justify-between px-4 py-2.5 text-xs font-medium text-dim hover:text-fg"
          >
            <span>Live email layout preview</span>
            <span className="font-mono text-[10px] uppercase text-faint">
              {layoutPreviewOpen ? "Hide" : "Show preview"}
            </span>
          </button>
          {layoutPreviewOpen && (
            <div className="border-t border-line bg-[#0B0D12] p-5">
              <div className="mx-auto max-w-[480px] rounded-[14px] border border-[#232838] bg-[#131722] p-6">
                <div className="text-base font-semibold tracking-tight text-[#E6E9F0]">
                  stra<span className="text-[#C9A24B]">tt</span>ice
                </div>
                <div className="mt-4 font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-[#C9A24B]">
                  {eyebrow.trim() ||
                    (kind === "promotional" ? "PRODUCT UPDATE" : "NOTIFICATION")}
                </div>
                <h3 className="mt-1.5 text-base font-semibold text-[#E6E9F0]">
                  {subject.trim() || "Email headline preview"}
                </h3>
                {personalizeGreeting && (
                  <p className="mt-3 text-xs leading-relaxed text-[#AEB6C8]">
                    Hi {previewGreetingName},
                  </p>
                )}
                <p className="mt-2 whitespace-pre-line text-xs leading-relaxed text-[#AEB6C8]">
                  {body.trim() || "Your message body renders here."}
                </p>
                <span className="mt-4 inline-block rounded-lg bg-[#C9A24B] px-4 py-2 text-xs font-bold text-[#0B0D12]">
                  {ctaLabel.trim() || "Open Strattice"}
                </span>
                {footerNote.trim() && (
                  <p className="mt-4 text-[11px] text-[#5A6379]">
                    {footerNote.trim()}
                  </p>
                )}
                <p className="mt-4 border-t border-[#232838] pt-3 text-[10px] text-[#5A6379]">
                  Strattice: automated crypto strategies on CoinDCX and Binance. ·{" "}
                  <span className="text-[#C9A24B]">Notification settings</span>
                </p>
              </div>
            </div>
          )}
        </div>

        {sendResult && (
          <p
            role="status"
            className="rounded-md border border-line bg-inset px-3 py-2 text-xs text-fg"
          >
            {sendResult}
          </p>
        )}

        <div className="flex flex-wrap items-center justify-end gap-2">
          {!confirmSend ? (
            <button
              type="button"
              disabled={
                sending ||
                previewLoading ||
                count === 0 ||
                !subject.trim() ||
                !body.trim()
              }
              onClick={() => {
                if (count <= 1) executeBroadcast();
                else setConfirmSend(true);
              }}
              className="inline-flex items-center gap-2 rounded-md bg-accent px-4 py-2 text-xs font-semibold text-accent-ink transition-colors hover:bg-accent-hi focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-not-allowed disabled:opacity-45"
            >
              {sending && <Spinner className="h-3.5 w-3.5" />}
              Send {kind} email to {count.toLocaleString("en-IN")}{" "}
              {count === 1 ? "user" : "users"}
            </button>
          ) : (
            <div className="flex flex-wrap items-center gap-2 rounded-md border border-warn/40 bg-warn/10 px-3 py-2">
              <span className="text-xs text-warn">
                Confirm sending to {count.toLocaleString("en-IN")} users via{" "}
                {PROVIDER_LABELS[overview.provider]}?
              </span>
              <button
                type="button"
                disabled={sending}
                onClick={executeBroadcast}
                className="inline-flex items-center gap-1.5 rounded-md bg-accent px-3 py-1.5 text-xs font-semibold text-accent-ink hover:bg-accent-hi disabled:opacity-50"
              >
                {sending && <Spinner className="h-3.5 w-3.5" />}
                {sending ? "Sending…" : "Confirm & send"}
              </button>
              <button
                type="button"
                disabled={sending}
                onClick={() => setConfirmSend(false)}
                className="rounded-md px-2.5 py-1.5 text-xs text-muted hover:text-fg"
              >
                Cancel
              </button>
            </div>
          )}
        </div>
      </section>

      {/* 2. Weekly Sunday Developer Digest */}
      <section className="card p-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <div className="flex items-center gap-2">
              <h2 className="font-display text-sm font-semibold tracking-tight text-fg">
                Weekly Sunday Developer Digest
              </h2>
              <span className="rounded-sm bg-accent/15 px-2 py-0.5 font-mono text-[10px] uppercase tracking-wider text-accent">
                Sundays · 09:00 IST
              </span>
            </div>
            <p className="mt-1 text-xs text-muted">
              Automatic weekly email to{" "}
              <span className="font-mono text-dim">{adminEmail}</span> with new
              users (7d + WoW delta), new paying Pro users, active bots, linked
              exchanges, and top strategies.
            </p>
          </div>
          <button
            type="button"
            disabled={sendingDigest || !overview.configured}
            onClick={triggerWeeklyDigest}
            className="inline-flex shrink-0 items-center justify-center gap-2 rounded-md bg-white/5 px-3.5 py-2 text-xs font-medium text-fg transition-colors hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-45"
          >
            {sendingDigest && <Spinner className="h-3.5 w-3.5" />}
            Send digest now
          </button>
        </div>
      </section>

      {/* 3. Email Provider Configuration */}
      <section className="card p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <span
                className={`h-2 w-2 rounded-full ${
                  overview.configured ? "bg-gain" : "bg-warn"
                }`}
              />
              <h2 className="font-display text-sm font-semibold tracking-tight text-fg">
                Email Delivery Configuration
              </h2>
              <span className="rounded-sm bg-inset px-2 py-0.5 font-mono text-[10px] uppercase text-dim">
                {overview.configured
                  ? `Active · ${PROVIDER_LABELS[overview.provider]}`
                  : "Inactive"}
              </span>
              <span className="font-mono text-[10px] text-faint">
                ({overview.source === "db" ? "Saved override" : "Env vars"})
              </span>
            </div>
            <p className="mt-1 text-xs text-muted">
              Used for verification emails, password resets, trade alerts, and
              admin broadcasts.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={testingConfig}
              onClick={runDiagnosticTest}
              className="inline-flex items-center gap-1.5 rounded-md bg-white/5 px-3 py-1.5 text-xs font-medium text-dim transition-colors hover:bg-white/10 hover:text-fg disabled:opacity-50"
            >
              {testingConfig && <Spinner className="h-3.5 w-3.5" />}
              Send diagnostic test
            </button>
            <button
              type="button"
              onClick={() => setSettingsOpen((o) => !o)}
              className="rounded-md bg-white/5 px-3 py-1.5 text-xs font-medium text-accent hover:bg-white/10"
            >
              {settingsOpen ? "Hide settings" : "Edit provider"}
            </button>
          </div>
        </div>

        {settingsOpen && (
          <form
            onSubmit={saveSettings}
            className="space-y-4 border-t border-line pt-4"
          >
            <div className="flex flex-wrap gap-2">
              {(["smtp", "resend", "webhook"] as const).map((p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => setProvider(p)}
                  className={`rounded-md border px-3 py-1.5 text-xs font-medium transition-colors ${
                    provider === p
                      ? "border-accent bg-accent/15 text-fg"
                      : "border-line bg-inset text-muted hover:text-fg"
                  }`}
                >
                  {PROVIDER_LABELS[p]}
                </button>
              ))}
            </div>

            {provider === "webhook" && (
              <div className="space-y-3">
                <label className="block space-y-1">
                  <span className={labelClass}>
                    Google Apps Script / HTTPS Webhook URL
                  </span>
                  <input
                    type="url"
                    maxLength={500}
                    value={webhookUrl}
                    onChange={(e) => setWebhookUrl(e.target.value)}
                    placeholder={
                      overview.hasHookUrl
                        ? "Saved securely (leave blank to keep current URL)"
                        : "https://script.google.com/macros/s/.../exec"
                    }
                    className={`${inputClass} font-mono`}
                  />
                </label>
                <div className="rounded-md border border-line bg-inset p-3 text-[11px] text-muted">
                  <div className="mb-1.5 flex items-center justify-between">
                    <span className="font-medium text-dim">
                      Google Apps Script Web App snippet (free Gmail HTTPS relay)
                    </span>
                    <button
                      type="button"
                      onClick={copySnippet}
                      className="font-mono text-[10px] text-accent hover:underline"
                    >
                      {snippetCopied ? "Copied" : "Copy snippet"}
                    </button>
                  </div>
                  <pre className="overflow-x-auto font-mono text-[10px] text-faint">
                    {APPS_SCRIPT_SNIPPET}
                  </pre>
                </div>
              </div>
            )}

            {provider === "resend" && (
              <label className="block space-y-1">
                <span className={labelClass}>
                  Resend (re_...) or Brevo (xkeysib-...) API Key
                </span>
                <input
                  type="password"
                  maxLength={256}
                  autoComplete="off"
                  value={resendApiKey}
                  onChange={(e) => setResendApiKey(e.target.value)}
                  placeholder={
                    overview.hasApiKey
                      ? "Saved securely (leave blank to keep existing key)"
                      : "re_... or xkeysib-..."
                  }
                  className={`${inputClass} font-mono`}
                />
              </label>
            )}

            {provider === "smtp" && (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <label className="space-y-1 sm:col-span-2">
                  <span className={labelClass}>SMTP Host</span>
                  <input
                    type="text"
                    maxLength={120}
                    value={smtpHost}
                    onChange={(e) => setSmtpHost(e.target.value)}
                    placeholder="smtp.gmail.com"
                    className={`${inputClass} font-mono`}
                  />
                </label>
                <label className="space-y-1">
                  <span className={labelClass}>Port (587 / 465)</span>
                  <input
                    type="number"
                    min={1}
                    max={65535}
                    value={smtpPort}
                    onChange={(e) => setSmtpPort(e.target.value)}
                    className={`${inputClass} font-mono`}
                  />
                </label>
                <label className="space-y-1 sm:col-span-2">
                  <span className={labelClass}>SMTP Username</span>
                  <input
                    type="email"
                    maxLength={254}
                    value={smtpUser}
                    onChange={(e) => setSmtpUser(e.target.value)}
                    placeholder={adminEmail}
                    className={`${inputClass} font-mono`}
                  />
                </label>
                <label className="space-y-1">
                  <span className={labelClass}>SMTP App Password</span>
                  <input
                    type="password"
                    maxLength={256}
                    autoComplete="off"
                    value={smtpPassword}
                    onChange={(e) => setSmtpPassword(e.target.value)}
                    placeholder={
                      overview.hasMailSecret
                        ? "Saved (blank keeps current)"
                        : "Gmail 16-char App Password"
                    }
                    className={`${inputClass} font-mono`}
                  />
                </label>
              </div>
            )}

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="space-y-1">
                <span className={labelClass}>Sender Email (From)</span>
                <input
                  type="email"
                  maxLength={254}
                  value={smtpFrom}
                  onChange={(e) => setSmtpFrom(e.target.value)}
                  placeholder={adminEmail}
                  className={`${inputClass} font-mono`}
                />
              </label>
              <label className="space-y-1">
                <span className={labelClass}>Sender Display Name</span>
                <input
                  type="text"
                  maxLength={64}
                  value={smtpFromName}
                  onChange={(e) => setSmtpFromName(e.target.value)}
                  placeholder="Strattice"
                  className={inputClass}
                />
              </label>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              {overview.source === "db" ? (
                <button
                  type="button"
                  disabled={savingSettings}
                  onClick={resetToEnv}
                  className="text-xs text-muted underline-offset-2 hover:text-fg hover:underline"
                >
                  Revert to environment variables
                </button>
              ) : (
                <span />
              )}
              <button
                type="submit"
                disabled={savingSettings}
                className="inline-flex items-center gap-2 rounded-md bg-accent px-4 py-2 text-xs font-semibold text-accent-ink transition-colors hover:bg-accent-hi disabled:opacity-50"
              >
                {savingSettings && <Spinner className="h-3.5 w-3.5" />}
                Save email settings
              </button>
            </div>
          </form>
        )}
      </section>

      {/* 3. Recent Admin Email Logs */}
      <section className="card">
        <div className="px-4 py-3">
          <h3 className="font-display text-sm font-semibold tracking-tight text-dim">
            Recent admin email sends
          </h3>
        </div>
        {logs.length === 0 ? (
          <p className="px-4 py-6 text-xs text-muted">
            No broadcast or direct admin emails logged yet.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="text-left font-mono text-[10px] uppercase tracking-[0.1em] text-faint">
                  <th className="px-4 py-2">When (UTC)</th>
                  <th className="px-4 py-2">Type</th>
                  <th className="px-4 py-2">Subject</th>
                  <th className="px-4 py-2 text-right">Delivered</th>
                  <th className="px-4 py-2">Provider</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {logs.map((log) => (
                  <tr key={log.id} className="hover:bg-inset/40">
                    <td className="whitespace-nowrap px-4 py-2 font-mono text-[11px] text-muted">
                      {log.created_at}
                    </td>
                    <td className="px-4 py-2 font-mono text-[11px] text-dim">
                      {log.kind}
                    </td>
                    <td className="px-4 py-2 text-fg">{log.subject}</td>
                    <td className="px-4 py-2 text-right font-mono tabular-nums text-dim">
                      {log.delivered_count}/{log.recipient_count}
                      {log.failed_count > 0 ? (
                        <span className="ml-1 text-loss">
                          ({log.failed_count} failed)
                        </span>
                      ) : null}
                    </td>
                    <td className="px-4 py-2 font-mono text-[11px] text-faint">
                      {log.provider}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
