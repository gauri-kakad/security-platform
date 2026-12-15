# Deployment: GitHub, MongoDB Atlas, Render, Vercel

Not yet deployed or tested on these services. Check each provider's current screens and limits.

The backend needs a **persistent process** (Socket.io, token rotation timers), so do not run it as serverless functions. Run one instance.

## 1. GitHub
```bash
git init && git add . && git commit -m "Unified attendance and security platform"
git remote add origin <your-repository-url> && git push -u origin main
```
`.gitignore` excludes `.env` files, certificates and `node_modules`. Check `git status` before the first push.

## 2. MongoDB Atlas
Create a cluster and a database user with a strong password. Allow your backend's outbound addresses under *Network Access* (opening `0.0.0.0/0` is simpler but weaker).

## 3. Render (backend)
Use the included `render.yaml` (Blueprint), or create a Web Service with root `backend`, build `npm ci --omit=dev`, start `npm start`, health check `/api/health`.

| Variable | Value |
|---|---|
| `NODE_ENV` | `production` |
| `MONGODB_URI` | Atlas string with a database name |
| `JWT_SECRET` | long random value |
| `CLIENT_URL` | your Vercel origin(s), comma separated, no trailing slash |
| `TRUST_PROXY` | `1` |

Do not set `DISABLE_RATE_LIMIT` or `ALLOW_DEMO_SEED`. Free instances can sleep; sessions and sockets pause while asleep.

## 4. Vercel (frontend)
Import the repository, root directory `frontend`, framework Vite. Set before building:
```
VITE_API_URL=https://<backend>.onrender.com/api
VITE_SOCKET_URL=https://<backend>.onrender.com
```
`vercel.json` already rewrites routes to `index.html`. Then add the final Vercel origin to `CLIENT_URL` on Render.

## 5. After deploying
1. Open `https://<backend>.onrender.com/api/health`.
2. Register the first account with *New organization*; that account is its administrator.
3. Confirm sign-in, session join, live updates and microphone permission on a phone.
4. Do not seed demo accounts in production.
