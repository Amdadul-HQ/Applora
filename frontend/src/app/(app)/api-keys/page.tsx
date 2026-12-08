"use client";

import clsx from "clsx";
import { CheckCircle2, ExternalLink, Globe, KeyRound, Plus, ShieldCheck, Sparkles, Trash2 } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import useSWR, { useSWRConfig } from "swr";
import { useConfirm } from "@/components/confirm";
import { useToast } from "@/components/Toast";
import { Badge, Button, Card, Field, Input, LoadError, Modal, PageHeader, Select, Skeleton } from "@/components/kit";
import { api, errorMessage, fetcher } from "@/lib/api";
import { timeAgo } from "@/lib/format";
import { useMe } from "@/lib/hooks";
import type { Access, AiProviderId, ApiKeyProvider } from "@/lib/types";

type KeysResponse = { providers: ApiKeyProvider[]; aiProvider: AiProviderId | null; access: Access };
type FormState = { apiKey: string; appId: string; baseUrl: string; model: string };
const EMPTY: FormState = { apiKey: "", appId: "", baseUrl: "", model: "" };

export default function ApiKeysPage() {
  const toast = useToast();
  const confirm = useConfirm();
  const { mutate: mutateGlobal } = useSWRConfig();
  const { data: me } = useMe();
  const { data, mutate, error } = useSWR<KeysResponse>("/keys", fetcher);
  const [busy, setBusy] = useState<string | null>(null);
  const [dialog, setDialog] = useState<ApiKeyProvider | null>(null);
  const [form, setForm] = useState<FormState>(EMPTY);

  const refresh = () => Promise.all([mutate(), mutateGlobal("/me")]);

  async function run(key: string, fn: () => Promise<void>) {
    setBusy(key);
    try {
      await fn();
    } catch (err) {
      toast("bad", errorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  function openDialog(p: ApiKeyProvider) {
    setForm(EMPTY);
    setDialog(p);
  }

  const save = () =>
    run("save", async () => {
      const p = dialog!;
      const res = await api<{ note: string | null }>(`/keys/${p.id}`, {
        method: "PUT",
        body: {
          apiKey: form.apiKey,
          ...(p.needsAppId ? { appId: form.appId } : {}),
          ...(p.needsBaseUrl ? { baseUrl: form.baseUrl } : {}),
          ...(p.needsModel ? { model: form.model } : {}),
        },
      });
      toast("good", `${p.label} key works and is saved.${res.note ? ` ${res.note}` : ""}`);
      setDialog(null);
      await refresh();
    });

  const remove = async (p: ApiKeyProvider) => {
    const ok = await confirm({
      title: `Remove your ${p.label} key?`,
      description:
        p.kind === "ai"
          ? "Applora stops using this key. If you have another AI key saved, it takes over. Otherwise AI features use Applora's key on Pro, or turn off."
          : "Applora stops using this key for job search.",
      confirmLabel: "Remove key",
      destructive: true,
    });
    if (!ok) return;
    void run(`del-${p.id}`, async () => {
      await api(`/keys/${p.id}`, { method: "DELETE" });
      toast("info", `${p.label} key removed.`);
      await refresh();
    });
  };

  const setModel = (p: ApiKeyProvider, model: string) =>
    run(`model-${p.id}`, async () => {
      await api(`/keys/${p.id}`, { method: "PATCH", body: { model } });
      toast("good", `${p.label} now uses ${model}.`);
      await refresh();
    });

  const chooseForAi = (p: ApiKeyProvider) =>
    run(`use-${p.id}`, async () => {
      await api("/ai-provider", { method: "PUT", body: { provider: p.id } });
      toast("good", `AI features now run on ${p.label}.`);
      await refresh();
    });

  const access = data?.access ?? me?.access;
  const ai = data?.providers.filter((p) => p.kind === "ai") ?? [];
  const search = data?.providers.filter((p) => p.kind === "search") ?? [];
  // Saved keys first, then the rest in the server's order.
  const sorted = (list: ApiKeyProvider[]) => [...list.filter((p) => p.saved), ...list.filter((p) => !p.saved)];
  const searchOn = access ? Object.values(access.sources).some(Boolean) : false;
  const canSave =
    dialog &&
    form.apiKey.trim().length >= 8 &&
    (!dialog.needsAppId || form.appId.trim()) &&
    (!dialog.needsBaseUrl || form.baseUrl.trim()) &&
    (!dialog.needsModel || form.model.trim());

  const row = (p: ApiKeyProvider) => {
    const saved = p.saved;
    const active = p.kind === "ai" && data?.access.ai.source === "own" && data.access.ai.provider === p.id;
    const platformSearch = p.kind === "search" && !saved && data?.access.sources[p.id as "serpapi"] === "platform";
    return (
      <li key={p.id} className={clsx("flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3", active && "bg-signal-soft/40")}>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[14.5px] font-medium text-ink">{p.label}</span>
            {active && (
              <Badge tone="signal">
                <Sparkles className="size-3" /> In use
              </Badge>
            )}
            {saved?.status === "ok" && !active && (
              <Badge tone="good">
                <CheckCircle2 className="size-3" /> Saved
              </Badge>
            )}
            {saved?.status === "invalid" && <Badge tone="bad">Needs replacing</Badge>}
            {platformSearch && <Badge tone="info">Using Applora&apos;s key</Badge>}
          </div>
          <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
            {saved && <span className="font-mono">{saved.hint}</span>}
            {p.kind === "ai" ? (
              <span
                className="inline-flex items-center gap-1"
                title={p.liveSearch ? "Company research searches the web live" : "Company research uses the model's own knowledge"}
              >
                <Globe className={clsx("size-3", p.liveSearch ? "text-good" : "text-faint")} />
                {p.liveSearch ? "Live web research" : "No live web research"}
              </span>
            ) : (
              <span>{p.unlocks}</span>
            )}
            {saved?.lastUsedAt && <span>Used {timeAgo(saved.lastUsedAt)}</span>}
          </div>
          {saved?.status === "invalid" && saved.lastError && <p className="mt-1 text-xs text-bad">{saved.lastError}</p>}
        </div>

        {p.kind === "ai" && saved?.model && (
          <div className="order-last w-full sm:order-none sm:w-56">
            {saved.models.length > 1 ? (
              <Select
                size="sm"
                aria-label={`${p.label} model`}
                value={saved.model}
                disabled={busy === `model-${p.id}`}
                onChange={(e) => setModel(p, e.target.value)}
              >
                {saved.models.map((m) => (
                  <option key={m}>{m}</option>
                ))}
              </Select>
            ) : (
              <span className="block truncate font-mono text-[12.5px] text-ink-2">{saved.model}</span>
            )}
          </div>
        )}

        <div className="flex shrink-0 items-center gap-1.5">
          {saved ? (
            <>
              {p.kind === "ai" && !active && saved.status === "ok" && (
                <Button size="sm" loading={busy === `use-${p.id}`} onClick={() => chooseForAi(p)}>
                  Use for AI
                </Button>
              )}
              <Button size="sm" variant="ghost" onClick={() => openDialog(p)}>
                Replace
              </Button>
              <Button
                size="sm"
                variant="ghost"
                className="px-2 text-bad"
                icon={<Trash2 className="size-3.5" />}
                loading={busy === `del-${p.id}`}
                onClick={() => remove(p)}
                aria-label={`Remove ${p.label} key`}
              />
            </>
          ) : (
            <Button size="sm" icon={<Plus className="size-3.5" />} onClick={() => openDialog(p)}>
              Add key
            </Button>
          )}
        </div>
      </li>
    );
  };

  return (
    <div className="max-w-4xl">
      <PageHeader
        title="API keys"
        description="Add your own keys and Applora runs on them. You pay the provider directly, and AI features work on any plan."
      />

      {access && (
        <div className="mb-6 grid gap-2 text-sm sm:grid-cols-2">
          <div className="flex items-center gap-2.5 rounded-lg border border-line bg-card px-3 py-2.5">
            <Sparkles className={`size-4 shrink-0 ${access.ai.enabled ? "text-good" : "text-faint"}`} />
            <span className="min-w-0 break-words">
              <span className="font-medium">AI: </span>
              {access.ai.enabled ? (
                <span className="text-muted-foreground">
                  {access.ai.providerLabel} <span className="font-mono text-[12.5px]">{access.ai.model}</span>
                  {access.ai.source === "platform" ? " on Applora's key" : ""}
                </span>
              ) : (
                <span className="text-muted-foreground">off. Add any AI key{me?.user.plan === "pro" ? "" : " or upgrade to Pro"}.</span>
              )}
            </span>
          </div>
          <div className="flex items-center gap-2.5 rounded-lg border border-line bg-card px-3 py-2.5">
            <KeyRound className={`size-4 shrink-0 ${searchOn ? "text-good" : "text-faint"}`} />
            <span className="min-w-0 break-words">
              <span className="font-medium">Job search: </span>
              <span className="text-muted-foreground">
                {searchOn ? `on, ${access.searchesPerDay} manual searches a day` : "off. Add a search key."}
              </span>
            </span>
          </div>
        </div>
      )}

      {!data && error ? (
        <LoadError error={error} onRetry={() => mutate()} />
      ) : !data ? (
        <Skeleton className="h-96" />
      ) : (
        <div className="space-y-7">
          <section>
            <div className="mb-2 flex flex-col gap-0.5 sm:flex-row sm:items-baseline sm:justify-between sm:gap-3">
              <h2 className="text-[15px] font-semibold">AI providers</h2>
              <span className="text-xs text-muted-foreground">
                The one marked &quot;In use&quot; runs research, emails and post reading.
              </span>
            </div>
            <Card className="overflow-hidden">
              <ul className="divide-y divide-line">{sorted(ai).map(row)}</ul>
            </Card>
          </section>

          <section>
            <h2 className="mb-2 text-[15px] font-semibold">Job search</h2>
            <Card className="overflow-hidden">
              <ul className="divide-y divide-line">{sorted(search).map(row)}</ul>
            </Card>
          </section>

          <p className="flex items-start gap-2 text-xs text-muted-foreground">
            <ShieldCheck className="mt-px size-3.5 shrink-0" />
            <span>
              Every key is tested with its provider before it&apos;s saved, then stored encrypted. Applora only shows the last 4 characters.
              {me?.user.plan !== "pro" && (
                <>
                  {" "}
                  Rather not manage keys?{" "}
                  <Link href="/billing" className="text-signal-dark hover:underline">
                    Pro includes AI.
                  </Link>
                </>
              )}
            </span>
          </p>
        </div>
      )}

      <Modal
        open={!!dialog}
        onClose={() => setDialog(null)}
        title={dialog ? `${dialog.saved ? "Replace" : "Add"} ${dialog.label} key` : ""}
        description={dialog?.kind === "ai" ? "Used for company research, application emails and reading pasted posts." : dialog?.unlocks}
        footer={
          <>
            <Button variant="ghost" onClick={() => setDialog(null)}>
              Cancel
            </Button>
            <Button type="submit" form="api-key-form" variant="primary" loading={busy === "save"} disabled={!canSave}>
              Test and save
            </Button>
          </>
        }
      >
        {dialog && (
          <form
            id="api-key-form"
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              if (canSave) void save();
            }}
          >
            {dialog.needsBaseUrl && (
              <Field label="API address" hint="The OpenAI-compatible base URL, for example https://api.together.xyz/v1">
                {(id) => (
                  <Input
                    id={id}
                    value={form.baseUrl}
                    onChange={(e) => setForm({ ...form, baseUrl: e.target.value })}
                    placeholder="https://…/v1"
                    autoComplete="off"
                    spellCheck={false}
                    autoFocus
                  />
                )}
              </Field>
            )}
            {dialog.needsModel && (
              <Field label="Model name">
                {(id) => (
                  <Input
                    id={id}
                    value={form.model}
                    onChange={(e) => setForm({ ...form, model: e.target.value })}
                    placeholder="e.g. meta-llama/Llama-3.3-70B-Instruct-Turbo"
                    autoComplete="off"
                    spellCheck={false}
                  />
                )}
              </Field>
            )}
            {dialog.needsAppId && (
              <Field label="App ID">
                {(id) => (
                  <Input
                    id={id}
                    value={form.appId}
                    onChange={(e) => setForm({ ...form, appId: e.target.value })}
                    autoComplete="off"
                    spellCheck={false}
                    autoFocus
                  />
                )}
              </Field>
            )}
            <Field label="API key" hint={dialog.testCost}>
              {(id) => (
                <Input
                  id={id}
                  type="password"
                  value={form.apiKey}
                  onChange={(e) => setForm({ ...form, apiKey: e.target.value })}
                  placeholder={dialog.keyPrefix ? `${dialog.keyPrefix}…` : "Paste your key"}
                  autoComplete="off"
                  spellCheck={false}
                  autoFocus={!dialog.needsBaseUrl && !dialog.needsAppId}
                />
              )}
            </Field>
            {dialog.kind === "ai" && (
              <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <Globe className={clsx("size-3.5", dialog.liveSearch ? "text-good" : "text-faint")} />
                {dialog.liveSearch
                  ? "Company research with this provider searches the web live."
                  : "This provider can't search the web, so research uses the model's own knowledge."}
              </p>
            )}
            <a
              href={dialog.getUrl}
              target="_blank"
              rel="noreferrer noopener"
              className="inline-flex items-center gap-1 text-[13px] text-signal-dark hover:underline"
            >
              {dialog.id === "custom" ? "How OpenAI-compatible APIs work" : `Get a key from ${dialog.label}`}{" "}
              <ExternalLink className="size-3" />
            </a>
          </form>
        )}
      </Modal>
    </div>
  );
}
