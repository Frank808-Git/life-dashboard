import { env } from "cloudflare:workers";
import { expect, test } from "vitest";
import { loadToken, saveToken } from "../src/accounts";
import { decryptToken, encryptToken } from "../src/crypto";

const key = (version: number, fill: number) => `${version}:${btoa(String.fromCharCode(...new Uint8Array(32).fill(fill)))}`;
const K1 = key(1, 1);
const K2 = key(2, 2);

test("a token survives encryption and is not visible in the result", async () => {
  const sealed = await encryptToken("refresh-abc", K1, "google:a");
  expect(sealed).not.toContain("refresh-abc");
  expect(await decryptToken(sealed, K1, "google:a")).toBe("refresh-abc");
});

test("encrypting twice gives different results", async () => {
  expect(await encryptToken("t", K1, "google:a")).not.toBe(await encryptToken("t", K1, "google:a"));
});

test("a token copied to another account cannot be decrypted", async () => {
  const sealed = await encryptToken("t", K1, "google:a");
  await expect(decryptToken(sealed, K1, "google:b")).rejects.toThrow();
});

test("after rotation, old tokens still open and new ones use the new key", async () => {
  const old = await encryptToken("t", K1, "google:a");
  const both = `${K1},${K2}`;
  expect(await decryptToken(old, both, "google:a")).toBe("t");
  const fresh = await encryptToken("t", both, "google:a");
  expect(await decryptToken(fresh, K2, "google:a")).toBe("t");
});

test("refuses missing or short keys", async () => {
  await expect(encryptToken("t", "", "google:a")).rejects.toThrow(/TOKEN_KEYS/);
  await expect(encryptToken("t", `1:${btoa("short")}`, "google:a")).rejects.toThrow(/TOKEN_KEYS/);
});

test("saving stores only ciphertext, and saving again replaces it", async () => {
  const account = { provider: "google" as const, externalId: "a", label: "Personal" };
  await saveToken(env.DB, K1, account, "first");
  await saveToken(env.DB, K1, account, "second");
  const { results } = await env.DB.prepare("SELECT * FROM accounts").all();
  expect(results).toHaveLength(1);
  expect(JSON.stringify(results)).not.toContain("second");
  expect(await loadToken(env.DB, K1, account)).toBe("second");
});

test("an unknown account has no token", async () => {
  expect(await loadToken(env.DB, K1, { provider: "slack", externalId: "x" })).toBeNull();
});
