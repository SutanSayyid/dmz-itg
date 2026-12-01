import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

/**
 * Connector passwords at rest (DESIGN 8, T7): AES-256-GCM with
 * CONNECTOR_ENCRYPTION_KEY. Stored as iv(12) || tag(16) || ciphertext.
 * The connector's id is bound as additional authenticated data, so a
 * ciphertext copied onto another connector row fails to decrypt.
 */

export function parseEncryptionKey(base64: string | undefined): Buffer {
  if (!base64) throw new Error('CONNECTOR_ENCRYPTION_KEY is not set');
  const key = Buffer.from(base64, 'base64');
  if (key.length !== 32) throw new Error('CONNECTOR_ENCRYPTION_KEY must decode to exactly 32 bytes');
  return key;
}

export function encryptSecret(key: Buffer, plaintext: string, aad: string): Buffer {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(aad, 'utf8'));
  const data = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), data]);
}

export function decryptSecret(key: Buffer, blob: Buffer, aad: string): string {
  if (blob.length < 29) throw new Error('Encrypted secret is malformed');
  const decipher = createDecipheriv('aes-256-gcm', key, blob.subarray(0, 12));
  decipher.setAAD(Buffer.from(aad, 'utf8'));
  decipher.setAuthTag(blob.subarray(12, 28));
  return Buffer.concat([decipher.update(blob.subarray(28)), decipher.final()]).toString('utf8');
}
