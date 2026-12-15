"use strict";

const SCHEMAS_PATH = "../config/Schemas";
const RECURRING_STATE_PATH = "../Services/RecurringServices/recurringStateService";
const PERIOD_RESOLVER_PATH = "../Services/InsightServices/periodResolver";

const USER_ID = "64f1a2b3c4d5e6f7a8b9c0aa";
const DOC_COUNT = 5000;
const PAGE_SIZE = 100;
// Allow for slower hosts while catching pathological slowdowns.
const WALL_CLOCK_BUDGET_MS = 5000;

function objectId(n) {
  return n.toString(16).padStart(24, "0");
}

// Tied dates exercise the cursor's secondary key.
function buildDocs(count, makeDoc) {
  const docs = [];
  let dayOffset = 0;
  let idCounter = 1;
  while (docs.length < count) {
    const sameDayCount = 1 + (dayOffset % 4);
    const dateStr = new Date(Date.UTC(2020, 0, 1 + dayOffset)).toISOString();
    for (let i = 0; i < sameDayCount && docs.length < count; i++) {
      docs.push(makeDoc(dateStr, objectId(idCounter++)));
    }
    dayOffset++;
  }
  return docs;
}

function buildRes() {
  const res = { statusCode: null, body: null };
  res.status = (code) => { res.statusCode = code; return res; };
  res.json = (payload) => { res.body = payload; return res; };
  return res;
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
        sort: () => {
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

function makeIncomeModel(allDocs) {
  return {
    find: jest.fn((filter) => {
      let results = allDocs.filter((d) => String(d.userId) === String(filter.userId));

      if (filter.incomeDate && filter.incomeDate.$gte) {
        results = results.filter((d) => d.incomeDate >= filter.incomeDate.$gte && d.incomeDate < filter.incomeDate.$lt);
      }

      if (filter.$or) {
        const [ltClause, eqClause] = filter.$or;
        results = results.filter((d) => {
          if (d.incomeDate.getTime() < ltClause.incomeDate.$lt.getTime()) return true;
          return d.incomeDate.getTime() === eqClause.incomeDate.getTime() && d._id < eqClause._id.$lt;
        });
      }

      const chain = {
        sort: () => {
          results = [...results].sort((a, b) => b.incomeDate - a.incomeDate || (a._id < b._id ? 1 : -1));
          return chain;
        },
        limit: (n) => {
          results = results.slice(0, n);
          return chain;
        },
        lean: async () => results,
        then: (resolve) => resolve(results),
      };
      return chain;
    }),
  };
}

function loadExpenseController(allDocs) {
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

function loadIncomeController(allDocs) {
  jest.resetModules();
  jest.doMock(SCHEMAS_PATH, () => ({
    UserModel: { findById: jest.fn(async () => ({ _id: USER_ID })) },
    IncomeModel: makeIncomeModel(allDocs),
  }));
  jest.doMock(PERIOD_RESOLVER_PATH, () => ({
    resolvePeriod: jest.fn(() => null),
  }));
  return require("../Controllers/IncomeControllers/getIncome");
}

afterEach(() => {
  jest.resetModules();
  jest.restoreAllMocks();
});

describe("GET /expense/search -- large-dataset cursor pagination", () => {
  test(`walks all ${DOC_COUNT} documents across many pages with no duplicates, no gaps, correct order, and a bounded page size, within ${WALL_CLOCK_BUDGET_MS}ms`, async () => {
    const docs = buildDocs(DOC_COUNT, (dateStr, id) => ({
      _id: id,
      userId: USER_ID,
      expenseDate: new Date(dateStr),
      expenseAmount: 10,
      expenseName: "x",
      expenseCategory: "Food",
    }));
    const { getByCustom } = loadExpenseController(docs);

    const startedAt = Date.now();
    const seenIds = [];
    let pageCount = 0;
    let cursor;
    let hasMore = true;

    while (hasMore) {
      const req = { userId: USER_ID, query: { startDate: "2020-01-01", endDate: "2050-01-01", limit: String(PAGE_SIZE), ...(cursor ? { cursor } : {}) } };
      const res = buildRes();
      await getByCustom(req, res);

      expect(res.statusCode).toBe(200);
      pageCount += 1;
      if (res.body.hasMore) {
        expect(res.body.data).toHaveLength(PAGE_SIZE);
      } else {
        expect(res.body.data.length).toBeLessThanOrEqual(PAGE_SIZE);
      }

      res.body.data.forEach((d) => seenIds.push(d._id));
      hasMore = res.body.hasMore;
      cursor = res.body.nextCursor;
    }

    const elapsedMs = Date.now() - startedAt;

    expect(seenIds).toHaveLength(DOC_COUNT);
    expect(new Set(seenIds).size).toBe(DOC_COUNT);
    expect(pageCount).toBe(Math.ceil(DOC_COUNT / PAGE_SIZE));

    const expectedIds = [...docs]
      .sort((a, b) => b.expenseDate - a.expenseDate || b._id.localeCompare(a._id))
      .map((doc) => doc._id);
    expect(seenIds).toEqual(expectedIds);
    expect(elapsedMs).toBeLessThan(WALL_CLOCK_BUDGET_MS);
  });
});

describe("GET /income/get -- large-dataset cursor pagination", () => {
  test(`walks all ${DOC_COUNT} documents across many pages with no duplicates, no gaps, and a bounded page size, within ${WALL_CLOCK_BUDGET_MS}ms`, async () => {
    const docs = buildDocs(DOC_COUNT, (dateStr, id) => ({
      _id: id,
      userId: USER_ID,
      incomeDate: new Date(dateStr),
      incomeAmount: 100,
      incomeSource: "salary",
    }));
    const { getIncome } = loadIncomeController(docs);

    const startedAt = Date.now();
    const seenIds = [];
    let pageCount = 0;
    let cursor;
    let hasMore = true;

    while (hasMore) {
      const req = { userId: USER_ID, query: { limit: String(PAGE_SIZE), ...(cursor ? { cursor } : {}) } };
      const res = buildRes();
      await getIncome(req, res);

      expect(res.statusCode).toBe(200);
      pageCount += 1;
      if (res.body.hasMore) {
        expect(res.body.data).toHaveLength(PAGE_SIZE);
      } else {
        expect(res.body.data.length).toBeLessThanOrEqual(PAGE_SIZE);
      }

      res.body.data.forEach((d) => seenIds.push(d._id));
      hasMore = res.body.hasMore;
      cursor = res.body.nextCursor;
    }

    const elapsedMs = Date.now() - startedAt;

    expect(seenIds).toHaveLength(DOC_COUNT);
    expect(new Set(seenIds).size).toBe(DOC_COUNT);
    expect(pageCount).toBe(Math.ceil(DOC_COUNT / PAGE_SIZE));

    for (let i = 1; i < seenIds.length; i++) {
      expect(seenIds[i] < seenIds[i - 1]).toBe(true);
    }

    expect(elapsedMs).toBeLessThan(WALL_CLOCK_BUDGET_MS);
  });
});
