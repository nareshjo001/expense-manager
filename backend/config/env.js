"use strict";

// Secret/config validation with startup fail-fast. The backend reads 31 environment variables and validated none of them at startup.
const { logEvent } = require("../utils/logger");

// A secret short enough to brute-force is worse than an obviously absent one, because it looks configured.
const MIN_SECRET_LENGTH = 32;

const isNonEmpty = (v) => typeof v === "string" && v.trim() !== "";
const isLongSecret = (v) => isNonEmpty(v) && v.trim().length >= MIN_SECRET_LENGTH;
const isUrl = (v, protocols) => {
  if (!isNonEmpty(v)) return false;
  try {
    return protocols.includes(new URL(v.trim()).protocol.replace(":", ""));
  } catch {
    return false;
  }
};

// REQUIRED EVERYWHERE. Without any of these the process cannot serve a
// correct request, so it must not start.
const REQUIRED = [
  {
    name: "MONGO_CONN",
    check: (v) => isUrl(v, ["mongodb", "mongodb+srv"]),
    why: "MongoDB is the authoritative store (ADR-0002). Must be a mongodb:// or mongodb+srv:// URL.",
  },
  {
    name: "JWT_SECRET",
    check: isLongSecret,
    why: `Signs access tokens. At least ${MIN_SECRET_LENGTH} characters -- a short secret looks configured while being forgeable.`,
  },
  {
    name: "REFRESH_TOKEN_SECRET",
    check: isLongSecret,
    why: `Signs refresh tokens. At least ${MIN_SECRET_LENGTH} characters, and MUST differ from JWT_SECRET.`,
  },
];

// REQUIRED IN PRODUCTION ONLY.
const REQUIRED_IN_PRODUCTION = [
  {
    name: "CORS_ALLOWED_ORIGINS",
    check: isNonEmpty,
    why: "Browser origin allowlist (SEC-001). Without it production CORS fails closed and the app cannot be used at all.",
  },
  {
    name: "REDIS_URL",
    check: (v) => isUrl(v, ["redis", "rediss"]),
    why: "Redis is disposable for correctness (ADR-0002) but required for cross-instance job leases (REC-001); without it every instance runs every scheduled job.",
  },
];

// OPTIONAL. Absence disables a capability.
const OPTIONAL_CAPABILITIES = [
  { name: "FIREBASE_SERVICE_ACCOUNT", capability: "push notifications" },
  { name: "BREVO_API_KEY", capability: "transactional email (OTP, password reset)" },
  { name: "ML_ROUTE", capability: "ML category prediction and description generation" },
  { name: "SENTRY_DSN", capability: "error aggregation (OBS-001-T04)" },
  { name: "BACKUP_ENCRYPTION_KEY", capability: "encrypted backups (OPS-002)" },
];

// Which duties this process performs.
const PROCESS_ROLES = ["web", "worker", "all"];

class ConfigValidationError extends Error {
  constructor(problems) {
    super(
      `Configuration invalid -- refusing to start.\n` +
        problems.map((p) => `  - ${p.name}: ${p.why}`).join("\n")
    );
    this.name = "ConfigValidationError";
    this.problems = problems;
  }
}

// Validates configuration. Throws ConfigValidationError listing EVERY problem, not just the first -- someone fixing a fresh deployment should.
function validateEnv(env = process.env, { isProduction = env.NODE_ENV === "production" } = {}) {
  const problems = [];

  for (const rule of REQUIRED) {
    if (!rule.check(env[rule.name])) problems.push(rule);
  }

  if (isProduction) {
    for (const rule of REQUIRED_IN_PRODUCTION) {
      if (!rule.check(env[rule.name])) problems.push(rule);
    }
  }

  // Distinct-secrets check: reusing one secret for both token types means a leaked access token is also a valid refresh token, collapsing the whole point of having two.
  if (
    isNonEmpty(env.JWT_SECRET) &&
    isNonEmpty(env.REFRESH_TOKEN_SECRET) &&
    env.JWT_SECRET.trim() === env.REFRESH_TOKEN_SECRET.trim()
  ) {
    problems.push({
      name: "REFRESH_TOKEN_SECRET",
      why: "must not be identical to JWT_SECRET -- otherwise a leaked access token is also a valid refresh token.",
    });
  }

  // PROCESS_ROLE is optional -- absent means "web", which is what a single-process deployment has always effectively been.
  if (isNonEmpty(env.PROCESS_ROLE) && !PROCESS_ROLES.includes(env.PROCESS_ROLE.trim())) {
    problems.push({
      name: "PROCESS_ROLE",
      why: `must be one of ${PROCESS_ROLES.join(", ")} when set (omit it for "web").`,
    });
  }

  if (env.RECURRING_CRON_ENABLED !== undefined && !["true", "false"].includes(env.RECURRING_CRON_ENABLED)) {
    problems.push({
      name: "RECURRING_CRON_ENABLED",
      why: 'must be "true" or "false" when set. Omit to keep the existing schedule.',
    });
  }

  if (env.MONEY_MINOR_ONLY_ENABLED !== undefined &&
      (!["true", "false"].includes(env.MONEY_MINOR_ONLY_ENABLED) ||
       (env.MONEY_MINOR_ONLY_ENABLED === "true" && env.MONEY_MINOR_DUAL_WRITE_ENABLED === "true"))) {
    problems.push({
      name: "MONEY_MINOR_ONLY_ENABLED",
      why: 'must be "true" or "false" and cannot be enabled alongside dual writing.',
    });
  }

  if (problems.length) throw new ConfigValidationError(problems);

  const disabled = OPTIONAL_CAPABILITIES.filter((c) => !isNonEmpty(env[c.name]));
  return {
    disabledCapabilities: disabled.map((c) => `${c.capability} (${c.name} not set)`),
    processRole: resolveProcessRole(env),
  };
}

// The role this process should perform.
function resolveProcessRole(env = process.env) {
  const raw = isNonEmpty(env.PROCESS_ROLE) ? env.PROCESS_ROLE.trim() : "all";
  return PROCESS_ROLES.includes(raw) ? raw : "all";
}

// Does this process own the scheduled jobs?
function runsScheduledJobs(env = process.env) {
  return resolveProcessRole(env) !== "web";
}

// Called from server.js before anything connects. Logs the disabled
// capabilities, then returns; throwing is the caller's signal to exit.
function assertValidEnv(env = process.env) {
  const { disabledCapabilities, processRole } = validateEnv(env);

  if (disabledCapabilities.length) {
    // LogEvent's field sanitiser handles strings, numbers and booleans; an array would reach it as String(array).
    logEvent({
      level: "warn",
      scope: "config",
      event: "optional_capability_disabled",
      disabledCapabilities: disabledCapabilities.join("; "),
      disabledCount: disabledCapabilities.length,
    });
  }

  logEvent({
    level: "info",
    scope: "config",
    event: "config_validated",
    environment: env.NODE_ENV || "development",
    role: processRole,
  });

  return { disabledCapabilities, processRole };
}

module.exports = {
  assertValidEnv,
  validateEnv,
  resolveProcessRole,
  runsScheduledJobs,
  ConfigValidationError,
  MIN_SECRET_LENGTH,
  PROCESS_ROLES,
  REQUIRED,
  REQUIRED_IN_PRODUCTION,
  OPTIONAL_CAPABILITIES,
};
