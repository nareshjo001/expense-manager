"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");

const { writeManifestSync, newManifestId, signManifest } = require("../scripts/backup/manifest");
const { DEFAULT_MAX_AGE_HOURS, maxAgeHoursFromEnv, isRecentBackupAvailable } = require("../scripts/backup/checkRecentBackup");

const { encryptFile } = require("../scripts/backup/encryption");
const { authoritativeCollectionNames } = require("../scripts/backup/collections");

async function fixture(dir, createdAt, missing = false) {
  const env = {
    BACKUP_DESTINATION_DIR: dir,
    BACKUP_ENCRYPTION_KEY: require("crypto").randomBytes(32).toString("hex"),
    MONGO_CONN: "mongodb://localhost/fixture",
  };
  const backupId = newManifestId(new Date(createdAt));
  const archiveFileName = backupId + ".tar.gz.enc";
  const archive = path.join(dir, archiveFileName);
  const input = path.join(dir, "mock");
  fs.writeFileSync(input, "synthetic data");
  const { hmacAlgorithm, hmacHex } = await encryptFile(input, missing ? archive + ".other" : archive, env.BACKUP_ENCRYPTION_KEY);
  const manifest = {
    scriptVersion: 2, backupId, createdAt, archiveFileName, mongoDbName: "fixture",
    collections: authoritativeCollectionNames().map(collection => ({ collection, documentCount: 1 })),
    integrity: { algorithm: hmacAlgorithm, hex: hmacHex },
  };
  manifest.signature = signManifest(manifest, env.MONGO_CONN, env.BACKUP_ENCRYPTION_KEY);
  writeManifestSync(dir, manifest);
  return { env, archive, manifest };
}

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "backup-check-recent-test-"));
}

describe("maxAgeHoursFromEnv", () => {
  test("defaults to DEFAULT_MAX_AGE_HOURS (30) when unset", () => {
    expect(DEFAULT_MAX_AGE_HOURS).toBe(30);
    expect(maxAgeHoursFromEnv({})).toBe(30);
  });

  test("uses BACKUP_FRESHNESS_MAX_AGE_HOURS when a positive number", () => {
    expect(maxAgeHoursFromEnv({ BACKUP_FRESHNESS_MAX_AGE_HOURS: "6" })).toBe(6);
  });

  test("falls back to the default for an invalid value", () => {
    expect(maxAgeHoursFromEnv({ BACKUP_FRESHNESS_MAX_AGE_HOURS: "not-a-number" })).toBe(30);
    expect(maxAgeHoursFromEnv({ BACKUP_FRESHNESS_MAX_AGE_HOURS: "-5" })).toBe(30);
  });
});

describe("isRecentBackupAvailable", () => {
  test("fails closed (false) when the destination has no manifests at all", async () => {
    const dir = makeTempDir();
    const env = { BACKUP_DESTINATION_DIR: dir };
    await expect(isRecentBackupAvailable({ env })).resolves.toBe(false);
  });

  test("fails closed (false) when the destination directory does not exist", async () => {
    const env = { BACKUP_DESTINATION_DIR: path.join(os.tmpdir(), "definitely-missing-" + Date.now()) };
    await expect(isRecentBackupAvailable({ env })).resolves.toBe(false);
  });

  test("requires the complete signed archive from the intended source within the freshness window", async () => {
    const dir = makeTempDir();
    const now = new Date("2026-09-04T12:00:00.000Z");
    const createdAt = "2026-09-04T00:00:00.000Z";
    const { env, archive, manifest } = await fixture(dir, createdAt);
    const check = settings => isRecentBackupAvailable({ env: settings, now: () => now.getTime() });
    expect(await check((await fixture(makeTempDir(), createdAt, true)).env)).toBe(false);
    expect(await check({ ...env, MONGO_CONN: "mongodb://localhost/other" })).toBe(false);
    expect(await check({ ...env, MONGO_CONN: "mongodb://elsewhere/fixture" })).toBe(false);
    expect(await check({ ...env, BACKUP_ENCRYPTION_KEY: "x".repeat(40) })).toBe(false);
    expect(await check({ ...env, BACKUP_ENCRYPTION_KEY: undefined })).toBe(false);
    expect(await check({ ...env, MONGO_CONN: "mongodb://localhost:27017/fixture?directConnection=true" })).toBe(true);
    writeManifestSync(dir, { ...manifest, collections: manifest.collections.slice(1) });
    expect(await check(env)).toBe(false);
    writeManifestSync(dir, { ...manifest, signature: undefined });
    expect(await check(env)).toBe(false);
    writeManifestSync(dir, manifest);
    const bytes = fs.readFileSync(archive);
    fs.appendFileSync(archive, "altered");
    expect(await check(env)).toBe(false);
    fs.writeFileSync(archive, "");
    expect(await check(env)).toBe(false);
    fs.writeFileSync(archive, bytes);
    await expect(
      isRecentBackupAvailable({ env, maxAgeHours: 30, now: () => now.getTime() })
    ).resolves.toBe(true);
  });

  test("false when the newest manifest is older than the freshness window", async () => {
    const dir = makeTempDir();
    const now = new Date("2026-09-04T12:00:00.000Z");
    const { env } = await fixture(dir, "2026-09-01T00:00:00.000Z");
    await expect(
      isRecentBackupAvailable({ env, maxAgeHours: 30, now: () => now.getTime() })
    ).resolves.toBe(false);
  });

  test("picks the NEWEST manifest when several exist", async () => {
    const dir = makeTempDir();
    const now = new Date("2026-09-04T12:00:00.000Z");
    writeManifestSync(dir, { backupId: "stale", createdAt: "2026-08-01T00:00:00.000Z" });
    const { env } = await fixture(dir, "2026-09-04T06:00:00.000Z");
    await expect(
      isRecentBackupAvailable({ env, maxAgeHours: 30, now: () => now.getTime() })
    ).resolves.toBe(true);
  });

  test("false when the newest manifest has an unparseable createdAt", async () => {
    const dir = makeTempDir();
    writeManifestSync(dir, { backupId: "bad", createdAt: "not-a-real-date" });

    const env = { BACKUP_DESTINATION_DIR: dir };
    await expect(isRecentBackupAvailable({ env })).resolves.toBe(false);
  });

  test("fails closed (false), never throws, on an unsupported destination transport", async () => {
    const env = { BACKUP_DESTINATION_TRANSPORT: "s3" };
    await expect(isRecentBackupAvailable({ env })).resolves.toBe(false);
  });

  test("a backup exactly at the boundary of the freshness window still counts (inclusive)", async () => {
    const dir = makeTempDir();
    const now = new Date("2026-09-04T12:00:00.000Z");
    const { env } = await fixture(dir, "2026-09-03T06:00:00.000Z");
    await expect(
      isRecentBackupAvailable({ env, maxAgeHours: 30, now: () => now.getTime() })
    ).resolves.toBe(true);
  });
});
