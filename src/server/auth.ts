import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

export function sha256Hex(value: string) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

export function generateAgentToken() {
  const token = randomBytes(32).toString("base64url");
  return {
    token,
    hash: sha256Hex(token),
  };
}

export function parseBearerToken(header: string | null) {
  if (!header) {
    return null;
  }
  const [scheme, token] = header.trim().split(/\s+/, 2);
  if (scheme?.toLowerCase() !== "bearer" || !token) {
    return null;
  }
  return token;
}

export function isTokenAuthorized(token: string | null, tokenHashes: string[]) {
  if (!token || tokenHashes.length === 0) {
    return false;
  }
  const presented = Buffer.from(sha256Hex(token), "hex");
  return tokenHashes.some((hash) => {
    const expected = Buffer.from(hash.trim(), "hex");
    return expected.length === presented.length && timingSafeEqual(presented, expected);
  });
}

export function isRequestAuthorized(request: Request, tokenHashes: string[]) {
  return isTokenAuthorized(parseBearerToken(request.headers.get("authorization")), tokenHashes);
}
