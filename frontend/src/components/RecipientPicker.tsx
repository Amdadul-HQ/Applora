"use client";

import clsx from "clsx";
import { ExternalLink, Search } from "lucide-react";
import { useEffect, useState } from "react";
import useSWR from "swr";
import { useToast } from "@/components/Toast";
import { Badge, Button, Input } from "@/components/kit";
import { api, errorMessage, fetcher } from "@/lib/api";
import { EMAIL_KIND_LABEL as KIND_LABEL, timeAgo } from "@/lib/format";
import type { EmailCandidate, EmailFinderResult, EmailSource } from "@/lib/types";

const KIND_TONE = { recruiter: "good", company: "info", person: "neutral" } as const;
const SOURCE_LABEL: Record<EmailSource, string> = {
  post: "In the job post",
  contacts: "Your contacts",
  google: "Found on Google",
  guess: "Guessed, not confirmed",
};

/** The addresses found for a job, from GET /jobs/:id/emails, with a way to search Google for more. */
export function useJobEmails(userJobId: string) {
  return useSWR<EmailFinderResult>(`/jobs/${userJobId}/emails`, fetcher);
}

/**
 * Lets the user pick who receives the application: the recruiter (chosen by default when found), the company's inbox,
 * or an address they type. Calls onChange with the chosen address, or "" when none is chosen yet.
 */
export function RecipientPicker({ userJobId, value, onChange }: { userJobId: string; value: string; onChange: (email: string) => void }) {
  const toast = useToast();
  const { data, mutate } = useJobEmails(userJobId);
  const [searching, setSearching] = useState(false);
  const [custom, setCustom] = useState("");
  const [mode, setMode] = useState<"found" | "custom">("found");

  // Start on the recommended address, and move to a better one when a search finds it, unless the user chose already.
  const [touched, setTouched] = useState(false);
  useEffect(() => {
    if (!touched && data?.recommended && mode === "found") onChange(data.recommended);
  }, [data?.recommended]); // eslint-disable-line react-hooks/exhaustive-deps

  async function search() {
    setSearching(true);
    try {
      const res = await api<EmailFinderResult>(`/jobs/${userJobId}/emails/search`, { method: "POST" });
      await mutate(res, { revalidate: false });
      const recruiter = res.candidates.find((c) => c.kind === "recruiter");
      toast(
        recruiter ? "good" : "info",
        recruiter
          ? `Found the recruiter: ${recruiter.email}`
          : res.recommended
            ? "No recruiter address found. The company's address is selected."
            : "No confirmed address found. Pick a guess or type one.",
      );
    } catch (err) {
      toast("bad", errorMessage(err));
    } finally {
      setSearching(false);
    }
  }

  const pick = (email: string) => {
    setTouched(true);
    setMode("found");
    onChange(email);
  };

  if (!data) return <div className="h-16 animate-pulse rounded-lg bg-paper" />;

  return (
    <div className="space-y-2" role="radiogroup" aria-label="Send the application to">
      <div className="text-sm font-medium text-ink-2">Send to</div>
      {data.candidates.map((c) => (
        <CandidateRow key={c.email} c={c} selected={mode === "found" && value === c.email} onSelect={() => pick(c.email)} />
      ))}

      <label
        className={clsx(
          "flex cursor-pointer items-start gap-2.5 rounded-lg border p-2.5",
          mode === "custom" ? "border-ink bg-paper" : "border-line",
        )}
      >
        <input
          type="radio"
          className="mt-1"
          checked={mode === "custom"}
          onChange={() => {
            setTouched(true);
            setMode("custom");
            onChange(custom);
          }}
        />
        <div className="min-w-0 flex-1 space-y-1.5">
          <div className="text-sm">Another address</div>
          {mode === "custom" && (
            <Input
              type="email"
              value={custom}
              placeholder="recruiter@company.com"
              autoFocus
              onChange={(e) => {
                setCustom(e.target.value);
                onChange(e.target.value.trim());
              }}
            />
          )}
        </div>
      </label>

      {data.canSearch && (
        <div className="flex items-center justify-between gap-2 pt-1">
          <span className="text-xs text-muted-foreground">
            {data.searchedAt ? `Searched Google ${timeAgo(data.searchedAt)}` : "Not searched on Google yet"}
          </span>
          <Button size="sm" variant="ghost" icon={<Search className="size-4" />} loading={searching} onClick={search}>
            {data.searchedAt ? "Search again" : "Find recruiter email"}
          </Button>
        </div>
      )}
      {!data.canSearch && data.candidates.length === 0 && (
        <p className="text-xs text-muted-foreground">No address found. Type the recruiter&apos;s address above.</p>
      )}
    </div>
  );
}

function CandidateRow({ c, selected, onSelect }: { c: EmailCandidate; selected: boolean; onSelect: () => void }) {
  return (
    <label
      className={clsx("flex cursor-pointer items-start gap-2.5 rounded-lg border p-2.5", selected ? "border-ink bg-paper" : "border-line")}
      title={c.note ?? undefined}
    >
      <input type="radio" className="mt-1" checked={selected} onChange={onSelect} />
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm font-medium text-ink">{c.email}</div>
        <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
          <Badge tone={c.source === "guess" ? "warn" : KIND_TONE[c.kind]}>{KIND_LABEL[c.kind]}</Badge>
          {c.name && <span>{c.name}</span>}
          <span>{SOURCE_LABEL[c.source]}</span>
          {c.url && (
            <a href={c.url} target="_blank" rel="noreferrer noopener" className="inline-flex items-center hover:text-ink" aria-label="Where it was found">
              <ExternalLink className="size-3" />
            </a>
          )}
        </div>
      </div>
    </label>
  );
}
