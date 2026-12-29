'use strict';

// Signed-URL integrity for server-rendered image regions.
//
// Each delivered image URL is bound to:
//   - the SHA-256 digest of the exact PNG bytes the server will return
//   - a session id
//   - a random nonce
//   - an issued-at timestamp
//
// The signature is an HMAC-SHA256 under the server secret. The client cannot
// forge a URL and cannot substitute a tampered image, because any bit change
// in the PNG changes the digest and invalidates the signature.

const crypto = require('crypto');
const { SERVER_SECRET_KEY, IMAGE_SIG_TTL_MS } = require('./config');

function sha256hex(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function randomNonce(bytes = 16) {
  return crypto.randomBytes(bytes).toString('hex');
}

function sign(imageDigest, sessionId, nonce, issuedAt) {
  return crypto
    .createHmac('sha256', SERVER_SECRET_KEY)
    .update(`${imageDigest}|${sessionId}|${nonce}|${issuedAt}`, 'utf8')
    .digest('hex');
}

function verify(imageDigest, sessionId, nonce, issuedAt, signature) {
  const expected = sign(imageDigest, sessionId, nonce, issuedAt);
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(String(signature), 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function isFresh(issuedAt, now = Date.now()) {
  return now - issuedAt <= IMAGE_SIG_TTL_MS;
}

// Build a signed image URL path from a PNG buffer and the owning session.
function buildSignedImageEnvelope(pngBuffer, sessionId) {
  const imageDigest = sha256hex(pngBuffer);
  const nonce = randomNonce();
  const issuedAt = Date.now();
  const signature = sign(imageDigest, sessionId, nonce, issuedAt);
  return { imageDigest, nonce, issuedAt, signature };
}

module.exports = {
  sha256hex,
  randomNonce,
  sign,
  verify,
  isFresh,
  buildSignedImageEnvelope,
};
