import { describe, expect, it } from "vitest";
import { guessImap, matchApplication, stripQuoted } from "../src/services/inbox.js";

const sent = new Date("2026-12-01T10:00:00Z");
const later = new Date("2026-12-03T09:00:00Z");
const cand = (id: string, toEmail: string, messageId: string | null, sentAt = sent) => ({
  id,
  userId: "u",
  toEmail,
  messageId,
  sentAt,
  stage: "applied" as const,
});

describe("guessImap", () => {
  it("knows Gmail and Outlook", () => {
    expect(guessImap("smtp.gmail.com")).toEqual({ host: "imap.gmail.com", port: 993, secure: true });
    expect(guessImap("smtp.office365.com").host).toBe("outlook.office365.com");
  });
  it("turns smtp.example.com into imap.example.com", () => {
    expect(guessImap("SMTP.Zoho.com ").host).toBe("imap.zoho.com");
    expect(guessImap("mail.example.org").host).toBe("imap.example.org");
  });
});

describe("matchApplication", () => {
  const apps = [
    cand("a1", "jobs@acme.io", "<abc123@gmail.com>"),
    cand("a2", "hr@globex.com", "<def456@gmail.com>"),
    cand("a3", "careers@initech.com", null),
    cand("a4", "someone@gmail.com", null),
  ];

  it("matches the Message-ID a reply answers, whoever sends it", () => {
    expect(matchApplication({ refs: ["abc123@gmail.com"], from: "recruiter@other.com", date: later }, apps)?.id).toBe("a1");
  });
  it("matches the address the application went to", () => {
    expect(matchApplication({ refs: [], from: "hr@globex.com", date: later }, apps)?.id).toBe("a2");
  });
  it("matches a colleague at the same company domain", () => {
    expect(matchApplication({ refs: [], from: "jane.doe@initech.com", date: later }, apps)?.id).toBe("a3");
  });
  it("never matches by a free email domain", () => {
    expect(matchApplication({ refs: [], from: "stranger@gmail.com", date: later }, apps)).toBeNull();
  });
  it("ignores mail from before the application went out", () => {
    expect(matchApplication({ refs: [], from: "hr@globex.com", date: new Date("2026-11-20T00:00:00Z") }, apps)).toBeNull();
  });
  it("ignores unrelated mail", () => {
    expect(matchApplication({ refs: ["zzz@example.com"], from: "news@shop.com", date: later }, apps)).toBeNull();
  });
  it("skips a domain when two applications went there", () => {
    const two = [cand("b1", "a@umbrella.com", null), cand("b2", "b@umbrella.com", null)];
    expect(matchApplication({ refs: [], from: "c@umbrella.com", date: later }, two)).toBeNull();
    expect(matchApplication({ refs: [], from: "b@umbrella.com", date: later }, two)?.id).toBe("b2");
  });
});

describe("stripQuoted", () => {
  it("drops the quoted original after a Gmail 'wrote:' line", () => {
    const text =
      "Thanks! Can you talk Tuesday?\n\nOn Mon, Dec 1, 2026 at 10:00 AM Amdad <a@b.com>\nwrote:\n> Dear hiring team,\n> I'm applying...";
    expect(stripQuoted(text)).toBe("Thanks! Can you talk Tuesday?");
  });
  it("drops Outlook's original message block", () => {
    expect(stripQuoted("Sounds good.\n\nFrom: Amdad\nSent: Monday\nSubject: Application")).toBe("Sounds good.");
  });
  it("keeps the whole text when everything is quoted", () => {
    expect(stripQuoted("> only quoted")).toBe("> only quoted");
  });
});
