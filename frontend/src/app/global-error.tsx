"use client";

import { useEffect } from "react";
import { reportClientError } from "@/lib/api";

/** Last resort when the root layout itself fails. It replaces the whole document, so it can't rely on the app's CSS. */
export default function GlobalError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => reportClientError(error), [error]);
  return (
    <html lang="en">
      <body
        style={{
          margin: 0,
          minHeight: "100vh",
          display: "grid",
          placeItems: "center",
          background: "#f6f5f1",
          color: "#0d1422",
          fontFamily: "system-ui, sans-serif",
        }}
      >
        <div role="alert" style={{ textAlign: "center", padding: 24 }}>
          <h1 style={{ fontSize: 20, margin: "0 0 8px" }}>Applora couldn&apos;t load</h1>
          <p style={{ margin: "0 0 20px", color: "#4b5563" }}>Your data is safe. Try again in a moment.</p>
          <button
            onClick={reset}
            style={{
              background: "#c43d1b",
              color: "#fff",
              border: 0,
              borderRadius: 8,
              padding: "10px 18px",
              fontSize: 14,
              cursor: "pointer",
            }}
          >
            Try again
          </button>
        </div>
      </body>
    </html>
  );
}
