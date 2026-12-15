process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test-secret-only';
process.env.DISABLE_RATE_LIMIT = 'true';
process.env.BURST_PER_MINUTE = '100000';
const mongoose = require('mongoose');
const { io } = require('socket.io-client');
const { createServer } = require('../src/app');

const base = process.env.MONGODB_URI_TEST || 'mongodb://127.0.0.1:27017';

async function startApp(name) {
  await mongoose.connect(`${base.replace(/\/$/, '')}/uasp_test_${name}`, { serverSelectionTimeoutMS: 5000 });
  await mongoose.connection.db.dropDatabase();
  await Promise.all(Object.values(mongoose.models).map(m => m.syncIndexes()));
  const server = createServer();
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}`;
  const sockets = [];

  async function api(method, path, { as, body, org, headers } = {}) {
    const res = await fetch(`${url}/api${path}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(as ? { Authorization: `Bearer ${as.token}`, 'X-Device-Key': as.device, 'X-Org-Id': String(org ?? as.orgId ?? '') } : {}),
        ...headers,
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let data = text;
    try { data = JSON.parse(text); } catch { /* CSV */ }
    return { status: res.status, body: data };
  }

  let n = 0;
  async function register(extra = {}) {
    const i = ++n;
    const device = `device-${name}-${i}`;
    const r = await api('POST', '/auth/register', { headers: { 'X-Device-Key': device }, body: { name: `User ${i}`, email: `u${i}@${name}.test`, password: 'secret123', ...extra } });
    if (r.status !== 201) throw new Error(`register failed: ${JSON.stringify(r.body)}`);
    return { token: r.body.token, device, id: r.body.user.id, email: r.body.user.email, name: r.body.user.name, orgId: r.body.memberships[0]?.orgId, orgCode: r.body.memberships[0]?.joinCode };
  }

  /** Organization with an administrator, a session creator and n participants. */
  async function makeOrg(type = 'college', participants = 2) {
    const admin = await register({ mode: 'create_org', orgName: `${type} ${Math.random()}`, orgType: type });
    const join = (extra = {}) => register({ mode: 'join_org', orgCode: admin.orgCode, ...extra });
    const creator = await join({ title: 'Prof.' });
    const members = (await api('GET', '/orgs/members?limit=200', { as: admin })).body.members;
    await api('PATCH', `/orgs/members/${members.find(m => m.userId === creator.id).id}`, { as: admin, body: { role: 'creator' } });
    const people = [];
    for (let i = 0; i < participants; i++) people.push(await join({ identifier: `ID-${type}-${n}` }));
    return { admin, creator, people, join, type };
  }

  async function connect(user) {
    const s = io(url, { auth: { token: user.token, deviceKey: user.device }, transports: ['websocket'], reconnection: false });
    sockets.push(s);
    await new Promise((resolve, reject) => { s.once('connect', resolve); s.once('connect_error', reject); });
    s.log = [];
    s.onAny((event, data) => s.log.push({ event, data }));
    return s;
  }

  async function close() {
    sockets.forEach(s => s.disconnect());
    const { getIO } = require('../src/sockets/socketManager');
    await new Promise(r => getIO().close(r));
    await new Promise(r => setTimeout(r, 300));
    await mongoose.connection.db.dropDatabase();
    await mongoose.disconnect();
  }

  return { url, api, register, makeOrg, connect, close };
}

const wait = (ms = 250) => new Promise(r => setTimeout(r, ms));
module.exports = { startApp, wait };
