import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { pool } from "../src/db/index.js";
import { redis } from "../src/queues.js";
import { performSend } from "../src/services/applications.js";

let app: FastifyInstance;
const H = { "x-requested-with": "Applora" };
let n = 50;

async function signUp(email: string) {
  const res = await app.inject({
    method: "POST",
    url: "/api/auth/register",
    headers: { ...H, "x-forwarded-for": `192.0.2.${++n}` },
    payload: { name: "Inbox User", email, password: "correct-horse-42" },
  });
  expect(res.statusCode).toBe(201);
  await pool.query("update users set email_verified_at = now() where email = $1", [email]);
  return `ap_session=${res.cookies.find((c) => c.name === "ap_session")!.value}`;
}
const call = (cookie: string, method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: unknown) =>
  app.inject({ method, url, headers: { ...H, cookie }, payload: payload as never });

beforeAll(async () => {
  await redis.flushdb();
  app = await buildApp();
});
afterAll(async () => {
  await app.close();
  await pool.end();
  redis.disconnect();
});

describe("replies found in the inbox", () => {
  let cookie: string;
  let appId: string;
  let mailboxId: string;

  beforeAll(async () => {
    cookie = await signUp("inbox@test.dev");
    const roleId = (await call(cookie, "POST", "/api/roles", { title: "Backend Engineer", keywords: ["node"] })).json().role.id;
    const f = Buffer.from(
      `------b\r\nContent-Disposition: form-data; name="file"; filename="cv.txt"\r\nContent-Type: text/plain\r\n\r\nNode engineer.\r\n------b--\r\n`,
    );
    await app.inject({
      method: "POST",
      url: "/api/resumes",
      headers: { ...H, cookie, "content-type": "multipart/form-data; boundary=----b" },
      payload: f,
    });
    mailboxId = (await call(cookie, "POST", "/api/mail-accounts/demo")).json().mailAccount.id;
    const uj = (
      await call(cookie, "POST", "/api/jobs/import", {
        roleId,
        title: "Backend Engineer",
        company: "Acme",
        description: "Node. Send CV to jobs@acme.test",
      })
    ).json().id;
    appId = (await call(cookie, "POST", "/api/applications", { userJobId: uj, useAi: false })).json().application.id;
    await call(cookie, "POST", "/api/applications/send", { ids: [appId] });
    expect(await performSend(appId, true)).toEqual({ sent: true });
  });

  it("describes each SMTP mailbox's inbox without exposing the password", async () => {
    const list = (await call(cookie, "GET", "/api/connections")).json().mailAccounts;
    expect(list[0].inbox).toMatchObject({ enabled: false, port: 993, secure: true });
    expect(JSON.stringify(list)).not.toContain("password");
  });

  it("refuses reply checking for the demo mailbox and checks only when turned on", async () => {
    const on = await call(cookie, "PUT", `/api/mail-accounts/${mailboxId}/inbox`, {
      enabled: true,
      host: "imap.example.com",
      port: 993,
      secure: true,
    });
    expect(on.statusCode).toBe(400);
    expect((await call(cookie, "POST", `/api/mail-accounts/${mailboxId}/inbox/check`)).statusCode).toBe(400);
  });

  it("shows a reply on the application and the dashboard until it's read", async () => {
    const { rows } = await pool.query("select id from users where email = 'inbox@test.dev'");
    await pool.query(
      `insert into mail_replies (user_id, application_id, mail_account_id, message_id, kind, from_email, from_name, subject, text, received_at)
       values ($1, $2, $3, 'r1@acme.test', 'reply', 'jane@acme.test', 'Jane', 'Re: Backend Engineer', 'Can you talk Tuesday?', now())`,
      [rows[0].id, appId, mailboxId],
    );
    const detail = (await call(cookie, "GET", `/api/applications/${appId}`)).json();
    expect(detail.replies).toHaveLength(1);
    expect(detail.replies[0]).toMatchObject({ fromName: "Jane", text: "Can you talk Tuesday?", readAt: null });
    expect((await call(cookie, "GET", "/api/dashboard")).json().newReplies).toHaveLength(1);

    // Another user can't mark someone else's replies as read.
    const other = await signUp("other-inbox@test.dev");
    await call(other, "POST", `/api/applications/${appId}/replies/read`);
    expect((await call(cookie, "GET", "/api/dashboard")).json().newReplies).toHaveLength(1);

    expect((await call(cookie, "POST", `/api/applications/${appId}/replies/read`)).statusCode).toBe(200);
    expect((await call(cookie, "GET", "/api/dashboard")).json().newReplies).toHaveLength(0);
    expect((await call(cookie, "GET", `/api/applications/${appId}`)).json().replies[0].readAt).not.toBeNull();
  });
});
