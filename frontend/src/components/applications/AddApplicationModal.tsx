"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { useToast } from "@/components/Toast";
import { Button, Field, Input, Modal, Textarea } from "@/components/kit";
import { api, errorMessage } from "@/lib/api";
import { toDateInput } from "@/lib/format";
import type { Application, Stage } from "@/lib/types";
import { StagePicker } from "./StagePicker";

const blank = () => ({
  title: "",
  company: "",
  location: "",
  url: "",
  appliedAt: toDateInput(new Date()),
  stage: "applied" as Stage,
  note: "",
});

/** For a job found outside Applora (a referral, LinkedIn, a career fair), so every application is tracked in one place. */
export function AddApplicationModal({
  open,
  onClose,
  onAdded,
  initialStage,
}: {
  open: boolean;
  onClose: () => void;
  onAdded: () => void;
  /** The stage to start on, when adding from a board column. */
  initialStage?: Stage;
}) {
  const toast = useToast();
  const router = useRouter();
  const [form, setForm] = useState(blank);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (open) setForm({ ...blank(), ...(initialStage ? { stage: initialStage } : {}) });
  }, [open, initialStage]);
  const set = (k: keyof ReturnType<typeof blank>) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await api<{ application: Application }>("/applications/manual", {
        body: {
          title: form.title,
          company: form.company,
          location: form.location || null,
          url: form.url || null,
          appliedAt: form.appliedAt || undefined,
          stage: form.stage,
          note: form.note || undefined,
        },
      });
      toast("good", "Added to your applications.");
      onAdded();
      onClose();
      router.push(`/applications/${res.application.id}`);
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
      title="Add an application"
      description="For a job you applied to outside Applora, so you can track it with the rest."
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form="add-application" loading={busy}>
            Add application
          </Button>
        </>
      }
    >
      <form id="add-application" onSubmit={submit} className="grid gap-4 sm:grid-cols-2">
        <Field label="Job title">
          {(id) => <Input id={id} required minLength={2} value={form.title} onChange={set("title")} autoFocus />}
        </Field>
        <Field label="Company">{(id) => <Input id={id} required value={form.company} onChange={set("company")} />}</Field>
        <Field label="Location" hint="Optional.">
          {(id) => <Input id={id} value={form.location} onChange={set("location")} placeholder="Dhaka, or Remote" />}
        </Field>
        <Field label="Link to the posting" hint="Optional.">
          {(id) => <Input id={id} type="url" value={form.url} onChange={set("url")} placeholder="https://" />}
        </Field>
        <Field label="Applied on">
          {(id) => <Input id={id} type="date" value={form.appliedAt} max={toDateInput(new Date())} onChange={set("appliedAt")} />}
        </Field>
        <Field label="Where it stands">
          {(id) => (
            <StagePicker id={id} label="Where it stands" value={form.stage} onChange={(stage) => setForm((f) => ({ ...f, stage }))} />
          )}
        </Field>
        <div className="sm:col-span-2">
          <Field label="Note" hint="Optional. Who referred you, what you sent, anything to remember.">
            {(id) => <Textarea id={id} rows={3} value={form.note} onChange={set("note")} />}
          </Field>
        </div>
      </form>
    </Modal>
  );
}
