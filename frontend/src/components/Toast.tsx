"use client";

import { toast } from "sonner";
import type { ReactNode } from "react";
import { Toaster } from "./ui/sonner";

/** Toasts use shadcn's Sonner. Kept as a hook so pages call toast(tone, message). */
export function ToastProvider({ children }: { children: ReactNode }) {
  return (
    <>
      {children}
      <Toaster position="bottom-right" richColors={false} closeButton={false} />
    </>
  );
}

type Tone = "good" | "bad" | "info";
const show = (tone: Tone, message: string) =>
  tone === "good" ? toast.success(message) : tone === "bad" ? toast.error(message, { duration: 7000 }) : toast.info(message);

export const useToast = () => show;
