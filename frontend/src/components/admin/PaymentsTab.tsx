"use client";

import clsx from "clsx";
import { Check, Copy, PlugZap } from "lucide-react";
import { useState } from "react";
import useSWR from "swr";
import { useToast } from "@/components/Toast";
import { Button, Field, Input, LoadError, Skeleton } from "@/components/kit";
import { Switch } from "@/components/ui/switch";
import { api, errorMessage, fetcher } from "@/lib/api";
import { timeAgo } from "@/lib/format";
import type { AdminPayments, PaymentProviderId, PaymentProviderSettings } from "@/lib/types";

/**
 * Admin settings for the payment gateways. Each section is keyed by when it was last saved, so its form starts fresh
 * from the saved values after every save. Secrets are write-only: a saved one shows as "Saved, ends in …", and
 * leaving its field empty keeps it.
 */
export function PaymentsTab() {
  const { data, error, mutate } = useSWR<AdminPayments>("/admin/payments", fetcher);
  if (!data && error) return <LoadError error={error} onRetry={() => mutate()} />;
  if (!data) return <Skeleton className="h-96" />;
  const get = (id: PaymentProviderId) => data.providers.find((p) => p.provider === id)!;
  return (
    <div className="max-w-3xl space-y-10">
      <p className="text-[14px] text-muted-foreground">
        Turn on one or both. The billing page offers every gateway that is on and complete. Keys are encrypted before they are saved and are
        never shown again.
      </p>
      <StripeSection
        key={get("stripe").updatedAt ?? "new"}
        s={get("stripe")}
        webhookUrl={data.urls.stripeWebhook}
        onSaved={(d) => mutate(d, { revalidate: false })}
      />
      <SslSection
        key={get("sslcommerz").updatedAt ?? "new"}
        s={get("sslcommerz")}
        ipnUrl={data.urls.sslcommerzIpn}
        onSaved={(d) => mutate(d, { revalidate: false })}
      />
    </div>
  );
}

type SectionProps = { onSaved: (d: AdminPayments) => void };

function StripeSection({ s, webhookUrl, onSaved }: { s: PaymentProviderSettings; webhookUrl: string } & SectionProps) {
  const [enabled, setEnabled] = useState(s.enabled);
  const [priceId, setPriceId] = useState(String(s.options.priceId ?? ""));
  const [secretKey, setSecretKey] = useState("");
  const [webhookSecret, setWebhookSecret] = useState("");

  return (
    <ProviderSection
      s={s}
      title="Stripe"
      blurb="Card subscriptions billed monthly in your Stripe currency. Customers manage or cancel from Manage billing."
      enabled={enabled}
      setEnabled={setEnabled}
      payload={() => ({
        enabled,
        options: { priceId },
        secrets: { ...(secretKey ? { secretKey } : {}), ...(webhookSecret ? { webhookSecret } : {}) },
      })}
      afterSave={() => {
        setSecretKey("");
        setWebhookSecret("");
      }}
      onSaved={onSaved}
      envNote={
        s.source === "env"
          ? "These come from backend/.env. Saving here moves Stripe into the database, and .env is ignored from then on."
          : null
      }
    >
      <SecretField
        label="Secret key"
        hint="Starts with sk_test_ or sk_live_. Developers → API keys in Stripe."
        saved={s.secrets.secretKey}
        value={secretKey}
        onChange={setSecretKey}
        placeholder="sk_live_…"
      />
      <Field label="Pro price ID" hint="A recurring monthly price on your Pro product. Starts with price_.">
        {(id) => <Input id={id} value={priceId} onChange={(e) => setPriceId(e.target.value.trim())} placeholder="price_…" />}
      </Field>
      <SecretField
        label="Webhook signing secret"
        hint="Starts with whsec_. Without it, payments go through but plans don't update."
        saved={s.secrets.webhookSecret}
        value={webhookSecret}
        onChange={setWebhookSecret}
        placeholder="whsec_…"
      />
      <CopyRow
        label="Webhook endpoint for Stripe"
        value={webhookUrl}
        note="Send checkout.session.completed and customer.subscription.* events."
      />
    </ProviderSection>
  );
}

function SslSection({ s, ipnUrl, onSaved }: { s: PaymentProviderSettings; ipnUrl: string } & SectionProps) {
  const [enabled, setEnabled] = useState(s.enabled);
  const [storeId, setStoreId] = useState(String(s.options.storeId ?? ""));
  const [sandbox, setSandbox] = useState(Boolean(s.options.sandbox ?? true));
  const [priceBdt, setPriceBdt] = useState(String(s.options.priceBdt || ""));
  const [days, setDays] = useState(String(s.options.days ?? 30));
  const [storePassword, setStorePassword] = useState("");

  return (
    <ProviderSection
      s={s}
      title="SSLCommerz"
      blurb="bKash, Nagad, Rocket, cards and internet banking in Bangladesh. Each payment buys a fixed number of days of Pro, added to any time left."
      enabled={enabled}
      setEnabled={setEnabled}
      payload={() => ({
        enabled,
        options: { storeId, sandbox, priceBdt: Number(priceBdt) || 0, days: Number(days) || 30 },
        secrets: storePassword ? { storePassword } : {},
      })}
      afterSave={() => setStorePassword("")}
      onSaved={onSaved}
    >
      <div className="flex items-center justify-between gap-4 rounded-md bg-paper px-3 py-2.5">
        <div>
          <div className="text-[14px] font-medium text-ink">{sandbox ? "Sandbox" : "Live"}</div>
          <div className="text-[12.5px] text-muted-foreground">
            {sandbox ? "Test payments on sandbox.sslcommerz.com. No real money moves." : "Real payments on securepay.sslcommerz.com."}
          </div>
        </div>
        <Switch checked={!sandbox} onCheckedChange={(v) => setSandbox(!v)} aria-label="Take live payments" />
      </div>
      <Field label="Store ID">
        {(id) => <Input id={id} value={storeId} onChange={(e) => setStoreId(e.target.value.trim())} placeholder="yourstore0live" />}
      </Field>
      <SecretField
        label="Store password"
        saved={s.secrets.storePassword}
        value={storePassword}
        onChange={setStorePassword}
        placeholder="Store password from SSLCommerz"
      />
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Pro price (BDT)" hint="What one payment costs. At least 10.">
          {(id) => (
            <Input
              id={id}
              type="number"
              min={10}
              step="1"
              value={priceBdt}
              onChange={(e) => setPriceBdt(e.target.value)}
              placeholder="2300"
            />
          )}
        </Field>
        <Field label="Days of Pro per payment">
          {(id) => <Input id={id} type="number" min={1} max={366} value={days} onChange={(e) => setDays(e.target.value)} />}
        </Field>
      </div>
      <CopyRow
        label="IPN address for SSLCommerz"
        value={ipnUrl}
        note="Add it in the SSLCommerz merchant panel so payments are confirmed even if the customer closes the tab."
      />
    </ProviderSection>
  );
}

function ProviderSection({
  s,
  title,
  blurb,
  enabled,
  setEnabled,
  payload,
  afterSave,
  onSaved,
  envNote,
  children,
}: {
  s: PaymentProviderSettings;
  title: string;
  blurb: string;
  enabled: boolean;
  setEnabled: (v: boolean) => void;
  payload: () => unknown;
  afterSave: () => void;
  envNote?: string | null;
  children: React.ReactNode;
} & SectionProps) {
  const toast = useToast();
  const [busy, setBusy] = useState<"save" | "test" | null>(null);
  const [test, setTest] = useState<{ ok: boolean; message: string } | null>(null);

  async function save() {
    setBusy("save");
    setTest(null);
    try {
      const res = await api<AdminPayments>(`/admin/payments/${s.provider}`, { method: "PUT", body: payload() });
      onSaved(res);
      afterSave();
      toast("good", `${title} settings saved.`);
    } catch (err) {
      toast("bad", errorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  async function runTest() {
    setBusy("test");
    try {
      setTest(await api<{ ok: boolean; message: string }>(`/admin/payments/${s.provider}/test`, { method: "POST" }));
    } catch (err) {
      setTest({ ok: false, message: errorMessage(err) });
    } finally {
      setBusy(null);
    }
  }

  return (
    <section>
      <div className="mb-4 flex items-start justify-between gap-4 border-b border-line pb-3">
        <div>
          <h2 className="flex items-center gap-2 text-[17px] font-semibold text-ink">
            {title}
            <span
              className={clsx(
                "inline-flex h-[22px] items-center gap-1.5 rounded-[5px] px-2 text-[12.5px] font-medium",
                s.ready ? "bg-[#dcf0e4] text-[#1a6641]" : s.enabled ? "bg-[#fae6d2] text-[#8c4a0c]" : "bg-[#ebe9e3] text-[#4a463e]",
              )}
            >
              <span className={clsx("size-1.5 rounded-full", s.ready ? "bg-[#2f9a64]" : s.enabled ? "bg-[#d9822b]" : "bg-[#9a958a]")} />
              {s.ready ? "Taking payments" : s.enabled ? "Incomplete" : "Off"}
            </span>
          </h2>
          <p className="mt-1 max-w-xl text-[13.5px] text-muted-foreground">{blurb}</p>
        </div>
        <label className="flex flex-none items-center gap-2 pt-1 text-[13.5px] text-ink-2">
          On
          <Switch checked={enabled} onCheckedChange={setEnabled} aria-label={`Turn ${title} on`} />
        </label>
      </div>

      {envNote && <p className="mb-4 rounded-md bg-[#fcf5ee] px-3 py-2 text-[13px] text-[#8c4a0c]">{envNote}</p>}

      <div className="space-y-4">{children}</div>

      {test && (
        <p
          className={clsx(
            "mt-4 flex items-start gap-2 rounded-md px-3 py-2 text-[13.5px]",
            test.ok ? "bg-good-soft text-good" : "bg-bad-soft text-bad",
          )}
          role="status"
        >
          {test.ok ? <Check className="mt-0.5 size-4 flex-none" /> : <PlugZap className="mt-0.5 size-4 flex-none" />}
          {test.message}
        </p>
      )}

      <div className="mt-5 flex flex-wrap items-center gap-2">
        <Button variant="primary" loading={busy === "save"} onClick={save}>
          Save {title}
        </Button>
        <Button variant="ghost" icon={<PlugZap className="size-4" />} loading={busy === "test"} onClick={runTest}>
          Test saved settings
        </Button>
        {s.updatedAt && (
          <span className="ml-auto text-[12.5px] text-faint">
            Saved {timeAgo(s.updatedAt)}
            {s.updatedBy ? ` by ${s.updatedBy}` : ""}
          </span>
        )}
      </div>
    </section>
  );
}

function SecretField({
  label,
  hint,
  saved,
  value,
  onChange,
  placeholder,
}: {
  label: string;
  hint?: string;
  saved: string | null | undefined;
  value: string;
  onChange: (v: string) => void;
  placeholder: string;
}) {
  return (
    <Field label={label} hint={saved ? `Saved, ends in ${saved.replace("…", "")}. Leave empty to keep it.${hint ? ` ${hint}` : ""}` : hint}>
      {(id) => (
        <Input
          id={id}
          type="password"
          autoComplete="off"
          spellCheck={false}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={saved ? `•••• ${saved.replace("…", "")}` : placeholder}
        />
      )}
    </Field>
  );
}

function CopyRow({ label, value, note }: { label: string; value: string; note: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div>
      <div className="mb-1.5 text-[13px] font-medium text-ink-2">{label}</div>
      <div className="flex items-center gap-2 rounded-md border border-line bg-paper px-3 py-2">
        <code className="min-w-0 flex-1 truncate text-[13px] text-ink">{value}</code>
        <button
          type="button"
          onClick={async () => {
            await navigator.clipboard.writeText(value);
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          }}
          className="inline-flex flex-none items-center gap-1 rounded px-1.5 py-0.5 text-[12.5px] text-muted-foreground hover:bg-black/5 hover:text-ink"
        >
          {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />} {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <p className="mt-1 text-[12.5px] text-muted-foreground">{note}</p>
    </div>
  );
}
