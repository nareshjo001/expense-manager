"use strict";

const SCHEMAS_PATH = "../config/Schemas";
const RECURRING_STATE_PATH = "../Services/RecurringServices/recurringStateService";

const USER_ID = "64f1a2b3c4d5e6f7a8b9c0aa";

function buildRes() {
  const res = { statusCode: null, body: null };
  res.status = (code) => { res.statusCode = code; return res; };
  res.json = (payload) => { res.body = payload; return res; };
  return res;
}

function expenseDoc(dateStr, id) {
  return { _id: id, userId: USER_ID, expenseDate: new Date(dateStr), expenseAmount: 10, expenseName: "x", expenseCategory: "Food" };
}

function makeExpenseModel(allDocs) {
  return {
    find: jest.fn((filter) => {
      let results = allDocs.filter((d) => String(d.userId) === String(filter.userId));

      if (filter.expenseDate && filter.expenseDate.$gte) {
        results = results.filter((d) => d.expenseDate >= filter.expenseDate.$gte && d.expenseDate < filter.expenseDate.$lt);
      }

      if (filter.$or) {
        const [ltClause, eqClause] = filter.$or;
        results = results.filter((d) => {
          if (d.expenseDate.getTime() < ltClause.expenseDate.$lt.getTime()) return true;
          return d.expenseDate.getTime() === eqClause.expenseDate.getTime() && d._id < eqClause._id.$lt;
        });
      }

      const chain = {
        sort: (order) => {
          expect(order).toEqual({ expenseDate: -1, _id: -1 });
          results = [...results].sort((a, b) => b.expenseDate - a.expenseDate || (a._id < b._id ? 1 : -1));
          return chain;
        },
        limit: (n) => {
          results = results.slice(0, n);
          return chain;
        },
        lean: async () => results,
      };
      return chain;
    }),
  };
}

function loadController({ allDocs }) {
  jest.resetModules();

  jest.doMock(SCHEMAS_PATH, () => ({
    UserModel: { findById: jest.fn(async () => ({ _id: USER_ID })) },
    ExpenseModel: makeExpenseModel(allDocs),
  }));

  jest.doMock(RECURRING_STATE_PATH, () => ({
    annotateRecurringState: jest.fn(async (_userId, docs) => docs.map((d) => ({ ...d, isRecurring: false }))),
  }));

  return require("../Controllers/GetExpenseControllers/getbycustom");
}

afterEach(() => {
  jest.resetModules();
  jest.restoreAllMocks();
});

const DOCS = [
  expenseDoc("2026-01-10", "64f1a2b3c4d5e6f7a8b9c001"),
  expenseDoc("2026-01-09", "64f1a2b3c4d5e6f7a8b9c002"),
  expenseDoc("2026-01-08", "64f1a2b3c4d5e6f7a8b9c003"),
  expenseDoc("2026-01-07", "64f1a2b3c4d5e6f7a8b9c004"),
  expenseDoc("2026-01-06", "64f1a2b3c4d5e6f7a8b9c005"),
];

describe("getByCustom -- bounded by default (no pagination params)", () => {
  test("omitting limit still returns a bounded page carrying hasMore/nextCursor", async () => {
    const { getByCustom } = loadController({ allDocs: DOCS });
    const req = { userId: USER_ID, query: { startDate: "2026-01-01", endDate: "2026-01-31" } };
    const res = buildRes();

    await getByCustom(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data).toHaveLength(5);
    expect(res.body.hasMore).toBe(false);
    expect(res.body.nextCursor).toBeNull();
  });

  test("never returns more than DEFAULT_LIMIT documents when limit is omitted", async () => {
    const { DEFAULT_LIMIT } = require("../utils/pagination");
    const many = Array.from({ length: DEFAULT_LIMIT + 25 }, (_, i) =>
      expenseDoc(
        new Date(Date.UTC(2026, 0, 31) - i * 86400000).toISOString().slice(0, 10),
        `64f1a2b3c4d5e6f7a8b9${String(i).padStart(4, "0")}`
      )
    );
    const { getByCustom } = loadController({ allDocs: many });
    const req = { userId: USER_ID, query: { startDate: "2025-01-01", endDate: "2026-12-31" } };
    const res = buildRes();

    await getByCustom(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body.data).toHaveLength(DEFAULT_LIMIT);
    expect(res.body.hasMore).toBe(true);
    expect(typeof res.body.nextCursor).toBe("string");
  });
});

describe("getByCustom -- cursor pagination", () => {
  test.each([
    ["51 distinct dates", false],
    ["equal timestamps across rows 50 and 51", true],
  ])("keeps newest-first cursor order for %s", async (_scenario, tie) => {
    const docs = Array.from({ length: 51 }, (_, i) => {
      const day = tie && i === 0 ? 2 : i + 1;
      return expenseDoc(Date.UTC(2026, 0, day, 12), (i + 1).toString(16).padStart(24, "0"));
    });
    const { getByCustom } = loadController({ allDocs: docs });
    const { decodeCursor } = require("../utils/pagination");
    const query = { startDate: "2026-01-01", endDate: "2026-02-28" };
    const first = buildRes();
    await getByCustom({ userId: USER_ID, query }, first);

    expect(first.statusCode).toBe(200);
    expect(first.body.data).toHaveLength(50);
    expect(first.body.hasMore).toBe(true);
    expect(decodeCursor(first.body.nextCursor)).toEqual({ date: docs[1].expenseDate, id: docs[1]._id });

    const last = buildRes();
    await getByCustom({ userId: USER_ID, query: { ...query, cursor: first.body.nextCursor } }, last);
    expect(last.statusCode).toBe(200);
    expect(last.body.data).toHaveLength(1);
    expect(last.body.hasMore).toBe(false);
    expect(last.body.nextCursor).toBeNull();
    const rows = [...first.body.data, ...last.body.data];
    expect(rows.map((row) => row._id)).toEqual(docs.map((doc) => doc._id).reverse());
  });

  test("returns a bounded first page with hasMore and a usable nextCursor", async () => {
    const { getByCustom } = loadController({ allDocs: DOCS });
    const req = { userId: USER_ID, query: { startDate: "2026-01-01", endDate: "2026-01-31", limit: "2" } };
    const res = buildRes();

    await getByCustom(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body.data).toHaveLength(2);
    expect(res.body.hasMore).toBe(true);
    expect(typeof res.body.nextCursor).toBe("string");
  });

  test("paging through with the returned cursor never repeats or skips a document", async () => {
    const { getByCustom } = loadController({ allDocs: DOCS });
    const seenIds = [];
    let cursor;
    let hasMore = true;

    while (hasMore) {
      const req = { userId: USER_ID, query: { startDate: "2026-01-01", endDate: "2026-01-31", limit: "2", ...(cursor ? { cursor } : {}) } };
      const res = buildRes();
      await getByCustom(req, res);

      res.body.data.forEach((d) => seenIds.push(d._id));
      hasMore = res.body.hasMore;
      cursor = res.body.nextCursor;
    }

    expect(new Set(seenIds).size).toBe(5);
    expect(seenIds).toHaveLength(5);
  });

  test("rejects an invalid limit with a stable error code, before any query runs", async () => {
    const { getByCustom } = loadController({ allDocs: DOCS });
    const req = { userId: USER_ID, query: { startDate: "2026-01-01", endDate: "2026-01-31", limit: "not-a-number" } };
    const res = buildRes();

    await getByCustom(req, res);

    expect(res.statusCode).toBe(400);
    expect(res.body.errorCode).toBe("INVALID_PAGINATION_PARAMS");
  });

  test("accepts a well-formed cursor supplied without a limit, using the default page size", async () => {
    const { encodeCursor } = require("../utils/pagination");
    const { getByCustom } = loadController({ allDocs: DOCS });
    const validCursor = encodeCursor({ date: new Date("2026-01-08"), id: "64f1a2b3c4d5e6f7a8b9c003" });
    const req = { userId: USER_ID, query: { startDate: "2026-01-01", endDate: "2026-01-31", cursor: validCursor } };
    const res = buildRes();

    await getByCustom(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.hasMore).toBe(false);
  });

  test("still rejects a present but out-of-range limit rather than defaulting", async () => {
    const { MAX_LIMIT } = require("../utils/pagination");
    const { getByCustom } = loadController({ allDocs: DOCS });
    const req = { userId: USER_ID, query: { startDate: "2026-01-01", endDate: "2026-01-31", limit: String(MAX_LIMIT + 1) } };
    const res = buildRes();

    await getByCustom(req, res);

    expect(res.statusCode).toBe(400);
    expect(res.body.errorCode).toBe("INVALID_PAGINATION_PARAMS");
  });
});
