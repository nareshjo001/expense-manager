"use strict";

const CRON_PATH = "node-cron";
const RECEIPT_MODEL_PATH = "../models/Receipt";
const STORAGE_ADAPTER_PATH = "../Services/ReceiptServices/receiptStorageAdapter";
const LEASE_PATH = "../utils/jobLease";
const LOGGER_PATH = "../utils/logger";

const {
  RECEIPT_UNLINKED_RETENTION_DAYS,
  isEligibleForRetentionSweep,
} = require("../utils/receiptLifecycle");

const DAY_MS = 24 * 60 * 60 * 1000;
const RETENTION_MS = RECEIPT_UNLINKED_RETENTION_DAYS * DAY_MS;

function buildStore(docs, { afterBatchRead } = {}) {
  const state = docs.map((d) => ({ ...d }));

  function matches(d, filter) {
    if (filter._id !== undefined && String(d._id) !== String(filter._id)) return false;
    if (filter.linkedExpenseId !== undefined && d.linkedExpenseId !== filter.linkedExpenseId) {
      return false;
    }
    if (filter.storageKey !== undefined && d.storageKey !== filter.storageKey) return false;
    if ("retentionStartedAt" in filter && (d.retentionStartedAt ?? null) !== filter.retentionStartedAt) return false;
    if (filter.uploadedAt?.$lt && !(d.uploadedAt < filter.uploadedAt.$lt)) return false;
    if (filter.uploadedAt && filter.uploadedAt.$lte) {
      if (!(d.uploadedAt instanceof Date) || d.uploadedAt.getTime() > filter.uploadedAt.$lte.getTime()) {
        return false;
      }
    }
    return true;
  }

  return {
    state,
    find: jest.fn(async (filter = {}) => {
      const batch = state.filter((d) => matches(d, filter)).map((d) => ({ ...d }));
      if (afterBatchRead) afterBatchRead(state);
      return batch;
    }),
    findOneAndUpdate: jest.fn(async (filter, update) => {
      const doc = state.find((d) => matches(d, filter));
      if (!doc) return null;
      Object.assign(doc, update.$set);
      return { ...doc };
    }),
    findOneAndDelete: jest.fn(async (filter = {}) => {
      const idx = state.findIndex((d) => matches(d, filter));
      if (idx === -1) return null;
      const [removed] = state.splice(idx, 1);
      return { ...removed };
    }),
  };
}

function unlinkedReceipt(overrides = {}) {
  return {
    _id: "receipt1",
    userId: "user1",
    storageKey: "gridfs-key-1",
    linkedExpenseId: null,
    uploadedAt: new Date(Date.now() - RETENTION_MS - DAY_MS),
    ...overrides,
  };
}

function loadJob({ docs, deleteReceiptObjectImpl, afterBatchRead } = {}) {
  jest.resetModules();

  const store = buildStore(docs || [], { afterBatchRead });
  const deleteReceiptObject = jest.fn(deleteReceiptObjectImpl || (async () => {}));
  const scheduled = {};

  jest.doMock(CRON_PATH, () => ({
    schedule: (expr, handler) => {
      scheduled.expr = expr;
      scheduled.handler = handler;
      return { stop: () => {} };
    },
  }));
  jest.doMock(RECEIPT_MODEL_PATH, () => store);
  jest.doMock(
    STORAGE_ADAPTER_PATH,
    () => ({ deleteReceiptObject }),
    { virtual: true }
  );
  jest.doMock(LEASE_PATH, () => ({
    runWithLease: async (_name, _ttl, fn) => {
      await fn({ isHeld: () => true });
      return { ran: true };
    },
  }));
  jest.doMock(LOGGER_PATH, () => ({ logEvent: jest.fn() }));

  const mod = require("../cron/receiptRetention");
  return { ...mod, store, deleteReceiptObject, scheduledExpr: () => scheduled.expr, run: () => scheduled.handler() };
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

describe("runReceiptRetentionJob -- deletes an eligible unlinked receipt", () => {
  test("an unlinked receipt past the retention window gets its storage object deleted and its document removed", async () => {
    const receipt = unlinkedReceipt();
    expect(isEligibleForRetentionSweep(receipt, new Date())).toBe(true);

    const { run, store, deleteReceiptObject } = loadJob({ docs: [receipt] });

    await run();

    expect(deleteReceiptObject).toHaveBeenCalledTimes(1);
    expect(deleteReceiptObject).toHaveBeenCalledWith("gridfs-key-1");
    expect(store.state.find((d) => d._id === "receipt1")).toBeUndefined();
  });
});

describe("runReceiptRetentionJob -- leaves a not-yet-eligible receipt alone", () => {
  test("an unlinked receipt NOT yet past the retention window is left untouched", async () => {
    const notYetEligible = unlinkedReceipt({
      _id: "receipt2",
      uploadedAt: new Date(Date.now() - DAY_MS),
    });
    expect(isEligibleForRetentionSweep(notYetEligible, new Date())).toBe(false);

    const { run, store, deleteReceiptObject } = loadJob({ docs: [notYetEligible] });

    await run();

    expect(deleteReceiptObject).not.toHaveBeenCalled();
    expect(store.state).toHaveLength(1);
    expect(store.state[0]._id).toBe("receipt2");
  });
});

describe("runReceiptRetentionJob -- a linked receipt is never touched", () => {
  test("a linked receipt, however old, is NEVER swept even though it would otherwise be past the window", async () => {
    const linkedButAncient = unlinkedReceipt({
      _id: "receipt3",
      linkedExpenseId: "expense-1",
      uploadedAt: new Date(Date.now() - RETENTION_MS * 10),
    });
    expect(isEligibleForRetentionSweep(linkedButAncient, new Date())).toBe(false);

    const { run, store, deleteReceiptObject } = loadJob({ docs: [linkedButAncient] });

    await run();

    expect(deleteReceiptObject).not.toHaveBeenCalled();
    expect(store.state).toHaveLength(1);
    expect(store.state[0]._id).toBe("receipt3");
  });
});

describe("runReceiptRetentionJob -- idempotent against an already-gone storage object", () => {
  test("a receipt whose GridFS object is already gone still gets its document removed without the job throwing", async () => {
    const receipt = unlinkedReceipt({ _id: "receipt4", storageKey: "already-gone-key" });

    const { run, store, deleteReceiptObject } = loadJob({
      docs: [receipt],
      deleteReceiptObjectImpl: async () => undefined,
    });

    await expect(run()).resolves.toBeUndefined();

    expect(deleteReceiptObject).toHaveBeenCalledWith("already-gone-key");
    expect(store.state.find((d) => d._id === "receipt4")).toBeUndefined();
  });
});

describe("runReceiptRetentionJob -- fail-open per item on a genuine storage failure", () => {
  test("a storage failure keeps the record for retry and does not stop the rest of the batch", async () => {
    const failing = unlinkedReceipt({ _id: "receiptFail", storageKey: "key-fail" });
    const okay = unlinkedReceipt({ _id: "receiptOk", storageKey: "key-ok" });

    const { run, store, deleteReceiptObject } = loadJob({
      docs: [failing, okay],
      deleteReceiptObjectImpl: async (storageKey) => {
        if (storageKey === "key-fail") {
          throw new Error("gridfs connection lost");
        }
      },
    });

    await expect(run()).resolves.toBeUndefined();

    expect(deleteReceiptObject).toHaveBeenCalledTimes(2);

    const stillThere = store.state.find((d) => d._id === "receiptFail");
    expect(stillThere).toBeDefined();
    expect(stillThere.storageKey).toBe("key-fail");

    expect(store.state.find((d) => d._id === "receiptOk")).toBeUndefined();
  });

  test("does not throw when the DB query itself fails", async () => {
    jest.resetModules();
    jest.doMock(CRON_PATH, () => ({ schedule: jest.fn() }));
    jest.doMock(RECEIPT_MODEL_PATH, () => ({
      find: jest.fn(async () => {
        throw new Error("db down");
      }),
      findOneAndDelete: jest.fn(),
    }));
    jest.doMock(
      STORAGE_ADAPTER_PATH,
      () => ({ deleteReceiptObject: jest.fn() }),
      { virtual: true }
    );
    jest.doMock(LEASE_PATH, () => ({
      runWithLease: async (_n, _t, fn) => {
        await fn({ isHeld: () => true });
        return { ran: true };
      },
    }));
    jest.doMock(LOGGER_PATH, () => ({ logEvent: jest.fn() }));

    const { runReceiptRetentionJob } = require("../cron/receiptRetention");
    await expect(runReceiptRetentionJob({ isHeld: () => true })).resolves.toBeUndefined();
  });
});

describe("runReceiptRetentionJob -- lease loss mid-run", () => {
  test("stops early once the lease is lost, leaving later eligible items untouched", async () => {
    jest.resetModules();
    const store = buildStore([
      unlinkedReceipt({ _id: "receiptA" }),
      unlinkedReceipt({ _id: "receiptB" }),
    ]);
    const deleteReceiptObject = jest.fn(async () => {});
    const scheduled = {};

    jest.doMock(CRON_PATH, () => ({
      schedule: (expr, handler) => {
        scheduled.handler = handler;
        return { stop: () => {} };
      },
    }));
    jest.doMock(RECEIPT_MODEL_PATH, () => store);
    jest.doMock(
      STORAGE_ADAPTER_PATH,
      () => ({ deleteReceiptObject }),
      { virtual: true }
    );
    jest.doMock(LEASE_PATH, () => ({
      runWithLease: async (_n, _t, fn) => {
        await fn({ isHeld: () => false });
        return { ran: true };
      },
    }));
    jest.doMock(LOGGER_PATH, () => ({ logEvent: jest.fn() }));

    require("../cron/receiptRetention");
    await scheduled.handler();

    expect(deleteReceiptObject).not.toHaveBeenCalled();
    expect(store.state).toHaveLength(2);
  });
});

describe("runReceiptRetentionJob -- race condition: relinked between find() and per-item delete", () => {
  test("a receipt that got linked between the initial find and the per-item delete is NOT deleted", async () => {
    const receipt = unlinkedReceipt({ _id: "receiptRace", storageKey: "key-race" });

    const { run, store, deleteReceiptObject } = loadJob({
      docs: [receipt],
      afterBatchRead: (state) => { state[0].linkedExpenseId = "expense-just-linked"; },
    });

    await run();

    expect(deleteReceiptObject).not.toHaveBeenCalled();
    const survivor = store.state.find((d) => d._id === "receiptRace");
    expect(survivor).toBeDefined();
    expect(survivor.linkedExpenseId).toBe("expense-just-linked");
  });
});

describe("receipt retention boundaries and recovery", () => {
  afterEach(() => jest.useRealTimers());

  test("the exact cutoff is preserved, one millisecond older is eligible", async () => {
    jest.useFakeTimers().setSystemTime(new Date("2026-12-13T06:00:00Z"));
    const cutoff = Date.now() - RETENTION_MS;
    const { run, store, deleteReceiptObject } = loadJob({ docs: [
      unlinkedReceipt({ uploadedAt: new Date(cutoff) }),
      unlinkedReceipt({ _id: "older", storageKey: "old-key", uploadedAt: new Date(cutoff - 1) }),
    ] });
    await run();
    expect(deleteReceiptObject.mock.calls).toEqual([["old-key"]]);
    expect(store.state.map((doc) => doc._id)).toEqual(["receipt1"]);
  });

  test("an uncertain storage failure keeps the receipt reserved for a later sweep", async () => {
    const { run, store, deleteReceiptObject } = loadJob({ docs: [unlinkedReceipt()] });
    deleteReceiptObject.mockRejectedValueOnce(new Error("storage timeout"));
    await run();
    expect(store.state[0].retentionStartedAt).toBeInstanceOf(Date);
    expect(store.state[0].storageKey).toBe("gridfs-key-1");
    await run();
    expect(deleteReceiptObject).toHaveBeenCalledTimes(2);
    expect(store.state).toHaveLength(0);
  });

  test("an interrupted record delete retries without exposing a missing image", async () => {
    const images = new Set(["gridfs-key-1"]);
    const { run, store } = loadJob({
      docs: [unlinkedReceipt()],
      deleteReceiptObjectImpl: async (key) => { images.delete(key); },
    });
    store.findOneAndDelete.mockRejectedValueOnce(new Error("db timeout"));
    await run();
    expect(images.size).toBe(0);
    expect(store.state[0].retentionStartedAt).toBeInstanceOf(Date);
    await run();
    expect(store.state).toHaveLength(0);
  });

  test("a failed claim leaves the image and record intact", async () => {
    const { run, store, deleteReceiptObject } = loadJob({ docs: [unlinkedReceipt()] });
    store.findOneAndUpdate.mockRejectedValueOnce(new Error("claim failed"));
    await run();
    expect(deleteReceiptObject).not.toHaveBeenCalled();
    expect(store.state).toHaveLength(1);
  });
});

describe("runReceiptRetentionJob -- schedule and exports", () => {
  test("is scheduled daily at a slot that does not collide with the other daily jobs (03:00/04:00/05:00 are already taken)", () => {
    const { scheduledExpr } = loadJob({ docs: [] });
    const expr = scheduledExpr();
    expect(expr).toMatch(/^\d+ \d+ \* \* \*$/);
    expect(["0 3 * * *", "0 4 * * *", "0 5 * * *"]).not.toContain(expr);
  });

  test("exports runReceiptRetentionJob for direct testing, same pattern as cron/exportCleanup.js", () => {
    const { runReceiptRetentionJob } = loadJob({ docs: [] });
    expect(typeof runReceiptRetentionJob).toBe("function");
  });

  test("no eligible receipts -- a clean no-op run", async () => {
    const { run, deleteReceiptObject } = loadJob({ docs: [] });
    await expect(run()).resolves.toBeUndefined();
    expect(deleteReceiptObject).not.toHaveBeenCalled();
  });
});
