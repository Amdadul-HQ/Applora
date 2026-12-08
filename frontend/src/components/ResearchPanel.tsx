"use client";

import clsx from "clsx";
import { AlertTriangle, ExternalLink, Lock, RefreshCw, Sparkles, ThumbsUp } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import useSWR from "swr";
import { api, errorMessage, fetcher } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { useMe } from "@/lib/hooks";
import type { Research } from "@/lib/types";
import { useToast } from "./Toast";
import { Badge, Button, Card } from "./kit";

const REC = {
  strong_apply: { label: "Strong fit: apply", tone: "good" as const },
  apply: { label: "Good fit: apply", tone: "good" as const },
  consider: { label: "Worth considering", tone: "warn" as const },
  avoid: { label: "Think twice", tone: "bad" as const },
};

export function ResearchPanel({ userJobId, initial, company }: { userJobId: string; initial: Research | null; company: string }) {
  const toast = useToast();
  const { data: me } = useMe();
  const [researchId, setResearchId] = useState<string | null>(initial?.id ?? null);
  const [busy, setBusy] = useState(false);
  const { data, mutate } = useSWR<{ research: Research }>(researchId ? `/research/${researchId}` : null, fetcher, {
    fallbackData: initial ? { research: initial } : undefined,
    refreshInterval: (d) => (d?.research.status === "pending" ? 3000 : 0),
  });
  const research = data?.research ?? null;
  const access = me?.access;
  const canResearch = Boolean(access?.ai.enabled);

  async function start(force = false) {
    setBusy(true);
    try {
      const res = await api<{ research: Research; cached: boolean }>(`/jobs/${userJobId}/research`, { body: { force } });
      setResearchId(res.research.id);
      await mutate({ research: res.research }, { revalidate: true });
      if (!res.cached) toast("info", "Researching the company. This usually takes one to two minutes.");
    } catch (err) {
      toast("bad", errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="overflow-hidden">
      <div className="flex items-center justify-between gap-3 border-b border-line bg-gradient-to-r from-night to-night-2 px-5 py-4 text-white">
        <div className="flex items-center gap-2.5">
          <Sparkles className="size-[18px] text-signal" />
          <div>
            <h3 className="text-[15px] font-semibold">AI company research</h3>
            <p className="text-xs text-white/60">News, culture, pay and a fit recommendation for {company}</p>
          </div>
        </div>
        {access?.ai.source === "own" ? <Badge tone="info">{access.ai.providerLabel}</Badge> : <Badge tone="signal">Pro</Badge>}
      </div>

      <div className="p-5">
        {!canResearch && !research ? (
          <div className="flex flex-col items-start gap-3">
            <p className="flex items-center gap-2 text-sm text-muted-foreground">
              <Lock className="size-4" />
              {me?.user.plan === "pro"
                ? "AI isn't set up on this server yet. Add your own AI key to use research now."
                : "Research needs Pro, or your own AI key (OpenAI, Gemini, Claude, GLM and more) on any plan."}
            </p>
            <div className="flex flex-wrap gap-2">
              {me?.user.plan !== "pro" && (
                <Link href="/billing">
                  <Button variant="primary" size="sm">
                    Upgrade to Pro
                  </Button>
                </Link>
              )}
              <Link href="/api-keys">
                <Button size="sm">Add my AI key</Button>
              </Link>
            </div>
          </div>
        ) : !research || research.status === "failed" ? (
          <div className="flex flex-col items-start gap-3">
            {research?.status === "failed" && <p className="text-sm text-bad">The last attempt failed: {research.error}</p>}
            <p className="text-sm text-muted-foreground">
              {access?.ai.liveSearch
                ? `${access.ai.providerLabel ?? "AI"} searches the web for recent news, reviews and salary data, then compares the company with your CV.`
                : `${access?.ai.providerLabel ?? "AI"} can't search the web, so the report comes from what the model already knows and may miss recent news.`}
            </p>
            <Button
              variant="primary"
              size="sm"
              icon={<Sparkles className="size-4" />}
              loading={busy}
              onClick={() => start(research?.status === "failed")}
            >
              Research {company}
            </Button>
          </div>
        ) : research.status === "pending" ? (
          <div className="space-y-3">
            <p className="flex items-center gap-2 text-sm text-ink-2">
              <RefreshCw className="size-4 animate-spin text-signal" /> Searching the web and reading sources…
            </p>
            <div className="skeleton h-4 w-3/4" />
            <div className="skeleton h-4 w-2/3" />
            <div className="skeleton h-4 w-1/2" />
          </div>
        ) : research.report ? (
          <Report research={research} onRefresh={() => start(true)} busy={busy} />
        ) : null}
      </div>
    </Card>
  );
}

function Report({ research, onRefresh, busy }: { research: Research; onRefresh: () => void; busy: boolean }) {
  const r = research.report!;
  const rec = REC[r.recommendation];
  const section = (title: string, body: string) =>
    body ? (
      <div>
        <h4 className="mb-1 text-[12px] font-semibold tracking-wide text-faint uppercase">{title}</h4>
        <p className="text-sm leading-relaxed text-ink-2">{body}</p>
      </div>
    ) : null;
  const list = (title: string, items: string[], icon?: React.ReactNode, tone?: string) =>
    items.length ? (
      <div>
        <h4 className="mb-1.5 text-[12px] font-semibold tracking-wide text-faint uppercase">{title}</h4>
        <ul className="space-y-1.5">
          {items.map((i) => (
            <li key={i} className={clsx("flex gap-2 text-sm leading-relaxed", tone ?? "text-ink-2")}>
              <span className="mt-1 shrink-0">{icon ?? "•"}</span>
              <span>{i}</span>
            </li>
          ))}
        </ul>
      </div>
    ) : null;

  return (
    <div className="space-y-5">
      {r.liveSearch === false && (
        <p className="rounded-lg bg-warn-soft px-3 py-2 text-xs text-warn">
          This report comes from the model&apos;s own knowledge, without a live web search, so recent news may be missing.
        </p>
      )}
      <div className="rounded-xl bg-paper p-4">
        <div className="mb-2 flex flex-wrap items-center gap-2">
          <Badge tone={rec.tone}>{rec.label}</Badge>
          <span className="text-xs text-faint">{formatDate(research.createdAt)}</span>
        </div>
        <p className="text-[14.5px] leading-relaxed text-ink">{r.summary}</p>
        <p className="mt-2 text-sm text-muted-foreground">{r.recommendationReason}</p>
      </div>
      {list("How to tailor your application", r.tailoringTips, <ThumbsUp className="size-3.5 text-good" />)}
      <div className="grid gap-5 sm:grid-cols-2">
        {section("What they do", r.whatTheyDo)}
        {section("Size and stage", r.sizeAndStage)}
        {section("Culture and reviews", r.cultureAndReviews)}
        {section("Pay", r.salaryInsights)}
        {section("Interview process", r.interviewProcess)}
        {list("Strengths", r.strengths)}
      </div>
      {list("Recent news", r.recentNews)}
      {list("Red flags", r.redFlags, <AlertTriangle className="size-3.5 text-bad" />, "text-bad")}
      {research.sources.length > 0 && (
        <div>
          <h4 className="mb-1.5 text-[12px] font-semibold tracking-wide text-faint uppercase">Sources</h4>
          <ul className="space-y-1">
            {research.sources.slice(0, 10).map((s) => (
              <li key={s.url}>
                <a
                  href={s.url}
                  target="_blank"
                  rel="noreferrer noopener"
                  className="inline-flex items-center gap-1 text-[13px] text-info hover:underline"
                >
                  <ExternalLink className="size-3" />
                  {s.title || new URL(s.url).hostname}
                </a>
              </li>
            ))}
          </ul>
        </div>
      )}
      <Button size="sm" variant="ghost" icon={<RefreshCw className="size-3.5" />} onClick={onRefresh} loading={busy}>
        Refresh research
      </Button>
    </div>
  );
}
