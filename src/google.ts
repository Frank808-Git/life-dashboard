export type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

export interface GoogleClient {
  clientId: string;
  clientSecret: string;
}

const TIMEOUT = 10_000;

interface TokenResponse {
  access_token?: string;
  refresh_token?: string;
  id_token?: string;
  scope?: string;
  error?: string;
}

async function requestToken(fetch: Fetch, client: GoogleClient, fields: Record<string, string>): Promise<{ status: number; body: TokenResponse }> {
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ ...fields, client_id: client.clientId, client_secret: client.clientSecret }).toString(),
    signal: AbortSignal.timeout(TIMEOUT),
  });
  // Callers report only the status: the body could repeat what was sent.
  return { status: response.status, body: await response.json<TokenResponse>().catch(() => ({})) };
}

/** Trades the long-lived refresh token for an access token that lasts about an hour. */
export async function refreshAccessToken(fetch: Fetch, client: GoogleClient, refreshToken: string): Promise<string> {
  const { status, body } = await requestToken(fetch, client, { grant_type: "refresh_token", refresh_token: refreshToken });
  if (body.error === "invalid_grant") throw new Error("Google sign-in expired or was revoked. Reconnect the account.");
  if (!body.access_token) throw new Error(`Google sign-in renewal failed (${status})`);
  return body.access_token;
}

/** Trades the one-time code from a sign-in for lasting access. */
export async function exchangeCode(
  fetch: Fetch, client: GoogleClient, { code, verifier, redirectUri }: { code: string; verifier: string; redirectUri: string },
): Promise<{ idToken: string; refreshToken: string | undefined; scopes: string[] }> {
  const { status, body } = await requestToken(fetch, client, {
    grant_type: "authorization_code", code, code_verifier: verifier, redirect_uri: redirectUri,
  });
  if (!body.id_token) throw new Error(`Google refused to finish the sign-in (${status}). Connect again.`);
  return { idToken: body.id_token, refreshToken: body.refresh_token, scopes: (body.scope ?? "").split(" ") };
}

export class HttpError extends Error {
  constructor(path: string, readonly status: number) {
    super(`Google request to ${path} failed (${status})`);
  }
}

export async function getJson<T>(fetch: Fetch, url: URL, accessToken: string): Promise<T> {
  const response = await fetch(url.href, {
    headers: { Authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(TIMEOUT),
  });
  if (!response.ok) throw new HttpError(url.pathname, response.status);
  return response.json<T>();
}

/** Reads the headers of many Gmail threads in one request, which the free plan's request limit calls for. */
export async function getThreads<T extends { id: string }>(
  fetch: Fetch, accessToken: string, ids: string[], headers: string[],
): Promise<{ threads: T[]; missing: string[]; failed: { id: string; status: number }[] }> {
  const result = { threads: [] as T[], missing: [] as string[], failed: [] as { id: string; status: number }[] };
  if (ids.length === 0) return result;

  const query = new URLSearchParams({ format: "metadata", fields: "id,messages(id,labelIds,internalDate,snippet,payload/headers)" });
  for (const header of headers) query.append("metadataHeaders", header);
  const parts = ids.map((id) =>
    `--batch\r\nContent-Type: application/http\r\n\r\nGET /gmail/v1/users/me/threads/${encodeURIComponent(id)}?${query}\r\n\r\n`);

  const url = "https://gmail.googleapis.com/batch/gmail/v1";
  const response = await fetch(url, {
    method: "POST",
    headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "multipart/mixed; boundary=batch" },
    body: `${parts.join("")}--batch--\r\n`,
    signal: AbortSignal.timeout(TIMEOUT),
  });
  if (!response.ok) throw new HttpError(new URL(url).pathname, response.status);

  const boundary = /boundary="?([^";]+)/.exec(response.headers.get("Content-Type") ?? "")?.[1];
  // Decoded by hand because .text() warns about multipart content.
  const body = new TextDecoder().decode(await response.arrayBuffer());
  const answers = boundary ? body.split(`--${boundary}`).slice(1, -1) : [];
  if (answers.length !== ids.length) throw new Error("Gmail's answer to a batch was incomplete");
  // Google answers in the order asked.
  ids.forEach((id, i) => {
    const answer = answers[i]!;
    const status = Number(/HTTP\/[\d.]+ (\d{3})/.exec(answer)?.[1] ?? 0);
    if (status === 200) result.threads.push(JSON.parse(answer.slice(answer.indexOf("{"))) as T);
    else if (status === 404) result.missing.push(id);
    else result.failed.push({ id, status });
  });
  return result;
}
