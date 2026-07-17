'use strict';
const crypto = require('crypto');

// Verifies an Apple "identity token" (a JWT Apple's servers sign and hand to the
// app after a successful Sign in with Apple) without any third-party JWT library.
//
// How Sign in with Apple works end to end:
//   1. The app shows Apple's native sign-in sheet and gets back an identity token.
//   2. The app sends that token to POST /auth/apple on this backend.
//   3. This file verifies Apple actually signed it (not a forgery) and that it's
//      for OUR app (not some other developer's app), then hands back the stable
//      Apple user ID (`sub`) so we can create/find our own user record.

const APPLE_KEYS_URL = 'https://appleid.apple.com/auth/keys';
const APPLE_ISSUER = 'https://appleid.apple.com';

let cachedKeys = null;
let cachedAt = 0;
const CACHE_TTL_MS = 60 * 60 * 1000; // Apple's keys rotate rarely; cache for an hour.

async function getApplePublicKeys() {
  if (cachedKeys && Date.now() - cachedAt < CACHE_TTL_MS) return cachedKeys;
  const res = await fetch(APPLE_KEYS_URL);
  if (!res.ok) throw new Error(`Failed to fetch Apple's public keys (HTTP ${res.status})`);
  const body = await res.json();
  cachedKeys = body.keys || [];
  cachedAt = Date.now();
  return cachedKeys;
}

function base64urlToBuffer(str) {
  str = str.replace(/-/g, '+').replace(/_/g, '/');
  while (str.length % 4) str += '=';
  return Buffer.from(str, 'base64');
}

function decodeSegment(segment) {
  return JSON.parse(base64urlToBuffer(segment).toString('utf8'));
}

/**
 * Verifies an Apple identity token.
 * @param {string} identityToken - the token from the client's Sign in with Apple flow.
 * @param {string[]} expectedAudiences - valid bundle IDs for this backend (iOS app + Mac app
 *   have different bundle IDs, and native Sign in with Apple stamps `aud` with whichever one
 *   performed the sign-in, so both must be accepted). From the APPLE_CLIENT_IDS env var.
 * @returns {Promise<{sub: string, email: string|null}>}
 */
async function verifyAppleIdentityToken(identityToken, expectedAudiences) {
  const parts = identityToken.split('.');
  if (parts.length !== 3) throw new Error('Malformed identity token');
  const [encodedHeader, encodedPayload, encodedSignature] = parts;

  const header = decodeSegment(encodedHeader);
  const payload = decodeSegment(encodedPayload);

  if (header.alg !== 'RS256') throw new Error(`Unexpected token algorithm: ${header.alg}`);

  const keys = await getApplePublicKeys();
  const jwk = keys.find((k) => k.kid === header.kid);
  if (!jwk) throw new Error("Couldn't find a matching Apple public key for this token");

  const publicKey = crypto.createPublicKey({ key: jwk, format: 'jwk' });
  const signingInput = `${encodedHeader}.${encodedPayload}`;
  const signature = base64urlToBuffer(encodedSignature);

  const isValid = crypto.verify('RSA-SHA256', Buffer.from(signingInput), publicKey, signature);
  if (!isValid) throw new Error('Identity token signature verification failed');

  if (payload.iss !== APPLE_ISSUER) throw new Error('Unexpected token issuer');
  if (expectedAudiences && expectedAudiences.length > 0 && !expectedAudiences.includes(payload.aud)) {
    throw new Error('Token audience does not match this app');
  }
  if (typeof payload.exp === 'number' && Math.floor(Date.now() / 1000) > payload.exp) {
    throw new Error('Identity token has expired');
  }

  return { sub: payload.sub, email: payload.email || null };
}

module.exports = { verifyAppleIdentityToken };
