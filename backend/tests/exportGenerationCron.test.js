"use strict";

const CRON_PATH = "node-cron";
const EXPORT_REQUEST_PATH = "../models/ExportRequest";
const SERVICE_PATH = "../Services/ExportServices/exportGenerationService";
const LEASE_PATH = "../utils/jobLease";
const LOGGER_PATH = "../utils/logger";
const FS_PATH = "fs/promises";

const { EXPORT_STATUSES } = require("../utils/exportTypes");

// Simulate atomic claims in memory.
function buildStore(docs) {
  const state = docs.map((d) => ({ ...d }));

  function matches(doc, filter) {
    return Object.entries(filter).every(([key, value]) => {
      if (value?.$lte) return doc[key] <= value.$lte;
      if (value instanceof Date) return doc[key]?.getTime() === value.getTime();
      return doc[key] === value;
    });
  }

  return {
    state,
    find: jest.fn(async (filter) => state.filter((d) => matches(d, filter)).map((d) => ({ ...d }))),
    exists: jest.fn(async (filter) => state.some((d) => matches(d, filter))),
    findOneAndUpdate: jest.fn(async (filter, update, options) => {
      const doc = state.find((d) => matches(d, filter));
      if (!doc) return null;
      const before = { ...doc };
      Object.assign(doc, update.$set, { updatedAt: new Date() });
      return options?.returnDocument === "after" ? { ...doc } : before;
    }),
    findOneAndDelete: jest.fn(async (filter) => {
      const index = state.findIndex((d) => matches(d, filter));
      return index < 0 ? null : state.splice(index, 1)[0];
    }),
    updateOne: jest.fn(async (filter, update) => {
      const doc = state.find((d) => matches(d, filter));
      if (doc) Object.assign(doc, update.$set, { updatedAt: new Date() });
      return { acknowledged: true, matchedCount: doc ? 1 : 0 };
    }),
  };
}

const token = "a".repeat(48);
const originalPath = require("path").join(__dirname, "..", "generated-exports", token + ".json");

function queuedRequest(overrides = {}) {
  return {
    _id: "req1",
    userId: "user1",
    domain: "expenses",
    format: "json",
    dateFrom: null,
    dateTo: null,
    status: EXPORT_STATUSES.QUEUED,
    downloadToken: token,
    ...overrides,
  };
}

function loadJob({ docs, generateImpl } = {}) {
  jest.resetModules();

  const store = buildStore(docs || []);
  const generateExportPayload = jest.fn(
    generateImpl || (async () => ({ content: "x", rowCount: 1, contentType: "application/json" }))
  );
  const mkdir = jest.fn(async () => {});
  const files = new Set();
  const writeFile = jest.fn(async (name) => { files.add(name); });
  const open = jest.fn(async (name, flags) => {
    if (flags === "wx" && files.has(name)) throw Object.assign(new Error("exists"), { code: "EEXIST" });
    files.add(name);
    return { writeFile: (content) => writeFile(name, content), close: jest.fn() };
  });
  const unlink = jest.fn(async (name) => {
    if (!files.delete(name)) throw Object.assign(new Error("missing"), { code: "ENOENT" });
  });
  const scheduled = {};

  jest.doMock(CRON_PATH, () => ({
    schedule: (expr, handler) => {
      scheduled.handler = handler;
      return { stop: () => {} };
    },
  }));
  jest.doMock(EXPORT_REQUEST_PATH, () => store);
  jest.doMock(SERVICE_PATH, () => ({ generateExportPayload }));
  jest.doMock(LEASE_PATH, () => ({
    runWithLease: async (_name, _ttl, fn) => {
      await fn({ isHeld: () => true });
      return { ran: true };
    },
  }));
  jest.doMock(LOGGER_PATH, () => ({ logEvent: jest.fn() }));
  jest.doMock(FS_PATH, () => ({ mkdir, writeFile, open, unlink }));

  const mod = require("../cron/exportGeneration");
  return { ...mod, store, generateExportPayload, mkdir, writeFile, files, unlink, run: () => scheduled.handler() };
}

beforeEach(() => {
  jest.spyOn(console, "log").mockImplementation(() => {});
  jest.spyOn(console, "warn").mockImplementation(() => {});
  jest.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  jest.restoreAllMocks();
  jest.resetModules();
});

describe("runExportGenerationJob -- claim, generate, mark ready", () => {
  test("claims a queued request, generates its payload, writes the file, and marks it ready", async () => {
    const { run, store, generateExportPayload, mkdir, writeFile } = loadJob({
      docs: [queuedRequest()],
      generateImpl: async () => ({ content: '{"a":1}', rowCount: 5, contentType: "application/json" }),
    });

    await run();

    expect(generateExportPayload).toHaveBeenCalledWith({
      userId: "user1",
      domain: "expenses",
      format: "json",
      dateFrom: null,
      dateTo: null,
    });
    expect(mkdir).toHaveBeenCalledTimes(1);
    expect(writeFile).toHaveBeenCalledTimes(1);

    const [filePath, content] = writeFile.mock.calls[0];
    expect(filePath).toBe(originalPath);
    expect(content).toBe('{"a":1}');

    const updated = store.state[0];
    expect(updated.status).toBe(EXPORT_STATUSES.READY);
    expect(updated.rowCount).toBe(5);
    expect(updated.sizeBytes).toBe(Buffer.byteLength('{"a":1}', "utf8"));
    expect(updated.readyAt).toBeInstanceOf(Date);
    expect(updated.expiresAt).toBeInstanceOf(Date);
    expect(updated.expiresAt.getTime()).toBeGreaterThan(updated.readyAt.getTime());
    expect(updated.fileName).toMatch(/^balensia-export-expenses-/);
    expect(updated.errorMessage).toBeNull();
  });

  test("the claim moves status to 'processing' BEFORE generation runs", async () => {
    let statusDuringGeneration;
    const { run, store } = loadJob({
      docs: [queuedRequest()],
      generateImpl: async () => {
        statusDuringGeneration = store.state[0].status;
        return { content: "x", rowCount: 1, contentType: "application/json" };
      },
    });

    await run();

    expect(statusDuringGeneration).toBe(EXPORT_STATUSES.PROCESSING);
  });

  test("passes the request's own dateFrom/dateTo through to generateExportPayload unchanged", async () => {
    const dateFrom = new Date("2026-01-01");
    const dateTo = new Date("2026-01-31");
    const { run, generateExportPayload } = loadJob({
      docs: [queuedRequest({ domain: "income", format: "csv", dateFrom, dateTo, calendarTimeZone: "Asia/Kolkata" })],
    });

    await run();

    expect(generateExportPayload).toHaveBeenCalledWith(
      expect.objectContaining({ domain: "income", format: "csv", dateFrom, dateTo, calendarTimeZone: "Asia/Kolkata" })
    );
  });
});

describe("runExportGenerationJob -- claim-race protection", () => {
  test("skips an item another worker already claimed between the read and this worker's claim", async () => {
    const { run, store, generateExportPayload } = loadJob({ docs: [queuedRequest()] });

    const realFind = store.find.getMockImplementation();
    store.find.mockImplementation(async (...args) => {
      const snapshot = await realFind(...args);
      if (args[0].status === EXPORT_STATUSES.QUEUED) {
        store.state[0].status = EXPORT_STATUSES.PROCESSING;
      }
      return snapshot;
    });

    await run();

    expect(generateExportPayload).not.toHaveBeenCalled();
    expect(store.state[0].status).toBe(EXPORT_STATUSES.PROCESSING);
  });

  test("two concurrent runs over the same queued document generate it only once", async () => {
    const { run, store, generateExportPayload } = loadJob({ docs: [queuedRequest()] });
    await Promise.all([run(), run()]);

    expect(generateExportPayload).toHaveBeenCalledTimes(1);
    expect(store.state[0].status).toBe(EXPORT_STATUSES.READY);
  });
});

describe("deletion and abandoned generation", () => {
  const remove = () => require("../Services/ExportServices/exportRequestService")
    .deleteExportRequest({ userId: "user1", id: "req1" });
  const processing = (ageMinutes) => queuedRequest({
    status: "processing", updatedAt: new Date(Date.now() - ageMinutes * 60000),
  });

  test("deleting during generation leaves no request, output or ready event", async () => {
    const job = loadJob({ docs: [queuedRequest()], generateImpl: async () => {
      await remove();
      return { content: "payload", rowCount: 1 };
    } });
    await job.run();
    expect(job.store.state).toHaveLength(0);
    expect(job.files.size).toBe(0);
    expect(job.writeFile).not.toHaveBeenCalled();
    expect(require(LOGGER_PATH).logEvent).not.toHaveBeenCalledWith(expect.objectContaining({ event: "export_ready" }));
  });

  test("deletion after writing wins over publication even without a stored filePath", async () => {
    const job = loadJob({ docs: [queuedRequest()] });
    const publish = job.store.updateOne.getMockImplementation();
    job.store.updateOne.mockImplementationOnce(async (filter, update) => {
      await remove();
      return publish(filter, update);
    });
    await job.run();
    expect(job.writeFile).toHaveBeenCalledTimes(1);
    expect(job.store.state).toHaveLength(0);
    expect(job.files.size).toBe(0);
    expect(require(LOGGER_PATH).logEvent).not.toHaveBeenCalledWith(expect.objectContaining({ event: "export_ready" }));
  });

  test("reclaims an interrupted job with a partial file, leaving recent work alone", async () => {
    const active = { ...processing(1), _id: "req2", downloadToken: "b".repeat(48) };
    const job = loadJob({ docs: [processing(10), active] });
    job.files.add(originalPath);
    await job.run();
    expect(job.store.state[0].status).toBe("ready");
    expect(job.store.state[0].downloadToken).not.toBe(token);
    expect([...job.files]).toEqual([job.store.state[0].filePath]);
    expect(job.store.state[1]).toEqual(active);
    expect(job.generateExportPayload).toHaveBeenCalledTimes(1);
  });

  test("an older worker cannot publish over or remove its replacement's export", async () => {
    const job = loadJob({ docs: [queuedRequest()] });
    const publish = job.store.updateOne.getMockImplementation();
    job.store.updateOne.mockImplementationOnce(async (filter, update) => {
      job.store.state[0].updatedAt = processing(10).updatedAt;
      await job.run();
      return publish(filter, update);
    });
    await job.run();
    expect(job.generateExportPayload).toHaveBeenCalledTimes(2);
    expect(job.store.state[0]).toMatchObject({ status: "ready", filePath: expect.not.stringContaining(token) });
    expect([...job.files]).toEqual([job.store.state[0].filePath]);
  });

  test("deleting while the handle is open prevents publication", async () => {
    const job = loadJob({ docs: [queuedRequest()] });
    job.writeFile.mockImplementationOnce(async () => {
      await remove();
    });
    await job.run();
    expect(job.writeFile).toHaveBeenCalledTimes(1);
    expect(job.store.state).toHaveLength(0);
    expect(job.files.size).toBe(0);
    expect(require(LOGGER_PATH).logEvent).not.toHaveBeenCalledWith(expect.objectContaining({ event: "export_ready" }));
  });

  test("only one competing worker reclaims the same abandoned job", async () => {
    const job = loadJob({ docs: [processing(10)] });
    job.files.add(originalPath);
    await Promise.all([job.run(), job.run()]);
    expect(job.generateExportPayload).toHaveBeenCalledTimes(1);
    expect(job.store.state[0].status).toBe("ready");
    expect([...job.files]).toEqual([job.store.state[0].filePath]);
  });

  test("a stale worker reporting failure cannot fail the replacement", async () => {
    const job = loadJob({ docs: [queuedRequest()] });
    job.generateExportPayload.mockImplementationOnce(async () => {
      job.store.state[0].updatedAt = processing(10).updatedAt;
      await job.run();
      throw new Error("old worker stopped");
    });
    await job.run();
    expect(job.store.state[0].status).toBe("ready");
    expect([...job.files]).toEqual([job.store.state[0].filePath]);
  });

  test("a busy partial file is retried without losing its original path", async () => {
    const job = loadJob({ docs: [processing(10)] });
    job.files.add(originalPath);
    job.unlink.mockRejectedValueOnce(Object.assign(new Error("busy"), { code: "EBUSY" }));
    await job.run();
    expect(job.store.state[0]).toMatchObject({ status: "processing", downloadToken: token });
    expect(job.generateExportPayload).not.toHaveBeenCalled();
    job.store.state[0].updatedAt = processing(10).updatedAt;
    await job.run();
    expect(job.store.state[0].status).toBe("ready");
    expect([...job.files]).toEqual([job.store.state[0].filePath]);
  });

  test("a failed partial write is cleaned before reporting failure", async () => {
    const job = loadJob({ docs: [queuedRequest()] });
    job.writeFile.mockRejectedValueOnce(new Error("disk full"));
    await job.run();
    expect(job.store.state[0].status).toBe("failed");
    expect(job.files.size).toBe(0);
  });

  test("an uncertain database acknowledgement never removes a successfully published file", async () => {
    const job = loadJob({ docs: [queuedRequest()] });
    const publish = job.store.updateOne.getMockImplementation();
    job.store.updateOne.mockImplementationOnce(async (...args) => {
      await publish(...args);
      throw new Error("connection lost");
    });
    await job.run();
    expect(job.store.state[0].status).toBe("ready");
    expect([...job.files]).toEqual([job.store.state[0].filePath]);
  });

  test("busy storage keeps a cancelled request for retry without regenerating it", async () => {
    const job = loadJob({ docs: [processing(10)] });
    job.files.add(originalPath);
    job.unlink.mockRejectedValueOnce(Object.assign(new Error("busy"), { code: "EBUSY" }));
    await expect(remove()).rejects.toThrow();
    expect(job.store.state[0]).toMatchObject({ status: "expired", deletePending: true });
    await job.run();
    expect(job.generateExportPayload).not.toHaveBeenCalled();
    expect(job.store.state).toHaveLength(0);
    expect(job.files.size).toBe(0);
  });
});

describe("runExportGenerationJob -- failure path", () => {
  test("a generation failure marks the request 'failed' with a sanitized message, never left at 'processing'", async () => {
    const { run, store } = loadJob({
      docs: [queuedRequest()],
      generateImpl: async () => {
        const err = new Error("mongo connection string exposed: mongodb://user:pass@host/db");
        err.code = "SOME_INTERNAL_CODE";
        throw err;
      },
    });

    await run();

    const updated = store.state[0];
    expect(updated.status).toBe(EXPORT_STATUSES.FAILED);
    expect(updated.status).not.toBe(EXPORT_STATUSES.PROCESSING);
    expect(updated.errorMessage).toBe("Export generation failed");
    expect(updated.errorMessage).not.toContain("mongodb://");
    expect(updated.errorMessage).not.toContain("user:pass");
  });

  test("a defensive TOO_MANY_ROWS failure also lands on 'failed', not stuck at 'processing'", async () => {
    const { run, store } = loadJob({
      docs: [queuedRequest()],
      generateImpl: async () => {
        const err = new Error("row count exceeds the maximum");
        err.code = "TOO_MANY_ROWS";
        throw err;
      },
    });

    await run();

    expect(store.state[0].status).toBe(EXPORT_STATUSES.FAILED);
  });

  test("a write failure (disk error) also fails the request rather than leaving it processing forever", async () => {
    jest.resetModules();
    const store = buildStore([queuedRequest()]);
    const generateExportPayload = jest.fn(async () => ({ content: "x", rowCount: 1, contentType: "application/json" }));
    const scheduled = {};

    jest.doMock(CRON_PATH, () => ({
      schedule: (expr, handler) => {
        scheduled.handler = handler;
        return { stop: () => {} };
      },
    }));
    jest.doMock(EXPORT_REQUEST_PATH, () => store);
    jest.doMock(SERVICE_PATH, () => ({ generateExportPayload }));
    jest.doMock(LEASE_PATH, () => ({
      runWithLease: async (_n, _t, fn) => {
        await fn({ isHeld: () => true });
        return { ran: true };
      },
    }));
    jest.doMock(LOGGER_PATH, () => ({ logEvent: jest.fn() }));
    jest.doMock(FS_PATH, () => ({
      mkdir: jest.fn(async () => {
        throw new Error("ENOSPC: no space left on device");
      }),
      writeFile: jest.fn(async () => {}),
    }));

    require("../cron/exportGeneration");
    await scheduled.handler();

    expect(store.state[0].status).toBe(EXPORT_STATUSES.FAILED);
    expect(store.state[0].errorMessage).toBe("Export generation failed");
  });
});

describe("runExportGenerationJob -- lease loss mid-run", () => {
  test("stops early once the lease is lost, leaving later queued items untouched", async () => {
    jest.resetModules();
    const store = buildStore([queuedRequest({ _id: "req1" }), queuedRequest({ _id: "req2" })]);
    const generateExportPayload = jest.fn(async () => ({ content: "x", rowCount: 1, contentType: "application/json" }));
    const scheduled = {};

    jest.doMock(CRON_PATH, () => ({
      schedule: (expr, handler) => {
        scheduled.handler = handler;
        return { stop: () => {} };
      },
    }));
    jest.doMock(EXPORT_REQUEST_PATH, () => store);
    jest.doMock(SERVICE_PATH, () => ({ generateExportPayload }));
    jest.doMock(LEASE_PATH, () => ({
      runWithLease: async (_n, _t, fn) => {
        await fn({ isHeld: () => false });
        return { ran: true };
      },
    }));
    jest.doMock(LOGGER_PATH, () => ({ logEvent: jest.fn() }));
    jest.doMock(FS_PATH, () => ({ mkdir: jest.fn(async () => {}), writeFile: jest.fn(async () => {}) }));

    require("../cron/exportGeneration");
    await scheduled.handler();

    expect(generateExportPayload).not.toHaveBeenCalled();
    expect(store.state[0].status).toBe(EXPORT_STATUSES.QUEUED);
    expect(store.state[1].status).toBe(EXPORT_STATUSES.QUEUED);
  });
});

describe("runExportGenerationJob -- exports", () => {
  test("exports runExportGenerationJob for direct testing, same pattern as cron/staleDeviceCleanup.js", () => {
    const { runExportGenerationJob } = loadJob({ docs: [] });
    expect(typeof runExportGenerationJob).toBe("function");
  });

  test("no queued requests -- a clean no-op run", async () => {
    const { run, generateExportPayload } = loadJob({ docs: [] });
    await expect(run()).resolves.toBeUndefined();
    expect(generateExportPayload).not.toHaveBeenCalled();
  });
});
