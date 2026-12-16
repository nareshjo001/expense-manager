// OPS-002-T05 -- backend/scripts/backup/mongoRestore.js: the fail-closed
// safety gate (assertSafeRestoreTarget) that must refuse to restore into
// production under any circumstance, plus the pure mongorestore argv
// builder. This is the single most safety-critical property in this
// task -- fully unit-testable with plain env-object fixtures, no live
// Mongo needed.
"use strict";

const {
  RestoreSafetyError,
  assertSafeRestoreTarget,
  assertEmptyTarget,
  buildMongorestoreArgs,
  parseRestoredDocumentCount,
} = require("../scripts/backup/mongoRestore");

describe("assertSafeRestoreTarget", () => {
  test("refuses when RESTORE_TARGET_MONGO_CONN is missing entirely", () => {
    expect(() => assertSafeRestoreTarget({ MONGO_CONN: "mongodb://prod/db" })).toThrow(RestoreSafetyError);
    expect(() => assertSafeRestoreTarget({ MONGO_CONN: "mongodb://prod/db" })).toThrow(/RESTORE_TARGET_MONGO_CONN/);
  });

  test("refuses when RESTORE_TARGET_MONGO_CONN is an empty string", () => {
    expect(() =>
      assertSafeRestoreTarget({ MONGO_CONN: "mongodb://prod/db", RESTORE_TARGET_MONGO_CONN: "" })
    ).toThrow(RestoreSafetyError);
  });

  test("refuses when RESTORE_TARGET_MONGO_CONN is only whitespace", () => {
    expect(() =>
      assertSafeRestoreTarget({ MONGO_CONN: "mongodb://prod/db", RESTORE_TARGET_MONGO_CONN: "   " })
    ).toThrow(RestoreSafetyError);
  });

  test("refuses when RESTORE_TARGET_MONGO_CONN is identical to MONGO_CONN", () => {
    const conn = "mongodb://user:pass@prod-host:27017/expense_manager";
    expect(() => assertSafeRestoreTarget({ MONGO_CONN: conn, RESTORE_TARGET_MONGO_CONN: conn })).toThrow(
      RestoreSafetyError
    );
    expect(() => assertSafeRestoreTarget({ MONGO_CONN: conn, RESTORE_TARGET_MONGO_CONN: conn })).toThrow(
      /identical to MONGO_CONN/
    );
  });

  test("accepts a RESTORE_TARGET_MONGO_CONN that differs from MONGO_CONN", () => {
    const target = "mongodb://127.0.0.1:27017/restore_scratch_db";
    const result = assertSafeRestoreTarget({
      MONGO_CONN: "mongodb://prod-host:27017/expense_manager",
      RESTORE_TARGET_MONGO_CONN: target,
    });
    expect(result).toBe(target);
  });

  test("accepts a RESTORE_TARGET_MONGO_CONN even when MONGO_CONN is itself unset (e.g. a standalone restore host)", () => {
    const target = "mongodb://127.0.0.1:27017/restore_scratch_db";
    expect(assertSafeRestoreTarget({ RESTORE_TARGET_MONGO_CONN: target })).toBe(target);
  });

  test("trims whitespace before comparing, and returns the trimmed target", () => {
    const target = "mongodb://127.0.0.1:27017/restore_scratch_db";
    expect(assertSafeRestoreTarget({ RESTORE_TARGET_MONGO_CONN: `  ${target}  ` })).toBe(target);
  });

  test("protects source and system databases and requires a provably empty destination", async () => {
    const MONGO_CONN = "  mongodb://prod-host:27017/expense_manager  ";
    for (const target of [
      MONGO_CONN.trim(), "mongodb://prod-host/expense_manager?retryWrites=false",
      "mongodb://alias/EXPENSE_MANAGER", "mongodb://other@alias/expense%5Fmanager",
      "mongodb+srv://alias.example.com/expense_manager", "mongodb://host/admin",
      "mongodb://host/config", "mongodb://host/local", "mongodb://host/", "malformed",
    ]) {
      expect(() => assertSafeRestoreTarget({ MONGO_CONN, RESTORE_TARGET_MONGO_CONN: target }))
        .toThrow(RestoreSafetyError);
    }
    const uri = "mongodb://localhost/scratch";
    expect(() => assertSafeRestoreTarget({ RESTORE_TARGET_MONGO_CONN: uri }, "scratch"))
      .toThrow(RestoreSafetyError);
    const { MongoClient } = require("mongodb");
    const hasNext = jest.fn().mockResolvedValueOnce(true).mockRejectedValueOnce(new Error("denied"))
      .mockResolvedValueOnce(false);
    const connect = jest.spyOn(MongoClient.prototype, "connect").mockResolvedValue();
    const db = jest.spyOn(MongoClient.prototype, "db").mockReturnValue({ listCollections: () => ({ hasNext }) });
    const close = jest.spyOn(MongoClient.prototype, "close").mockResolvedValue();
    try {
      await expect(assertEmptyTarget(uri)).rejects.toThrow(RestoreSafetyError);
      await expect(assertEmptyTarget(uri)).rejects.toThrow("denied");
      await expect(assertEmptyTarget(uri)).resolves.toBeUndefined();
      expect(close).toHaveBeenCalledTimes(3);
    } finally {
      connect.mockRestore();
      db.mockRestore();
      close.mockRestore();
    }
  });
});

describe("buildMongorestoreArgs", () => {
  // The argv this replaces restored ZERO documents while exiting 0, and its
  // test passed the whole time -- because the test asserted the argv the code
  // produced rather than anything about what mongorestore does with it. See
  // buildMongorestoreArgs' own comment for the mechanism, traced through
  // mongo-tools' source. These tests are written to encode that mechanism, so
  // reverting the fix fails here rather than in a weekly scheduled job.
  test("targets the per-database dump directory, not the archive root", () => {
    // CreateIntentsForDB looks for <collection>.bson directly inside the
    // directory it is given. The archive root holds <dbname>/ instead, so
    // pointing at it finds nothing and mongorestore exits successfully having
    // done nothing at all.
    const args = buildMongorestoreArgs({
      configPath: "/tmp/mongo-config.yaml",
      targetDbName: "expense_manager_restore_scratch",
      sourceDumpDir: "/tmp/dump/expense_manager",
    });

    expect(args[args.length - 1]).toBe("/tmp/dump/expense_manager");
  });

  test("passes --db explicitly rather than relying on the URI carrying one", () => {
    // mongo-tools populates ToolOptions.DB from the connection string's
    // database when no --db is given, and that field is what selects
    // single-database mode. Leaving it implicit makes the restore's behaviour
    // depend on the shape of whatever connection string the caller supplied.
    const args = buildMongorestoreArgs({
      configPath: "/tmp/mongo-config.yaml",
      targetDbName: "expense_manager_restore_scratch",
      sourceDumpDir: "/tmp/dump/expense_manager",
    });

    expect(args).toEqual([
      "--config",
      "/tmp/mongo-config.yaml",
      "--db",
      "expense_manager_restore_scratch",
      "/tmp/dump/expense_manager",
    ]);
  });

  test("--db names the TARGET database -- that is what performs the rename", () => {
    // CreateIntentsForDB assigns this database to every .bson it finds, so a
    // dump of `expense_manager` lands in the scratch database. Passing the
    // SOURCE name here would restore production data back over production.
    const args = buildMongorestoreArgs({
      configPath: "/tmp/cfg.yaml",
      targetDbName: "restore_scratch",
      sourceDumpDir: "/tmp/dump/expense_manager",
    });

    const dbIndex = args.indexOf("--db");
    expect(args[dbIndex + 1]).toBe("restore_scratch");
    expect(args).not.toContain("expense_manager");
  });

  test("carries no namespace-rename flags", () => {
    // Dropped rather than kept alongside --db: they were not filtering
    // anything (the dump holds only the seven collections mongoBackup.js
    // wrote), and leaving them in implies a scoping guarantee that is absent.
    const args = buildMongorestoreArgs({
      configPath: "/tmp/cfg.yaml",
      targetDbName: "db2",
      sourceDumpDir: "/tmp/dump/db1",
    });

    expect(args).not.toContain("--nsFrom");
    expect(args).not.toContain("--nsTo");
    expect(args).not.toContain("--nsInclude");
  });

  test("never includes a raw connection string in argv", () => {
    const args = buildMongorestoreArgs({
      configPath: "/tmp/mongo-config.yaml",
      targetDbName: "db2",
      sourceDumpDir: "/tmp/dump/db1",
    });
    expect(args.join(" ")).not.toMatch(/mongodb(\+srv)?:\/\//);
  });
});

describe("parseRestoredDocumentCount", () => {
  // mongorestore exits 0 whether it restored everything or nothing, so this
  // line is the difference between a diagnosable failure and a mystery.
  test("reads the count out of mongorestore's stderr summary", () => {
    const output = [
      "2026-09-09T19:38:28.500+0000\tfinished restoring expense_manager.users (2 documents, 0 failures)",
      "2026-09-09T19:38:28.510+0000\t3 document(s) restored successfully. 0 document(s) failed to restore.",
    ].join("\n");

    expect(parseRestoredDocumentCount(output)).toBe(3);
  });

  test("reads a zero, which is the case that matters", () => {
    expect(
      parseRestoredDocumentCount("0 document(s) restored successfully. 0 document(s) failed to restore.")
    ).toBe(0);
  });

  test("returns null when the summary is absent rather than guessing", () => {
    // null and 0 must stay distinguishable: 0 is mongorestore telling us it
    // did nothing, null is us not knowing. Only the first should fail a run.
    expect(parseRestoredDocumentCount("")).toBeNull();
    expect(parseRestoredDocumentCount("some unrelated output")).toBeNull();
    expect(parseRestoredDocumentCount(undefined)).toBeNull();
  });
});
