import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from "crypto";

const ALGORITHM = "aes-256-gcm";
const AUTH_TAG_BYTES = 16;

function getEncryptionKey(): Uint8Array {
  const envKey = process.env.MCP_ENCRYPTION_KEY;
  if (!envKey) {
    throw new Error("MCP_ENCRYPTION_KEY environment variable is required");
  }
  return Uint8Array.from(createHash("sha256").update(envKey).digest());
}

export function assertMcpEncryptionConfigured(): void {
  getEncryptionKey();
}

export function encryptMcpSecret(secret: string): string {
  const key = getEncryptionKey();
  const iv = Uint8Array.from(randomBytes(16));
  const cipher = createCipheriv(ALGORITHM, key, iv);
  let encrypted = cipher.update(secret, "utf8", "hex");
  encrypted += cipher.final("hex");
  const authTag = cipher.getAuthTag().toString("hex");
  return `${Buffer.from(iv).toString("hex")}:${authTag}:${encrypted}`;
}

export function decryptMcpSecret(encryptedData: string): string {
  const key = getEncryptionKey();
  const [ivHex, authTagHex, encrypted] = encryptedData.split(":");
  if (!ivHex || !authTagHex || encrypted === undefined) {
    throw new Error("Invalid encrypted MCP secret format");
  }

  const decipher = createDecipheriv(
    ALGORITHM,
    key,
    Uint8Array.from(Buffer.from(ivHex, "hex")),
    { authTagLength: AUTH_TAG_BYTES }
  );
  decipher.setAuthTag(Uint8Array.from(Buffer.from(authTagHex, "hex")));
  let decrypted = decipher.update(encrypted, "hex", "utf8");
  decrypted += decipher.final("utf8");
  return decrypted;
}
