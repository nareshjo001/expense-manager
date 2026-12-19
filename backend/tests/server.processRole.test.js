// Verify which jobs server startup registers without running cron callbacks.
"use strict";

const MIN_SECRET_LENGTH = 32;

// Restored in afterEach rather than at the end of loadServer(): server.js's
// startServer() is async, so anything read after the first await -- the
// role reported in the server_started log line, for one -- would see the
// restored environment if loadServer put it back itself.
const ORIGINAL_ENV = process.env;

afterEach(() => {
  process.env = ORIGINAL_ENV;
  jest.resetModules();
  jest.restoreAllMocks();
});

// Loads server.js with everything external stubbed, and reports which cron
// modules it pulled in.
async function loadServer({ processRole, recurringCron } = {}) {
  jest.resetModules();

  const env = {
    ...process.env,
    NODE_ENV: "test",
    MONGO_CONN: "mongodb://localhost:27017/balenisa",
    JWT_SECRET: "a".repeat(MIN_SECRET_LENGTH),
    REFRESH_TOKEN_SECRET: "b".repeat(MIN_SECRET_LENGTH),
  };
  if (processRole === undefined) delete env.PROCESS_ROLE;
  else env.PROCESS_ROLE = processRole;

  if (recurringCron === undefined) delete env.RECURRING_CRON_ENABLED;
  else env.RECURRING_CRON_ENABLED = recurringCron;
  process.env = env;

  const scheduled = [];
  const track = (name) => {
    scheduled.push(name);
    return {};
  };

  jest.doMock("../cron/recurringJob", () => track("recurringJob"), { virtual: false });
  jest.doMock("../cron/retryPush", () => track("retryPush"), { virtual: false });
  jest.doMock("../cron/feedbackCollector", () => track("feedbackCollector"), { virtual: false });
  jest.doMock("../cron/accountDeletionJob", () => track("accountDeletionJob"), { virtual: false });
  jest.doMock("../cron/staleDeviceCleanup", () => track("staleDeviceCleanup"), { virtual: false });
  jest.doMock("../cron/exportGeneration", () => track("exportGeneration"), { virtual: false });
  jest.doMock("../cron/exportCleanup", () => track("exportCleanup"), { virtual: false });
  jest.doMock("../cron/receiptRetention", () => track("receiptRetention"), { virtual: false });
  jest.doMock("../cron/importSessionRetention", () => track("importSessionRetention"), { virtual: false });

  const listen = jest.fn((port, host, cb) => {
    if (cb) cb();
    return { close: jest.fn() };
  });
  jest.doMock("../app", () => ({ listen }));
  jest.doMock("../config/db", () => jest.fn(async () => {}));
  jest.doMock("../config/redis", () => ({
    connectRedis: jest.fn(async () => ({ connected: true })),
    isRedisAvailable: () => true,
    redisClient: {},
  }));
  jest.doMock("dotenv", () => ({ config: () => ({}) }));

  const logEvent = jest.fn();
  jest.doMock("../utils/logger", () => ({ logEvent }));
  require("../server");

  // The cron require()s happen synchronously at module load, but
  // startServer() is async -- app.listen() is reached only after connectDB()
  // and connectRedis() resolve. Flush the microtask queue so `listen` is
  // observable to the assertions below.
  await new Promise((resolve) => {
    setImmediate(resolve);
  });

  const started = logEvent.mock.calls.find(([entry]) => entry.event === "server_started")?.[0];
  return { scheduled, listen, started };
}

describe("PROCESS_ROLE gates the cron jobs", () => {
  test("PROCESS_ROLE=web schedules NO jobs", async () => {
    const { scheduled } = await loadServer({ processRole: "web" });
    expect(scheduled).toEqual([]);
  });

  test("PROCESS_ROLE=worker schedules all nine", async () => {
    const { scheduled } = await loadServer({ processRole: "worker" });
    expect(scheduled.sort()).toEqual([
      "accountDeletionJob",
      "exportCleanup",
      "exportGeneration",
      "feedbackCollector",
      "importSessionRetention",
      "receiptRetention",
      "recurringJob",
      "retryPush",
      "staleDeviceCleanup",
    ]);
  });

  test("an unset PROCESS_ROLE still schedules them -- the default is behaviour-preserving", async () => {
    // A deployment that upgrades to this version without setting anything
    // must keep running recurring expenses, push retries, ML feedback
    // collection, the account-deletion purge, the stale-device sweep, both
    // export jobs, and the receipt retention sweep. Defaulting to "web"
    // would stop all eight while every instance stayed healthy and served
    // traffic -- the hardest kind of regression to notice.
    const { scheduled } = await loadServer({ processRole: undefined });
    expect(scheduled.sort()).toEqual([
      "accountDeletionJob",
      "exportCleanup",
      "exportGeneration",
      "feedbackCollector",
      "importSessionRetention",
      "receiptRetention",
      "recurringJob",
      "retryPush",
      "staleDeviceCleanup",
    ]);
  });

  test.each(["all", "worker", undefined])(
    "disabling recurring cron leaves all eight other jobs and HTTP for role %s",
    async (processRole) => {
      const { scheduled, listen, started } = await loadServer({ processRole, recurringCron: "false" });
      expect(scheduled.sort()).toEqual([
        "accountDeletionJob",
        "exportCleanup",
        "exportGeneration",
        "feedbackCollector",
        "importSessionRetention",
        "receiptRetention",
        "retryPush",
        "staleDeviceCleanup",
      ]);
      expect(listen).toHaveBeenCalledTimes(1);
      expect(started).toMatchObject({ schedulesJobs: true, schedulesRecurringJob: false });
    }
  );

  test("enabling recurring cron on all restores exactly one recurring job", async () => {
    const { scheduled, started } = await loadServer({ processRole: "all", recurringCron: "true" });
    expect(scheduled).toHaveLength(9);
    expect(scheduled.filter((job) => job === "recurringJob")).toHaveLength(1);
    expect(started).toMatchObject({ schedulesJobs: true, schedulesRecurringJob: true });
  });

  test("the recurring switch never makes a web service schedule jobs", async () => {
    const { scheduled, started } = await loadServer({ processRole: "web", recurringCron: "true" });
    expect(scheduled).toEqual([]);
    expect(started).toMatchObject({ schedulesJobs: false, schedulesRecurringJob: false });
  });

  test("a web process still serves HTTP", async () => {
    const { listen } = await loadServer({ processRole: "web" });
    expect(listen).toHaveBeenCalled();
  });

  test("a worker process also serves HTTP, so its health probes work", async () => {
    // The worker listens too. A worker with no HTTP port has no /health/live
    // for the platform to probe, so a hung worker would go unnoticed.
    const { listen } = await loadServer({ processRole: "worker" });
    expect(listen).toHaveBeenCalled();
  });
});
