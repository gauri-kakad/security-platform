# Two-device testing: Windows laptop + Android phone

> This procedure has **not been performed on physical devices** by the author of this upgrade. Record your own results.

Browsers allow the microphone only on `https://` pages (or `localhost` on the same machine). So the phone needs HTTPS. Do not disable browser security features to get around this.

Both devices must be on the same private Wi-Fi. Some campus and guest networks block device-to-device traffic; use a phone hotspot or Option B then.

## Option A: local HTTPS with mkcert
1. Find the laptop address: run `ipconfig` and note the **IPv4 Address** of the Wi-Fi adapter. Below it is `<LAPTOP-IP>`.
2. Install mkcert (`winget install FiloSottile.mkcert`), then in `frontend`:
   ```powershell
   mkcert -install
   mkdir certs
   mkcert -cert-file certs/lan.pem -key-file certs/lan-key.pem <LAPTOP-IP> localhost 127.0.0.1
   ```
3. Create `frontend/.env.local`:
   ```
   DEV_HTTPS_CERT=certs/lan.pem
   DEV_HTTPS_KEY=certs/lan-key.pem
   ```
4. Start the backend and frontend (`npm run dev` in each).
5. Trust the certificate on the phone: run `mkcert -CAROOT`, copy **only** `rootCA.pem` to the phone, then *Settings → Security → Encryption & credentials → Install a certificate → CA certificate* (menu names vary). Never share `rootCA-key.pem`. Remove the certificate after testing.
6. On the phone open `https://<LAPTOP-IP>:5173`.

## Option B: temporary tunnel (no certificate)
Leave `.env.local` unset, run both servers, then:
```powershell
cloudflared tunnel --url http://localhost:5173
```
Open the printed `https://….trycloudflare.com` address on **both** devices. The address is public while the tunnel runs: use demo data, set a strong `DEMO_PASSWORD`, and stop it afterwards.

## Windows Firewall (Option A only)
Keep the firewall on. Set the Wi-Fi network profile to **Private**, then allow just the web port (PowerShell as Administrator):
```powershell
New-NetFirewallRule -DisplayName "UASP dev 5173" -Direction Inbound -Protocol TCP -LocalPort 5173 -Action Allow -Profile Private
# afterwards:
Remove-NetFirewallRule -DisplayName "UASP dev 5173"
```
Port 5000 stays closed to the network; the dev server forwards to it on the laptop.

## Test script
1. Laptop: sign in as `creator@college.demo`, *Attendance → New session*, note the join code.
2. Phone: sign in as `participant2@college.demo`, *Join with a code*. The phone must show "not verified" and the laptop must list the participant.
3. Laptop: *Start attendance*, volume about 70-100%, disable audio "enhancements" for the speaker.
4. Phone: *Verify attendance → Start detection*, allow the microphone, choose the option highlighted on the laptop.
5. Laptop: the participant turns "present".
6. **Negative control:** repeat with the laptop muted and note whether the phone still reports a detection (the original detector can).

## Record sheet
| Trial | Distance | Volume | Token Hz | Detected? | Detected Hz | Quality shown | Time (s) | Notes |
|---|---|---|---|---|---|---|---|---|
| 1 | 1 m | | | | | | | |

## Troubleshooting
| Symptom | Try |
|---|---|
| Page does not load on phone | Same Wi-Fi, `https://`, firewall rule, Private profile, client isolation |
| "Browser blocks the microphone" | The page is not a secure context: check the certificate or use the tunnel |
| Permission denied | Chrome → site settings → Microphone → Allow |
| Never detects | Many laptop speakers or phone microphones are weak above 19-20 kHz. Move closer, raise volume, wait for another token, try an external speaker |
| No sound after reloading the creator page | Press *Emit signal here* |

Keep volume moderate; high-frequency output can bother some people and pets.
