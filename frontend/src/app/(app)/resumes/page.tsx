"use client";

import clsx from "clsx";
import { Eye, FileText, Star, Trash2, UploadCloud } from "lucide-react";
import { useRef, useState } from "react";
import useSWR from "swr";
import { useConfirm } from "@/components/confirm";
import { useToast } from "@/components/Toast";
import { Button as ShadButton } from "@/components/ui/button";
import { Badge, Button, Card, Empty, Field, Input, LoadError, Modal, PageHeader, Skeleton } from "@/components/kit";
import { api, errorMessage, fetcher } from "@/lib/api";
import { formatBytes, timeAgo } from "@/lib/format";
import { useMe } from "@/lib/hooks";
import type { Resume, Role } from "@/lib/types";

const ACCEPT = ".pdf,.docx,.txt,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain";

export default function ResumesPage() {
  const toast = useToast();
  const confirm = useConfirm();
  const { data: me, mutate: mutateMe } = useMe();
  const { data, mutate, error } = useSWR<{ items: Resume[] }>("/resumes", fetcher);
  const { data: roles } = useSWR<{ items: Role[] }>("/roles", fetcher);
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [label, setLabel] = useState("");
  const [roleIds, setRoleIds] = useState<string[]>([]);
  const [drag, setDrag] = useState(false);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<Resume | null>(null);

  function pick(f: File | undefined) {
    if (!f) return;
    if (f.size > 5 * 1024 * 1024) return toast("bad", "That file is over 5 MB.");
    setFile(f);
    setLabel(f.name.replace(/\.[^.]+$/, "").replace(/[-_]+/g, " "));
    setRoleIds(roles?.items.length === 1 ? [roles.items[0]!.id] : []);
  }

  async function upload() {
    if (!file) return;
    setBusy(true);
    try {
      const form = new FormData();
      form.append("label", label);
      form.append("roleIds", JSON.stringify(roleIds));
      form.append("file", file);
      const res = await api<{ warning: string | null }>("/resumes", { form });
      toast(res.warning ? "info" : "good", res.warning ?? "CV uploaded. Matching scores were updated.");
      setFile(null);
      await Promise.all([mutate(), mutateMe()]);
    } catch (err) {
      toast("bad", errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function patch(r: Resume, body: Record<string, unknown>) {
    try {
      await api(`/resumes/${r.id}`, { method: "PATCH", body });
      await mutate();
    } catch (err) {
      toast("bad", errorMessage(err));
    }
  }

  async function remove(r: Resume) {
    const ok = await confirm({
      title: `Delete "${r.label}"?`,
      description:
        "The file is removed, and auto-apply rules that use this CV are removed too. Drafts that use it will ask you to pick another CV before sending.",
      confirmLabel: "Delete CV",
      destructive: true,
    });
    if (!ok) return;
    await api(`/resumes/${r.id}`, { method: "DELETE" }).catch((e) => toast("bad", errorMessage(e)));
    await Promise.all([mutate(), mutateMe()]);
  }

  const roleName = (id: string) => roles?.items.find((r) => r.id === id)?.title ?? "Role";
  const roleChooser = (selected: string[], onChange: (ids: string[]) => void) => (
    <div className="flex flex-wrap gap-2">
      {roles?.items.length ? (
        roles.items.map((r) => {
          const on = selected.includes(r.id);
          return (
            <ShadButton
              key={r.id}
              type="button"
              variant={on ? "dark" : "outline"}
              size="sm"
              aria-pressed={on}
              onClick={() => onChange(on ? selected.filter((x) => x !== r.id) : [...selected, r.id])}
              className="h-7 rounded-full px-3 font-normal"
            >
              {r.title}
            </ShadButton>
          );
        })
      ) : (
        <span className="text-sm text-muted-foreground">Add roles first to link CVs to them.</span>
      )}
    </div>
  );

  const atLimit = me ? me.usage.resumes >= me.limits.resumes : false;

  return (
    <div>
      <PageHeader
        title="CVs"
        description="Keep a different CV for each kind of role. Applora attaches the right one when you apply and uses its text to score matches."
      />

      <Card
        className={clsx(
          "mb-8 border-2 border-dashed p-6 transition-colors",
          drag ? "border-signal bg-signal-soft/40" : "border-line-strong",
        )}
        onDragOver={(e) => {
          e.preventDefault();
          setDrag(true);
        }}
        onDragLeave={() => setDrag(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDrag(false);
          pick(e.dataTransfer.files[0]);
        }}
      >
        {!file ? (
          <div className="flex flex-col items-center py-4 text-center">
            <UploadCloud className="mb-3 size-8 text-signal" />
            <p className="font-medium">Drop a CV here or choose a file</p>
            <p className="mt-1 text-sm text-muted-foreground">PDF, DOCX or TXT, up to 5 MB. Text-based PDFs match best.</p>
            <Button className="mt-4" variant="dark" onClick={() => input.current?.click()} disabled={atLimit}>
              {atLimit ? "CV limit reached for your plan" : "Choose file"}
            </Button>
            <input ref={input} type="file" accept={ACCEPT} className="hidden" onChange={(e) => pick(e.target.files?.[0])} />
          </div>
        ) : (
          <div className="space-y-4">
            <div className="flex items-center gap-3">
              <FileText className="size-8 text-signal" />
              <div>
                <div className="font-medium">{file.name}</div>
                <div className="text-xs text-muted-foreground">{formatBytes(file.size)}</div>
              </div>
            </div>
            <Field label="Name for this CV">
              {(id) => <Input id={id} value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Frontend CV" />}
            </Field>
            <Field label="Use for these roles">{() => roleChooser(roleIds, setRoleIds)}</Field>
            <div className="flex gap-2">
              <Button variant="primary" onClick={upload} loading={busy} disabled={!label.trim()}>
                Upload CV
              </Button>
              <Button variant="ghost" onClick={() => setFile(null)}>
                Cancel
              </Button>
            </div>
          </div>
        )}
      </Card>

      {!data && error ? (
        <LoadError error={error} onRetry={() => mutate()} />
      ) : !data ? (
        <Skeleton className="h-40" />
      ) : data.items.length === 0 ? (
        <Empty
          icon={<FileText className="size-5" />}
          title="No CVs yet"
          description="Upload at least one CV so Applora can score jobs and attach it to applications."
        />
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {data.items.map((r) => (
            <Card key={r.id} className="flex flex-col p-5">
              <div className="flex items-start gap-3">
                <div className="grid size-10 shrink-0 place-items-center rounded-lg bg-signal-soft text-signal">
                  <FileText className="size-5" />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <h3 className="truncate font-semibold">{r.label}</h3>
                    {r.isDefault && <Badge tone="signal">Default</Badge>}
                  </div>
                  <div className="truncate text-xs text-muted-foreground">
                    {r.fileName} · {formatBytes(r.sizeBytes)} · {r.words ? `${r.words} words read` : "no text found"} ·{" "}
                    {timeAgo(r.createdAt)}
                  </div>
                </div>
              </div>
              <div className="mt-3 flex flex-wrap gap-1.5">
                {r.roleIds.length ? (
                  r.roleIds.map((id) => <Badge key={id}>{roleName(id)}</Badge>)
                ) : (
                  <span className="text-xs text-faint">Not linked to a role</span>
                )}
              </div>
              {r.preview && (
                <p className="mt-3 line-clamp-3 flex-1 text-[12.5px] leading-relaxed whitespace-pre-line text-muted-foreground">
                  {r.preview}
                </p>
              )}
              <div className="mt-4 flex flex-wrap gap-2 border-t border-line pt-4">
                <a href={`/api/resumes/${r.id}/file`} target="_blank" rel="noreferrer">
                  <Button size="sm" icon={<Eye className="size-3.5" />}>
                    View
                  </Button>
                </a>
                <Button size="sm" onClick={() => setEditing(r)}>
                  Roles
                </Button>
                {!r.isDefault && (
                  <Button size="sm" variant="ghost" icon={<Star className="size-3.5" />} onClick={() => patch(r, { isDefault: true })}>
                    Make default
                  </Button>
                )}
                <Button
                  size="sm"
                  variant="ghost"
                  className="ml-auto text-bad"
                  icon={<Trash2 className="size-3.5" />}
                  onClick={() => remove(r)}
                  aria-label="Delete CV"
                />
              </div>
            </Card>
          ))}
        </div>
      )}

      <Modal
        open={!!editing}
        onClose={() => setEditing(null)}
        title={`Roles for ${editing?.label ?? ""}`}
        footer={
          <Button
            variant="primary"
            onClick={async () => {
              await patch(editing!, { roleIds: editing!.roleIds });
              toast("good", "Saved. Matching scores were updated.");
              setEditing(null);
            }}
          >
            Save
          </Button>
        }
      >
        {editing && roleChooser(editing.roleIds, (ids) => setEditing({ ...editing, roleIds: ids }))}
      </Modal>
    </div>
  );
}
