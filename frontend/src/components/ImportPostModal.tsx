"use client";

import { Sparkles } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import useSWR from "swr";
import { api, errorMessage, fetcher } from "@/lib/api";
import type { Role } from "@/lib/types";
import { useToast } from "./Toast";
import { Button, Field, Input, Modal, Select, Textarea, Toggle } from "./kit";

type Parsed = {
  isJobPost: boolean;
  title: string;
  company: string;
  location: string | null;
  remote: boolean;
  description: string;
  applyEmail: string | null;
  applyUrl: string | null;
  salaryText: string | null;
  deadline?: string | null;
};

/** Paste a hiring post from Facebook, Instagram, LinkedIn, WhatsApp or anywhere else. */
export function ImportPostModal({ open, onClose, onImported }: { open: boolean; onClose: () => void; onImported?: () => void }) {
  const toast = useToast();
  const router = useRouter();
  const { data: roles } = useSWR<{ items: Role[] }>(open ? "/roles" : null, fetcher);
  const [step, setStep] = useState<"paste" | "review">("paste");
  const [text, setText] = useState("");
  const [url, setUrl] = useState("");
  const [job, setJob] = useState<Parsed | null>(null);
  const [roleId, setRoleId] = useState("");
  const [usedAi, setUsedAi] = useState(false);
  const [aiNote, setAiNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  function reset() {
    setStep("paste");
    setText("");
    setUrl("");
    setJob(null);
    onClose();
  }

  async function parse() {
    setBusy(true);
    try {
      const res = await api<{ ai: boolean; job: Parsed; reason?: string; message?: string }>("/jobs/import/parse", {
        body: { text, url: url || null },
      });
      setJob(res.job);
      setUsedAi(res.ai);
      setAiNote(
        res.ai
          ? null
          : res.reason === "no_ai"
            ? "AI reading needs Pro or your own AI key, so only some fields were filled in. Complete the rest."
            : (res.message ?? "AI couldn't read this post, so only some fields were filled in. Complete the rest."),
      );
      setRoleId((r) => r || roles?.items[0]?.id || "");
      setStep("review");
    } catch (err) {
      toast("bad", errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    if (!job) return;
    setBusy(true);
    try {
      const res = await api<{ id: string }>("/jobs/import", {
        body: {
          roleId,
          url: url || null,
          text,
          title: job.title,
          company: job.company,
          location: job.location || null,
          remote: job.remote,
          description: job.description,
          applyEmail: job.applyEmail || null,
          applyUrl: job.applyUrl || null,
          salaryText: job.salaryText || null,
          deadline: job.deadline || null,
        },
      });
      toast("good", "Job imported and scored against your CV.");
      onImported?.();
      reset();
      router.push(`/jobs/${res.id}`);
    } catch (err) {
      toast("bad", errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  const set = (k: keyof Parsed) => (e: { target: { value: string } }) => setJob((j) => (j ? { ...j, [k]: e.target.value } : j));

  return (
    <Modal
      open={open}
      onClose={reset}
      wide
      title="Import a hiring post"
      description="Facebook groups, Instagram and LinkedIn don't let apps read posts, so paste one here instead."
      footer={
        step === "paste" ? (
          <>
            <Button variant="ghost" onClick={reset}>
              Cancel
            </Button>
            <Button
              variant="primary"
              icon={<Sparkles className="size-4" />}
              onClick={parse}
              loading={busy}
              disabled={text.trim().length < 20}
            >
              Read post
            </Button>
          </>
        ) : (
          <>
            <Button variant="ghost" onClick={() => setStep("paste")}>
              Back
            </Button>
            <Button variant="primary" onClick={save} loading={busy} disabled={!job?.title || !job?.company || !roleId}>
              Save job
            </Button>
          </>
        )
      }
    >
      {step === "paste" ? (
        <div className="space-y-4">
          <Field label="Post text" hint="Copy the whole post, including any email address or salary.">
            {(id) => (
              <Textarea
                id={id}
                rows={10}
                value={text}
                onChange={(e) => setText(e.target.value)}
                placeholder={"We're hiring! Frontend Developer (React)\nSalary: 60,000-80,000 BDT\nSend CV to jobs@company.com"}
              />
            )}
          </Field>
          <Field label="Link to the post (optional)">
            {(id) => (
              <Input id={id} type="url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://facebook.com/groups/…" />
            )}
          </Field>
        </div>
      ) : job ? (
        <div className="space-y-4">
          {!job.isJobPost && (
            <div className="rounded-lg bg-warn-soft px-3 py-2 text-sm text-warn">
              This doesn&apos;t look like a hiring post. Check the details before saving.
            </div>
          )}
          <p className="text-xs text-muted-foreground">{usedAi ? "AI filled these in. Check them before saving." : aiNote}</p>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Job title">{(id) => <Input id={id} value={job.title} onChange={set("title")} />}</Field>
            <Field label="Company">{(id) => <Input id={id} value={job.company} onChange={set("company")} />}</Field>
            <Field label="Location">{(id) => <Input id={id} value={job.location ?? ""} onChange={set("location")} />}</Field>
            <Field label="Salary">
              {(id) => (
                <Input id={id} value={job.salaryText ?? ""} onChange={set("salaryText")} placeholder="e.g. ৳60,000 – 80,000 a month" />
              )}
            </Field>
            <Field label="Deadline" hint={job.deadline ? undefined : "Leave empty if the post doesn't give one."}>
              {(id) => (
                <Input
                  id={id}
                  type="date"
                  value={job.deadline ?? ""}
                  onChange={(e) => setJob({ ...job, deadline: e.target.value || null })}
                />
              )}
            </Field>
            <Field label="Application email">
              {(id) => <Input id={id} type="email" value={job.applyEmail ?? ""} onChange={set("applyEmail")} />}
            </Field>
            <Field label="Add to role">
              {(id) => (
                <Select id={id} value={roleId} onChange={(e) => setRoleId(e.target.value)}>
                  {roles?.items.length ? null : <option value="">Create a role first</option>}
                  {roles?.items.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.title}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <div className="sm:col-span-2">
              <Toggle checked={job.remote} onChange={(v) => setJob({ ...job, remote: v })} label="Remote job" />
            </div>
            <div className="sm:col-span-2">
              <Field label="Description">
                {(id) => <Textarea id={id} rows={6} value={job.description} onChange={set("description")} />}
              </Field>
            </div>
          </div>
        </div>
      ) : null}
    </Modal>
  );
}
