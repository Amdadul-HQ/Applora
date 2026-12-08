import { describe, expect, it } from "vitest";
import { z } from "zod";
import { safeParseLoose } from "../src/services/ai.js";
import { AiHttpError } from "../src/services/aiProviders.js";

const Schema = z.object({ title: z.string(), remote: z.boolean() });

describe("safeParseLoose", () => {
  it("accepts a plain answer", () => {
    expect(safeParseLoose(Schema, { title: "Engineer", remote: true }).success).toBe(true);
  });
  it("unwraps an answer echoed inside the schema's properties", () => {
    const echoed = { $schema: "x", type: "object", properties: { title: "Engineer", remote: false }, required: ["title"] };
    expect(safeParseLoose(Schema, echoed)).toMatchObject({ success: true, data: { title: "Engineer", remote: false } });
  });
  it("unwraps {answer: {...}}", () => {
    expect(safeParseLoose(Schema, { answer: { title: "Engineer", remote: true } }).success).toBe(true);
  });
  it("still rejects a wrong answer", () => {
    expect(safeParseLoose(Schema, { answer: { title: 3 } }).success).toBe(false);
  });
});

describe("AiHttpError retry rules", () => {
  it("treats GLM's 1305 overload as busy and worth retrying", () => {
    const e = new AiHttpError(
      "glm",
      429,
      '{"error":{"code":"1305","message":"The service may be temporarily overloaded, please try again later"}}',
    );
    expect(e.isBusy).toBe(true);
    expect(e.isTransient).toBe(true);
  });
  it("never retries missing credit or a bad key", () => {
    expect(
      new AiHttpError("glm", 429, '{"error":{"code":"1113","message":"Insufficient balance or no resource package."}}').isTransient,
    ).toBe(false);
    expect(new AiHttpError("glm", 401, '{"error":{"code":"1000"}}').isTransient).toBe(false);
  });
});
