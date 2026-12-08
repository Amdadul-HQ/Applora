"use client";

import { CheckCircle2 } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useRef, useState } from "react";
import { useSWRConfig } from "swr";
import { Button } from "@/components/kit";
import { api, ApiError, errorMessage } from "@/lib/api";

/** Opened from the confirmation email. It only works while signed in to the same account, so it sends visitors to log in first. */
function VerifyInner() {
  const token = useSearchParams().get("token") ?? "";
  const router = useRouter();
  const { mutate } = useSWRConfig();
  const [state, setState] = useState<"working" | "done" | "error">("working");
  const [error, setError] = useState<string | null>(null);
  const started = useRef(false);

  useEffect(() => {
    if (!token || started.current) return;
    started.current = true;
    api("/auth/verify-email", { body: { token } })
      .then(async () => {
        await mutate("/me");
        setState("done");
      })
      .catch((err) => {
        if (err instanceof ApiError && err.status === 401) {
          router.replace(`/login?next=${encodeURIComponent(`/verify-email?token=${token}`)}`);
          return;
        }
        setError(errorMessage(err));
        setState("error");
      });
  }, [token, router, mutate]);

  if (!token)
    return (
      <p className="text-sm text-muted-foreground">
        This link is missing its code. Open the link from the email again, or ask for a new one from the banner in the app.
      </p>
    );

  if (state === "done")
    return (
      <div className="space-y-5">
        <CheckCircle2 className="size-10 text-good" />
        <h1 className="font-display text-[38px] leading-none tracking-tight">Email confirmed</h1>
        <p className="text-sm text-muted-foreground">
          You can now connect a mailbox, save your own API keys and get your forwarding address.
        </p>
        <Button variant="primary" size="lg" className="w-full" onClick={() => router.replace("/connections")}>
          Connect a mailbox
        </Button>
      </div>
    );

  if (state === "error")
    return (
      <div className="space-y-4">
        <h1 className="font-display text-[38px] leading-none tracking-tight">Couldn&apos;t confirm</h1>
        <p role="alert" className="rounded-lg bg-bad-soft px-3 py-2 text-sm text-bad">
          {error}
        </p>
        <Link href="/dashboard" className="inline-block text-sm text-signal-dark hover:underline">
          Go to the dashboard to ask for a new link
        </Link>
      </div>
    );

  return <p className="text-sm text-muted-foreground">Confirming your email…</p>;
}

export default function VerifyEmailPage() {
  return (
    <Suspense>
      <VerifyInner />
    </Suspense>
  );
}
