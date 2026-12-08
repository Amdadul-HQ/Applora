"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { useConfirm } from "@/components/confirm";
import { useToast } from "@/components/Toast";
import { Button, Card, Field, Input, PageHeader, Toggle } from "@/components/kit";
import { api, errorMessage } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { useMe } from "@/lib/hooks";

export default function SettingsPage() {
  const toast = useToast();
  const confirm = useConfirm();
  const router = useRouter();
  const { data: me, mutate } = useMe();
  const [name, setName] = useState("");
  const [pw, setPw] = useState({ current: "", next: "" });
  const [del, setDel] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(() => setName(me?.user.name ?? ""), [me?.user.name]);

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

  return (
    <div className="max-w-2xl">
      <PageHeader
        title="Settings"
        description={me ? `Signed in as ${me.user.email}. Member since ${formatDate(me.user.createdAt)}.` : undefined}
      />
      <div className="space-y-6">
        <Card className="p-6">
          <h2 className="mb-4 text-[15px] font-semibold">Profile</h2>
          <Field label="Your name" hint="Used to sign your application emails.">
            {(id) => <Input id={id} value={name} onChange={(e) => setName(e.target.value)} />}
          </Field>
          <Button
            className="mt-4"
            variant="dark"
            loading={busy === "name"}
            disabled={!name.trim() || name === me?.user.name}
            onClick={() =>
              run("name", async () => {
                await api("/me", { method: "PATCH", body: { name } });
                await mutate();
                toast("good", "Name updated.");
              })
            }
          >
            Save
          </Button>
        </Card>

        <Card className="p-6">
          <h2 className="mb-4 text-[15px] font-semibold">Reminders</h2>
          <Toggle
            label="Email me about follow-ups and interviews"
            description="One email on days when an application is due a follow-up, and the day before an interview."
            checked={me?.user.emailReminders ?? true}
            disabled={!me || busy === "reminders"}
            onChange={(v) =>
              run("reminders", async () => {
                await api("/me", { method: "PATCH", body: { emailReminders: v } });
                await mutate();
                toast("good", v ? "Reminder emails are on." : "Reminder emails are off.");
              })
            }
          />
        </Card>

        <Card className="p-6">
          <h2 className="mb-4 text-[15px] font-semibold">Password</h2>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Current password">
              {(id) => (
                <Input
                  id={id}
                  type="password"
                  value={pw.current}
                  onChange={(e) => setPw({ ...pw, current: e.target.value })}
                  autoComplete="current-password"
                />
              )}
            </Field>
            <Field label="New password" hint="At least 8 characters.">
              {(id) => (
                <Input
                  id={id}
                  type="password"
                  value={pw.next}
                  onChange={(e) => setPw({ ...pw, next: e.target.value })}
                  autoComplete="new-password"
                />
              )}
            </Field>
          </div>
          <Button
            className="mt-4"
            variant="dark"
            loading={busy === "pw"}
            disabled={!pw.current || pw.next.length < 8}
            onClick={() =>
              run("pw", async () => {
                await api("/me/password", { body: pw });
                setPw({ current: "", next: "" });
                toast("good", "Password changed. Other devices were signed out.");
              })
            }
          >
            Change password
          </Button>
        </Card>

        <Card className="border-bad/30 p-6">
          <h2 className="text-[15px] font-semibold text-bad">Delete account</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            This permanently deletes your roles, CVs, applications, research and connected accounts.
          </p>
          <div className="mt-4 flex flex-wrap items-end gap-3">
            <div className="min-w-56 flex-1">
              <Field label="Confirm with your password">
                {(id) => <Input id={id} type="password" value={del} onChange={(e) => setDel(e.target.value)} />}
              </Field>
            </div>
            <Button
              variant="danger"
              loading={busy === "del"}
              disabled={!del}
              onClick={async () =>
                (await confirm({
                  title: "Delete your Applora account?",
                  description:
                    "This permanently deletes your roles, CVs, applications, research, API keys and connected accounts. It can't be undone.",
                  confirmLabel: "Delete account",
                  destructive: true,
                })) &&
                run("del", async () => {
                  await api("/me", { method: "DELETE", body: { password: del } });
                  router.replace("/");
                })
              }
            >
              Delete account
            </Button>
          </div>
        </Card>
      </div>
    </div>
  );
}
