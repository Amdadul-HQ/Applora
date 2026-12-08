"use client";

import { Check, CreditCard, Sparkles } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import useSWR, { useSWRConfig } from "swr";
import { useToast } from "@/components/Toast";
import { Badge, Button, Callout, Card, Meter, PageHeader, Skeleton, LoadError } from "@/components/kit";
import { api, errorMessage, fetcher } from "@/lib/api";
import { formatDate } from "@/lib/format";
import type { Billing, Limits } from "@/lib/types";

const FEATURES = (l: Limits) => [
  `${l.roles} job roles`,
  `${l.resumes} CVs`,
  `${l.applicationsPerMonth} applications a month`,
  `${l.searchesPerDay} manual searches a day`,
  l.aiEmails ? "AI-written application emails" : "Template application emails",
  l.researchPerMonth ? `${l.researchPerMonth} AI company reports a month` : "No AI company research",
  l.autoApply ? "Auto-apply with daily limits" : "No auto-apply",
];

function BillingInner() {
  const toast = useToast();
  const params = useSearchParams();
  const { mutate: global } = useSWRConfig();
  const { data, mutate, error } = useSWR<Billing>("/billing", fetcher);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    if (params.get("upgraded")) {
      toast("good", "Payment received. You're on Pro.");
      void global("/me");
    }
    const payment = params.get("payment");
    if (payment === "failed") toast("bad", "The payment didn't go through, so nothing was charged. Try again, or use another method.");
    if (payment === "cancelled") toast("info", "Payment cancelled. You're still on your current plan.");
  }, [params, toast, global]);

  async function go(kind: "checkout" | "sslcommerz" | "portal" | "downgrade") {
    setBusy(kind);
    try {
      if (kind === "downgrade") {
        await api("/billing/downgrade", { method: "POST" });
        toast("info", "Switched to Free. Auto-apply rules were paused.");
        await Promise.all([mutate(), global("/me")]);
      } else {
        const res = await api<{ url: string }>(kind === "sslcommerz" ? "/billing/sslcommerz/checkout" : `/billing/${kind}`, {
          method: "POST",
        });
        window.location.href = res.url;
      }
    } catch (err) {
      toast("bad", errorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  if (!data && error) return <LoadError error={error} onRetry={() => mutate()} />;
  if (!data) return <Skeleton className="h-96" />;
  const isPro = data.plan === "pro";
  const ssl = data.sslcommerz;
  const bdt = (n: number) => `৳${n.toLocaleString("en-IN")}`;
  const noGateway = !data.devMode && !data.stripeEnabled && !ssl;

  return (
    <div>
      <PageHeader title="Plan & billing" description="Upgrade for AI research, AI-written emails and auto-apply." />

      {!isPro && (
        <div className="mb-5">
          <Callout tone="info">
            Already have an OpenAI, Gemini, Claude, GLM or other AI key? Add it on the{" "}
            <a href="/api-keys" className="font-medium underline">
              API keys page
            </a>{" "}
            to use AI research and AI emails on the Free plan. You pay the provider directly.
          </Callout>
        </div>
      )}

      {data.devMode && (
        <div className="mb-5">
          <Callout tone="warn">
            No payment gateway is on, so this server is in billing test mode: upgrading switches your plan instantly without payment. An admin can turn on Stripe or SSLCommerz on the Admin page, under Payments.
          </Callout>
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-[1fr_1.4fr]">
        <Card className="p-6">
          <div className="flex items-center justify-between">
            <h2 className="text-[15px] font-semibold">Current plan</h2>
            <Badge tone={isPro ? "signal" : "neutral"}>{data.plans[data.plan].name}</Badge>
          </div>
          {isPro && data.user.planRenewsAt && (
            <p className="mt-1 text-sm text-muted-foreground">
              {data.billingProvider === "sslcommerz"
                ? `Pro until ${formatDate(data.user.planRenewsAt)}. Paid through SSLCommerz, so it doesn't renew on its own.`
                : `Renews on ${formatDate(data.user.planRenewsAt)}`}
            </p>
          )}
          <div className="mt-6 space-y-4">
            <Meter label="Job roles" value={data.usage.roles} max={data.limits.roles} />
            <Meter label="CVs" value={data.usage.resumes} max={data.limits.resumes} />
            <Meter label="Applications this month" value={data.usage.applicationsThisMonth} max={data.limits.applicationsPerMonth} />
            {data.limits.researchPerMonth > 0 && (
              <Meter label="Research reports this month" value={data.usage.researchThisMonth} max={data.limits.researchPerMonth} />
            )}
          </div>
          <div className="mt-6 flex flex-wrap gap-2">
            {isPro && data.billingProvider === "sslcommerz" && ssl && (
              <Button variant="primary" loading={busy === "sslcommerz"} onClick={() => go("sslcommerz")}>
                Add {ssl.days} more days for {bdt(ssl.priceBdt)}
              </Button>
            )}
            {isPro && data.hasBillingAccount && data.billingProvider !== "sslcommerz" && (
              <Button icon={<CreditCard className="size-4" />} loading={busy === "portal"} onClick={() => go("portal")}>
                Manage billing
              </Button>
            )}
            {isPro && data.devMode && (
              <Button variant="ghost" loading={busy === "downgrade"} onClick={() => go("downgrade")}>
                Switch to Free
              </Button>
            )}
          </div>
        </Card>

        <div className="grid gap-4 sm:grid-cols-2">
          {(["free", "pro"] as const).map((id) => {
            const p = data.plans[id];
            const current = data.plan === id;
            return (
              <Card key={id} className={`relative flex flex-col p-6 ${id === "pro" ? "border-ink bg-night text-white" : ""}`}>
                {id === "pro" && (
                  <span className="absolute -top-3 left-6 inline-flex items-center gap-1 rounded-full bg-signal px-2.5 py-1 text-[11px] font-semibold text-white">
                    <Sparkles className="size-3" /> Most popular
                  </span>
                )}
                <div className="text-sm font-medium opacity-80">{p.name}</div>
                <div className="mt-2 flex items-baseline gap-1">
                  <span className="font-display text-[46px] leading-none">${p.priceMonthly}</span>
                  <span className="text-sm opacity-60">/ month</span>
                </div>
                <ul className="mt-5 flex-1 space-y-2.5 text-sm">
                  {FEATURES(p.limits).map((f) => (
                    <li key={f} className={`flex gap-2 ${f.startsWith("No ") ? "opacity-45" : ""}`}>
                      <Check className={`mt-0.5 size-4 shrink-0 ${id === "pro" ? "text-signal" : "text-good"}`} />
                      {f}
                    </li>
                  ))}
                </ul>
                <div className="mt-6">
                  {current ? (
                    <Button className="w-full" disabled variant={id === "pro" ? "secondary" : "secondary"}>
                      Your plan
                    </Button>
                  ) : id === "pro" ? (
                    <div className="space-y-2">
                      {(data.devMode || data.stripeEnabled) && (
                        <Button
                          className="w-full"
                          variant="primary"
                          icon={<CreditCard className="size-4" />}
                          loading={busy === "checkout"}
                          onClick={() => go("checkout")}
                        >
                          {data.devMode ? "Upgrade to Pro" : "Pay by card, " + "$" + p.priceMonthly + " a month"}
                        </Button>
                      )}
                      {ssl && (
                        <Button
                          className={`w-full ${data.stripeEnabled ? "border-white/25 bg-transparent text-white hover:bg-white/10" : ""}`}
                          variant={data.stripeEnabled ? "secondary" : "primary"}
                          loading={busy === "sslcommerz"}
                          onClick={() => go("sslcommerz")}
                        >
                          bKash, Nagad or card, {bdt(ssl.priceBdt)} for {ssl.days} days
                        </Button>
                      )}
                      {noGateway && <p className="text-center text-[13px] opacity-70">Payments aren&apos;t set up on this server yet.</p>}
                    </div>
                  ) : null}
                </div>
              </Card>
            );
          })}
        </div>
      </div>
    </div>
  );
}

export default function BillingPage() {
  return (
    <Suspense>
      <BillingInner />
    </Suspense>
  );
}
