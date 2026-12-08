"use client";

import { Bot, Info, Lock, Pause, Play, Plus, ShieldCheck, Trash2, Zap } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import useSWR from "swr";
import { useConfirm } from "@/components/confirm";
import { useToast } from "@/components/Toast";
import { Slider } from "@/components/ui/slider";
import { Badge, Button, Callout, Card, Empty, Field, LoadError, Modal, PageHeader, Select, Skeleton, Toggle } from "@/components/kit";
import { api, errorMessage, fetcher } from "@/lib/api";
import { timeAgo } from "@/lib/format";
import { useMe } from "@/lib/hooks";
import type { Connections, Resume, Role, Rule } from "@/lib/types";

export default function AutoApplyPage() {
  const toast = useToast();
  const confirm = useConfirm();
  const { data: me } = useMe();
  const isPro = me?.user.plan === "pro";
  const [running, setRunning] = useState(false);
  const { data, mutate, error } = useSWR<{ items: Rule[] }>("/auto-apply", fetcher, {
    refreshInterval: (d) => (running || d?.items.some((r) => r.lastResult?.running) ? 2500 : 0),
    onSuccess: (d) => {
      if (running && !d.items.some((r) => r.lastResult?.running)) setRunning(false);
    },
  });
  const { data: roles } = useSWR<{ items: Role[] }>("/roles", fetcher);
  const { data: resumes } = useSWR<{ items: Resume[] }>("/resumes", fetcher);
  const { data: conn } = useSWR<Connections>("/connections", fetcher);
  const aiOn = Boolean(me?.access.aiEmails);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({
    roleId: "",
    resumeId: "",
    mailAccountId: "",
    minMatchScore: 70,
    dailyLimit: 10,
    requireApproval: true,
    useAi: true,
  });

  const freeRoles = roles?.items.filter((r) => !data?.items.some((x) => x.roleId === r.id)) ?? [];
  const ready = (roles?.items.length ?? 0) > 0 && (resumes?.items.length ?? 0) > 0 && (conn?.mailAccounts.length ?? 0) > 0;

  function openForm() {
    setForm({
      roleId: freeRoles[0]?.id ?? "",
      resumeId: resumes?.items.find((r) => r.isDefault)?.id ?? resumes?.items[0]?.id ?? "",
      mailAccountId: conn?.mailAccounts.find((m) => m.isDefault)?.id ?? conn?.mailAccounts[0]?.id ?? "",
      minMatchScore: 70,
      dailyLimit: 10,
      requireApproval: true,
      useAi: true,
    });
    setOpen(true);
  }

  async function create() {
    setBusy(true);
    try {
      await api("/auto-apply", { body: form });
      toast("good", "Auto-apply rule created. It runs after each search for this role.");
      setOpen(false);
      await mutate();
    } catch (err) {
      toast("bad", errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function update(rule: Rule, body: Partial<Rule>) {
    try {
      await api(`/auto-apply/${rule.id}`, { method: "PATCH", body });
      await mutate();
    } catch (err) {
      toast("bad", errorMessage(err));
    }
  }

  async function run(rule: Rule) {
    try {
      await api(`/auto-apply/${rule.id}/run`, { method: "POST" });
      setRunning(true);
      await mutate();
      toast("info", "Running the rule. New drafts will appear under Applications.");
    } catch (err) {
      toast("bad", errorMessage(err));
    }
  }

  async function remove(rule: Rule) {
    const ok = await confirm({
      title: `Delete the auto-apply rule for ${rule.roleTitle}?`,
      description: "Applora stops writing applications for this role. Drafts it already wrote stay under Applications.",
      confirmLabel: "Delete rule",
      destructive: true,
    });
    if (!ok) return;
    await api(`/auto-apply/${rule.id}`, { method: "DELETE" }).catch((e) => toast("bad", errorMessage(e)));
    await mutate();
  }

  return (
    <div>
      <PageHeader
        title="Auto-apply"
        description="Applora writes applications for your best new matches and sends them from your mailbox, up to a daily limit you set."
        actions={
          isPro && (
            <Button variant="primary" icon={<Plus className="size-4" />} onClick={openForm} disabled={!ready || freeRoles.length === 0}>
              New rule
            </Button>
          )
        }
      />

      <div className="mb-6 space-y-3">
        {!isPro && (
          <Callout
            tone="signal"
            icon={<Lock className="size-4" />}
            action={
              <Link href="/billing">
                <Button size="sm" variant="primary">
                  Upgrade to Pro
                </Button>
              </Link>
            }
          >
            Auto-apply is a Pro feature.
          </Callout>
        )}
        <Callout tone="info" icon={<Info className="size-4" />}>
          Auto-apply only uses postings that list an application email. Forms on LinkedIn, Workday or Greenhouse block bots, so for those
          Applora gives you the link instead.
        </Callout>
        {isPro && !ready && (
          <Callout tone="warn" icon={<Info className="size-4" />}>
            You need a role, a CV and a connected mailbox before creating a rule.
          </Callout>
        )}
      </div>

      {!data && error ? (
        <LoadError error={error} onRetry={() => mutate()} />
      ) : !data ? (
        <Skeleton className="h-48" />
      ) : data.items.length === 0 ? (
        <Empty
          icon={<Bot className="size-5" />}
          title="No rules yet"
          description="Create a rule per role. Start with approval on, so you check each email before it goes out."
        />
      ) : (
        <div className="space-y-4">
          {data.items.map((r) => (
            <Card key={r.id} className="p-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2">
                    <h3 className="text-[16px] font-semibold">{r.roleTitle}</h3>
                    {r.active ? <Badge tone="good">Active</Badge> : <Badge>Paused</Badge>}
                    {r.requireApproval ? (
                      <Badge tone="info">
                        <ShieldCheck className="size-3" /> Needs approval
                      </Badge>
                    ) : (
                      <Badge tone="warn">
                        <Zap className="size-3" /> Sends automatically
                      </Badge>
                    )}
                  </div>
                  <p className="mt-1 text-[13px] text-muted-foreground">
                    Matches scoring {r.minMatchScore}+ · up to {r.dailyLimit} a day · {r.resumeLabel} · from {r.mailboxEmail} ·{" "}
                    {r.useAi ? "AI-written emails" : "template emails"}
                  </p>
                  <p className="mt-2 text-[12.5px] text-faint">
                    {r.lastResult?.running
                      ? "Running now…"
                      : r.lastResult
                        ? `Last run ${timeAgo(r.lastResult.at)}: ${r.lastResult.drafted ?? 0} drafted, ${r.lastResult.queued ?? 0} sent${r.lastResult.reason ? `. ${r.lastResult.reason}` : ""}`
                        : r.lastRunAt
                          ? `Last run ${timeAgo(r.lastRunAt)}`
                          : "Hasn't run yet"}
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button
                    size="sm"
                    variant="dark"
                    icon={<Play className="size-3.5" />}
                    onClick={() => run(r)}
                    disabled={!r.active || !isPro || r.lastResult?.running}
                  >
                    Run now
                  </Button>
                  <Button
                    size="sm"
                    icon={r.active ? <Pause className="size-3.5" /> : <Play className="size-3.5" />}
                    onClick={() => update(r, { active: !r.active })}
                  >
                    {r.active ? "Pause" : "Resume"}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="text-bad"
                    icon={<Trash2 className="size-3.5" />}
                    onClick={() => remove(r)}
                    aria-label="Delete rule"
                  />
                </div>
              </div>
              <div className="mt-4 grid gap-4 border-t border-line pt-4 sm:grid-cols-2">
                <Toggle
                  checked={r.requireApproval}
                  onChange={(v) => update(r, { requireApproval: v })}
                  label="Ask me before sending"
                  description="Drafts wait in Applications until you approve them."
                />
                <Toggle
                  checked={r.useAi}
                  onChange={(v) => update(r, { useAi: v })}
                  label="Write each email with AI"
                  description={
                    aiOn
                      ? `Tailored to the job and your CV, using ${me?.access.ai.source === "own" ? `your ${me.access.ai.providerLabel} key` : "Applora's AI"}.`
                      : "AI is off for your account, so template emails are used. Add an AI key to turn it on."
                  }
                />
              </div>
            </Card>
          ))}
        </div>
      )}

      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title="New auto-apply rule"
        footer={
          <>
            <Button variant="ghost" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button variant="primary" onClick={create} loading={busy} disabled={!form.roleId || !form.resumeId || !form.mailAccountId}>
              Create rule
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <Field label="Role">
            {(id) => (
              <Select id={id} value={form.roleId} onChange={(e) => setForm({ ...form, roleId: e.target.value })}>
                {freeRoles.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.title}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="CV to attach">
              {(id) => (
                <Select id={id} value={form.resumeId} onChange={(e) => setForm({ ...form, resumeId: e.target.value })}>
                  {resumes?.items.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.label}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label="Send from">
              {(id) => (
                <Select id={id} value={form.mailAccountId} onChange={(e) => setForm({ ...form, mailAccountId: e.target.value })}>
                  {conn?.mailAccounts.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.email}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          </div>
          <Field label={`Minimum match score: ${form.minMatchScore}`}>
            {(id) => (
              <Slider
                id={id}
                min={30}
                max={95}
                step={5}
                value={[form.minMatchScore]}
                onValueChange={([v]) => setForm({ ...form, minMatchScore: v ?? form.minMatchScore })}
                className="py-2"
                aria-label="Minimum match score"
              />
            )}
          </Field>
          <Field
            label={`Daily limit: ${form.dailyLimit} applications`}
            hint="Keep this low. Mail providers flag accounts that send many similar emails."
          >
            {(id) => (
              <Slider
                id={id}
                min={1}
                max={50}
                step={1}
                value={[form.dailyLimit]}
                onValueChange={([v]) => setForm({ ...form, dailyLimit: v ?? form.dailyLimit })}
                className="py-2"
                aria-label="Daily limit"
              />
            )}
          </Field>
          <Toggle
            checked={form.requireApproval}
            onChange={(v) => setForm({ ...form, requireApproval: v })}
            label="Ask me before sending"
            description="Recommended. Turn off to send without review."
          />
          <Toggle checked={form.useAi} onChange={(v) => setForm({ ...form, useAi: v })} label="Write each email with AI" />
        </div>
      </Modal>
    </div>
  );
}
