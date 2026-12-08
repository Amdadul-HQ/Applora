"use client";

import { Paperclip, Send } from "lucide-react";
import { useEffect, useState } from "react";
import useSWR from "swr";
import { api, errorMessage, fetcher } from "@/lib/api";
import type { Application, Connections, EmailCandidate, Resume } from "@/lib/types";
import { EMAIL_KIND_LABEL as KIND_LABEL, PROVIDER_LABEL } from "@/lib/format";
import { useToast } from "./Toast";
import { Button, Field, Input, Modal, Select, Textarea } from "./kit";

/** Edit a draft's recipient, subject, body, CV and mailbox, then save or send. */
export function ApplicationEditor({
  application,
  open,
  onClose,
  onChanged,
  jobLabel,
  emailOptions,
}: {
  application: Application | null;
  open: boolean;
  onClose: () => void;
  onChanged: () => void;
  /** Addresses found for this job, offered as one-click choices for the recipient. */
  emailOptions?: EmailCandidate[];
  jobLabel?: string;
}) {
  const toast = useToast();
  const { data: resumes } = useSWR<{ items: Resume[] }>(open ? "/resumes" : null, fetcher);
  const { data: conn } = useSWR<Connections>(open ? "/connections" : null, fetcher);
  const [form, setForm] = useState({ toEmail: "", subject: "", body: "", resumeId: "", mailAccountId: "" });
  const [busy, setBusy] = useState<"save" | "send" | null>(null);

  useEffect(() => {
    if (application)
      setForm({
        toEmail: application.toEmail,
        subject: application.subject,
        body: application.body,
        resumeId: application.resumeId ?? "",
        mailAccountId: application.mailAccountId ?? "",
      });
  }, [application]);

  if (!application) return null;
  const editable = application.status === "draft" || application.status === "failed";
  // The CV or mailbox can be gone when it was deleted or disconnected after this draft was written.
  const missing = editable ? [!form.resumeId && "a CV to attach", !form.mailAccountId && "a mailbox to send from"].filter(Boolean) : [];

  async function save() {
    await api(`/applications/${application!.id}`, {
      method: "PATCH",
      body: {
        toEmail: form.toEmail,
        subject: form.subject,
        body: form.body,
        ...(form.resumeId ? { resumeId: form.resumeId } : {}),
        ...(form.mailAccountId ? { mailAccountId: form.mailAccountId } : {}),
      },
    });
  }

  async function run(kind: "save" | "send") {
    setBusy(kind);
    try {
      await save();
      if (kind === "send") {
        await api("/applications/send", { body: { ids: [application!.id] } });
        toast("good", "Application queued. It will be sent from your mailbox in a few seconds.");
      } else toast("good", "Draft saved.");
      onChanged();
      onClose();
    } catch (err) {
      toast("bad", errorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));

  return (
    <Modal
      open={open}
      onClose={onClose}
      wide
      title={editable ? "Review your application" : "Application"}
      description={jobLabel}
      footer={
        editable ? (
          <>
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button onClick={() => run("save")} loading={busy === "save"} disabled={!!busy}>
              Save draft
            </Button>
            <Button
              variant="primary"
              icon={<Send className="size-4" />}
              onClick={() => run("send")}
              loading={busy === "send"}
              disabled={!!busy || missing.length > 0}
            >
              Send application
            </Button>
          </>
        ) : (
          <Button onClick={onClose}>Close</Button>
        )
      }
    >
      {application.status === "failed" && application.error && (
        <div className="mb-4 rounded-lg bg-bad-soft px-3 py-2 text-sm text-bad">Last attempt failed: {application.error}</div>
      )}
      {missing.length > 0 && (
        <div role="alert" className="mb-4 rounded-lg bg-warn-soft px-3 py-2 text-sm text-[#7a4c06]">
          Pick {missing.join(" and ")} before sending. The one this draft used was removed.
        </div>
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="To">
          {(id) => (
            <div className="space-y-1.5">
              <Input id={id} type="email" value={form.toEmail} onChange={set("toEmail")} disabled={!editable} />
              {editable && emailOptions && emailOptions.some((o) => o.email !== form.toEmail) && (
                <div className="flex flex-wrap gap-1.5">
                  {emailOptions
                    .filter((o) => o.email !== form.toEmail)
                    .map((o) => (
                      <button
                        key={o.email}
                        type="button"
                        onClick={() => setForm((f) => ({ ...f, toEmail: o.email }))}
                        className="rounded-full border border-line px-2.5 py-0.5 text-xs text-ink-2 hover:border-ink hover:text-ink"
                        title={`${KIND_LABEL[o.kind]}${o.source === "guess" ? " (guessed, not confirmed)" : ""}`}
                      >
                        {KIND_LABEL[o.kind]}: {o.email}
                      </button>
                    ))}
                </div>
              )}
            </div>
          )}
        </Field>
        <Field label="Send from">
          {(id) => (
            <Select id={id} value={form.mailAccountId} onChange={set("mailAccountId")} disabled={!editable}>
              {!form.mailAccountId && (
                <option value="" disabled>
                  Choose a mailbox
                </option>
              )}
              {conn?.mailAccounts.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.email} ({PROVIDER_LABEL[m.provider]})
                </option>
              ))}
            </Select>
          )}
        </Field>
        <div className="sm:col-span-2">
          <Field label="Subject">{(id) => <Input id={id} value={form.subject} onChange={set("subject")} disabled={!editable} />}</Field>
        </div>
        <div className="sm:col-span-2">
          <Field label="Message">
            {(id) => <Textarea id={id} rows={12} value={form.body} onChange={set("body")} disabled={!editable} />}
          </Field>
        </div>
        <div className="sm:col-span-2">
          <Field label="Attached CV" hint="The file is attached to the email as is.">
            {(id) => (
              <div className="flex items-center gap-2">
                <Paperclip className="size-4 shrink-0 text-muted-foreground" />
                <Select id={id} value={form.resumeId} onChange={set("resumeId")} disabled={!editable}>
                  {!form.resumeId && (
                    <option value="" disabled>
                      Choose a CV
                    </option>
                  )}
                  {resumes?.items.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.label} · {r.fileName}
                    </option>
                  ))}
                </Select>
              </div>
            )}
          </Field>
        </div>
      </div>
    </Modal>
  );
}
