# Metyu in real time on a small VPS (virtual money)

The owner chose a **Hetzner** cloud server (29 Nov 2026) so the agent runs every minute instead of every few minutes. It is the same host the real-money plan uses later (docs/LIVE-TRADING-ARCHITECTURE.md, step 8). Until then it runs **virtual money only**: there is no order code, and it holds no key that can trade or move funds.

What runs there: `scripts/realtime.sh` as a hardened systemd service (`deploy/metyu-realtime.service`).
- **Every minute:** a crypto tick with the same settings as the GitHub workflow (Hyperliquid prices, 2 years of training data, retrain every 12 h, weekly history test and strategy lab).
- **Every 5 minutes:**
  - the Polymarket tick;
  - the account sync (read-only);
  - a publish to the `autopilot-data` branch, which the Live Board reads;
  - the owner's phone controls: the repository variables `METYU_PAUSE`, `METYU_LIVE_APPROVED`, `METYU_OWNER_OVERRIDE`, `METYU_RESET_HALT` and `METYU_RUNNER`.

## 1. Rent the server (owner)
- Hetzner Cloud → new project → **Add Server**.
- Image: **Ubuntu 24.04**. Type: **CX22** (2 vCPU, 4 GB RAM; training needs the memory).
- **SSH key** login. Only the owner holds the key; there is no password login.
- No backups or extra volumes needed: the state is published to GitHub every 5 minutes.

## 2. A GitHub token for the server only (owner)
GitHub → Settings → Developer settings → **Fine-grained tokens** → Generate:
- Repository access: **only** this repository.
- Permissions: **Contents: Read and write** (to publish the state), **Variables: Read-only** (the phone controls) and **Actions: Read and write** (to start the watchdog hourly; optional, GitHub's own schedule is the fallback). Nothing else.
- Expiration: 90 days. Renew before it ends; the board shows stale data if publishing stops.

The token goes **only** into `/etc/metyu/secrets.env` on the server. It never goes into chat, the repository or the board.

## 3. Install (owner, on the server, as root)
**One line** (for example in DigitalOcean's **Web Console**):
```bash
curl -fsSL https://raw.githubusercontent.com/katozenc0-create/meme-coin-fomo-simulator/main/deploy/install-vps.sh | bash
```
`deploy/install-vps.sh` does everything below:
- installs the packages, Node 22 and the firewall;
- clones the code and creates the `metyu` user;
- asks for the settings: they are typed hidden and stored in `/etc/metyu/secrets.env`, mode 600;
- checks the token;
- starts the service.

**No terminal at all (phone):** when creating the DigitalOcean Droplet, open **Advanced options → Add initialization scripts (User data)** and paste:
```bash
#!/bin/bash
export METYU_GH_TOKEN="<the token>"
export METYU_SOLANA_ADDRESS="<the Fomo wallet's public Solana address>"
export METYU_PERPS_ADDRESS="<the Fomo perps public address, 0x...>"
export METYU_PASSPHRASE="<the board passphrase>"
curl -fsSL https://raw.githubusercontent.com/katozenc0-create/meme-coin-fomo-simulator/main/deploy/install-vps.sh | bash
```
The Droplet installs itself in a few minutes. The log is in `/var/log/cloud-init-output.log`, and it never shows the token.

The user data stays in DigitalOcean's metadata for that Droplet, so treat it like the token itself:
- the service is blocked from the metadata address (`IPAddressDeny`);
- the token is limited to this repository;
- the token expires.

Run it again to update the code. Add `-s -- --secrets` after `bash` to change the settings.

The same, by hand:
```bash
apt-get update && apt-get -y upgrade && apt-get install -y git curl ufw unattended-upgrades
ufw allow OpenSSH && ufw --force enable
curl -fsSL https://deb.nodesource.com/setup_22.x -o /tmp/nodesource_setup.sh && bash /tmp/nodesource_setup.sh && apt-get install -y nodejs
useradd --system --create-home metyu
git clone https://github.com/katozenc0-create/meme-coin-fomo-simulator.git /opt/meme-coin-fomo-simulator
mkdir -p /opt/meme-coin-fomo-simulator/data && chown -R metyu: /opt/meme-coin-fomo-simulator
install -d -m 700 -o metyu /etc/metyu
install -m 600 -o metyu /dev/null /etc/metyu/secrets.env
nano /etc/metyu/secrets.env        # the lines below
cp /opt/meme-coin-fomo-simulator/deploy/metyu-realtime.service /etc/systemd/system/
systemctl daemon-reload && systemctl enable --now metyu-realtime
journalctl -u metyu-realtime -f    # "waiting: set the repository variable METYU_RUNNER=external"
```
`/etc/metyu/secrets.env` (one `KEY=value` per line; the same values as the repository's Actions secrets):
```
GITHUB_REPOSITORY=katozenc0-create/meme-coin-fomo-simulator
GH_TOKEN=<the fine-grained token from step 2>
SOLANA_WALLET_ADDRESS=<the Fomo wallet's public Solana address>
HYPERLIQUID_ADDRESS=<the Fomo perps public address>
METYU_BOARD_PASSPHRASE=<the board passphrase>
```
These are public addresses and the board passphrase. **Never** put a seed phrase or a private key here.

## 4. Switch over (owner)
1. GitHub → Settings → Secrets and variables → Actions → **Variables** → New: `METYU_RUNNER` = `external`. The GitHub workflow stops ticking. Within a minute, the server takes the latest published state and starts.
2. cron-job.org: **disable** the Metyu job. With `METYU_RUNNER=external` it would only start empty runs.
3. Check the board: "agent … ago" stays under 2 minutes, and the status reads "Live · real time".

## 5. Day to day
- **Pause or approve from the phone:** these work as before. Set or delete `METYU_PAUSE` or `METYU_LIVE_APPROVED` in the repository variables. The server reads them every 5 minutes.
- **Update the code:** `cd /opt/meme-coin-fomo-simulator && sudo -u metyu git pull --ff-only && systemctl restart metyu-realtime`.
- **Back to GitHub:** delete `METYU_RUNNER` and re-enable the cron job. The server stops publishing within 5 minutes and waits.
- **The daily steward** checks that the board's data stays fresh. With the server, the workflow runs nothing, so a quiet Actions page is expected.
