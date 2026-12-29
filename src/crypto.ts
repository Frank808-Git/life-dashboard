/**
 * AES-256-GCM encryption for stored OAuth tokens. The result is "version.iv.ciphertext",
 * so keys can be rotated. `context` names the account and is authenticated too, which
 * stops a token copied onto another account's row from decrypting there.
 */
export async function encryptToken(token: string, keys: string, context: string): Promise<string> {
  const ring = parseKeys(keys);
  const version = Math.max(...ring.keys());
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: encode(context) },
    await importKey(ring.get(version)!),
    encode(token),
  );
  return `${version}.${toBase64(iv)}.${toBase64(new Uint8Array(sealed))}`;
}

export async function decryptToken(sealed: string, keys: string, context: string): Promise<string> {
  const [version = "", iv = "", ciphertext = ""] = sealed.split(".");
  const raw = parseKeys(keys).get(Number(version));
  if (!raw) throw new Error(`TOKEN_KEYS has no version ${version}`);
  const token = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: fromBase64(iv), additionalData: encode(context) },
    await importKey(raw),
    fromBase64(ciphertext),
  );
  return new TextDecoder().decode(token);
}

/** Parses "1:base64,2:base64". Errors never include key material. */
function parseKeys(keys: string): Map<number, Uint8Array<ArrayBuffer>> {
  const ring = new Map<number, Uint8Array<ArrayBuffer>>();
  for (const entry of keys.split(",")) {
    const match = /^\s*(\d+):([A-Za-z0-9+/]+=*)\s*$/.exec(entry);
    const raw = match && fromBase64(match[2]!);
    if (!raw || raw.length !== 32) throw new Error("TOKEN_KEYS must be version:base64 pairs of 32-byte keys");
    ring.set(Number(match[1]), raw);
  }
  return ring;
}

const importKey = (raw: Uint8Array<ArrayBuffer>) =>
  crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
const encode = (text: string) => new TextEncoder().encode(text);
const toBase64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const fromBase64 = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
