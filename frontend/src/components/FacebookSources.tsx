"use client";

import { CalendarClock, Check, Copy, ExternalLink, FlaskConical, Mail, RefreshCw, Trash2 } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import useSWR from "swr";
import { api, errorMessage, fetcher } from "@/lib/api";
import { deadlineInfo, timeAgo } from "@/lib/format";
import { FacebookLogo } from "./brand-icons";
import { useConfirm } from "./confirm";
import { Badge, Button, Field, Input, LoadError, Modal, Skeleton, Textarea } from "./kit";
import { useToast } from "./Toast";
import { Button as ShadButton } from "./ui/button";
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemSeparator, ItemTitle } from "./ui/item";
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip";

type Verdict = "added" | "not_hiring" | "no_match" | "expired" | "scam" | "duplicate" | "error";
type FacebookData = {
  pages: {
    available: boolean;
    limit: number;
    items: { id: string; name: string; url: string; lastFetchedAt: string | null; lastError: string | null; waitingForApproval: boolean }[];
  };
  email: { address: string | null; live: boolean; canSendTest: boolean; needsVerification?: boolean };
  recent: {
    id: string;
    channel: "facebook_page" | "facebook_email";
    sourceName: string | null;
    excerpt: string;
    url: string | null;
    verdict: Verdict;
    reason: string | null;
    title: string | null;
    deadline: string | null;
    createdAt: string;
    userJobId: string | null;
  }[];
};
type Summary = { checked: number; added: number; skipped: Record<string, number>; error?: string };

const VERDICT: Record<Verdict, { label: string; tone: "good" | "neutral" | "warn" | "bad" }> = {
  added: { label: "Added as a job", tone: "good" },
  not_hiring: { label: "Not a job post", tone: "neutral" },
  no_match: { label: "Not for your roles", tone: "neutral" },
  expired: { label: "Deadline passed", tone: "warn" },
  scam: { label: "Possible scam", tone: "bad" },
  duplicate: { label: "Already seen", tone: "neutral" },
  error: { label: "Couldn't check", tone: "bad" },
};

/** "Checked 3 posts. Added 1 job. Skipped 1 not a job post and 1 past its deadline." */
function describe(s: Summary) {
  if (s.error) return s.error;
  if (s.checked === 0) return "No new posts since the last check.";
  const labels: Record<string, string> = {
    not_hiring: "not a job post",
    no_match: "not for your roles",
    expired: "past its deadline",
    scam: "possible scam",
    duplicate: "already seen",
  };
  const skipped = Object.entries(s.skipped).map(([k, n]) => `${n} ${labels[k] ?? k}`);
  return `Checked ${s.checked} ${s.checked === 1 ? "post" : "posts"}. Added ${s.added} ${s.added === 1 ? "job" : "jobs"}.${skipped.length ? ` Skipped ${skipped.join(", ")}.` : ""}`;
}

export function FacebookSources() {
  const toast = useToast();
  const confirm = useConfirm();
  const { data, mutate, error: loadError } = useSWR<FacebookData>("/facebook", fetcher);
  const [pageUrl, setPageUrl] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [testOpen, setTestOpen] = useState(false);
  const [testText, setTestText] = useState("");
  const [testGroup, setTestGroup] = useState("");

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

  const addPage = () =>
    run("add", async () => {
      const res = await api<{ page: { name: string; lastError: string | null } }>("/facebook/pages", { body: { url: pageUrl } });
      toast(
        res.page.lastError ? "info" : "good",
        res.page.lastError
          ? `Saved ${res.page.name}. It will be read once Meta approves the app.`
          : `Following ${res.page.name}. Its posts are being checked now.`,
      );
      setPageUrl("");
      await mutate();
    });

  const checkPage = (id: string, name: string) =>
    run(`fetch-${id}`, async () => {
      const s = await api<Summary>(`/facebook/pages/${id}/fetch`, { method: "POST" });
      toast(s.error ? "bad" : s.added ? "good" : "info", `${name}: ${describe(s)}`);
      await mutate();
    });

  const removePage = async (id: string, name: string) => {
    const ok = await confirm({
      title: `Stop following ${name}?`,
      description: "Applora stops checking this Page. Jobs it already added stay in your list.",
      confirmLabel: "Stop following",
      destructive: true,
    });
    if (ok)
      await run(`del-${id}`, async () => {
        await api(`/facebook/pages/${id}`, { method: "DELETE" });
        await mutate();
      });
  };

  const sendTest = () =>
    run("test", async () => {
      const s = await api<Summary>("/facebook/email/test", { body: { text: testText, groupName: testGroup || undefined } });
      toast(s.added ? "good" : "info", describe(s));
      setTestOpen(false);
      setTestText("");
      await mutate();
    });

  async function copyAddress() {
    if (!data?.email.address) return;
    await navigator.clipboard.writeText(data.email.address);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  if (!data && loadError) return <LoadError error={loadError} onRetry={() => mutate()} />;
  if (!data) return <Skeleton className="h-96" />;
  const atLimit = data.pages.items.length >= data.pages.limit;

  return (
    <div className="space-y-4">
      {/* -------------------------------------------------------- pages */}
      <div className="overflow-hidden rounded-[var(--radius-card)] border border-line bg-card shadow-[var(--shadow-card)]">
        <div className="border-b border-line px-5 py-4">
          <h3 className="flex items-center gap-2 text-[15px] font-semibold text-ink">
            <FacebookLogo className="size-4" /> Pages you follow
          </h3>
          <p className="mt-0.5 text-sm text-muted-foreground">
            Job boards, recruiters and company Pages. Applora reads their new posts every few hours.
          </p>
        </div>

        {!data.pages.available ? (
          <p className="px-5 py-4 text-sm text-muted-foreground">
            Following Pages isn&apos;t set up on this server yet. It needs a Facebook app with Meta&apos;s Page Public Content Access
            approval.
          </p>
        ) : (
          <>
            {data.pages.items.length > 0 && (
              <ItemGroup>
                {data.pages.items.map((p, i) => (
                  <div key={p.id}>
                    {i > 0 && <ItemSeparator className="my-0" />}
                    <Item className="flex-wrap rounded-none px-5 py-3 sm:flex-nowrap">
                      <ItemContent className="min-w-0">
                        <ItemTitle>
                          <a href={p.url} target="_blank" rel="noreferrer noopener" className="truncate hover:underline">
                            {p.name}
                          </a>
                          {p.waitingForApproval && <Badge tone="warn">Waiting for Meta</Badge>}
                        </ItemTitle>
                        <ItemDescription className="line-clamp-none text-[13px]">
                          {p.waitingForApproval ? (
                            "Saved. Applora can read it once Meta approves the app."
                          ) : p.lastError ? (
                            <span className="text-bad">{p.lastError}</span>
                          ) : p.lastFetchedAt ? (
                            `Checked ${timeAgo(p.lastFetchedAt)}`
                          ) : (
                            "Not checked yet"
                          )}
                        </ItemDescription>
                      </ItemContent>
                      <ItemActions className="ml-auto w-full justify-end gap-1.5 sm:w-auto">
                        <Button
                          size="sm"
                          icon={<RefreshCw className="size-3.5" />}
                          loading={busy === `fetch-${p.id}`}
                          onClick={() => checkPage(p.id, p.name)}
                        >
                          Check now
                        </Button>
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <ShadButton
                              variant="ghost"
                              size="icon-sm"
                              className="text-bad hover:bg-bad-soft hover:text-bad"
                              aria-label={`Stop following ${p.name}`}
                              onClick={() => removePage(p.id, p.name)}
                            >
                              <Trash2 className="size-3.5" />
                            </ShadButton>
                          </TooltipTrigger>
                          <TooltipContent>Stop following</TooltipContent>
                        </Tooltip>
                      </ItemActions>
                    </Item>
                  </div>
                ))}
              </ItemGroup>
            )}
            <form
              className="flex flex-col gap-2 border-t border-line bg-paper/60 px-5 py-3.5 sm:flex-row"
              onSubmit={(e) => {
                e.preventDefault();
                if (pageUrl.trim()) void addPage();
              }}
            >
              <Input
                value={pageUrl}
                onChange={(e) => setPageUrl(e.target.value)}
                placeholder="https://www.facebook.com/BdjobsOfficial"
                aria-label="Facebook Page link"
                disabled={atLimit}
              />
              <Button type="submit" variant="primary" loading={busy === "add"} disabled={!pageUrl.trim() || atLimit} className="shrink-0">
                Follow Page
              </Button>
            </form>
            {atLimit && (
              <p className="px-5 pb-3.5 text-xs text-muted-foreground">
                You&apos;re following {data.pages.limit} Pages, the most your plan allows.
              </p>
            )}
          </>
        )}
      </div>

      {/* -------------------------------------------------------- groups by email */}
      <div className="overflow-hidden rounded-[var(--radius-card)] border border-line bg-card shadow-[var(--shadow-card)]">
        <div className="border-b border-line px-5 py-4">
          <h3 className="flex items-center gap-2 text-[15px] font-semibold text-ink">
            <Mail className="size-4 text-ink-2" /> Groups, by email
          </h3>
          <p className="mt-0.5 text-sm text-muted-foreground">
            Meta doesn&apos;t let apps read groups. Facebook can email you each new group post instead, and you forward those emails to
            Applora.
          </p>
        </div>
        <div className="space-y-4 px-5 py-4">
          {data.email.address ? (
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
              <code className="min-w-0 flex-1 truncate rounded-lg border border-line bg-paper px-3 py-2 font-mono text-[13px] text-ink">
                {data.email.address}
              </code>
              <Button icon={copied ? <Check className="size-4 text-good" /> : <Copy className="size-4" />} onClick={copyAddress}>
                {copied ? "Copied" : "Copy address"}
              </Button>
            </div>
          ) : data.email.needsVerification ? (
            <p className="rounded-lg bg-warn-soft px-3 py-2 text-sm text-[#7a4c06]">
              Confirm your email address to get your forwarding address. The link is in the email we sent when you signed up.
            </p>
          ) : null}
          {!data.email.live && (
            <p className="text-xs text-muted-foreground">
              This server isn&apos;t receiving email yet, so forwarded posts won&apos;t arrive until an inbound mail service is connected.
              {data.email.canSendTest ? " You can still try the checker with a sample post." : ""}
            </p>
          )}
          <ol className="space-y-2.5 text-sm text-ink-2">
            <li className="flex gap-3">
              <span className="grid size-6 shrink-0 place-items-center rounded-full bg-paper text-xs font-semibold text-ink ring-1 ring-line">
                1
              </span>
              <span>
                In each job group on Facebook, open <span className="font-medium text-ink">Notifications</span> and choose{" "}
                <span className="font-medium text-ink">All posts</span>. Then turn on email for group posts in your Facebook notification
                settings.
              </span>
            </li>
            <li className="flex gap-3">
              <span className="grid size-6 shrink-0 place-items-center rounded-full bg-paper text-xs font-semibold text-ink ring-1 ring-line">
                2
              </span>
              <span>
                In Gmail, create a filter for mail from{" "}
                <code className="rounded bg-paper px-1 font-mono text-[12.5px]">facebookmail.com</code> and forward it to the address above.
                Outlook and most mail apps have the same option.
              </span>
            </li>
            <li className="flex gap-3">
              <span className="grid size-6 shrink-0 place-items-center rounded-full bg-paper text-xs font-semibold text-ink ring-1 ring-line">
                3
              </span>
              <span>
                Each forwarded post is checked within a minute. Real openings for your roles appear under Jobs, with their deadline.
              </span>
            </li>
          </ol>
          {data.email.canSendTest && (
            <Button variant="ghost" size="sm" icon={<FlaskConical className="size-3.5" />} onClick={() => setTestOpen(true)}>
              Try a sample post
            </Button>
          )}
        </div>
      </div>

      {/* -------------------------------------------------------- recent posts */}
      <div className="overflow-hidden rounded-[var(--radius-card)] border border-line bg-card shadow-[var(--shadow-card)]">
        <div className="border-b border-line px-5 py-4">
          <h3 className="text-[15px] font-semibold text-ink">Recently checked posts</h3>
          <p className="mt-0.5 text-sm text-muted-foreground">Every post Applora looked at, and why it was or wasn&apos;t added.</p>
        </div>
        {data.recent.length === 0 ? (
          <p className="px-5 py-4 text-sm text-muted-foreground">Nothing checked yet.</p>
        ) : (
          <ItemGroup>
            {data.recent.map((r, i) => {
              const v = VERDICT[r.verdict];
              const dl = deadlineInfo(r.deadline);
              return (
                <div key={r.id}>
                  {i > 0 && <ItemSeparator className="my-0" />}
                  <Item className="flex-wrap items-start rounded-none px-5 py-3 sm:flex-nowrap">
                    <ItemContent className="min-w-0">
                      <ItemTitle className="flex flex-wrap items-center gap-2">
                        <Badge tone={v.tone}>{v.label}</Badge>
                        <span className="truncate">{r.title || r.sourceName || "Facebook post"}</span>
                      </ItemTitle>
                      <ItemDescription className="line-clamp-2 text-[13px]">{r.reason || r.excerpt}</ItemDescription>
                      <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-faint">
                        <span>
                          {r.sourceName ?? "Facebook"}, {r.channel === "facebook_page" ? "Page" : "group email"}
                        </span>
                        <span>{timeAgo(r.createdAt)}</span>
                        {dl && (
                          <span className="inline-flex items-center gap-1">
                            <CalendarClock className="size-3" /> {dl.label}
                          </span>
                        )}
                      </div>
                    </ItemContent>
                    <ItemActions className="ml-auto w-full justify-end gap-1.5 sm:w-auto">
                      {r.userJobId && (
                        <ShadButton variant="outline" size="sm" asChild>
                          <Link href={`/jobs/${r.userJobId}`}>Open job</Link>
                        </ShadButton>
                      )}
                      {r.url && (
                        <ShadButton variant="ghost" size="sm" asChild>
                          <a href={r.url} target="_blank" rel="noreferrer noopener">
                            Post <ExternalLink className="size-3" />
                          </a>
                        </ShadButton>
                      )}
                    </ItemActions>
                  </Item>
                </div>
              );
            })}
          </ItemGroup>
        )}
      </div>

      <Modal
        open={testOpen}
        onClose={() => setTestOpen(false)}
        title="Try a sample group post"
        description="Runs a post through the same checks as a forwarded Facebook email. Development only."
        footer={
          <>
            <Button variant="ghost" onClick={() => setTestOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" form="fb-test-form" variant="primary" loading={busy === "test"} disabled={testText.trim().length < 20}>
              Check post
            </Button>
          </>
        }
      >
        <form
          id="fb-test-form"
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (testText.trim().length >= 20) void sendTest();
          }}
        >
          <Field label="Group name">
            {(id) => <Input id={id} value={testGroup} onChange={(e) => setTestGroup(e.target.value)} placeholder="Dhaka IT Jobs" />}
          </Field>
          <Field label="Post text">
            {(id) => (
              <Textarea
                id={id}
                rows={7}
                value={testText}
                onChange={(e) => setTestText(e.target.value)}
                placeholder={
                  "We're hiring a Frontend Developer (React).\nSalary 60,000 BDT a month.\nDeadline: 30 November 2026.\nSend CV to jobs@company.com"
                }
                autoFocus
              />
            )}
          </Field>
        </form>
      </Modal>
    </div>
  );
}
