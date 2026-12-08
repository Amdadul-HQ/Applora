/**
 * Gives (or with --revoke, removes) admin access:  npm run admin:grant -w backend -- someone@example.com [--revoke]
 */
import { eq } from "drizzle-orm";
import { redis } from "../queues.js";
import { db, pool } from "./index.js";
import { users } from "./schema.js";

const email = process.argv
  .slice(2)
  .find((a) => a.includes("@"))
  ?.toLowerCase();
const revoke = process.argv.includes("--revoke");
if (!email) {
  console.error("Usage: npm run admin:grant -w backend -- someone@example.com [--revoke]");
  process.exit(1);
}
const [user] = await db.update(users).set({ isAdmin: !revoke }).where(eq(users.email, email)).returning({ email: users.email });
console.log(user ? `${user.email} ${revoke ? "is no longer an admin" : "is now an admin"}.` : `No account with the email ${email}.`);
await pool.end();
redis.disconnect();
process.exit(user ? 0 : 1);
