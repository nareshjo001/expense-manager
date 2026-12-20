"use strict";

const crypto = require("node:crypto");
const { minorOnlyEnabled } = require("../utils/moneyStorage");
const { runAtlasRecurring } = require("../Services/RecurringServices/atlasRecurring");

const path = "/internal/atlas/recurring";

function settings(env) {
  const key = env.ATLAS_RECURRING_SECRET;
  const day = env.ATLAS_RECURRING_START_DATE;
  // Exactly one storage mode must guarantee paise on every new payment.
  const dual = env.MONEY_MINOR_DUAL_WRITE_ENABLED === "true";
  if (env.ATLAS_RECURRING_ENABLED !== "true" || env.PROCESS_ROLE !== "web" ||
      dual === minorOnlyEnabled(env) ||
      !key || !/^[a-f0-9]{64}$/.test(key) || key === env.JWT_SECRET || key === env.REFRESH_TOKEN_SECRET ||
      !/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;

  const start = new Date(day + "T00:00:00.000Z");
  if (!Number.isFinite(start.getTime()) || start.toISOString().slice(0, 10) !== day) return null;
  return { key, start };
}

async function trigger(req, res) {
  const config = settings(process.env);
  if (!config) return res.status(503).end();
  if (req.originalUrl !== path || req.get("transfer-encoding") ||
      (req.get("content-length") || "0") !== "0") return res.status(400).end();

  const stamp = req.get("x-atlas-timestamp") || "";
  const signature = req.get("x-atlas-signature") || "";
  const now = new Date();
  if (!/^\d{13}$/.test(stamp) || Math.abs(now.getTime() - Number(stamp)) > 180000 ||
      !/^[a-f0-9]{64}$/.test(signature)) return res.status(401).end();

  const expected = crypto.createHmac("sha256", config.key)
    .update("POST\n" + path + "\n" + stamp).digest();
  if (!crypto.timingSafeEqual(expected, Buffer.from(signature, "hex"))) return res.status(401).end();
  if (now < config.start) return res.status(204).end();

  try {
    const status = await runAtlasRecurring(Number(stamp), now, config.start);
    return res.status(status).end();
  } catch {
    return res.status(503).end();
  }
}

module.exports = { path, trigger };
