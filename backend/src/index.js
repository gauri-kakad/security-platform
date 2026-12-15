const os = require('os');
const mongoose = require('mongoose');
require('./config/env');
const connectDB = require('./config/db');
const { createServer, startJobs } = require('./app');

const PORT = process.env.PORT || 5000;
const HOST = process.env.HOST || '0.0.0.0';

(async () => {
  const server = createServer();
  await connectDB();
  startJobs();
  server.listen(PORT, HOST, () => {
    const lan = Object.values(os.networkInterfaces()).flat().filter(i => i && i.family === 'IPv4' && !i.internal).map(i => i.address);
    console.log(`\n  Unified Attendance & Security Platform\n  API     : http://localhost:${PORT}/api/health`);
    lan.forEach(ip => console.log(`  LAN     : http://${ip}:${PORT}/api/health`));
    console.log('');
  });
  const stop = () => server.close(() => mongoose.disconnect().finally(() => process.exit(0)));
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
})();
