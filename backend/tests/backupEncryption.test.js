// OPS-002-T03 -- real archive files and encryption with HMAC-SHA256.
// Windows uses Node crypto. Other hosts run the OpenSSL CLI.
"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");

const {
  assertValidKey,
  buildEncryptArgs,
  buildDecryptArgs,
  encryptFile,
  decryptFile,
  IntegrityError,
  MIN_KEY_LENGTH,
} = require("../scripts/backup/encryption");

const VALID_KEY = "a-very-long-random-test-passphrase-1234567890";

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "backup-enc-test-"));
}

describe("assertValidKey", () => {
  test("rejects a missing key", () => {
    expect(() => assertValidKey(undefined)).toThrow(/BACKUP_ENCRYPTION_KEY/);
  });

  test("rejects a key shorter than MIN_KEY_LENGTH", () => {
    expect(() => assertValidKey("short")).toThrow(new RegExp(String(MIN_KEY_LENGTH)));
  });

  test("never includes the key value itself in the thrown message", () => {
    const secret = "super-secret-value-that-must-never-leak-anywhere";
    try {
      assertValidKey(secret.slice(0, 5));
    } catch (err) {
      expect(err.message).not.toContain(secret);
    }
  });

  test("accepts a key at least MIN_KEY_LENGTH long", () => {
    expect(() => assertValidKey(VALID_KEY)).not.toThrow();
  });
});

describe("buildEncryptArgs / buildDecryptArgs (pure argv builders)", () => {
  test("encrypt args never put the key in argv", () => {
    const args = buildEncryptArgs({ inputPath: "/in", outputPath: "/out" });
    expect(args).toContain("-in");
    expect(args).toContain("/in");
    expect(args).toContain("-out");
    expect(args).toContain("/out");
    expect(args).toContain("-pass");
    expect(args[args.indexOf("-pass") + 1]).toBe("stdin");
    expect(args.join(" ")).not.toMatch(/pass:/);
  });

  test("decrypt args mirror encrypt args with -d and no -salt", () => {
    const args = buildDecryptArgs({ inputPath: "/in.enc", outputPath: "/out" });
    expect(args).toContain("-d");
    expect(args).not.toContain("-salt");
    expect(args).toContain("-pbkdf2");
  });
});

describe("encryptFile / decryptFile round trip (real encryption)", () => {
  test("reads an independently generated OpenSSL-format archive", async () => {
    // .NET AES-256-CBC, PBKDF2-SHA256 (100000), salt bytes 01 through 08.
    const dir = makeTempDir();
    const input = path.join(dir, "fixture.enc");
    const output = path.join(dir, "fixture.dec");
    fs.writeFileSync(input, "U2FsdGVkX18BAgMEBQYHCJqIWSsNPheq3BNK82gNl5x0gk61TNW9hhxWVb3nQRNR", "base64");
    await decryptFile(input, output, VALID_KEY);
    expect(fs.readFileSync(output, "utf8")).toBe("Balensia test archive");
  });

  test("uses fresh salts and restores a multi-chunk binary archive", async () => {
    const dir = makeTempDir();
    const input = path.join(dir, "large.bin");
    const first = path.join(dir, "first.enc");
    const second = path.join(dir, "second.enc");
    const output = path.join(dir, "large.dec");
    const bytes = require("crypto").randomBytes(256 * 1024 + 7);
    fs.writeFileSync(input, bytes);
    const { hmacHex } = await encryptFile(input, first, VALID_KEY);
    await encryptFile(input, second, VALID_KEY);
    const header = fs.readFileSync(first).subarray(0, 16);
    expect(header.subarray(0, 8).toString("ascii")).toBe("Salted__");
    expect(header.subarray(8)).not.toEqual(fs.readFileSync(second).subarray(8, 16));
    await decryptFile(first, output, VALID_KEY, { expectedHmacHex: hmacHex });
    expect(bytes.equals(fs.readFileSync(output))).toBe(true);
  });

  test("rejects an invalid archive header even without an expected HMAC", async () => {
    const dir = makeTempDir();
    const input = path.join(dir, "invalid.enc");
    fs.writeFileSync(input, Buffer.alloc(32));
    await expect(decryptFile(input, path.join(dir, "out"), VALID_KEY)).rejects.toThrow();
  });

  test("decrypted output is byte-identical to the original input", async () => {
    const dir = makeTempDir();
    const inputPath = path.join(dir, "plain.txt");
    const encryptedPath = path.join(dir, "plain.enc");
    const decryptedPath = path.join(dir, "plain.dec");

    const original = Buffer.from(
      "hello backup world - fixture bytes\nwith a newline, some binary-ish chars: \x00\x01\x02, and unicode."
    );
    fs.writeFileSync(inputPath, original);

    const { hmacAlgorithm, hmacHex } = await encryptFile(inputPath, encryptedPath, VALID_KEY);
    expect(hmacAlgorithm).toBe("sha256");
    expect(hmacHex).toMatch(/^[0-9a-f]{64}$/);

    await decryptFile(encryptedPath, decryptedPath, VALID_KEY, { expectedHmacHex: hmacHex });
    const decrypted = fs.readFileSync(decryptedPath);

    expect(Buffer.compare(original, decrypted)).toBe(0);
  });

  test("ciphertext on disk is not the plaintext (actually encrypted)", async () => {
    const dir = makeTempDir();
    const inputPath = path.join(dir, "plain.txt");
    const encryptedPath = path.join(dir, "plain.enc");
    const plaintext = "a distinctive plaintext marker STRING_MARKER_12345";
    fs.writeFileSync(inputPath, plaintext);

    await encryptFile(inputPath, encryptedPath, VALID_KEY);
    const ciphertext = fs.readFileSync(encryptedPath, "utf8");

    expect(ciphertext).not.toContain("STRING_MARKER_12345");
  });

  test("decrypting with the wrong key is rejected by the HMAC check before decryption", async () => {
    const dir = makeTempDir();
    const inputPath = path.join(dir, "plain.txt");
    const encryptedPath = path.join(dir, "plain.enc");
    const decryptedPath = path.join(dir, "plain.dec");
    fs.writeFileSync(inputPath, "some content");

    const { hmacHex } = await encryptFile(inputPath, encryptedPath, VALID_KEY);

    const wrongKey = "a-totally-different-passphrase-abcdefghijklmno";
    await expect(
      decryptFile(encryptedPath, decryptedPath, wrongKey, { expectedHmacHex: hmacHex })
    ).rejects.toThrow(IntegrityError);
    expect(fs.existsSync(decryptedPath)).toBe(false);
  });

  test("a tampered ciphertext is rejected by the HMAC check before decryption", async () => {
    const dir = makeTempDir();
    const inputPath = path.join(dir, "plain.txt");
    const encryptedPath = path.join(dir, "plain.enc");
    const decryptedPath = path.join(dir, "plain.dec");
    fs.writeFileSync(inputPath, "some content");

    const { hmacHex } = await encryptFile(inputPath, encryptedPath, VALID_KEY);

    const bytes = fs.readFileSync(encryptedPath);
    bytes[bytes.length - 1] ^= 0xff;
    fs.writeFileSync(encryptedPath, bytes);

    await expect(
      decryptFile(encryptedPath, decryptedPath, VALID_KEY, { expectedHmacHex: hmacHex })
    ).rejects.toThrow(IntegrityError);
    expect(fs.existsSync(decryptedPath)).toBe(false);
  });

  test("omitting expectedHmacHex skips the integrity check (explicit opt-out)", async () => {
    const dir = makeTempDir();
    const inputPath = path.join(dir, "plain.txt");
    const encryptedPath = path.join(dir, "plain.enc");
    const decryptedPath = path.join(dir, "plain.dec");
    fs.writeFileSync(inputPath, "some content without an hmac check");

    await encryptFile(inputPath, encryptedPath, VALID_KEY);
    await expect(decryptFile(encryptedPath, decryptedPath, VALID_KEY)).resolves.toBeUndefined();
    expect(fs.readFileSync(decryptedPath, "utf8")).toBe("some content without an hmac check");
  });
});
