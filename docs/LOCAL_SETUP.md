# Local setup

## 1. Prerequisites
- Node.js 18+ (`node -v`)
- MongoDB, either:
  - **Local:** install MongoDB Community Server on Windows as a service. URI: `mongodb://127.0.0.1:27017/ultrasonic_attendance`
  - **Atlas:** create a free cluster, a database user, and allow your current IP under *Network Access*. Copy the connection string and add a database name.

## 2. Backend
```powershell
cd backend
copy .env.example .env
node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"   # paste as JWT_SECRET
npm install
npm run seed      # recreates only the two demo organizations
npm run dev       # or: npm start
```
Check http://localhost:5000/api/health.

## 3. Frontend
```powershell
cd frontend
npm install
npm run dev
```
Open http://localhost:5173. No frontend settings are needed: `/api` and `/socket.io` are proxied to port 5000.

## 4. Other commands (in `backend`)
| Command | Purpose |
|---|---|
| `npm test` | Tests. Uses temporary `uasp_test_*` databases. Set `MONGODB_URI_TEST` to a server address **without** a database name or query string. |
| `npm run research` | Runs all experiments and writes `../research-results/` |
| `npm run migrate -- "Name" college` | Upgrades a database from the original app (back up first) |

## 5. Browser check (optional)
With both servers running and demo data seeded:
```bash
pip install playwright
playwright install chromium
python tests/e2e/browser_e2e.py http://localhost:5173 screenshots
```
It uses a fake microphone, so it is not a physical test. It creates test records in the demo college.

## Troubleshooting
| Problem | Fix |
|---|---|
| `ECONNREFUSED ...27017` | Start the MongoDB service, or check the Atlas URI and IP access list |
| Port 5173 in use | Stop the other process (the port is fixed) |
| `CORS: origin not allowed` | Add the page's origin to `CLIENT_URL` and restart |
| Signed out after every restart | Set `JWT_SECRET` |
