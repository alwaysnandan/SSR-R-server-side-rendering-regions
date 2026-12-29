'use strict';

const crypto = require('crypto');

// In-process session store. One instance per server; sufficient for a research
// prototype. A production deployment would use a shared session store.

const sessions = new Map();

function createSession(userId) {
  const id = crypto.randomBytes(24).toString('hex');
  const now = Date.now();
  const sess = {
    id,
    userId,
    createdAt: now,
    lastSeenAt: now,
    // Cached per-session rendered images, keyed by region name. Each entry is
    // { pngBuffer, imageDigest, nonce, issuedAt, signature, accessibleText }.
    rendered: new Map(),
  };
  sessions.set(id, sess);
  return sess;
}

function getSession(id) {
  const s = sessions.get(id);
  if (s) s.lastSeenAt = Date.now();
  return s || null;
}

function destroySession(id) {
  sessions.delete(id);
}

module.exports = { createSession, getSession, destroySession };
