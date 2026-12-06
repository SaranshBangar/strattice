"use client";
import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  adminCreateCouponAction,
  adminCreateCouponBatchAction,
  adminDeleteCouponAction,
  adminGetCouponRedemptionsAction,
  adminResolveReferralAction,
  adminToggleCouponAction,
  adminUpdateCouponAction,
  adminUpdateReferralSettingsAction,
} from "@/app/actions";
import {
  CODE_ALPHABET,
  couponStatus,
  couponsToCsv,
  formatCouponBenefit,
  parseApplicablePlans,
  type CouponAdminDashboardData,
  type CouponRedemptionRow,
  type CouponRow,
  type CouponStatus,
  type DiscountType,
  type ReferralSettings,
} from "@/lib/coupons";
import { PRO_PLANS, PRO_PLAN_ORDER, type ProPlanId } from "@/lib/pricing";
import { Select } from "@/components/Select";
import { Spinner } from "@/components/Spinner";
import { StatCard } from "@/components/StatCard";
import { useToast } from "@/components/Toast";

const inputClass =
  "w-full rounded-md border border-line bg-inset px-3 py-2 text-xs text-fg placeholder-faint focus:border-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent";
const labelClass = "block text-xs font-medium text-dim";

const DISCOUNT_TYPE_OPTS: { value: DiscountType; label: string }[] = [
  { value: "percent", label: "Percent off (%)" },
  { value: "fixed_inr", label: "Flat INR off (₹)" },
  { value: "bonus_days", label: "Bonus Pro days" },
];

const STATUS_FILTER_OPTS: { value: "all" | CouponStatus; label: string }[] = [
  { value: "all", label: "All statuses" },
  { value: "active", label: "Active" },
  { value: "scheduled", label: "Scheduled" },
  { value: "paused", label: "Paused" },
  { value: "expired", label: "Expired" },
  { value: "exhausted", label: "Exhausted" },
];

const STATUS_STYLE: Record<CouponStatus, string> = {
  active: "bg-gain/15 text-gain",
  scheduled: "bg-accent/15 text-accent",
  paused: "bg-warn/15 text-warn",
  expired: "bg-white/5 text-faint",
  exhausted: "bg-loss/15 text-loss",
};

function randomClientCode(prefix = "", len = 8): string {
  const buf = new Uint8Array(len);
  crypto.getRandomValues(buf);
  let out = "";
  for (let i = 0; i < len; i++) {
    out += CODE_ALPHABET[buf[i] % CODE_ALPHABET.length];
  }
  return prefix ? `${prefix}-${out}` : out;
}

function toDatetimeLocalValue(unixSec: number | null): string {
  if (!unixSec) return "";
  const d = new Date(unixSec * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function localInputToIso(raw: string): string | null {
  const s = raw.trim();
  if (!s) return null;
  const ms = Date.parse(s);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

function fmtShortDate(unixSec: number | null): string {
  if (!unixSec) return "Never";
  return new Date(unixSec * 1000).toLocaleDateString("en-IN", {
    day: "numeric",
    month: "short",
    year: "2-digit",
    timeZone: "Asia/Kolkata",
  });
}

function withCouponKpis(
  prev: CouponAdminDashboardData,
  coupons: CouponRow[],
  nowSec: number,
): CouponAdminDashboardData {
  const activeCoupons = coupons.filter(
    (c) => couponStatus(c, nowSec) === "active",
  ).length;
  return {
    ...prev,
    coupons,
    kpis: {
      ...prev.kpis,
      activeCoupons,
      totalCoupons: coupons.length,
    },
  };
}

export function AdminCouponService({
  initialData,
  serverNow,
}: {
  initialData: CouponAdminDashboardData;
  serverNow: number;
}) {
  const nowSec = Math.floor(serverNow / 1000);
  const toast = useToast();
  const router = useRouter();
  const [data, setData] = useState<CouponAdminDashboardData>(initialData);
  const [subTab, setSubTab] = useState<"coupons" | "referrals">("coupons");
  const [busy, start] = useTransition();
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [confirmReferral, setConfirmReferral] = useState<{
    id: string;
    decision: "approve" | "reject";
  } | null>(null);

  useEffect(() => {
    setData(initialData);
    setConfirmDeleteId(null);
    setConfirmReferral(null);
  }, [initialData]);

  // --- Create coupon form state ---
  const [createMode, setCreateMode] = useState<"single" | "batch">("single");
  const [code, setCode] = useState("");
  const [batchPrefix, setBatchPrefix] = useState("STR");
  const [batchCount, setBatchCount] = useState("10");
  const [campaignTag, setCampaignTag] = useState("");
  const [note, setNote] = useState("");
  const [discountType, setDiscountType] = useState<DiscountType>("percent");
  const [discountValue, setDiscountValue] = useState("20");
  const [maxDiscountInr, setMaxDiscountInr] = useState("");
  const [selectedPlans, setSelectedPlans] = useState<ProPlanId[]>([]);
  const [minOrderInr, setMinOrderInr] = useState("0");
  const [firstTimeOnly, setFirstTimeOnly] = useState(false);
  const [allowedEmailDomain, setAllowedEmailDomain] = useState("");
  const [maxRedemptions, setMaxRedemptions] = useState("");
  const [maxPerUser, setMaxPerUser] = useState("1");
  const [startsAtLocal, setStartsAtLocal] = useState("");
  const [expiresAtLocal, setExpiresAtLocal] = useState("");
  const [batchOutput, setBatchOutput] = useState<CouponRow[] | null>(null);

  // --- Filter & inspection state ---
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | CouponStatus>("all");
  const [editingCoupon, setEditingCoupon] = useState<CouponRow | null>(null);
  const [editMaxUses, setEditMaxUses] = useState("");
  const [editMaxPerUser, setEditMaxPerUser] = useState("1");
  const [editExpiresLocal, setEditExpiresLocal] = useState("");
  const [editNote, setEditNote] = useState("");
  const [inspectedCoupon, setInspectedCoupon] = useState<CouponRow | null>(null);
  const [inspectedRows, setInspectedRows] = useState<CouponRedemptionRow[]>([]);
  const [loadingInspect, setLoadingInspect] = useState(false);

  // --- Referral settings state ---
  const [refSettings, setRefSettings] = useState<ReferralSettings>(
    initialData.referralSettings,
  );
  useEffect(() => {
    setRefSettings(initialData.referralSettings);
  }, [initialData.referralSettings]);

  function togglePlanScope(planId: ProPlanId) {
    setSelectedPlans((prev) =>
      prev.includes(planId)
        ? prev.filter((p) => p !== planId)
        : [...prev, planId],
    );
  }

  function submitCreate(e: React.FormEvent) {
    e.preventDefault();
    start(async () => {
      try {
        const common = {
          campaignTag: campaignTag.trim() || undefined,
          note: note.trim() || undefined,
          discountType,
          discountValue: Number(discountValue),
          maxDiscountInr:
            discountType === "percent" && maxDiscountInr.trim()
              ? Number(maxDiscountInr)
              : null,
          applicablePlans: selectedPlans.length > 0 ? selectedPlans : null,
          minOrderInr: Number(minOrderInr || 0),
          firstTimeOnly,
          allowedEmailDomain: allowedEmailDomain.trim() || undefined,
          maxRedemptions: maxRedemptions.trim()
            ? Number(maxRedemptions)
            : null,
          maxPerUser: Number(maxPerUser || 1),
          startsAtIso: localInputToIso(startsAtLocal),
          expiresAtIso: localInputToIso(expiresAtLocal),
        };

        if (createMode === "single") {
          const created = await adminCreateCouponAction({
            ...common,
            code,
          });
          setCode("");
          setBatchOutput(null);
          setData((prev) =>
            withCouponKpis(prev, [created, ...prev.coupons], nowSec),
          );
          toast(`Coupon ${created.code} created.`, "success");
        } else {
          const rows = await adminCreateCouponBatchAction({
            ...common,
            prefix: batchPrefix,
            count: Number(batchCount),
            maxRedemptions: common.maxRedemptions ?? 1,
          });
          setBatchOutput(rows);
          setData((prev) =>
            withCouponKpis(prev, [...rows, ...prev.coupons], nowSec),
          );
          toast(`Generated ${rows.length} single-use coupons.`, "success");
        }
        router.refresh();
      } catch (err) {
        toast(
          err instanceof Error ? err.message : "Could not create coupon.",
          "error",
        );
      }
    });
  }

  function handleToggleActive(c: CouponRow) {
    start(async () => {
      try {
        const nextActive = !c.active;
        await adminToggleCouponAction(c.id, nextActive);
        setData((prev) =>
          withCouponKpis(
            prev,
            prev.coupons.map((row) =>
              row.id === c.id ? { ...row, active: nextActive ? 1 : 0 } : row,
            ),
            nowSec,
          ),
        );
        toast(
          `${c.code} ${nextActive ? "resumed" : "paused"}.`,
          "success",
        );
        router.refresh();
      } catch (err) {
        toast(
          err instanceof Error ? err.message : "Failed to update coupon.",
          "error",
        );
      }
    });
  }

  function openEdit(c: CouponRow) {
    setEditingCoupon(c);
    setEditMaxUses(c.max_redemptions != null ? String(c.max_redemptions) : "");
    setEditMaxPerUser(String(c.max_per_user));
    setEditExpiresLocal(toDatetimeLocalValue(c.expires_at));
    setEditNote(c.note ?? "");
  }

  function submitEdit(e: React.FormEvent) {
    e.preventDefault();
    if (!editingCoupon) return;
    const target = editingCoupon;
    start(async () => {
      try {
        await adminUpdateCouponAction({
          couponId: target.id,
          note: editNote,
          maxRedemptions: editMaxUses.trim() ? Number(editMaxUses) : null,
          maxPerUser: Number(editMaxPerUser || 1),
          expiresAtIso: localInputToIso(editExpiresLocal),
        });
        setEditingCoupon(null);
        toast(`Updated ${target.code}.`, "success");
        router.refresh();
      } catch (err) {
        toast(
          err instanceof Error ? err.message : "Failed to save edits.",
          "error",
        );
      }
    });
  }

  function handleDelete(c: CouponRow) {
    setConfirmDeleteId(null);
    start(async () => {
      try {
        await adminDeleteCouponAction(c.id);
        setData((prev) =>
          withCouponKpis(
            prev,
            prev.coupons.filter((row) => row.id !== c.id),
            nowSec,
          ),
        );
        if (inspectedCoupon?.id === c.id) setInspectedCoupon(null);
        toast(`Deleted ${c.code}.`, "success");
        router.refresh();
      } catch (err) {
        toast(
          err instanceof Error ? err.message : "Could not delete coupon.",
          "error",
        );
      }
    });
  }

  async function inspectRedemptions(c: CouponRow) {
    setInspectedCoupon(c);
    setLoadingInspect(true);
    try {
      const rows = await adminGetCouponRedemptionsAction(c.id);
      setInspectedRows(rows);
    } catch (err) {
      toast(
        err instanceof Error ? err.message : "Could not load redemptions.",
        "error",
      );
    } finally {
      setLoadingInspect(false);
    }
  }

  function copyBatchCodes() {
    if (!batchOutput?.length) return;
    const text = batchOutput.map((r) => r.code).join("\n");
    navigator.clipboard
      .writeText(text)
      .then(() => toast(`Copied ${batchOutput.length} codes.`, "success"))
      .catch(() => toast("Clipboard unavailable.", "error"));
  }

  function downloadBatchCsv() {
    if (!batchOutput?.length) return;
    const csv = couponsToCsv(
      batchOutput.map((r) => ({
        code: r.code,
        benefit: formatCouponBenefit(r),
        campaign_tag: r.campaign_tag,
        expires_at: r.expires_at,
      })),
    );
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `strattice-coupons-${Date.now()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  function submitReferralSettings(e: React.FormEvent) {
    e.preventDefault();
    start(async () => {
      try {
        const saved = await adminUpdateReferralSettingsAction(refSettings);
        setRefSettings(saved);
        toast("Referral program settings saved.", "success");
        router.refresh();
      } catch (err) {
        toast(
          err instanceof Error ? err.message : "Failed to save referral settings.",
          "error",
        );
      }
    });
  }

  function resolveReferral(referralId: string, decision: "approve" | "reject") {
    setConfirmReferral(null);
    start(async () => {
      try {
        const res = await adminResolveReferralAction(referralId, decision);
        toast(
          decision === "approve"
            ? `Referral approved (+${res.rewardedDays} Pro days granted).`
            : "Referral rejected.",
          "success",
        );
        router.refresh();
      } catch (err) {
        toast(
          err instanceof Error ? err.message : "Failed to update referral.",
          "error",
        );
      }
    });
  }

  const qLower = search.trim().toLowerCase();
  const filteredCoupons = data.coupons.filter((c) => {
    const st = couponStatus(c, nowSec);
    if (statusFilter !== "all" && st !== statusFilter) return false;
    if (!qLower) return true;
    return (
      c.code.toLowerCase().includes(qLower) ||
      (c.campaign_tag ?? "").toLowerCase().includes(qLower) ||
      (c.note ?? "").toLowerCase().includes(qLower)
    );
  });

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <StatCard
          label="Active coupons"
          value={String(data.kpis.activeCoupons)}
          sub={`${data.kpis.totalCoupons} total`}
          tone="good"
        />
        <StatCard
          label="Redemptions"
          value={String(data.kpis.totalRedemptions)}
          sub={`₹${data.kpis.totalDiscountInr.toLocaleString("en-IN")} saved`}
        />
        <StatCard
          label="Referrals"
          value={String(data.kpis.rewardedReferrals)}
          sub={`${data.kpis.pendingReferrals} pending`}
          tone={data.kpis.pendingReferrals > 0 ? "warn" : "default"}
        />
        <StatCard
          label="Bonus days granted"
          value={`+${data.kpis.totalBonusDaysGranted}d`}
          sub="Coupons + referrals"
        />
      </div>

      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => setSubTab("coupons")}
          className={`rounded-md px-3.5 py-1.5 text-xs font-medium transition-colors ${
            subTab === "coupons"
              ? "bg-accent text-accent-ink"
              : "bg-white/5 text-muted hover:text-fg"
          }`}
        >
          Coupons ({data.coupons.length})
        </button>
        <button
          type="button"
          onClick={() => setSubTab("referrals")}
          className={`rounded-md px-3.5 py-1.5 text-xs font-medium transition-colors ${
            subTab === "referrals"
              ? "bg-accent text-accent-ink"
              : "bg-white/5 text-muted hover:text-fg"
          }`}
        >
          Referrals ({data.recentReferrals.length})
        </button>
      </div>

      {subTab === "coupons" ? (
        <div className="space-y-6">
          <section className="card p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="font-display text-sm font-semibold tracking-tight text-fg">
                Create coupon
              </h2>
              <div className="inline-flex rounded-md border border-line bg-inset p-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => setCreateMode("single")}
                  className={`rounded px-2.5 py-1 font-medium ${
                    createMode === "single"
                      ? "bg-panel text-fg"
                      : "text-muted hover:text-fg"
                  }`}
                >
                  Single code
                </button>
                <button
                  type="button"
                  onClick={() => setCreateMode("batch")}
                  className={`rounded px-2.5 py-1 font-medium ${
                    createMode === "batch"
                      ? "bg-panel text-fg"
                      : "text-muted hover:text-fg"
                  }`}
                >
                  Batch single-use
                </button>
              </div>
            </div>

            <form onSubmit={submitCreate} className="mt-4 space-y-4">
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                {createMode === "single" ? (
                  <div className="space-y-1 sm:col-span-2">
                    <label htmlFor="c-code" className={labelClass}>
                      Code
                    </label>
                    <div className="flex gap-2">
                      <input
                        id="c-code"
                        className={`${inputClass} font-mono uppercase`}
                        placeholder="LAUNCH25"
                        value={code}
                        maxLength={32}
                        required
                        onChange={(e) => setCode(e.target.value.toUpperCase())}
                      />
                      <button
                        type="button"
                        onClick={() => setCode(randomClientCode("", 8))}
                        className="shrink-0 rounded-md border border-line bg-white/5 px-3 py-1.5 text-xs font-medium text-dim hover:bg-white/10 hover:text-fg"
                      >
                        Randomize
                      </button>
                    </div>
                  </div>
                ) : (
                  <>
                    <div className="space-y-1">
                      <label htmlFor="b-prefix" className={labelClass}>
                        Code prefix
                      </label>
                      <input
                        id="b-prefix"
                        className={`${inputClass} font-mono uppercase`}
                        value={batchPrefix}
                        maxLength={20}
                        required
                        onChange={(e) =>
                          setBatchPrefix(e.target.value.toUpperCase())
                        }
                      />
                    </div>
                    <div className="space-y-1">
                      <label htmlFor="b-count" className={labelClass}>
                        Quantity (2-100)
                      </label>
                      <input
                        id="b-count"
                        type="number"
                        min={2}
                        max={100}
                        className={`${inputClass} font-mono`}
                        value={batchCount}
                        required
                        onChange={(e) => setBatchCount(e.target.value)}
                      />
                    </div>
                  </>
                )}

                <div className="space-y-1">
                  <label htmlFor="c-campaign" className={labelClass}>
                    Campaign tag (optional)
                  </label>
                  <input
                    id="c-campaign"
                    className={inputClass}
                    placeholder="creator-jan"
                    maxLength={64}
                    value={campaignTag}
                    onChange={(e) => setCampaignTag(e.target.value)}
                  />
                </div>

                <div className="space-y-1">
                  <label htmlFor="c-note" className={labelClass}>
                    Internal note (optional)
                  </label>
                  <input
                    id="c-note"
                    className={inputClass}
                    placeholder="YouTube launch offer"
                    maxLength={240}
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                  />
                </div>
              </div>

              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <div className="space-y-1">
                  <label className={labelClass}>Discount type</label>
                  <Select
                    ariaLabel="Discount type"
                    value={discountType}
                    onChange={(v) => setDiscountType(v as DiscountType)}
                    options={DISCOUNT_TYPE_OPTS}
                  />
                </div>

                <div className="space-y-1">
                  <label htmlFor="c-val" className={labelClass}>
                    {discountType === "percent"
                      ? "Discount % (1-100)"
                      : discountType === "fixed_inr"
                        ? "Discount INR (₹)"
                        : "Bonus Pro days"}
                  </label>
                  <input
                    id="c-val"
                    type="number"
                    min={1}
                    max={discountType === "percent" ? 100 : 50000}
                    required
                    className={`${inputClass} font-mono`}
                    value={discountValue}
                    onChange={(e) => setDiscountValue(e.target.value)}
                  />
                </div>

                {discountType === "percent" && (
                  <div className="space-y-1">
                    <label htmlFor="c-cap" className={labelClass}>
                      Max discount cap INR (optional)
                    </label>
                    <input
                      id="c-cap"
                      type="number"
                      min={1}
                      placeholder="No cap"
                      className={`${inputClass} font-mono`}
                      value={maxDiscountInr}
                      onChange={(e) => setMaxDiscountInr(e.target.value)}
                    />
                  </div>
                )}

                <div className="space-y-1">
                  <label htmlFor="c-min" className={labelClass}>
                    Min order INR (₹)
                  </label>
                  <input
                    id="c-min"
                    type="number"
                    min={0}
                    className={`${inputClass} font-mono`}
                    value={minOrderInr}
                    onChange={(e) => setMinOrderInr(e.target.value)}
                  />
                </div>
              </div>

              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <div className="space-y-1">
                  <label htmlFor="c-max-red" className={labelClass}>
                    Max total uses {createMode === "batch" ? "(per code)" : "(blank = unlimited)"}
                  </label>
                  <input
                    id="c-max-red"
                    type="number"
                    min={1}
                    placeholder={createMode === "batch" ? "1" : "Unlimited"}
                    className={`${inputClass} font-mono`}
                    value={maxRedemptions}
                    onChange={(e) => setMaxRedemptions(e.target.value)}
                  />
                </div>

                <div className="space-y-1">
                  <label htmlFor="c-per-user" className={labelClass}>
                    Max uses per user
                  </label>
                  <input
                    id="c-per-user"
                    type="number"
                    min={1}
                    max={100}
                    className={`${inputClass} font-mono`}
                    value={maxPerUser}
                    onChange={(e) => setMaxPerUser(e.target.value)}
                  />
                </div>

                <div className="space-y-1">
                  <label htmlFor="c-start" className={labelClass}>
                    Starts at (optional)
                  </label>
                  <input
                    id="c-start"
                    type="datetime-local"
                    className={`${inputClass} font-mono`}
                    value={startsAtLocal}
                    onChange={(e) => setStartsAtLocal(e.target.value)}
                  />
                </div>

                <div className="space-y-1">
                  <label htmlFor="c-exp" className={labelClass}>
                    Expires at (optional)
                  </label>
                  <input
                    id="c-exp"
                    type="datetime-local"
                    className={`${inputClass} font-mono`}
                    value={expiresAtLocal}
                    onChange={(e) => setExpiresAtLocal(e.target.value)}
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-4 pt-1">
                <div className="flex flex-wrap items-center gap-4 text-xs text-dim">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-muted">Plans:</span>
                    {PRO_PLAN_ORDER.map((pid) => {
                      const active = selectedPlans.includes(pid);
                      return (
                        <button
                          key={pid}
                          type="button"
                          onClick={() => togglePlanScope(pid)}
                          className={`rounded px-2 py-0.5 font-mono text-[11px] transition-colors ${
                            active
                              ? "bg-accent/20 text-accent"
                              : "bg-white/5 text-muted hover:text-fg"
                          }`}
                        >
                          {PRO_PLANS[pid].label}
                        </button>
                      );
                    })}
                    {selectedPlans.length === 0 && (
                      <span className="font-mono text-[11px] text-faint">
                        All plans
                      </span>
                    )}
                  </div>

                  <label className="inline-flex cursor-pointer items-center gap-2">
                    <input
                      type="checkbox"
                      checked={firstTimeOnly}
                      onChange={(e) => setFirstTimeOnly(e.target.checked)}
                      className="rounded border-line bg-inset accent-accent"
                    />
                    First-time buyers only
                  </label>

                  <input
                    type="text"
                    placeholder="Email or domain filter (e.g. company.com)"
                    value={allowedEmailDomain}
                    onChange={(e) => setAllowedEmailDomain(e.target.value)}
                    className="w-60 rounded-md border border-line bg-inset px-2.5 py-1 text-xs text-fg placeholder-faint focus:border-accent focus-visible:outline-none"
                  />
                </div>

                <button
                  type="submit"
                  disabled={busy}
                  className="inline-flex items-center gap-2 rounded-md bg-accent px-4 py-2 text-xs font-semibold text-accent-ink transition-colors hover:bg-accent-hi disabled:opacity-50"
                >
                  {busy && <Spinner className="h-3.5 w-3.5" />}
                  {createMode === "single" ? "Create coupon" : "Generate batch"}
                </button>
              </div>
            </form>

            {batchOutput && batchOutput.length > 0 && (
              <div className="mt-4 rounded-lg border border-gain/25 bg-gain/5 p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-medium text-gain">
                    Generated {batchOutput.length} single-use codes
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={copyBatchCodes}
                      className="rounded bg-white/5 px-2.5 py-1 text-xs text-fg hover:bg-white/10"
                    >
                      Copy all
                    </button>
                    <button
                      type="button"
                      onClick={downloadBatchCsv}
                      className="rounded bg-white/5 px-2.5 py-1 text-xs text-fg hover:bg-white/10"
                    >
                      Download CSV
                    </button>
                  </div>
                </div>
                <div className="mt-2 max-h-28 overflow-y-auto font-mono text-[11px] text-dim">
                  {batchOutput.map((r) => r.code).join(", ")}
                </div>
              </div>
            )}
          </section>

          {editingCoupon && (
            <section className="card border border-accent/40 p-4">
              <form onSubmit={submitEdit} className="space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="font-mono text-xs font-semibold text-accent">
                    Edit {editingCoupon.code}
                  </h3>
                  <button
                    type="button"
                    onClick={() => setEditingCoupon(null)}
                    className="text-xs text-muted hover:text-fg"
                  >
                    Close
                  </button>
                </div>
                <div className="grid gap-3 sm:grid-cols-4">
                  <div className="space-y-1">
                    <label className={labelClass}>Max total uses</label>
                    <input
                      type="number"
                      min={1}
                      placeholder="Unlimited"
                      className={`${inputClass} font-mono`}
                      value={editMaxUses}
                      onChange={(e) => setEditMaxUses(e.target.value)}
                    />
                  </div>
                  <div className="space-y-1">
                    <label className={labelClass}>Max per user</label>
                    <input
                      type="number"
                      min={1}
                      max={100}
                      className={`${inputClass} font-mono`}
                      value={editMaxPerUser}
                      onChange={(e) => setEditMaxPerUser(e.target.value)}
                    />
                  </div>
                  <div className="space-y-1">
                    <label className={labelClass}>Expires at</label>
                    <input
                      type="datetime-local"
                      className={`${inputClass} font-mono`}
                      value={editExpiresLocal}
                      onChange={(e) => setEditExpiresLocal(e.target.value)}
                    />
                  </div>
                  <div className="space-y-1">
                    <label className={labelClass}>Note</label>
                    <input
                      type="text"
                      maxLength={240}
                      className={inputClass}
                      value={editNote}
                      onChange={(e) => setEditNote(e.target.value)}
                    />
                  </div>
                </div>
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setEditingCoupon(null)}
                    className="rounded-md bg-white/5 px-3 py-1.5 text-xs text-muted hover:text-fg"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={busy}
                    className="rounded-md bg-accent px-3.5 py-1.5 text-xs font-semibold text-accent-ink hover:bg-accent-hi"
                  >
                    Save changes
                  </button>
                </div>
              </form>
            </section>
          )}

          <section className="card">
            <div className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
              <h2 className="font-display text-sm font-semibold tracking-tight text-fg">
                All coupons{" "}
                <span className="ml-1 font-mono text-xs font-normal text-faint">
                  {filteredCoupons.length}
                </span>
              </h2>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Filter by code or campaign..."
                  className="w-52 rounded-md border border-line bg-inset px-3 py-1.5 text-xs text-fg placeholder-faint focus:border-accent focus-visible:outline-none"
                />
                <div className="w-36">
                  <Select
                    ariaLabel="Filter coupons by status"
                    size="sm"
                    value={statusFilter}
                    onChange={(v) =>
                      setStatusFilter(v as "all" | CouponStatus)
                    }
                    options={STATUS_FILTER_OPTS}
                  />
                </div>
              </div>
            </div>

            {filteredCoupons.length === 0 ? (
              <div className="px-4 py-8 text-center text-xs text-muted">
                No coupons match your filter.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="text-left font-mono text-[11px] uppercase tracking-[0.1em] text-faint">
                      <th className="px-4 py-2.5">Code</th>
                      <th className="px-4 py-2.5">Benefit</th>
                      <th className="px-4 py-2.5">Rules</th>
                      <th className="px-4 py-2.5 text-right">Uses</th>
                      <th className="px-4 py-2.5 text-right">Saved</th>
                      <th className="px-4 py-2.5">Expires</th>
                      <th className="px-4 py-2.5">Status</th>
                      <th className="px-4 py-2.5 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/5">
                    {filteredCoupons.map((c) => {
                      const st = couponStatus(c, nowSec);
                      const plans = parseApplicablePlans(c.applicable_plans);
                      return (
                        <tr key={c.id} className="hover:bg-white/[0.02]">
                          <td className="px-4 py-2.5">
                            <button
                              type="button"
                              onClick={() => {
                                navigator.clipboard
                                  .writeText(c.code)
                                  .then(() => toast(`Copied ${c.code}.`, "success"))
                                  .catch(() => {});
                              }}
                              className="font-mono font-semibold text-fg hover:text-accent"
                              title="Copy code"
                            >
                              {c.code}
                            </button>
                            {c.campaign_tag && (
                              <div className="font-mono text-[10px] text-faint">
                                {c.campaign_tag}
                              </div>
                            )}
                          </td>
                          <td className="px-4 py-2.5 text-dim">
                            <div>{formatCouponBenefit(c)}</div>
                            {c.note && (
                              <div className="text-[11px] text-faint">
                                {c.note}
                              </div>
                            )}
                          </td>
                          <td className="px-4 py-2.5 font-mono text-[11px] text-muted">
                            <div>
                              {plans
                                ? plans.map((p) => PRO_PLANS[p].label).join(", ")
                                : "All plans"}
                            </div>
                            <div>
                              max/user {c.max_per_user}
                              {c.first_time_only ? " · 1st-time" : ""}
                              {c.min_order_inr > 0
                                ? ` · >=₹${c.min_order_inr}`
                                : ""}
                              {c.allowed_email_domain
                                ? ` · ${c.allowed_email_domain}`
                                : ""}
                            </div>
                          </td>
                          <td className="px-4 py-2.5 text-right font-mono tabular-nums text-fg">
                            {c.current_redemptions}
                            {c.max_redemptions != null
                              ? ` / ${c.max_redemptions}`
                              : " / ∞"}
                            {c.reserved_redemptions > 0 && (
                              <div className="text-[10px] text-warn">
                                {c.reserved_redemptions} reserved
                              </div>
                            )}
                          </td>
                          <td className="px-4 py-2.5 text-right font-mono tabular-nums text-dim">
                            ₹
                            {Number(c.total_discount_inr ?? 0).toLocaleString(
                              "en-IN",
                            )}
                          </td>
                          <td className="px-4 py-2.5 font-mono text-muted">
                            {fmtShortDate(c.expires_at)}
                          </td>
                          <td className="px-4 py-2.5">
                            <span
                              className={`inline-block rounded px-2 py-0.5 font-mono text-[10px] uppercase ${STATUS_STYLE[st]}`}
                            >
                              {st}
                            </span>
                          </td>
                          <td className="px-4 py-2.5 text-right">
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => inspectRedemptions(c)}
                                className="rounded bg-white/5 px-2 py-1 text-[11px] text-muted hover:bg-white/10 hover:text-fg"
                              >
                                Log
                              </button>
                              <button
                                type="button"
                                onClick={() => openEdit(c)}
                                className="rounded bg-white/5 px-2 py-1 text-[11px] text-muted hover:bg-white/10 hover:text-fg"
                              >
                                Edit
                              </button>
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => handleToggleActive(c)}
                                className="rounded bg-white/5 px-2 py-1 text-[11px] text-dim hover:bg-white/10 hover:text-fg"
                              >
                                {c.active ? "Pause" : "Resume"}
                              </button>
                              {c.current_redemptions === 0 &&
                                c.reserved_redemptions === 0 &&
                                (confirmDeleteId === c.id ? (
                                  <span className="inline-flex items-center gap-1">
                                    <button
                                      type="button"
                                      disabled={busy}
                                      onClick={() => handleDelete(c)}
                                      className="rounded bg-loss/20 px-2 py-1 text-[11px] font-medium text-loss hover:bg-loss/30"
                                    >
                                      Confirm
                                    </button>
                                    <button
                                      type="button"
                                      disabled={busy}
                                      onClick={() => setConfirmDeleteId(null)}
                                      className="rounded px-1.5 py-1 text-[11px] text-muted hover:text-fg"
                                    >
                                      Cancel
                                    </button>
                                  </span>
                                ) : (
                                  <button
                                    type="button"
                                    disabled={busy}
                                    onClick={() => setConfirmDeleteId(c.id)}
                                    className="rounded bg-loss/15 px-2 py-1 text-[11px] text-loss hover:bg-loss/25"
                                  >
                                    Delete
                                  </button>
                                ))}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {inspectedCoupon && (
            <section className="card p-4">
              <div className="flex items-center justify-between">
                <h3 className="font-mono text-xs font-semibold text-fg">
                  Redemptions for {inspectedCoupon.code}
                </h3>
                <button
                  type="button"
                  onClick={() => setInspectedCoupon(null)}
                  className="text-xs text-muted hover:text-fg"
                >
                  Close
                </button>
              </div>
              {loadingInspect ? (
                <div className="py-4 text-xs text-muted">Loading...</div>
              ) : inspectedRows.length === 0 ? (
                <div className="py-4 text-xs text-muted">
                  No redemptions recorded yet.
                </div>
              ) : (
                <div className="mt-3 overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="text-left font-mono text-[10px] uppercase text-faint">
                        <th className="py-1.5 pr-3">User</th>
                        <th className="py-1.5 pr-3">Plan</th>
                        <th className="py-1.5 pr-3">Status</th>
                        <th className="py-1.5 pr-3 text-right">Paid</th>
                        <th className="py-1.5 text-right">Time (UTC)</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-white/5">
                      {inspectedRows.map((r) => (
                        <tr key={r.id}>
                          <td className="py-1.5 pr-3 font-mono text-dim">
                            {r.user_email ?? r.user_id}
                          </td>
                          <td className="py-1.5 pr-3 font-mono text-muted">
                            {r.plan_id}
                          </td>
                          <td className="py-1.5 pr-3 font-mono">{r.status}</td>
                          <td className="py-1.5 pr-3 text-right font-mono">
                            ₹{r.final_amount_inr} (-₹{r.discount_inr})
                          </td>
                          <td className="py-1.5 text-right font-mono text-faint">
                            {r.created_at}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          )}

          <section className="card">
            <div className="p-4">
              <h2 className="font-display text-sm font-semibold tracking-tight text-fg">
                Recent coupon activity
              </h2>
            </div>
            {data.recentRedemptions.length === 0 ? (
              <div className="px-4 pb-6 text-xs text-muted">
                No coupon activity yet.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="text-left font-mono text-[11px] uppercase tracking-[0.1em] text-faint">
                      <th className="px-4 py-2">Code</th>
                      <th className="px-4 py-2">User</th>
                      <th className="px-4 py-2">Plan</th>
                      <th className="px-4 py-2 text-right">Amount</th>
                      <th className="px-4 py-2">Status</th>
                      <th className="px-4 py-2 text-right">When (UTC)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/5">
                    {data.recentRedemptions.slice(0, 20).map((r) => (
                      <tr key={r.id}>
                        <td className="px-4 py-2 font-mono font-semibold text-fg">
                          {r.coupon_code}
                        </td>
                        <td className="px-4 py-2 text-dim">
                          {r.user_email ?? r.user_id}
                        </td>
                        <td className="px-4 py-2 font-mono text-muted">
                          {r.plan_id}
                        </td>
                        <td className="px-4 py-2 text-right font-mono tabular-nums text-dim">
                          ₹{r.base_amount_inr} -&gt; ₹{r.final_amount_inr}
                          {r.bonus_days > 0 ? ` (+${r.bonus_days}d)` : ""}
                        </td>
                        <td className="px-4 py-2 font-mono">
                          <span
                            className={`rounded px-1.5 py-0.5 text-[10px] uppercase ${
                              r.status === "redeemed"
                                ? "bg-gain/15 text-gain"
                                : r.status === "reserved"
                                  ? "bg-warn/15 text-warn"
                                  : "bg-white/5 text-faint"
                            }`}
                          >
                            {r.status}
                          </span>
                        </td>
                        <td className="px-4 py-2 text-right font-mono text-faint">
                          {r.created_at}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      ) : (
        <div className="space-y-6">
          <section className="card p-5">
            <h2 className="font-display text-sm font-semibold tracking-tight text-fg">
              Referral program settings
            </h2>
            <form onSubmit={submitReferralSettings} className="mt-4 space-y-4">
              <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-fg">
                <input
                  type="checkbox"
                  checked={refSettings.enabled}
                  onChange={(e) =>
                    setRefSettings((s) => ({ ...s, enabled: e.target.checked }))
                  }
                  className="rounded border-line bg-inset accent-accent"
                />
                Referral program active
              </label>

              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
                <div className="space-y-1">
                  <label htmlFor="r-disc" className={labelClass}>
                    Friend discount % (0-50)
                  </label>
                  <input
                    id="r-disc"
                    type="number"
                    min={0}
                    max={50}
                    className={`${inputClass} font-mono`}
                    value={refSettings.friendDiscountPct}
                    onChange={(e) =>
                      setRefSettings((s) => ({
                        ...s,
                        friendDiscountPct: Number(e.target.value),
                      }))
                    }
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor="r-fdays" className={labelClass}>
                    Friend bonus days
                  </label>
                  <input
                    id="r-fdays"
                    type="number"
                    min={0}
                    max={365}
                    className={`${inputClass} font-mono`}
                    value={refSettings.friendBonusDays}
                    onChange={(e) =>
                      setRefSettings((s) => ({
                        ...s,
                        friendBonusDays: Number(e.target.value),
                      }))
                    }
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor="r-rdays" className={labelClass}>
                    Referrer bonus days
                  </label>
                  <input
                    id="r-rdays"
                    type="number"
                    min={0}
                    max={365}
                    className={`${inputClass} font-mono`}
                    value={refSettings.referrerBonusDays}
                    onChange={(e) =>
                      setRefSettings((s) => ({
                        ...s,
                        referrerBonusDays: Number(e.target.value),
                      }))
                    }
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor="r-min" className={labelClass}>
                    Min qualifying order (₹)
                  </label>
                  <input
                    id="r-min"
                    type="number"
                    min={0}
                    className={`${inputClass} font-mono`}
                    value={refSettings.minOrderInr}
                    onChange={(e) =>
                      setRefSettings((s) => ({
                        ...s,
                        minOrderInr: Number(e.target.value),
                      }))
                    }
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor="r-cap" className={labelClass}>
                    Max rewards / referrer (0 = ∞)
                  </label>
                  <input
                    id="r-cap"
                    type="number"
                    min={0}
                    max={1000}
                    className={`${inputClass} font-mono`}
                    value={refSettings.maxRewardsPerReferrer}
                    onChange={(e) =>
                      setRefSettings((s) => ({
                        ...s,
                        maxRewardsPerReferrer: Number(e.target.value),
                      }))
                    }
                  />
                </div>
              </div>

              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={busy}
                  className="inline-flex items-center gap-2 rounded-md bg-accent px-4 py-2 text-xs font-semibold text-accent-ink hover:bg-accent-hi disabled:opacity-50"
                >
                  {busy && <Spinner className="h-3.5 w-3.5" />}
                  Save settings
                </button>
              </div>
            </form>
          </section>

          <section className="card">
            <div className="p-4">
              <h2 className="font-display text-sm font-semibold tracking-tight text-fg">
                Top referrers
              </h2>
            </div>
            {data.topReferrers.length === 0 ? (
              <div className="px-4 pb-6 text-xs text-muted">
                No referrals recorded yet.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="text-left font-mono text-[11px] uppercase tracking-[0.1em] text-faint">
                      <th className="px-4 py-2">User</th>
                      <th className="px-4 py-2">Code</th>
                      <th className="px-4 py-2 text-right">Invited</th>
                      <th className="px-4 py-2 text-right">Rewarded</th>
                      <th className="px-4 py-2 text-right">Bonus days</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/5">
                    {data.topReferrers.map((t) => (
                      <tr key={t.user_id}>
                        <td className="px-4 py-2 text-fg">{t.email}</td>
                        <td className="px-4 py-2 font-mono text-dim">{t.code}</td>
                        <td className="px-4 py-2 text-right font-mono tabular-nums">
                          {t.invited_count}
                        </td>
                        <td className="px-4 py-2 text-right font-mono tabular-nums text-gain">
                          {t.rewarded_count}
                        </td>
                        <td className="px-4 py-2 text-right font-mono tabular-nums text-accent">
                          +{t.bonus_days_earned}d
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section className="card">
            <div className="p-4">
              <h2 className="font-display text-sm font-semibold tracking-tight text-fg">
                Referral ledger
              </h2>
            </div>
            {data.recentReferrals.length === 0 ? (
              <div className="px-4 pb-6 text-xs text-muted">
                No referrals yet.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="text-left font-mono text-[11px] uppercase tracking-[0.1em] text-faint">
                      <th className="px-4 py-2">Referrer</th>
                      <th className="px-4 py-2">Referred user</th>
                      <th className="px-4 py-2">Code</th>
                      <th className="px-4 py-2">Status</th>
                      <th className="px-4 py-2 text-right">Reward</th>
                      <th className="px-4 py-2 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/5">
                    {data.recentReferrals.map((r) => (
                      <tr key={r.id}>
                        <td className="px-4 py-2 text-dim">
                          {r.referrer_email ?? r.referrer_user_id}
                        </td>
                        <td className="px-4 py-2 text-fg">
                          {r.referred_email ?? r.referred_user_id}
                          {r.flagged ? (
                            <span className="ml-2 rounded bg-warn/15 px-1.5 py-0.5 font-mono text-[10px] text-warn">
                              Flag: {r.flag_reason ?? "review"}
                            </span>
                          ) : null}
                        </td>
                        <td className="px-4 py-2 font-mono text-muted">
                          {r.referral_code}
                        </td>
                        <td className="px-4 py-2 font-mono">
                          <span
                            className={`rounded px-1.5 py-0.5 text-[10px] uppercase ${
                              r.status === "rewarded"
                                ? "bg-gain/15 text-gain"
                                : r.status === "rejected"
                                  ? "bg-loss/15 text-loss"
                                  : "bg-warn/15 text-warn"
                            }`}
                          >
                            {r.status}
                          </span>
                        </td>
                        <td className="px-4 py-2 text-right font-mono tabular-nums text-dim">
                          +{r.referrer_bonus_days}d
                        </td>
                        <td className="px-4 py-2 text-right">
                          {r.status === "pending" ? (
                            confirmReferral?.id === r.id ? (
                              <div className="inline-flex items-center gap-1.5">
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() =>
                                    resolveReferral(
                                      r.id,
                                      confirmReferral.decision,
                                    )
                                  }
                                  className={`rounded px-2 py-1 text-[11px] font-medium ${
                                    confirmReferral.decision === "approve"
                                      ? "bg-gain/20 text-gain hover:bg-gain/30"
                                      : "bg-loss/20 text-loss hover:bg-loss/30"
                                  }`}
                                >
                                  Confirm{" "}
                                  {confirmReferral.decision === "approve"
                                    ? "approve"
                                    : "reject"}
                                </button>
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => setConfirmReferral(null)}
                                  className="rounded px-1.5 py-1 text-[11px] text-muted hover:text-fg"
                                >
                                  Cancel
                                </button>
                              </div>
                            ) : (
                              <div className="inline-flex gap-1.5">
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() =>
                                    setConfirmReferral({
                                      id: r.id,
                                      decision: "approve",
                                    })
                                  }
                                  className="rounded bg-gain/15 px-2 py-1 text-[11px] text-gain hover:bg-gain/25"
                                >
                                  Approve
                                </button>
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() =>
                                    setConfirmReferral({
                                      id: r.id,
                                      decision: "reject",
                                    })
                                  }
                                  className="rounded bg-loss/15 px-2 py-1 text-[11px] text-loss hover:bg-loss/25"
                                >
                                  Reject
                                </button>
                              </div>
                            )
                          ) : (
                            <span className="font-mono text-[11px] text-faint">
                              {r.rewarded_at ?? r.created_at}
                            </span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
