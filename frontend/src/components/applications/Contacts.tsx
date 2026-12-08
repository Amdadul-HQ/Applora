"use client";

import { Trash2 } from "lucide-react";
import { useState } from "react";
import { useToast } from "@/components/Toast";
import { Button, Field, Input, Modal, Textarea } from "@/components/kit";
import { Button as ShadButton } from "@/components/ui/button";
import { api, errorMessage } from "@/lib/api";
import type { Contact } from "@/lib/types";

export function ContactRow({ c, onRemove }: { c: Contact; onRemove: () => void }) {
  return (
    <li className="py-2.5 first:pt-0 last:pb-0">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="text-sm font-medium text-ink">{c.name}</div>
          {c.title && <div className="text-xs text-muted-foreground">{c.title}</div>}
        </div>
        <ShadButton
          variant="ghost"
          size="icon-sm"
          className="text-muted-foreground hover:text-bad"
          onClick={onRemove}
          aria-label={`Delete ${c.name}`}
        >
          <Trash2 className="size-3.5" />
        </ShadButton>
      </div>
      <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-xs">
        {c.email && (
          <a href={`mailto:${c.email}`} className="text-signal-dark hover:underline">
            {c.email}
          </a>
        )}
        {c.phone && <span className="text-ink-2">{c.phone}</span>}
        {c.linkedinUrl && (
          <a href={c.linkedinUrl} target="_blank" rel="noreferrer noopener" className="text-signal-dark hover:underline">
            LinkedIn
          </a>
        )}
      </div>
      {c.notes && <p className="mt-1 text-xs whitespace-pre-wrap text-ink-2">{c.notes}</p>}
    </li>
  );
}

export function ContactModal({
  applicationId,
  company,
  open,
  onClose,
  onSaved,
}: {
  applicationId?: string;
  company: string;
  open: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  const toast = useToast();
  const empty = { name: "", title: "", email: "", phone: "", linkedinUrl: "", notes: "" };
  const [form, setForm] = useState(empty);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await api("/contacts", {
        body: {
          ...(applicationId ? { applicationId } : { company }),
          name: form.name,
          title: form.title || null,
          email: form.email || null,
          phone: form.phone || null,
          linkedinUrl: form.linkedinUrl || null,
          notes: form.notes,
        },
      });
      toast("good", "Contact saved.");
      setForm(empty);
      onSaved();
      onClose();
    } catch (err) {
      toast("bad", errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`Add someone at ${company}`}
      description="A recruiter, hiring manager or the person who referred you."
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form="contact-form" loading={busy}>
            Save contact
          </Button>
        </>
      }
    >
      <form id="contact-form" onSubmit={submit} className="grid gap-4 sm:grid-cols-2">
        <Field label="Name">{(fid) => <Input id={fid} required value={form.name} onChange={set("name")} autoFocus />}</Field>
        <Field label="Role" hint="Optional.">
          {(fid) => <Input id={fid} value={form.title} onChange={set("title")} placeholder="Recruiter" />}
        </Field>
        <Field label="Email" hint="Optional.">
          {(fid) => <Input id={fid} type="email" value={form.email} onChange={set("email")} />}
        </Field>
        <Field label="Phone" hint="Optional.">
          {(fid) => <Input id={fid} type="tel" value={form.phone} onChange={set("phone")} />}
        </Field>
        <div className="sm:col-span-2">
          <Field label="LinkedIn profile" hint="Optional.">
            {(fid) => (
              <Input
                id={fid}
                type="url"
                value={form.linkedinUrl}
                onChange={set("linkedinUrl")}
                placeholder="https://www.linkedin.com/in/…"
              />
            )}
          </Field>
        </div>
        <div className="sm:col-span-2">
          <Field label="Notes" hint="Optional.">
            {(fid) => <Textarea id={fid} rows={3} value={form.notes} onChange={set("notes")} />}
          </Field>
        </div>
      </form>
    </Modal>
  );
}
