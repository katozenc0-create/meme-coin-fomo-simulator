# Running Metyu from a phone (no computer, no terminal)

The owner manages Metyu from an iPhone only (30 Nov 2026). Two attempts to install a server from the phone's terminal leaked a token, because pasting into a terminal or a note is unreliable on a phone. So the phone setup has **no terminal at all**.

**Rule:** every secret is pasted **directly into its own form field**: a GitHub secret, the cron-job.org header, or an App Platform environment value. Never into a note, the chat, a terminal or a screenshot.

## The layers
| Layer | What | From the phone |
|---|---|---|
| Control | pause, approval record, which runner writes (`METYU_PAUSE`, `METYU_LIVE_APPROVED`, `METYU_RUNNER`) | GitHub → Settings → Secrets and variables → Actions → **Variables** |
| Watch | the Live Board | the board PWA |
| Runner 1 (free) | GitHub Actions, started every 5 minutes by cron-job.org | cron-job.org web: one header field |
| Runner 2 (optional, every minute) | DigitalOcean **App Platform** worker built from this repository (`Dockerfile`, `.do/deploy.template.yaml`) | DigitalOcean web: one form, one field per setting |
| Real money (step 8, later) | the trade-only agent key as an encrypted App Platform environment value; revoked in the Hyperliquid app | web form; revoke in the app |

## Runner 1: cron-job.org
1. GitHub → fine-grained token: this repository only, **Actions: Read and write**, 90 days.
2. cron-job.org → the Metyu job → Edit → Headers → `Authorization` = `Bearer <token>` → Save.

## Runner 2: App Platform (about $10–12 a month, the owner's choice)
1. Open `https://cloud.digitalocean.com/apps/new?repo=https://github.com/katozenc0-create/meme-coin-fomo-simulator/tree/main`. DigitalOcean reads `.do/deploy.template.yaml`: a **worker** named `metyu-realtime` with 1 vCPU and 1 GB, built from the `Dockerfile`.
2. Fill the encrypted fields, pasting each value straight into its field:
   - `GH_TOKEN`: a fine-grained token, this repository only, with **Contents: Read and write**, **Variables: Read-only** and **Actions: Read and write** (the last one lets the server start the watchdog every hour);
   - `SOLANA_WALLET_ADDRESS` and `HYPERLIQUID_ADDRESS`: public addresses;
   - `METYU_BOARD_PASSPHRASE`: the board passphrase.
3. **Create / Deploy.** The worker starts and waits.
4. GitHub → Variables → new `METYU_RUNNER` = `external`.
   - The GitHub workflow stops ticking.
   - Within about 5 minutes the worker takes the published state and runs every minute.
   - Then disable the cron-job.org job.
5. **Updates:** App Platform → the app → **Deploy** (rebuilds from `main`).
6. **Back to GitHub:** delete `METYU_RUNNER` and re-enable the cron job. The worker then stops publishing.

The container keeps no state of its own. It restores the state from the `autopilot-data` branch when it starts, and publishes it every 5 minutes and when it stops. A redeploy or restart loses at most the last few minutes.

## Runner 3: the owner's Droplet, managed from Termius (30 Nov 2026)
The owner installed the real-time runner on a DigitalOcean Droplet with the **Termius** app. Typing short commands and pasting **once** works in Termius. Switching apps can drop the connection.
- **Install or change the settings.**
  1. Prepare four lines in Notes: the token, the Solana address, an empty line, and the board passphrase.
  2. Copy them.
  3. In Termius, type `bash /opt/m*/de*/i*` (or `metyu ayar`).
  4. Paste once at the first question. Nothing is shown.
- **Day to day, in Termius:**
  - `metyu durum`: is it running, last tick and publish, equity, the lock;
  - `metyu log`;
  - `metyu guncelle`: pull the latest code and restart;
  - `metyu yeniden`, `metyu dur`, `metyu basla`.
- `METYU_RUNNER=external` (a repository variable) hands the ticks to the Droplet. Delete it to hand them back to GitHub and cron-job.org.

## Runner 4: Railway (chosen 1 Dec 2026; in progress)
The owner already uses Railway, so the runner moves there. It is the same `Dockerfile` as App Platform, and it needs no terminal.
- Railway → New → GitHub repo `meme-coin-fomo-simulator`. This is a separate, **unexposed** service; the "Metyu portfolio" site is another one.
- **Variables:** `GH_TOKEN` (the token `metyu-server-3`: Contents read-write and Variables read-only; add Actions read-write so the server starts the watchdog hourly: GitHub → Settings → Developer settings → Fine-grained tokens → the token → Edit → Repository permissions → Actions → Read and write → Update. The token value stays the same), `GITHUB_REPOSITORY`, `SOLANA_WALLET_ADDRESS` and `METYU_BOARD_PASSPHRASE`.
- When the deploy log shows `realtime: waiting: … METYU_RUNNER=external`, set that repository variable.
- **Status on 1 Dec, 18:14:** the service is deployed and waiting. `GH_TOKEN` held an extra word (a Turkish "ı" after the token), so it must be pasted again on its own. Since 2.21.3 the runner trims spaces and names this mistake plainly.

## What never changes
- Virtual money only; no order code.
- The real-money lock: 6/6 conditions plus the owner's separate approval.
- No key that can move funds, anywhere.
