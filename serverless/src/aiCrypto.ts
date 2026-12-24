import crypto from 'node:crypto';

export interface EncryptedSecret {
  ciphertext: string;
  iv: string;
  tag: string;
  last4: string;
}

export class AiCryptoError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AiCryptoError';
  }
}

/**
 * Resolves a 32-byte AES-256-GCM key from AI_KEY_SECRET.
 * Accepts:
 *  - 64-character hex string (32 bytes)
 *  - base64 string decoding to 32 bytes
 *  - raw 32-byte UTF-8 string
 */
export function resolveEncryptionKey(rawSecret?: string): Buffer {
  const explicitProvided = rawSecret !== undefined;
  const secret = (explicitProvided ? rawSecret : process.env.AI_KEY_SECRET ?? '').trim();

  if (secret) {
    if (/^[0-9a-fA-F]{64}$/.test(secret)) {
      return Buffer.from(secret, 'hex');
    }
    const b64 = Buffer.from(secret, 'base64');
    if (b64.length === 32 && secret.length >= 43) {
      return b64;
    }
    const utf8 = Buffer.from(secret, 'utf8');
    if (utf8.length === 32) {
      return utf8;
    }
    throw new AiCryptoError('AI_KEY_SECRET must be a 32-byte key (64 hex chars, 32-byte base64, or 32 UTF-8 bytes).');
  }

  // Fallback for deployments where AI_KEY_SECRET has not been added yet:
  // derive a separate 32-byte key from JWT_SECRET using HMAC-SHA256 domain separation.
  if (!explicitProvided) {
    const jwtSecret = (process.env.JWT_SECRET ?? '').trim();
    if (jwtSecret.length >= 16) {
      return crypto
        .createHmac('sha256', jwtSecret)
        .update('codebattle:ai-key-encryption:v1')
        .digest();
    }
  }

  throw new AiCryptoError('Server encryption secret (AI_KEY_SECRET) is not configured.');
}

export function encryptApiKey(plaintext: string, rawSecret?: string): EncryptedSecret {
  const trimmed = plaintext.trim();
  if (!trimmed) {
    throw new AiCryptoError('API key cannot be empty.');
  }
  const key = resolveEncryptionKey(rawSecret);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(trimmed, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  const last4 = trimmed.length >= 4 ? trimmed.slice(-4) : trimmed;

  return {
    ciphertext: encrypted.toString('base64'),
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    last4,
  };
}

export function decryptApiKey(
  record: { ciphertext: string; iv: string; tag: string },
  rawSecret?: string,
): string {
  const key = resolveEncryptionKey(rawSecret);
  const iv = Buffer.from(record.iv, 'base64');
  const tag = Buffer.from(record.tag, 'base64');
  const ciphertext = Buffer.from(record.ciphertext, 'base64');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return decrypted.toString('utf8');
}

export function maskKeyLast4(last4: string): string {
  return `••••${last4}`;
}
