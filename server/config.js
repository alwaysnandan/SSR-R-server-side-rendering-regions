'use strict';

// Research prototype secret. In a real deployment, load from a secrets store.
const SERVER_SECRET_KEY =
  process.env.SRR_SECRET ||
  '7f9a1c4e2b6d8f0a3c5e7b9d1f3a5c7e9b1d3f5a7c9e1b3d5f7a9c1e3b5d7f9a';

const PORT = parseInt(process.env.PORT || '3000', 10);

// How long a signed image URL is valid, in milliseconds.
const IMAGE_SIG_TTL_MS = 5 * 60 * 1000; // 5 minutes

// Session cookie name.
const SESSION_COOKIE = 'srr_sid';

module.exports = {
  SERVER_SECRET_KEY,
  PORT,
  IMAGE_SIG_TTL_MS,
  SESSION_COOKIE,
};
