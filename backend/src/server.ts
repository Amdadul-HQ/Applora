import { config } from "./config.js";
import { buildApp } from "./app.js";
import { pool } from "./db/index.js";
import { captureError } from "./lib/errorLog.js";
import { redis } from "./queues.js";

const app = await buildApp();

const shutdown = async (signal: string) => {
  app.log.info(`${signal} received, shutting down`);
  await app.close();
  await pool.end();
  redis.disconnect();
  process.exit(0);
};
process.on("unhandledRejection", (err) => {
  app.log.error({ err: String(err) }, "unhandled rejection");
  void captureError(err, { source: "api", where: "unhandledRejection" });
});
process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));

await app.listen({ port: config.API_PORT, host: config.HOST });
