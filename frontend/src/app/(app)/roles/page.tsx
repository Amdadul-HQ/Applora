"use client";

import { AlertTriangle, Globe, MapPin, Pause, Pencil, Play, Plus, Search, Target, Trash2, Wallet, X } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import useSWR from "swr";
import { useConfirm } from "@/components/confirm";
import { useToast } from "@/components/Toast";
import { Badge as ShadBadge } from "@/components/ui/badge";
import { Button as ShadButton } from "@/components/ui/button";
import { Input as ShadInput } from "@/components/ui/input";
import {
  Badge,
  Button,
  Callout,
  Card,
  Empty,
  Field,
  Input,
  LoadError,
  Modal,
  PageHeader,
  Select,
  Skeleton,
  Toggle,
} from "@/components/kit";
import { api, errorMessage, fetcher } from "@/lib/api";
import { SOURCE_LABEL, timeAgo } from "@/lib/format";
import { useMe } from "@/lib/hooks";
import type { Role } from "@/lib/types";

type RolesResponse = { items: Role[]; providers: { id: string; label: string; ownKey: boolean; free?: boolean }[] };

const COUNTRIES = [
  ["us", "United States"],
  ["gb", "United Kingdom"],
  ["ca", "Canada"],
  ["au", "Australia"],
  ["in", "India"],
  ["sg", "Singapore"],
  ["de", "Germany"],
  ["nl", "Netherlands"],
  ["fr", "France"],
  ["ae", "United Arab Emirates"],
  ["bd", "Bangladesh"],
  ["pk", "Pakistan"],
  ["nz", "New Zealand"],
  ["za", "South Africa"],
];
const CURRENCIES = ["USD", "EUR", "GBP", "BDT", "INR", "CAD", "AUD", "SGD", "AED", "PKR"];

const empty = { title: "", keywords: [] as string[], location: "", country: "us", remoteOnly: false, minSalary: "", salaryCurrency: "USD" };

export default function RolesPage() {
  const toast = useToast();
  const confirm = useConfirm();
  const { data: me, mutate: mutateMe } = useMe();
  const [searching, setSearching] = useState<Record<string, string>>({});
  const { data, mutate, error } = useSWR<RolesResponse>("/roles", fetcher, {
    refreshInterval: () => (Object.keys(searching).length ? 3000 : 0),
    onSuccess: (d) => {
      // Stop polling once a role's search finished after we started it.
      const done = Object.entries(searching).filter(([id, startedAt]) => {
        const r = d.items.find((x) => x.id === id);
        return r?.lastSearch && r.lastSearch.at > startedAt;
      });
      if (done.length) {
        setSearching((s) => {
          const next = { ...s };
          done.forEach(([id]) => delete next[id]);
          return next;
        });
        for (const [id] of done) {
          const r = d.items.find((x) => x.id === id)!;
          toast("good", `${r.title}: found ${r.lastSearch!.found} jobs, ${r.lastSearch!.added} new.`);
        }
      }
    },
  });
  const [editing, setEditing] = useState<Role | null>(null);
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState(empty);
  const [kw, setKw] = useState("");
  const [busy, setBusy] = useState(false);

  function openForm(role?: Role) {
    setEditing(role ?? null);
    setForm(
      role
        ? {
            title: role.title,
            keywords: role.keywords,
            location: role.location ?? "",
            country: role.country,
            remoteOnly: role.remoteOnly,
            minSalary: role.minSalary?.toString() ?? "",
            salaryCurrency: role.salaryCurrency,
          }
        : empty,
    );
    setKw("");
    setOpen(true);
  }

  async function save() {
    setBusy(true);
    try {
      const keywords = kw.trim() ? [...form.keywords, kw.trim()] : form.keywords;
      const body = { ...form, keywords, location: form.location || null, minSalary: form.minSalary ? Number(form.minSalary) : null };
      if (editing) await api(`/roles/${editing.id}`, { method: "PATCH", body });
      else await api("/roles", { body });
      toast("good", editing ? "Role updated." : "Role added. Run a search to find jobs for it.");
      setOpen(false);
      await Promise.all([mutate(), mutateMe()]);
    } catch (err) {
      toast("bad", errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function search(role: Role) {
    try {
      const res = await api<{ startedAt: string }>(`/roles/${role.id}/search`, { method: "POST" });
      setSearching((s) => ({ ...s, [role.id]: res.startedAt }));
      toast("info", `Searching for ${role.title}…`);
    } catch (err) {
      toast("bad", errorMessage(err));
    }
  }

  async function toggle(role: Role) {
    await api(`/roles/${role.id}`, { method: "PATCH", body: { active: !role.active } }).catch((e) => toast("bad", errorMessage(e)));
    await mutate();
  }

  async function remove(role: Role) {
    const ok = await confirm({
      title: `Delete "${role.title}"?`,
      description: "Applora stops searching for this role. Jobs it already found stay in your list.",
      confirmLabel: "Delete role",
      destructive: true,
    });
    if (!ok) return;
    await api(`/roles/${role.id}`, { method: "DELETE" }).catch((e) => toast("bad", errorMessage(e)));
    await Promise.all([mutate(), mutateMe()]);
  }

  function addKeyword() {
    const k = kw.trim().replace(/,$/, "");
    if (k && !form.keywords.includes(k)) setForm((f) => ({ ...f, keywords: [...f.keywords, k] }));
    setKw("");
  }

  const atLimit = me ? me.usage.roles >= me.limits.roles : false;

  return (
    <div>
      <PageHeader
        title="Roles"
        description="Tell Applora which jobs you want. Each active role is searched automatically and every result is scored against your CV."
        actions={
          <Button
            variant="primary"
            icon={<Plus className="size-4" />}
            onClick={() => openForm()}
            disabled={atLimit}
            title={atLimit ? "Plan limit reached" : undefined}
          >
            Add role
          </Button>
        }
      />

      {data && data.providers.length === 0 && (
        <div className="mb-5">
          <Callout tone="warn" icon={<AlertTriangle className="size-4" />}>
            Job search is off because no search key is available yet.{" "}
            <Link href="/api-keys" className="font-medium underline">
              Add your own SerpApi, JSearch or Adzuna key
            </Link>{" "}
            to turn it on. You can still import posts by hand.
          </Callout>
        </div>
      )}
      {data && data.providers.length > 0 && data.providers.every((p) => p.free) && (
        <div className="mb-5">
          <Callout tone="info" icon={<Globe className="size-4" />}>
            Searching free remote job boards ({data.providers.map((p) => p.label.replace(/ \(.*\)$/, "")).join(" and ")}): remote jobs open
            to your country.{" "}
            <Link href="/api-keys" className="font-medium underline">
              Add a SerpApi or JSearch key
            </Link>{" "}
            to also find office jobs in your city from Google Jobs, LinkedIn and Indeed.
          </Callout>
        </div>
      )}
      {data && data.providers.length > 0 && (
        <p className="mb-5 text-[13px] text-muted-foreground">
          Searching: {data.providers.map((p) => `${p.label}${p.ownKey ? " (your key)" : ""}`).join(", ")}
        </p>
      )}

      {!data && error ? (
        <LoadError error={error} onRetry={() => mutate()} />
      ) : !data ? (
        <div className="grid gap-4 md:grid-cols-2">
          <Skeleton className="h-44" />
          <Skeleton className="h-44" />
        </div>
      ) : data.items.length === 0 ? (
        <Empty
          icon={<Target className="size-5" />}
          title="Add your first role"
          description="For example: Frontend Developer in Dhaka, or remote Product Designer."
          action={
            <Button variant="primary" onClick={() => openForm()}>
              Add role
            </Button>
          }
        />
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {data.items.map((r) => (
            <Card key={r.id} className={`flex flex-col p-5 ${r.active ? "" : "opacity-70"}`}>
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h3 className="text-[16px] font-semibold">{r.title}</h3>
                  <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-muted-foreground">
                    <span className="inline-flex items-center gap-1">
                      <MapPin className="size-3.5" />
                      {r.remoteOnly ? "Remote only" : r.location || "Anywhere"}
                    </span>
                    {r.minSalary ? (
                      <span className="inline-flex items-center gap-1">
                        <Wallet className="size-3.5" />
                        min {r.salaryCurrency} {r.minSalary.toLocaleString()}/yr
                      </span>
                    ) : null}
                  </div>
                </div>
                {!r.active && <Badge>Paused</Badge>}
              </div>
              {r.keywords.length > 0 && (
                <div className="mt-3 flex flex-wrap gap-1.5">
                  {r.keywords.map((k) => (
                    <span key={k} className="rounded-md bg-paper px-2 py-0.5 text-xs text-ink-2 ring-1 ring-line ring-inset">
                      {k}
                    </span>
                  ))}
                </div>
              )}
              <div className="mt-4 flex-1 text-[12.5px] text-muted-foreground">
                {searching[r.id] ? (
                  <span className="text-signal-dark">Searching now…</span>
                ) : r.lastSearch ? (
                  <>
                    Last search {timeAgo(r.lastSearch.at)}: {r.lastSearch.found} found, {r.lastSearch.added} new.
                    {r.lastSearch.providers
                      .filter((p) => !p.ok)
                      .map((p) => (
                        <span key={p.id} className="mt-1 block text-bad">
                          {SOURCE_LABEL[p.id] ?? p.id} failed: {p.error}
                        </span>
                      ))}
                  </>
                ) : r.lastSearchedAt ? (
                  `Last searched ${timeAgo(r.lastSearchedAt)}`
                ) : (
                  "Not searched yet"
                )}
              </div>
              <div className="mt-4 flex flex-wrap gap-2 border-t border-line pt-4">
                <Button
                  size="sm"
                  variant="dark"
                  icon={<Search className="size-3.5" />}
                  onClick={() => search(r)}
                  loading={!!searching[r.id]}
                  disabled={!data.providers.length}
                >
                  Search now
                </Button>
                <Button size="sm" icon={<Pencil className="size-3.5" />} onClick={() => openForm(r)}>
                  Edit
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  icon={r.active ? <Pause className="size-3.5" /> : <Play className="size-3.5" />}
                  onClick={() => toggle(r)}
                >
                  {r.active ? "Pause" : "Resume"}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  className="ml-auto text-bad"
                  icon={<Trash2 className="size-3.5" />}
                  onClick={() => remove(r)}
                  aria-label="Delete role"
                />
              </div>
            </Card>
          ))}
        </div>
      )}

      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title={editing ? "Edit role" : "Add a role"}
        footer={
          <>
            <Button variant="ghost" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button variant="primary" onClick={save} loading={busy} disabled={form.title.trim().length < 2}>
              {editing ? "Save changes" : "Add role"}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <Field label="Job title" hint="Use the title employers post, like 'Frontend Developer'.">
            {(id) => (
              <Input
                id={id}
                value={form.title}
                onChange={(e) => setForm({ ...form, title: e.target.value })}
                placeholder="Frontend Developer"
                autoFocus
              />
            )}
          </Field>
          <Field label="Skills and keywords" hint="Press Enter after each one. Jobs mentioning them score higher.">
            {(id) => (
              <div className="rounded-lg border border-input bg-card p-1.5 focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/15">
                <div className="flex flex-wrap items-center gap-1.5">
                  {form.keywords.map((k) => (
                    <ShadBadge key={k} variant="neutral" className="h-6 gap-0.5 rounded-md pr-0.5 text-xs">
                      {k}
                      <ShadButton
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        className="size-5 text-muted-foreground hover:text-ink"
                        onClick={() => setForm({ ...form, keywords: form.keywords.filter((x) => x !== k) })}
                        aria-label={`Remove ${k}`}
                      >
                        <X className="size-3" />
                      </ShadButton>
                    </ShadBadge>
                  ))}
                  <ShadInput
                    id={id}
                    value={kw}
                    onChange={(e) => setKw(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === ",") {
                        e.preventDefault();
                        addKeyword();
                      }
                    }}
                    onBlur={addKeyword}
                    placeholder={form.keywords.length ? "" : "react, typescript"}
                    className="h-7 w-auto min-w-24 flex-1 border-0 bg-transparent px-1.5 shadow-none focus-visible:ring-0"
                  />
                </div>
              </div>
            )}
          </Field>
          <Toggle
            checked={form.remoteOnly}
            onChange={(v) => setForm({ ...form, remoteOnly: v })}
            label="Remote only"
            description="Only search for remote jobs."
          />
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="City or region">
              {(id) => (
                <Input
                  id={id}
                  value={form.location}
                  onChange={(e) => setForm({ ...form, location: e.target.value })}
                  placeholder="Dhaka"
                  disabled={form.remoteOnly}
                />
              )}
            </Field>
            <Field label="Country" hint="Used by Adzuna and JSearch.">
              {(id) => (
                <Select id={id} value={form.country} onChange={(e) => setForm({ ...form, country: e.target.value })}>
                  {COUNTRIES.map(([c, n]) => (
                    <option key={c} value={c}>
                      {n}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label="Minimum yearly salary (optional)">
              {(id) => (
                <Input
                  id={id}
                  type="number"
                  min={0}
                  value={form.minSalary}
                  onChange={(e) => setForm({ ...form, minSalary: e.target.value })}
                  placeholder="40000"
                />
              )}
            </Field>
            <Field label="Currency">
              {(id) => (
                <Select id={id} value={form.salaryCurrency} onChange={(e) => setForm({ ...form, salaryCurrency: e.target.value })}>
                  {CURRENCIES.map((c) => (
                    <option key={c}>{c}</option>
                  ))}
                </Select>
              )}
            </Field>
          </div>
        </div>
      </Modal>
    </div>
  );
}
