import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

export function getBotEncryptionKey(): Buffer | null {
  const value = process.env.FEISHU_BOT_ENC_KEY?.trim();
  if (!value || !/^(?:[A-Za-z0-9+/]{43}|[A-Za-z0-9_-]{43})=?$/.test(value)) return null;
  const key = Buffer.from(value, "base64url");
  const normalized = value.replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
  return key.length === 32 && key.toString("base64url") === normalized ? key : null;
}

export function isFeishuBotEnabled(): boolean {
  return getBotEncryptionKey() !== null;
}

export function encryptSecret(plain: string, key: Buffer): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), ciphertext.toString("base64url")].join(".");
}

export function decryptSecret(value: string, key: Buffer): string {
  try {
    const parts = /^v1\.([A-Za-z0-9_-]{16})\.([A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]*)$/.exec(value);
    if (!parts) throw new Error();
    const [iv, tag, ciphertext] = parts.slice(1).map((part) => {
      const bytes = Buffer.from(part, "base64url");
      if (bytes.toString("base64url") !== part) throw new Error();
      return bytes;
    });
    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
  } catch {
    // Neither malformed input nor crypto internals should escape to callers.
    throw new Error("Unable to decrypt secret");
  }
}
