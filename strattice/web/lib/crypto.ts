// AES-256-GCM for CoinDCX API keys at rest. Format MUST match worker/crypto.py:
//   base64( nonce(12) || ciphertext || tag(16) )
// Web Crypto's AES-GCM appends the tag to the ciphertext, so this interops with Python's
// cryptography.AESGCM byte-for-byte. Key: env ENCRYPTION_MASTER_KEY = base64 of 32 bytes.
const NONCE = 12;

async function importKey(envName: string): Promise<CryptoKey | null> {
  const raw = process.env[envName];
  if (!raw) return null;
  const bytes = Buffer.from(raw, "base64");
  if (bytes.length !== 32)
    throw new Error(`${envName} must be 32 bytes, got ${bytes.length}`);
  return crypto.subtle.importKey("raw", bytes, "AES-GCM", false, [
    "encrypt",
    "decrypt",
  ]);
}

async function getKey(): Promise<CryptoKey> {
  const k = await importKey("ENCRYPTION_MASTER_KEY");
  if (!k) throw new Error("ENCRYPTION_MASTER_KEY not set");
  return k;
}

export async function encrypt(plaintext: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(NONCE));
  const ct = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv },
      await getKey(),
      new TextEncoder().encode(plaintext),
    ),
  );
  const out = new Uint8Array(iv.length + ct.length);
  out.set(iv);
  out.set(ct, iv.length);
  return Buffer.from(out).toString("base64");
}

export async function decrypt(token: string): Promise<string> {
  const blob = Buffer.from(token, "base64");
  const iv = blob.subarray(0, NONCE);
  const ct = blob.subarray(NONCE);
  const primary = await getKey();
  try {
    const pt = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv },
      primary,
      ct,
    );
    return new TextDecoder().decode(pt);
  } catch (err) {
    const prev = await importKey("ENCRYPTION_MASTER_KEY_PREVIOUS");
    if (!prev) throw err;
    const pt = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv },
      prev,
      ct,
    );
    return new TextDecoder().decode(pt);
  }
}
