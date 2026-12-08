import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    globalSetup: ["./test/globalSetup.ts"],
    fileParallelism: false,
    testTimeout: 30_000,
    env: {
      NODE_ENV: "test",
      DATABASE_URL: process.env.TEST_DATABASE_URL ?? "postgres://applora:applora@localhost:5432/applora_test",
      REDIS_URL: process.env.REDIS_URL ?? "redis://localhost:6379/1",
      STORAGE_DIR: "./storage-test",
      ENCRYPTION_KEY: "dGVzdC1rZXktdGVzdC1rZXktdGVzdC1rZXktMTIzNDU=",
      ANTHROPIC_API_KEY: "",
      SERPAPI_KEY: "",
      SERPER_API_KEY: "",
      JSEARCH_API_KEY: "",
      ADZUNA_APP_ID: "",
      ADZUNA_APP_KEY: "",
      STRIPE_SECRET_KEY: "",
      GOOGLE_CLIENT_ID: "test-google-client",
      FACEBOOK_APP_ID: "test-fb-app",
      FACEBOOK_APP_SECRET: "test-fb-secret",
      GOOGLE_CLIENT_SECRET: "test-google-secret",
      // Keyless job sources stay off so tests never call real job sites; test/freeSources.test.ts covers them with a fake fetch.
      FREE_JOB_SOURCES: "",
    },
  },
});
