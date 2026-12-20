"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { observe, run } = require("./dat001-observe.cjs");

const now = new Date("2027-01-02T00:00:00Z");
const due = new Date("2027-01-01T00:00:00Z");

function records() {
  return {
    expenses: [{ expenseAmount: 12.34, expenseAmountMinor: 1234 }],
    incomes: [{ incomeAmount: 10, incomeAmountMinor: 1000 }],
    budgets: [{ budget: 20, budgetMinor: 2000, spent: 0, spentMinor: 0 }],
    recurringexpenses: [{
      expenseAmount: 5, expenseAmountMinor: 500, status: "active",
      nextDueDate: new Date("2027-02-01T00:00:00Z"), userId: 1
    }],
    migrationledgers: [],
    users: [{ _id: 1 }]
  };
}

async function check(edit = () => {}) {
  const data = records();
  edit(data);
  const original = structuredClone(data);
  const session = {};
  const db = {
    collection(name) {
      return {
        find(query, opts) {
          assert.equal(session, opts.session);
          return data[name].filter(row => !query.status || query.status === row.status);
        },
        countDocuments(query, opts) {
          assert.equal(session, opts.session);
          return data[name].length;
        },
        findOne(query, opts) {
          assert.equal(session, opts.session);
          if (name === "migrationledgers") return data[name].find(row => row.migrationId === query.migrationId);
          return data[name].find(row => row._id === query._id);
        }
      };
    }
  };
  const result = await observe(db, session, now);
  assert.deepEqual(data, original);
  return result;
}

test("compares all five fields on one read-only snapshot", async () => {
  assert.equal(await check(), true);
  for (const [name, field] of [
    ["expenses","expenseAmount"], ["incomes","incomeAmount"], ["budgets","budget"],
    ["budgets","spent"], ["recurringexpenses","expenseAmount"]
  ]) {
    assert.equal(await check(data => { data[name][0][field + "Minor"] += 1; }), false);
    assert.equal(await check(data => { delete data[name][0][field + "Minor"]; }), false);
    assert.equal(await check(data => { delete data[name][0][field]; }), false);
  }
});

test("requires the removal marker and rejects returning legacy values", async () => {
  const convert = data => {
    delete data.expenses[0].expenseAmount;
    delete data.incomes[0].incomeAmount;
    delete data.budgets[0].budget;
    delete data.budgets[0].spent;
    delete data.recurringexpenses[0].expenseAmount;
    data.migrationledgers.push({ migrationId: "20260910-remove-legacy-money-fields" });
  };
  assert.equal(await check(convert), true);
  for (const edit of [
    d => { d.migrationledgers.length = 0; },
    d => { d.budgets[0].spent = 0; },
    d => { delete d.expenses[0].expenseAmountMinor; },
    d => { d.incomes[0].incomeAmountMinor = 10.5; },
    d => { d.recurringexpenses[0].nextDueDate = due; },
  ]) {
    assert.equal(await check(data => { convert(data); edit(data); }), false);
  }
});

test("rejects empty input, fractional paise and invalid dates", async () => {
  assert.equal(await check(data => Object.values(data).forEach(rows => { rows.length = 0; })), false);
  assert.equal(await check(data => { data.budgets[0].spentMinor = 0.5; }), false);
  assert.equal(await check(data => { data.recurringexpenses[0].nextDueDate = null; }), false);
});

test("detects an unprocessed due date after a full day across New Year", async () => {
  const schedule = changes => check(data => Object.assign(data.recurringexpenses[0], { nextDueDate: due }, changes));
  assert.equal(await schedule({}), false);
  assert.equal(await schedule({ nextDueDate: new Date(due.getTime() + 1) }), true);
  assert.equal(await schedule({ posting: true }), false);
  assert.equal(await schedule({ status: "paused" }), true);
  assert.equal(await schedule({ status: "ended" }), true);
  assert.equal(await schedule({ endDate: new Date("2026-12-31") }), true);
  assert.equal(await schedule({ skippedDates: ["2027-01-01"] }), true);
  assert.equal(await schedule({ nextDueDate: new Date("2026-12-31T20:00:00Z"), skippedDates: ["2027-01-01"] }), true);
  assert.equal(await check(data => {
    data.recurringexpenses[0].nextDueDate = due;
    data.users[0].deletionRequestedAt = due;
  }), true);
});

test("rejects wrong targets before connecting and redacts client errors", async () => {
  assert.equal(await run(""), false);
  assert.equal(await run("mongodb+srv://example.invalid/other"), false);
  const child = spawnSync(process.execPath, [require.resolve("./dat001-observe.cjs")], {
    encoding: "utf8", env: { ...process.env, DAT001_URI: "mongodb+srv://hidden:sentinel@/invalid" }
  });
  assert.equal(child.status, 1);
  assert.equal(child.stderr, "");
  assert.equal(child.stdout.trim(), "DAT-001 observation failed.");
});
