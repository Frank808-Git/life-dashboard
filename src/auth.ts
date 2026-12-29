import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";
import type { Env } from "./env";

// Kept between requests so the signing keys aren't fetched every time.
const remoteKeys = new Map<string, JWTVerifyGetKey>();

function accessKeys(teamDomain: string): JWTVerifyGetKey {
  let keys = remoteKeys.get(teamDomain);
  if (!keys) {
    keys = createRemoteJWKSet(new URL(`https://${teamDomain}/cdn-cgi/access/certs`));
    remoteKeys.set(teamDomain, keys);
  }
  return keys;
}

/**
 * Cloudflare Access blocks strangers before they reach the Worker. This checks again, so
 * a misconfigured or bypassed Access application doesn't expose the dashboard.
 */
export async function isOwner(request: Request, env: Env, keys?: JWTVerifyGetKey): Promise<boolean> {
  const token = request.headers.get("Cf-Access-Jwt-Assertion");
  const { ACCESS_TEAM_DOMAIN: team, ACCESS_AUD: audience, ALLOWED_EMAIL: owner } = env;
  if (!token || !team || !audience || !owner) return false;
  try {
    const { payload } = await jwtVerify(token, keys ?? accessKeys(team), {
      issuer: `https://${team}`, audience, algorithms: ["RS256"], requiredClaims: ["exp"],
    });
    return typeof payload.email === "string" && payload.email.toLowerCase() === owner.toLowerCase();
  } catch {
    return false;
  }
}
