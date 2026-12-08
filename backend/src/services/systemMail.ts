import nodemailer from "nodemailer";
import { config, devMode } from "../config.js";

/** Account emails (password resets) go through Applora's own SMTP, or Mailpit in development. */
const transport = config.SYSTEM_SMTP_URL
  ? nodemailer.createTransport(config.SYSTEM_SMTP_URL)
  : !devMode
    ? null
    : nodemailer.createTransport({ host: config.DEV_SMTP_HOST, port: config.DEV_SMTP_PORT, secure: false });

export const systemMailEnabled = Boolean(transport);
/** Local development without SYSTEM_SMTP_URL: account emails land in Mailpit, never in the user's real inbox. */
export const systemMailCaught = !config.SYSTEM_SMTP_URL && devMode;
export const MAILPIT_HINT = "On this local server, account emails go to Mailpit at http://localhost:8025, not to your real inbox.";

export async function sendSystemMail(to: string, subject: string, text: string) {
  if (!transport) throw new Error("SYSTEM_SMTP_URL is not set, so account emails can't be sent.");
  await transport.sendMail({ from: config.SYSTEM_MAIL_FROM, to, subject, text });
}
