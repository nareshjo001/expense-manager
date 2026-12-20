"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const vm = require("node:vm");
const express = require("express");
const request = require("supertest");

jest.mock("../config/redis", () => ({ isRedisAvailable: () => false }));
jest.mock("../Services/push.service", () => ({ sendPush: jest.fn() }));
jest.mock("node-cron", () => ({ schedule: jest.fn() }));

const service = require("../Services/RecurringServices/atlasRecurring");
const run = jest.spyOn(service, "runAtlasRecurring");
const { path, trigger } = require("../Routes/atlasRecurring");
const app = express();
app.post(path, trigger);
const original = { ...process.env };
const secret = crypto.randomBytes(32).toString("hex");
const origin = "https://backend.example.org";
const source = fs.readFileSync(require.resolve("../../atlas/functions/postRecurring.js"), "utf8");
const config = require("../../atlas/triggers/balensiaRecurring.json");

beforeEach(() => {
  Object.assign(process.env, {
    ATLAS_RECURRING_ENABLED: "true",
    ATLAS_RECURRING_SECRET: secret,
    ATLAS_RECURRING_START_DATE: "2026-01-01",
    MONEY_MINOR_DUAL_WRITE_ENABLED: "true",
    PROCESS_ROLE: "web",
    APP_TIME_ZONE: "Asia/Kolkata",
  });
  run.mockReset().mockResolvedValue(204);
});

afterEach(() => { process.env = { ...original }; });

function invoke(post, overrides = {}) {
  const values = { ATLAS_RECURRING_ORIGIN: origin, ATLAS_RECURRING_SECRET: secret, ...overrides };
  const hmac = (text, key, hash, format) => crypto.createHmac(hash, key).update(text).digest(format);
  const context = { values: { get: (key) => values[key] }, http: { post } };
  return vm.runInNewContext(source, { context, utils: { crypto: { hmac } } })();
}

function signed(stamp = String(Date.now())) {
  return {
    "X-Atlas-Timestamp": stamp,
    "X-Atlas-Signature": crypto.createHmac("sha256", secret).update("POST\n" + path + "\n" + stamp).digest("hex"),
  };
}

test("Atlas ships disabled with a bounded retry and no worker timers", () => {
  expect(config).toMatchObject({
    type: "SCHEDULED", disabled: true, function_name: "postRecurring", config: { schedule: "30 0,1 * * *" },
  });
  expect(require("node-cron").schedule).not.toHaveBeenCalled();
});

test("the actual Atlas function signs a bodyless request accepted by the endpoint", async () => {
  process.env.ATLAS_RECURRING_START_DATE = "2000-01-01";
  await invoke(async ({ url, headers, body, followRedirects }) => {
    expect(url).toBe(origin + path);
    expect(body).toBe("");
    expect(followRedirects).toBe(false);
    expect(JSON.stringify(headers)).not.toContain(secret);
    const res = await request(app).post(path).set(headers).send(body);
    expect(res.text).toBe("");
    return { statusCode: res.statusCode };
  });
  expect(run).toHaveBeenCalledTimes(1);
});

test("Atlas blocks insecure destinations and missing keys before making a call", async () => {
  const post = jest.fn();
  await expect(invoke(post, { ATLAS_RECURRING_ORIGIN: "http://example.org" })).rejects.toThrow();
  await expect(invoke(post, { ATLAS_RECURRING_SECRET: "" })).rejects.toThrow();
  expect(post).not.toHaveBeenCalled();
});

test("Atlas surfaces a failed attempt without retrying inside the function", async () => {
  const post = jest.fn().mockResolvedValue({ statusCode: 503 });
  await expect(invoke(post)).rejects.toThrow("did not complete");
  expect(post).toHaveBeenCalledTimes(1);
});

test("unsafe runtime settings fail closed", async () => {
  for (const [key, value] of Object.entries({
    PROCESS_ROLE: "all", MONEY_MINOR_DUAL_WRITE_ENABLED: "false", ATLAS_RECURRING_ENABLED: "false",
    ATLAS_RECURRING_SECRET: "short", ATLAS_RECURRING_START_DATE: "2026-02-30",
  })) {
    const previous = process.env[key];
    process.env[key] = value;
    await request(app).post(path).set(signed()).expect(503);
    Object.assign(process.env, { [key]: previous });
  }
  process.env.MONEY_MINOR_ONLY_ENABLED = "true";
  await request(app).post(path).set(signed()).expect(503);
  expect(run).not.toHaveBeenCalled();
  process.env.MONEY_MINOR_DUAL_WRITE_ENABLED = "false";
  process.env.ATLAS_RECURRING_START_DATE = "2000-01-01";
  await request(app).post(path).set(signed()).expect(204);
  expect(run).toHaveBeenCalledTimes(1);
});

test("missing, invalid, stale and future signatures cannot start work", async () => {
  await request(app).post(path).expect(401);
  await request(app).post(path).set({ ...signed(), "X-Atlas-Signature": "0".repeat(64) }).expect(401);
  for (const offset of [-200000, 200000]) {
    await request(app).post(path).set(signed(String(Date.now() + offset))).expect(401);
  }
  expect(run).not.toHaveBeenCalled();
});

test("no caller can choose an amount, user or due date", async () => {
  await request(app).post(path).set(signed()).send({ amount: 100 }).expect(400);
  await request(app).post(path + "?user=a&date=b").set(signed()).expect(400);
  await request(app).get(path).set(signed()).expect(404);
  expect(run).not.toHaveBeenCalled();
});

test("the start date prevents early processing", async () => {
  process.env.ATLAS_RECURRING_START_DATE = "2999-01-01";
  await request(app).post(path).set(signed()).expect(204);
  expect(run).not.toHaveBeenCalled();
});

test("conflicts and database errors return only a status", async () => {
  process.env.ATLAS_RECURRING_START_DATE = "2000-01-01";
  run.mockResolvedValueOnce(409).mockRejectedValueOnce(new Error("private"));
  await request(app).post(path).set(signed()).expect(409, "");
  await request(app).post(path).set(signed()).expect(503, "");
});

const row = {
  _id: "mock", userId: "mock", nextDueDate: new Date("2026-12-01T00:00:00Z"),
  expenseName: "Internet", expenseCategory: "Bills", expenseAmountMinor: 12345,
};
const later = new Date("2027-01-01T00:30:00Z");

test("a delayed post uses December money and advances to January", () => {
  const plan = service.planOccurrence(row, later);
  expect(plan.expense).toMatchObject({ expenseAmount: 123.45, expenseAmountMinor: 12345, expenseDate: row.nextDueDate });
  expect(plan.update.$set.nextDueDate.toISOString()).toBe("2027-01-01T00:00:00.000Z");
  expect(plan.expense.id).toBe(crypto.createHash("sha256").update("mock:2026-12-01T00:00:00.000Z").digest("hex"));
});

test("legacy rupees remain supported while inconsistent or invalid amounts are refused", () => {
  const legacy = { ...row, expenseAmountMinor: undefined, expenseAmount: 1.25 };
  expect(service.planOccurrence(legacy, later).expense.expenseAmountMinor).toBe(125);
  for (const expenseAmountMinor of [0, -1, 1.5, 124, Number.MAX_SAFE_INTEGER + 1]) {
    expect(() => service.planOccurrence({ ...legacy, expenseAmountMinor }, later)).toThrow();
  }
});

test("skips and expiration do not create a charge", () => {
  const skip = service.planOccurrence({ ...row, skippedDates: ["2026-12-01"] }, later);
  expect(skip.expense).toBeUndefined();
  expect(skip.notice).toBeUndefined();
  expect(skip.update.$pull.skippedDates).toBe("2026-12-01");
  const expired = service.planOccurrence({ ...row, endDate: new Date("2026-11-30") }, later);
  expect(expired.expense).toBeUndefined();
  expect(expired.update.$set.status).toBe("ended");
  expect(expired.notice.type).toBe("recurring-expense-ended");
});
