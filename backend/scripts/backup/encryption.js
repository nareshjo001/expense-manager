"use strict";

// OpenSSL-based encryption/decryption for backup archives.
const crypto = require("crypto");
const fs = require("fs");
const { pipeline } = require("stream/promises");
const pbkdf2 = require("util").promisify(crypto.pbkdf2);
const { spawnProcess } = require("./processRunner");

const CIPHER = "aes-256-cbc";
const PBKDF2_ITERATIONS = 100000;
const MIN_KEY_LENGTH = 32;
const HMAC_ALGORITHM = "sha256";
// Fixed, public, non-secret domain-separation string -- NOT a secret by
// itself, only meaningful combined with the real passphrase via PBKDF2.
const HMAC_KEY_SALT = "expense-manager-backup-hmac-v1";

class IntegrityError extends Error {
  constructor(message) {
    super(message);
    this.name = "IntegrityError";
  }
}

// Never interpolates the key itself into the thrown message.
function assertValidKey(key) {
  if (typeof key !== "string" || key.length < MIN_KEY_LENGTH) {
    throw new Error(
      `BACKUP_ENCRYPTION_KEY is missing or shorter than the required ${MIN_KEY_LENGTH} characters. ` +
        "Set it to a long, random passphrase -- this script never generates or stores one itself."
    );
  }
}

function deriveHmacKey(key) {
  return crypto.pbkdf2Sync(key, HMAC_KEY_SALT, PBKDF2_ITERATIONS, 32, "sha256");
}

// Streaming HMAC over a file -- never loads the whole archive into memory, so this scales to a dump much larger than this app's current data volume without a correctness or memory-pressure surprise later.
function computeHmacHex(filePath, key) {
  return new Promise((resolve, reject) => {
    const hmac = crypto.createHmac(HMAC_ALGORITHM, deriveHmacKey(key));
    const stream = fs.createReadStream(filePath);
    stream.on("error", reject);
    stream.on("data", (chunk) => hmac.update(chunk));
    stream.on("end", () => resolve(hmac.digest("hex")));
  });
}

async function verifyHmacHex(filePath, key, expectedHex) {
  const actualHex = await computeHmacHex(filePath, key);
  const actual = Buffer.from(actualHex, "hex");
  const expected = Buffer.from(String(expectedHex || ""), "hex");
  return actual.length === expected.length && actual.length > 0 && crypto.timingSafeEqual(actual, expected);
}

// Pure argv builders -- unit-testable without spawning any process.
function buildEncryptArgs({ inputPath, outputPath }) {
  return [
    "enc",
    `-${CIPHER}`,
    "-salt",
    "-pbkdf2",
    "-iter",
    String(PBKDF2_ITERATIONS),
    "-pass",
    "stdin",
    "-in",
    inputPath,
    "-out",
    outputPath,
  ];
}

function buildDecryptArgs({ inputPath, outputPath }) {
  return [
    "enc",
    "-d",
    `-${CIPHER}`,
    "-pbkdf2",
    "-iter",
    String(PBKDF2_ITERATIONS),
    "-pass",
    "stdin",
    "-in",
    inputPath,
    "-out",
    outputPath,
  ];
}

// Windows hosts may disallow the openssl executable. Use Node's crypto
// library there, preserving the existing "openssl enc -salt -pbkdf2" format.
const MAGIC = Buffer.from("Salted__", "ascii");
const SALT_BYTES = 8;
const HEADER_BYTES = MAGIC.length + SALT_BYTES;

async function archiveCipher(key, salt, create) {
  // OpenSSL derives the AES-256 key and CBC IV together, in that order.
  const material = await pbkdf2(key, salt, PBKDF2_ITERATIONS, 32 + 16, "sha256");
  try {
    return create(CIPHER, material.subarray(0, 32), material.subarray(32));
  } finally {
    material.fill(0);
  }
}

async function encryptWithNode(inputPath, outputPath, key) {
  const salt = crypto.randomBytes(SALT_BYTES);
  const cipher = await archiveCipher(key, salt, crypto.createCipheriv);
  await pipeline(
    fs.createReadStream(inputPath),
    cipher,
    async function* prependHeader(chunks) {
      yield Buffer.concat([MAGIC, salt]);
      yield* chunks;
    },
    fs.createWriteStream(outputPath, { flags: "wx", mode: 0o600 })
  );
}

async function decryptWithNode(inputPath, outputPath, key) {
  const file = await fs.promises.open(inputPath, "r");
  try {
    const header = Buffer.alloc(HEADER_BYTES);
    const { bytesRead } = await file.read(header, 0, HEADER_BYTES, 0);
    const payloadSize = (await file.stat()).size - HEADER_BYTES;
    if (bytesRead !== HEADER_BYTES || !header.subarray(0, MAGIC.length).equals(MAGIC) ||
        payloadSize <= 0 || payloadSize % 16 !== 0) {
      throw new IntegrityError("Invalid or incomplete encrypted backup archive.");
    }
    const decipher = await archiveCipher(key, header.subarray(MAGIC.length), crypto.createDecipheriv);
    await pipeline(
      file.createReadStream({ start: HEADER_BYTES }),
      decipher,
      fs.createWriteStream(outputPath, { flags: "wx", mode: 0o600 })
    );
  } finally {
    await file.close();
  }
}

// Encrypts inputPath -> outputPath, then computes an HMAC over the resulting ciphertext.
async function encryptFile(inputPath, outputPath, key) {
  assertValidKey(key);
  if (process.platform === "win32") {
    await encryptWithNode(inputPath, outputPath, key);
  } else {
    await spawnProcess("openssl", buildEncryptArgs({ inputPath, outputPath }), { stdin: key });
  }
  const hmacHex = await computeHmacHex(outputPath, key);
  return { hmacAlgorithm: HMAC_ALGORITHM, hmacHex };
}

// Verifies the ciphertext's HMAC (when `expectedHmacHex` is supplied) BEFORE attempting decryption, then decrypts inputPath -> outputPath.
async function decryptFile(inputPath, outputPath, key, { expectedHmacHex } = {}) {
  assertValidKey(key);
  if (expectedHmacHex) {
    const ok = await verifyHmacHex(inputPath, key, expectedHmacHex);
    if (!ok) {
      throw new IntegrityError(
        "Backup archive failed HMAC integrity verification -- refusing to decrypt. " +
          "The archive may be corrupted, tampered with, or encrypted with a different key."
      );
    }
  }
  if (process.platform === "win32") {
    await decryptWithNode(inputPath, outputPath, key);
  } else {
    await spawnProcess("openssl", buildDecryptArgs({ inputPath, outputPath }), { stdin: key });
  }
}

module.exports = {
  CIPHER,
  PBKDF2_ITERATIONS,
  MIN_KEY_LENGTH,
  HMAC_ALGORITHM,
  IntegrityError,
  assertValidKey,
  deriveHmacKey,
  computeHmacHex,
  verifyHmacHex,
  buildEncryptArgs,
  buildDecryptArgs,
  encryptFile,
  decryptFile,
};
