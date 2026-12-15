const express = require('express');
const http = require('http');
const cors = require('cors');
const helmet = require('helmet');
const compression = require('compression');
const morgan = require('morgan');
const env = require('./config/env');
const { initSocket } = require('./sockets/socketManager');
const { globalLimiter, ipLimiter, authLimiter, joinLimiter } = require('./middleware/limits');

function createServer() {
  const app = express();
  const server = http.createServer(app);
  initSocket(server);

  // Behind Render (or the Vite dev proxy) the client address arrives in X-Forwarded-For.
  app.set('trust proxy', Number(process.env.TRUST_PROXY ?? 1));
  app.use(helmet({ crossOriginEmbedderPolicy: false, contentSecurityPolicy: false }));
  app.use(compression());
  app.use(cors({
    origin: (origin, cb) => (env.originAllowed(origin) ? cb(null, true) : cb(new Error('CORS: origin not allowed'))),
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Org-Id', 'X-Device-Key', 'X-Integration-Key'],
    exposedHeaders: ['Content-Disposition'],
  }));
  if (process.env.NODE_ENV !== 'test') app.use(morgan(env.isProd ? 'combined' : 'dev'));
  app.use(express.json({ limit: '50kb' }));

  app.get('/api/health', (req, res) => {
    const db = require('mongoose').connection.readyState === 1;
    res.status(db ? 200 : 503).json({ status: db ? 'OK' : 'DEGRADED', database: db ? 'connected' : 'disconnected', time: new Date().toISOString(), uptime: Math.round(process.uptime()) + 's' });
  });

  app.use('/api', ipLimiter, globalLimiter);
  app.use(['/api/auth/login', '/api/auth/register', '/api/auth/reauth'], authLimiter);
  app.use('/api/sessions/join', joinLimiter);
  app.use('/api/auth', require('./routes/auth'));
  app.use('/api/orgs', require('./routes/orgs'));
  app.use('/api/sessions', require('./routes/sessions'));
  app.use('/api/attendance', require('./routes/attendance'));
  app.use('/api/teacher', require('./routes/teacher'));
  app.use('/api/student', require('./routes/student'));
  app.use('/api/security', require('./routes/security'));
  app.use('/api/reports', require('./routes/reports'));
  app.use('/api/research', require('./routes/research'));
  app.use('/api/integrations', require('./routes/integrations'));
  app.use('/api/me', require('./routes/me'));

  app.use((req, res) => res.status(404).json({ message: `Route ${req.method} ${req.path} not found` }));
  app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
    if (err.message?.startsWith('CORS')) return res.status(403).json({ message: err.message });
    if (err.name === 'CastError') return res.status(400).json({ message: 'Invalid identifier' });
    if (err.type === 'entity.parse.failed') return res.status(400).json({ message: 'Invalid JSON' });
    if (err.status && err.status < 500) return res.status(err.status).json({ message: err.message, code: err.code });
    console.error('[Error]', err.stack || err.message);
    res.status(500).json({ message: env.isProd ? 'Internal server error' : err.message });
  });

  return server;
}

/** Periodic work: close expired sessions, rotate tokens, check baselines, apply retention. */
function startJobs() {
  const sessions = require('./services/sessions');
  const events = require('./services/events');
  const { purge } = require('./services/retention');
  const { Observation, Organization } = require('./models/platform');
  const safe = fn => () => fn().catch(e => console.error('[Job]', e.message));
  const minute = safe(async () => {
    await sessions.sweep();
    const active = await Observation.find({ windowStart: events.windowStart(), synthetic: false }).distinct('deviceId');
    for (const d of active) await events.checkDeviation(d);
  });
  const daily = safe(async () => { for (const org of await Organization.find()) await purge(org); });
  minute();
  daily();
  return [setInterval(minute, 60e3), setInterval(daily, 86400e3)];
}

module.exports = { createServer, startJobs };
