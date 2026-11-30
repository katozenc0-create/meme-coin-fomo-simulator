#!/usr/bin/env bash
# Installs Metyu's real-time runner (VIRTUAL money) on a fresh Ubuntu 24.04 server, in one line, as
# root (for example from the DigitalOcean "Web Console"):
#
#   curl -fsSL https://raw.githubusercontent.com/katozenc0-create/meme-coin-fomo-simulator/main/deploy/install-vps.sh | bash
#
# It installs git, Node 22 and a firewall (SSH only), clones the repository to /opt, asks for the
# settings (typed, never shown, stored only in /etc/metyu/secrets.env, readable by the metyu user),
# checks the GitHub token, and starts the hardened service deploy/metyu-realtime.service. The service
# then waits until the repository variable METYU_RUNNER=external is set (docs/VPS-SETUP.md).
# Run it again to update the code; `... | bash -s -- --secrets` asks for the settings again.
#
# Without a terminal (DigitalOcean "User data" when the Droplet is created, pasted in a web form), the
# settings come from these variables instead of questions:
#   METYU_GH_TOKEN (required), METYU_SOLANA_ADDRESS, METYU_PERPS_ADDRESS, METYU_PASSPHRASE
# Never type a seed phrase or a private key here: only the GitHub token, public addresses and the
# board passphrase.
set -euo pipefail
export HOME="${HOME:-/root}"   # cloud-init may run without HOME
REPO="${METYU_REPO:-katozenc0-create/meme-coin-fomo-simulator}"
DIR=/opt/meme-coin-fomo-simulator
SECRETS=/etc/metyu/secrets.env
[ "$(id -u)" = 0 ] || { echo "install: run as root" >&2; exit 1; }
[[ "$REPO" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]] || { echo "install: bad repository name" >&2; exit 1; }

echo "== 1/5 system packages and firewall"
export DEBIAN_FRONTEND=noninteractive
apt-get update -q
apt-get install -y -q git curl ca-certificates ufw unattended-upgrades sudo
ufw allow OpenSSH >/dev/null
ufw --force enable >/dev/null

echo "== 2/5 Node 22"
if ! command -v node >/dev/null || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 22 ]; then
  curl -fsSL https://deb.nodesource.com/setup_22.x -o /tmp/nodesource_setup.sh
  bash /tmp/nodesource_setup.sh
  apt-get install -y -q nodejs
fi
node --version

echo "== 3/5 Metyu code in $DIR"
id metyu >/dev/null 2>&1 || useradd --system --create-home --shell /usr/sbin/nologin metyu
if [ -d "$DIR/.git" ]; then
  sudo -u metyu git -C "$DIR" pull --ff-only
else
  git clone -q "https://github.com/$REPO.git" "$DIR"
fi
mkdir -p "$DIR/data"
chown -R metyu: "$DIR"
install -m 755 "$DIR/deploy/metyu" /usr/local/bin/metyu   # short phone commands: metyu durum / log / ayar

echo "== 4/5 settings"
install -d -m 700 -o metyu /etc/metyu
if [ ! -s "$SECRETS" ] || [ "${1:-}" = "--secrets" ]; then
  [ -n "${METYU_GH_TOKEN:-}" ] || echo "Type each value and press Enter. Nothing is shown while you type. Enter alone skips an optional one."
  ask() {
    local value
    read -r -s -p "$1: " value < /dev/tty
    echo >&2
    printf '%s' "$value"
  }
  quote() { local v="${1//\\/\\\\}"; printf '"%s"' "${v//\"/\\\"}"; }
  # A phone pastes a whole block (token, address, empty line, passphrase) at once. When the token is
  # refused, the rest of that block must not stay in the terminal: the shell would run it as commands.
  drain() { local junk; while read -r -s -t 1 junk < /dev/tty; do :; done; }
  token_ok() {
    case "$1" in
      github_pat_*|ghp_*) ;;
      *) echo "install: that is not a GitHub token (a token starts with github_pat_). Copy the token again." >&2; return 1 ;;
    esac
    # The token must read the phone controls (the repository variables); checked before it is saved.
    GH_TOKEN="$1" GITHUB_REPOSITORY="$REPO" node "$DIR/scripts/repo-vars.js" >/dev/null
  }
  if [ -n "${METYU_GH_TOKEN:-}" ]; then
    # Unattended (cloud-init user data): the settings come from the environment, nothing is asked.
    ask() { :; }
    token="$METYU_GH_TOKEN"
    token_ok "$token" || { echo "install: the GitHub token does not work (see the line above)" >&2; exit 1; }
  else
    for try in 1 2 3; do
      token="$(ask "GitHub token (fine-grained: this repository only, Contents read-write, Variables read-only)")"
      if [ -n "$token" ] && token_ok "$token"; then break; fi
      drain
      token=""
      [ "$try" = 3 ] || echo "Try again ($try of 3): paste the settings block once more." >&2
    done
    [ -n "$token" ] || { echo "install: no working GitHub token. Make a new one, copy it, and run again: metyu ayar" >&2; exit 1; }
  fi
  echo "GitHub token: OK"
  if [ -n "${METYU_GH_TOKEN:-}" ]; then
    solana="${METYU_SOLANA_ADDRESS:-}"; perps="${METYU_PERPS_ADDRESS:-}"; passphrase="${METYU_PASSPHRASE:-}"
  else
    solana="$(ask "Fomo wallet public Solana address (optional)")"
    perps="$(ask "Fomo perps public address, 0x... (optional)")"
    passphrase="$(ask "Board passphrase (optional)")"
  fi
  umask 077
  {
    echo "GITHUB_REPOSITORY=$REPO"
    echo "GH_TOKEN=$(quote "$token")"
    if [ -n "$solana" ]; then echo "SOLANA_WALLET_ADDRESS=$(quote "$solana")"; fi
    if [ -n "$perps" ]; then echo "HYPERLIQUID_ADDRESS=$(quote "$perps")"; fi
    if [ -n "$passphrase" ]; then echo "METYU_BOARD_PASSPHRASE=$(quote "$passphrase")"; fi
  } > "$SECRETS"
  chown metyu: "$SECRETS"
  chmod 600 "$SECRETS"
  unset token solana perps passphrase METYU_GH_TOKEN METYU_SOLANA_ADDRESS METYU_PERPS_ADDRESS METYU_PASSPHRASE
fi
echo "== 5/5 service"
cp "$DIR/deploy/metyu-realtime.service" /etc/systemd/system/metyu-realtime.service
systemctl daemon-reload
systemctl enable metyu-realtime >/dev/null 2>&1
systemctl restart metyu-realtime
sleep 3
systemctl --no-pager --lines=5 status metyu-realtime || true
echo
echo "Done. Metyu waits until the repository variable METYU_RUNNER=external is set, then runs every minute."
echo "Check it any time with: metyu durum   (also: metyu log, metyu guncelle, metyu yeniden)"
