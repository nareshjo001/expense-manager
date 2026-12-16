"use strict";

// Js's checkRecentBackupExists() delegates to.
const fs = require("fs");
const { timingSafeEqual } = require("crypto");
const { authoritativeCollectionNames } = require("./collections");
const { verifyHmacHex, HMAC_ALGORITHM } = require("./encryption");
const { newManifestId, manifestFileName, signManifest } = require("./manifest");
const { extractDbName } = require("./mongoUri");
const { resolveDestination } = require("./destination");

// ADR-0005's RPO is <=24h daily cadence.
const DEFAULT_MAX_AGE_HOURS = 30;

function maxAgeHoursFromEnv(env = process.env) {
  const raw = env.BACKUP_FRESHNESS_MAX_AGE_HOURS;
  const parsed = raw !== undefined ? Number(raw) : NaN;
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_MAX_AGE_HOURS;
}

async function isRecentBackupAvailable({ maxAgeHours, env = process.env, now = () => Date.now() } = {}) {
  const effectiveMaxAgeHours = typeof maxAgeHours === "number" ? maxAgeHours : maxAgeHoursFromEnv(env);
  try {
    const destination = resolveDestination(env);
    const manifests = destination.listManifests();
    if (!Array.isArray(manifests) || manifests.length === 0) return false;

    const newest = manifests[0]; // listManifests() returns newest-first
    const createdAtMs = new Date(newest.createdAt).getTime();
    if (!Number.isFinite(createdAtMs)) return false;

    const ageMs = now() - createdAtMs;
    if (!(ageMs >= 0 && ageMs <= effectiveMaxAgeHours * 3600000)) return false;
    const id = newManifestId(new Date(createdAtMs));
    const key = env.BACKUP_ENCRYPTION_KEY;
    if (newest.scriptVersion !== 2 || newest.backupId !== id ||
        newest._manifestFile !== manifestFileName(id) || newest.archiveFileName !== id + ".tar.gz.enc" ||
        !newest.mongoDbName || newest.mongoDbName !== extractDbName(env.MONGO_CONN) ||
        newest.integrity?.algorithm !== HMAC_ALGORITHM || !/^[a-f0-9]{64}$/.test(newest.integrity.hex) ||
        !/^[a-f0-9]{64}$/.test(newest.signature)) return false;

    const entries = newest.collections;
    const names = authoritativeCollectionNames();
    if (!Array.isArray(entries) || entries.length !== names.length ||
        !names.every(name => entries.some(entry => entry.collection === name &&
          Number.isSafeInteger(entry.documentCount) && entry.documentCount >= 0))) return false;

    const archive = destination.archivePath(newest.archiveFileName);
    const stat = await fs.promises.lstat(archive);
    if (!stat.isFile() || !stat.size) return false;
    const signature = signManifest(newest, env.MONGO_CONN, key);
    if (!timingSafeEqual(Buffer.from(signature, "hex"), Buffer.from(newest.signature, "hex"))) return false;
    return await verifyHmacHex(archive, key, newest.integrity.hex);
  } catch {
    return false;
  }
}

module.exports = { DEFAULT_MAX_AGE_HOURS, maxAgeHoursFromEnv, isRecentBackupAvailable };
