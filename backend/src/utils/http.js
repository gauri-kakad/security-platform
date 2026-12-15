const crypto = require('crypto');

class HttpError extends Error {
  constructor(status, message, code) { super(message); this.status = status; this.code = code; }
}
const fail = (status, message, code) => { throw new HttpError(status, message, code); };
// Express 4 does not catch rejected promises.
const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
// Coerce to a bounded string; objects (e.g. query-operator injection) become ''.
const str = (v, max = 200) => (typeof v === 'string' || typeof v === 'number' ? String(v).trim().slice(0, max) : '');
const isEmail = v => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);
const oneOf = (v, list, fallback) => (list.includes(v) ? v : fallback);
const code = (len = 6) => Array.from({ length: len }, () => 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'[crypto.randomInt(31)]).join('');
const sha = v => crypto.createHash('sha256').update(String(v)).digest('hex');
const escapeRegex = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const page = q => {
  const limit = Math.min(Math.max(parseInt(q.limit, 10) || 25, 1), 200);
  const p = Math.max(parseInt(q.page, 10) || 1, 1);
  return { limit, skip: (p - 1) * limit, page: p };
};
// CSV with spreadsheet formula-injection protection.
const csv = (headers, rows) => [headers, ...rows].map(r => r.map(v => {
  let s = v === null || v === undefined ? '' : v instanceof Date ? v.toISOString() : String(v);
  if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}).join(',')).join('\n');
const sendCsv = (res, name, headers, rows) => {
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${name}.csv"`);
  res.send(csv(headers, rows));
};

module.exports = { HttpError, fail, wrap, str, isEmail, oneOf, code, sha, escapeRegex, page, csv, sendCsv };
