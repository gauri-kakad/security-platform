const crypto = require('crypto');
const os = require('os');
require('dotenv').config();

const isProd = process.env.NODE_ENV === 'production';
let jwtSecret = process.env.JWT_SECRET;
if (!jwtSecret) {
  if (isProd) throw new Error('JWT_SECRET is required in production');
  jwtSecret = crypto.randomBytes(48).toString('hex');
  console.warn('  Auth     : JWT_SECRET not set - using a temporary secret (logins reset on restart)');
}

const clientOrigins = (process.env.CLIENT_URL || 'http://localhost:5173')
  .split(',').map(s => s.trim().replace(/\/$/, '')).filter(Boolean);

// Development only: allow the Vite server opened by LAN IP, localhost, or an HTTPS tunnel.
const devOrigin = /^https?:\/\/(localhost|127\.0\.0\.1|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|[a-z0-9-]+\.trycloudflare\.com|[a-z0-9-]+\.ngrok(-free)?\.(app|dev))(:\d+)?$/i;

function originAllowed(origin) {
  if (!origin) return true; // non-browser clients; they still need a token
  if (clientOrigins.includes(origin)) return true;
  if (isProd) return false;
  if (devOrigin.test(origin)) return true;
  // Also accept this machine's own addresses (some campus networks use public ranges).
  try {
    const host = new URL(origin).hostname;
    return Object.values(os.networkInterfaces()).flat().some(i => i && i.address === host);
  } catch { return false; }
}

module.exports = {
  isProd,
  jwtSecret,
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || '7d',
  originAllowed,
  clientUrl: clientOrigins[0],
  rateLimitDisabled: process.env.DISABLE_RATE_LIMIT === 'true' && !isProd,
};
