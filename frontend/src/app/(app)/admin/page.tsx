"use client";

import clsx from "clsx";
import { Activity, AlertTriangle, CreditCard, Gauge, RotateCw, Search, ShieldCheck, Trash2, Users } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import useSWR from "swr";
import { PaymentsTab } from "@/components/admin/PaymentsTab";
import { useConfirm } from "@/components/confirm";
import { useToast } from "@/components/Toast";
import { Badge, Button, Card, Empty, Input, LoadError, Modal, PageHeader, Select, Skeleton } from "@/components/kit";
import { Button as ShadButton } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { api, errorMessage, fetcher } from "@/lib/api";
import { formatDate, timeAgo } from "@/lib/format";
import { useMe } from "@/lib/hooks";

type Overview = {
  users: { total: number; pro: number; verified: number; signups7d: number };
  applicationsSent7d: number;
  openErrors: number;
  queues: { name: string; waiting: number; active: number; delayed: number; failed: number; prioritized: number }[];
};
type AdminUser = {
  id: string;
  email: string;
  name: string;
  plan: "free" | "pro";
  isAdmin: boolean;
  emailVerified: boolean;
  createdAt: string;
  roles: number;
  applications: number;
  platformCalls7d: number;
};
type UserDetail = {
  user: {
    id: string;
    email: string;
    name: string;
    plan: "free" | "pro";
    isAdmin: boolean;
    emailVerifiedAt: string | null;
    createdAt: string;
    stripeCustomerId: string | null;
  };
  cvs: number;
  activeSessions: number;
  usage30d: { kind: string; operation: string; keySource: string; n: number }[];
  platformCallsLeftToday: { ai: number; search: number };
};
type AppErrorRow = {
  id: string;
  source: string;
  message: string;
  stack: string | null;
  where: string | null;
  count: number;
  firstSeenAt: string;
  lastSeenAt: string;
  resolvedAt: string | null;
};
type FailedJob = {
  id: string;
  name: string;
  attemptsMade: number;
  failedReason: string | null;
  timestamp: number;
  finishedOn: number | null;
  data: unknown;
};
type Usage = {
  daily: { day: string; kind: string; keySource: string; n: number }[];
  top: { userId: string; email: string; ai: number; search: number; failed: number }[];
};
type AdminAction = {
  id: string;
  adminEmail: string;
  action: string;
  targetType: string;
  targetId: string | null;
  details: Record<string, unknown>;
  createdAt: string;
};

const TABS = [
  { id: "overview", label: "Overview", icon: Gauge },
  { id: "users", label: "Users", icon: Users },
  { id: "errors", label: "Errors", icon: AlertTriangle },
  { id: "usage", label: "Usage", icon: Activity },
  { id: "payments", label: "Payments", icon: CreditCard },
  { id: "activity", label: "Activity", icon: ShieldCheck },
] as const;
type Tab = (typeof TABS)[number]["id"];

function AdminInner() {
  const { data: me } = useMe();
  const router = useRouter();
  const params = useSearchParams();
  const tab = (params.get("tab") as Tab) ?? "overview";

  // The API answers 404 for non-admins anyway; this only avoids showing an empty frame.
  useEffect(() => {
    if (me && !me.user.isAdmin) router.replace("/dashboard");
  }, [me, router]);
  if (!me?.user.isAdmin) return <Skeleton className="h-64" />;

  return (
    <div>
      <PageHeader title="Admin" description="How Applora is running: users, background work, errors and spend on Applora's API keys." />
      <Tabs value={tab} onValueChange={(v) => router.replace(v === "overview" ? "/admin" : `/admin?tab=${v}`)} className="mb-5">
        <TabsList variant="line" className="h-auto w-full justify-start gap-1 overflow-x-auto rounded-none border-b border-line p-0">
          {TABS.map((t) => (
            <TabsTrigger
              key={t.id}
              value={t.id}
              className="flex-none gap-1.5 px-3.5 py-2.5 after:bg-signal group-data-horizontal/tabs:after:-bottom-px data-active:font-medium data-active:text-ink"
            >
              <t.icon className="size-4" /> {t.label}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
      {tab === "overview" && <OverviewTab />}
      {tab === "users" && <UsersTab />}
      {tab === "errors" && <ErrorsTab />}
      {tab === "usage" && <UsageTab />}
      {tab === "payments" && <PaymentsTab />}
      {tab === "activity" && <ActivityTab />}
    </div>
  );
}

function Stat({ label, value, tone }: { label: string; value: number | string; tone?: "bad" }) {
  return (
    <Card className="p-4">
      <div className={clsx("font-display text-[34px] leading-none", tone === "bad" && "text-bad")}>{value}</div>
      <div className="mt-1.5 text-[13px] text-muted-foreground">{label}</div>
    </Card>
  );
}

function OverviewTab() {
  const { data, error, mutate } = useSWR<Overview>("/admin/overview", fetcher, { refreshInterval: 10_000 });
  const [failedQueue, setFailedQueue] = useState<string | null>(null);
  if (!data && error) return <LoadError error={error} onRetry={() => mutate()} />;
  if (!data) return <Skeleton className="h-64" />;
  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <Stat label="Users" value={data.users.total} />
        <Stat label="On Pro" value={data.users.pro} />
        <Stat label="Sign-ups this week" value={data.users.signups7d} />
        <Stat label="Emails sent this week" value={data.applicationsSent7d} />
        <Stat label="Open errors" value={data.openErrors} tone={data.openErrors ? "bad" : undefined} />
      </div>
      <section aria-labelledby="queues-h">
        <h2 id="queues-h" className="mb-3 text-[15px] font-semibold">
          Background work
        </h2>
        <Card className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-line text-left text-xs text-muted-foreground">
                <th className="px-4 py-2.5 font-medium">Queue</th>
                <th className="px-4 py-2.5 text-right font-medium">Waiting</th>
                <th className="px-4 py-2.5 text-right font-medium">Running</th>
                <th className="px-4 py-2.5 text-right font-medium">Scheduled</th>
                <th className="px-4 py-2.5 text-right font-medium">Failed</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {data.queues.map((q) => (
                <tr key={q.name}>
                  <td className="px-4 py-2.5 font-medium">{q.name}</td>
                  <td className="px-4 py-2.5 text-right tabular-nums">{q.waiting + q.prioritized}</td>
                  <td className="px-4 py-2.5 text-right tabular-nums">{q.active}</td>
                  <td className="px-4 py-2.5 text-right tabular-nums">{q.delayed}</td>
                  <td className="px-4 py-2.5 text-right tabular-nums">
                    {q.failed ? (
                      <ShadButton variant="link" className="h-auto p-0 text-bad" onClick={() => setFailedQueue(q.name)}>
                        {q.failed}
                      </ShadButton>
                    ) : (
                      0
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      </section>
      <FailedJobsModal queue={failedQueue} onClose={() => setFailedQueue(null)} onChanged={() => mutate()} />
    </div>
  );
}

function FailedJobsModal({ queue, onClose, onChanged }: { queue: string | null; onClose: () => void; onChanged: () => void }) {
  const toast = useToast();
  const { data, mutate } = useSWR<{ items: FailedJob[] }>(queue ? `/admin/queues/${queue}/failed` : null, fetcher);
  async function act(job: FailedJob, kind: "retry" | "remove") {
    try {
      await api(`/admin/queues/${queue}/jobs/${encodeURIComponent(job.id)}${kind === "retry" ? "/retry" : ""}`, {
        method: kind === "retry" ? "POST" : "DELETE",
      });
      toast("good", kind === "retry" ? "Queued again." : "Removed.");
      await mutate();
      onChanged();
    } catch (err) {
      toast("bad", errorMessage(err));
    }
  }
  return (
    <Modal
      open={!!queue}
      onClose={onClose}
      wide
      title={`Failed jobs: ${queue ?? ""}`}
      description="The latest 50. Retrying runs the job again with the same data."
      footer={<Button onClick={onClose}>Close</Button>}
    >
      {!data ? (
        <Skeleton className="h-40" />
      ) : data.items.length === 0 ? (
        <p className="text-sm text-muted-foreground">No failed jobs.</p>
      ) : (
        <ul className="divide-y divide-line">
          {data.items.map((j) => (
            <li key={j.id} className="py-3">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="font-mono text-[12.5px] break-all text-ink">{j.id}</div>
                  <div className="mt-0.5 text-xs text-muted-foreground">
                    {j.name} · {j.attemptsMade} attempt{j.attemptsMade === 1 ? "" : "s"} ·{" "}
                    {j.finishedOn ? timeAgo(new Date(j.finishedOn).toISOString()) : ""}
                  </div>
                  {j.failedReason && <p className="mt-1 text-xs text-bad">{j.failedReason}</p>}
                </div>
                <div className="flex shrink-0 gap-1.5">
                  <Button size="sm" icon={<RotateCw className="size-3.5" />} onClick={() => act(j, "retry")}>
                    Retry
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="text-bad"
                    icon={<Trash2 className="size-3.5" />}
                    onClick={() => act(j, "remove")}
                    aria-label="Remove job"
                  />
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}

function UsersTab() {
  const [q, setQ] = useState("");
  const [term, setTerm] = useState("");
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => {
    const t = setTimeout(() => {
      setTerm(q.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(t);
  }, [q]);
  const { data, error, mutate } = useSWR<{ items: AdminUser[]; total: number; pageSize: number }>(
    `/admin/users?page=${page}${term ? `&q=${encodeURIComponent(term)}` : ""}`,
    fetcher,
    { keepPreviousData: true },
  );
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  return (
    <div>
      <div className="relative mb-4 max-w-sm">
        <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          aria-label="Search users"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search by email or name"
          className="pl-9"
        />
      </div>
      {!data && error ? (
        <LoadError error={error} onRetry={() => mutate()} />
      ) : !data ? (
        <Skeleton className="h-64" />
      ) : data.items.length === 0 ? (
        <Empty icon={<Users className="size-5" />} title="No users match" />
      ) : (
        <Card className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-line text-left text-xs text-muted-foreground">
                <th className="px-4 py-2.5 font-medium">User</th>
                <th className="px-4 py-2.5 font-medium">Plan</th>
                <th className="px-4 py-2.5 text-right font-medium">Roles</th>
                <th className="px-4 py-2.5 text-right font-medium">Applications</th>
                <th className="px-4 py-2.5 text-right font-medium" title="Calls on Applora's keys in the last 7 days">
                  Paid calls (7d)
                </th>
                <th className="px-4 py-2.5 font-medium">Joined</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {data.items.map((u) => (
                <tr key={u.id} className="hover:bg-paper/60">
                  <td className="px-4 py-2.5">
                    <ShadButton variant="link" className="h-auto p-0 text-left font-medium text-ink" onClick={() => setOpen(u.id)}>
                      {u.email}
                    </ShadButton>
                    <div className="text-xs text-muted-foreground">
                      {u.name}
                      {!u.emailVerified && " · email not confirmed"}
                      {u.isAdmin && " · admin"}
                    </div>
                  </td>
                  <td className="px-4 py-2.5">
                    <Badge tone={u.plan === "pro" ? "signal" : "neutral"}>{u.plan === "pro" ? "Pro" : "Free"}</Badge>
                  </td>
                  <td className="px-4 py-2.5 text-right tabular-nums">{u.roles}</td>
                  <td className="px-4 py-2.5 text-right tabular-nums">{u.applications}</td>
                  <td className="px-4 py-2.5 text-right tabular-nums">{u.platformCalls7d}</td>
                  <td className="px-4 py-2.5 text-muted-foreground">{formatDate(u.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
      {data && data.total > data.pageSize && (
        <nav aria-label="Pages" className="mt-4 flex items-center justify-between text-sm text-muted-foreground">
          <span>
            Page {page} of {pages} · {data.total} users
          </span>
          <div className="flex gap-2">
            <Button size="sm" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
              Previous
            </Button>
            <Button size="sm" disabled={page >= pages} onClick={() => setPage((p) => p + 1)}>
              Next
            </Button>
          </div>
        </nav>
      )}
      <UserModal id={open} onClose={() => setOpen(null)} onChanged={() => mutate()} />
    </div>
  );
}

function UserModal({ id, onClose, onChanged }: { id: string | null; onClose: () => void; onChanged: () => void }) {
  const toast = useToast();
  const confirm = useConfirm();
  const { data, mutate } = useSWR<UserDetail>(id ? `/admin/users/${id}` : null, fetcher);
  const [busy, setBusy] = useState<string | null>(null);
  async function run(key: string, fn: () => Promise<unknown>, done: string) {
    setBusy(key);
    try {
      await fn();
      toast("good", done);
      await mutate();
      onChanged();
    } catch (err) {
      toast("bad", errorMessage(err));
    } finally {
      setBusy(null);
    }
  }
  const u = data?.user;
  return (
    <Modal
      open={!!id}
      onClose={onClose}
      wide
      title={u?.email ?? "User"}
      description={u ? `${u.name} · joined ${formatDate(u.createdAt)}` : undefined}
      footer={<Button onClick={onClose}>Close</Button>}
    >
      {!data || !u ? (
        <Skeleton className="h-48" />
      ) : (
        <div className="space-y-5 text-sm">
          <dl className="grid grid-cols-2 gap-x-6 gap-y-2 sm:grid-cols-3">
            <div>
              <dt className="text-xs text-muted-foreground">Email</dt>
              <dd>{u.emailVerifiedAt ? `Confirmed ${formatDate(u.emailVerifiedAt)}` : "Not confirmed"}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Signed in on</dt>
              <dd>
                {data.activeSessions} device{data.activeSessions === 1 ? "" : "s"}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">CVs</dt>
              <dd>{data.cvs}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">AI calls left today</dt>
              <dd>{data.platformCallsLeftToday.ai}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Searches left today</dt>
              <dd>{data.platformCallsLeftToday.search}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Stripe customer</dt>
              <dd className="truncate">{u.stripeCustomerId ?? "None"}</dd>
            </div>
          </dl>

          <div>
            <h3 className="mb-2 text-[13px] font-semibold">Paid API calls, last 30 days</h3>
            {data.usage30d.length === 0 ? (
              <p className="text-muted-foreground">None.</p>
            ) : (
              <ul className="space-y-1">
                {data.usage30d.map((r) => (
                  <li key={`${r.kind}-${r.operation}-${r.keySource}`} className="flex justify-between gap-3">
                    <span>
                      {r.kind === "ai" ? "AI" : "Search"}: {r.operation.replace(/_/g, " ")}
                      <span className="text-muted-foreground"> · {r.keySource === "own" ? "their key" : "Applora's key"}</span>
                    </span>
                    <span className="tabular-nums">{r.n}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="flex flex-wrap items-end gap-3 border-t border-line pt-4">
            <label className="flex flex-col gap-1 text-xs text-muted-foreground">
              Plan
              <Select
                value={u.plan}
                disabled={busy === "plan"}
                onChange={(e) =>
                  run("plan", () => api(`/admin/users/${u.id}`, { method: "PATCH", body: { plan: e.target.value } }), "Plan changed.")
                }
              >
                <option value="free">Free</option>
                <option value="pro">Pro</option>
              </Select>
            </label>
            <Button
              loading={busy === "admin"}
              onClick={() =>
                run(
                  "admin",
                  () => api(`/admin/users/${u.id}`, { method: "PATCH", body: { isAdmin: !u.isAdmin } }),
                  u.isAdmin ? "Admin access removed." : "Admin access given.",
                )
              }
            >
              {u.isAdmin ? "Remove admin access" : "Make admin"}
            </Button>
            <Button
              variant="ghost"
              className="text-bad"
              loading={busy === "signout"}
              onClick={async () => {
                const ok = await confirm({
                  title: `Sign ${u.email} out everywhere?`,
                  description: "Every device they're signed in on is signed out. Their data isn't changed.",
                  confirmLabel: "Sign out everywhere",
                  destructive: true,
                });
                if (ok) await run("signout", () => api(`/admin/users/${u.id}/sign-out`, { method: "POST" }), "Signed out everywhere.");
              }}
            >
              Sign out everywhere
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">
            Plan changes here don&apos;t touch Stripe. Use them for comps and corrections. Every change is recorded under Activity.
          </p>
        </div>
      )}
    </Modal>
  );
}

function ErrorsTab() {
  const toast = useToast();
  const [status, setStatus] = useState<"open" | "resolved" | "all">("open");
  const [expanded, setExpanded] = useState<string | null>(null);
  const { data, error, mutate } = useSWR<{ items: AppErrorRow[] }>(`/admin/errors?status=${status}`, fetcher);
  async function setResolved(e: AppErrorRow, resolved: boolean) {
    try {
      await api(`/admin/errors/${e.id}`, { method: "PATCH", body: { resolved } });
      await mutate();
    } catch (err) {
      toast("bad", errorMessage(err));
    }
  }
  return (
    <div>
      <Select aria-label="Which errors" value={status} onChange={(e) => setStatus(e.target.value as typeof status)} className="mb-4 w-auto">
        <option value="open">Open</option>
        <option value="resolved">Resolved</option>
        <option value="all">All</option>
      </Select>
      {!data && error ? (
        <LoadError error={error} onRetry={() => mutate()} />
      ) : !data ? (
        <Skeleton className="h-64" />
      ) : data.items.length === 0 ? (
        <Empty
          icon={<AlertTriangle className="size-5" />}
          title={status === "open" ? "No open errors" : "Nothing here"}
          description="Server errors, failed background jobs and browser crashes appear here, grouped."
        />
      ) : (
        <Card className="overflow-hidden">
          <ul className="divide-y divide-line">
            {data.items.map((e) => (
              <li key={e.id} className="px-4 py-3">
                <div className="flex flex-wrap items-start gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge tone={e.source === "web" ? "info" : e.source === "worker" ? "warn" : "bad"}>{e.source}</Badge>
                      {e.where && <span className="font-mono text-xs text-muted-foreground">{e.where}</span>}
                    </div>
                    <p className="mt-1 text-sm break-words text-ink">{e.message}</p>
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      {e.count} time{e.count === 1 ? "" : "s"} · last {timeAgo(e.lastSeenAt)} · first {formatDate(e.firstSeenAt)}
                    </p>
                    {e.stack && (
                      <ShadButton
                        variant="link"
                        size="sm"
                        className="h-auto p-0 text-xs"
                        onClick={() => setExpanded(expanded === e.id ? null : e.id)}
                      >
                        {expanded === e.id ? "Hide details" : "Show details"}
                      </ShadButton>
                    )}
                    {expanded === e.id && (
                      <pre className="mt-2 max-h-64 overflow-auto rounded-lg bg-paper p-3 text-[11.5px] leading-relaxed whitespace-pre-wrap">
                        {e.stack}
                      </pre>
                    )}
                  </div>
                  <Button size="sm" onClick={() => setResolved(e, !e.resolvedAt)}>
                    {e.resolvedAt ? "Reopen" : "Mark resolved"}
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}

function UsageTab() {
  const { data, error, mutate } = useSWR<Usage>("/admin/usage", fetcher);
  if (!data && error) return <LoadError error={error} onRetry={() => mutate()} />;
  if (!data) return <Skeleton className="h-64" />;
  const days = [...new Set(data.daily.map((d) => d.day))];
  const cell = (day: string, kind: string, keySource: string) =>
    data.daily.find((d) => d.day === day && d.kind === kind && d.keySource === keySource)?.n ?? 0;
  return (
    <div className="space-y-6">
      <section aria-labelledby="daily-h">
        <h2 id="daily-h" className="mb-1 text-[15px] font-semibold">
          Paid API calls per day
        </h2>
        <p className="mb-3 text-sm text-muted-foreground">
          Calls on Applora&apos;s keys cost Applora; calls on users&apos; own keys cost them.
        </p>
        {days.length === 0 ? (
          <p className="text-sm text-muted-foreground">No calls in the last 14 days.</p>
        ) : (
          <Card className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-line text-left text-xs text-muted-foreground">
                  <th className="px-4 py-2.5 font-medium">Day</th>
                  <th className="px-4 py-2.5 text-right font-medium">AI, Applora&apos;s key</th>
                  <th className="px-4 py-2.5 text-right font-medium">AI, own keys</th>
                  <th className="px-4 py-2.5 text-right font-medium">Search, Applora&apos;s keys</th>
                  <th className="px-4 py-2.5 text-right font-medium">Search, own keys</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {days.map((d) => (
                  <tr key={d}>
                    <td className="px-4 py-2.5">{d}</td>
                    <td className="px-4 py-2.5 text-right tabular-nums">{cell(d, "ai", "platform")}</td>
                    <td className="px-4 py-2.5 text-right tabular-nums">{cell(d, "ai", "own")}</td>
                    <td className="px-4 py-2.5 text-right tabular-nums">{cell(d, "search", "platform")}</td>
                    <td className="px-4 py-2.5 text-right tabular-nums">{cell(d, "search", "own")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        )}
      </section>
      <section aria-labelledby="top-h">
        <h2 id="top-h" className="mb-3 text-[15px] font-semibold">
          Most calls on Applora&apos;s keys, last 7 days
        </h2>
        {data.top.length === 0 ? (
          <p className="text-sm text-muted-foreground">None.</p>
        ) : (
          <Card className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-line text-left text-xs text-muted-foreground">
                  <th className="px-4 py-2.5 font-medium">User</th>
                  <th className="px-4 py-2.5 text-right font-medium">AI</th>
                  <th className="px-4 py-2.5 text-right font-medium">Search</th>
                  <th className="px-4 py-2.5 text-right font-medium">Failed</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {data.top.map((t) => (
                  <tr key={t.userId}>
                    <td className="px-4 py-2.5">{t.email}</td>
                    <td className="px-4 py-2.5 text-right tabular-nums">{t.ai}</td>
                    <td className="px-4 py-2.5 text-right tabular-nums">{t.search}</td>
                    <td className="px-4 py-2.5 text-right tabular-nums">{t.failed}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        )}
      </section>
    </div>
  );
}

const ACTION_LABEL: Record<string, string> = {
  update_user: "Changed a user",
  sign_out_everywhere: "Signed a user out everywhere",
  retry_job: "Retried a job",
  remove_job: "Removed a job",
  resolve_error: "Resolved an error",
  reopen_error: "Reopened an error",
};

function ActivityTab() {
  const { data, error, mutate } = useSWR<{ items: AdminAction[] }>("/admin/actions", fetcher);
  if (!data && error) return <LoadError error={error} onRetry={() => mutate()} />;
  if (!data) return <Skeleton className="h-64" />;
  if (data.items.length === 0)
    return (
      <Empty
        icon={<ShieldCheck className="size-5" />}
        title="No admin changes yet"
        description="Every change made from these pages is listed here."
      />
    );
  return (
    <Card className="overflow-hidden">
      <ul className="divide-y divide-line">
        {data.items.map((a) => (
          <li key={a.id} className="px-4 py-3 text-sm">
            <div className="flex flex-wrap justify-between gap-2">
              <span className="font-medium text-ink">{ACTION_LABEL[a.action] ?? a.action}</span>
              <time className="text-xs text-muted-foreground" dateTime={a.createdAt}>
                {timeAgo(a.createdAt)}
              </time>
            </div>
            <div className="mt-0.5 text-xs text-muted-foreground">
              By {a.adminEmail}
              {Object.keys(a.details).length > 0 &&
                ` · ${Object.entries(a.details)
                  .map(([k, v]) => `${k}: ${String(v)}`)
                  .join(", ")}`}
            </div>
          </li>
        ))}
      </ul>
    </Card>
  );
}

export default function AdminPage() {
  return (
    <Suspense>
      <AdminInner />
    </Suspense>
  );
}
