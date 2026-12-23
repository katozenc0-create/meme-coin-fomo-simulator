#!/usr/bin/env bash
# Metyu in REAL TIME on an always-on machine (a home server, a Raspberry Pi, a small VPS), with
# VIRTUAL money. GitHub Actions runs a tick every few minutes; this runs one every minute:
#   every minute     crypto exchange tick: exits on 1-minute bars, signals on each new bar, with the
#                    same settings as .github/workflows/autopilot.yml (Hyperliquid prices, 2 years of
#                    training data, retrain every 12 h, weekly history test and strategy lab)
#   every 5 minutes  Polymarket tick, account sync (view-only, encrypted), publish to the board, and
#                    the owner's phone controls (repository variables, see scripts/repo-vars.js)
#
#   GITHUB_REPOSITORY=owner/repo GH_TOKEN=... scripts/realtime.sh
#
# One writer at a time: it waits until the repository variable METYU_RUNNER=external is set (the
# GitHub workflow then stops writing the state), and stops when it is removed. METYU_PAUSE=true
# (here or as a repository variable) pauses new positions; METYU_LIVE_APPROVED and
# METYU_RESET_HALT are read from the repository variables as in the workflow. Each process only
# gets the secrets it needs: the ticks get none, the account sync gets the read-only wallet and
# view-only exchange settings, only the publisher gets the GitHub token. Stop with Ctrl+C or
# `systemctl stop metyu-realtime`.
set -uo pipefail
cd "$(dirname "$0")/.."

# (Portable to the bash 3.2 that macOS ships: no mapfile, no empty-array expansion under set -u.)
NO_SECRETS=()
for name in COINBASE_API_KEY_NAME COINBASE_API_PRIVATE_KEY BINANCE_API_KEY BINANCE_API_SECRET METYU_BOARD_PASSPHRASE SOLANA_WALLET_ADDRESS HYPERLIQUID_ADDRESS GH_TOKEN GITHUB_TOKEN; do NO_SECRETS+=(-u "$name"); done
NO_GITHUB=(-u GH_TOKEN -u GITHUB_TOKEN)
# The same crypto settings as the GitHub workflow's tick (keep the two in step).
EXCHANGE_ARGS=(--learn --train-bars 17520 --retrain 12 --stress-days 7 --venue hyperliquid)
# Order-book probes: 4 per tick on GitHub's 5-minute ticks. Here the tick is every minute, so the same
# 4 probes run on every 5th tick only: the same coverage, a fifth of the requests (Hyperliquid's rate
# limit answered 429 on a shared cloud address).
probes_for() { if [ $(( $1 % 5 )) -eq 0 ]; then echo 4; else echo 0; fi; }

# Settings pasted on a phone can carry spaces or line breaks around them: trim them.
trim() { local v="$1"; v="${v#"${v%%[![:space:]]*}"}"; printf '%s' "${v%"${v##*[![:space:]]}"}"; }
[ -z "${GH_TOKEN:-}" ] || GH_TOKEN="$(trim "$GH_TOKEN")"
[ -z "${GITHUB_REPOSITORY:-}" ] || GITHUB_REPOSITORY="$(trim "$GITHUB_REPOSITORY")"
export GH_TOKEN GITHUB_REPOSITORY
publish=1
[ -n "${GH_TOKEN:-}${GITHUB_TOKEN:-}" ] && [ -n "${GITHUB_REPOSITORY:-}" ] || { publish=0; echo "realtime: no GH_TOKEN/GITHUB_REPOSITORY: running without publishing to the board"; }

stop=0
trap 'stop=1' INT TERM
nap() { local n; for n in $(seq "$1"); do [ "$stop" = 0 ] || return 0; sleep 1; done; }
is_on() { case "${1:-}" in 1|true|TRUE|True|yes|on) return 0 ;; esac; return 1; }

# The owner's phone controls. Locally set values are the start; the repository variables replace them
# whenever GitHub answers (a deleted variable is then off: deleting the approval withdraws it).
local_pause="${METYU_PAUSE:-}"
pause_var=""; approval_var="${METYU_LIVE_APPROVED:-}"; override_var="${METYU_OWNER_OVERRIDE:-}"; reset_var="${METYU_RESET_HALT:-}"; runner_var=""
read_vars() {
  [ "$publish" = 1 ] || { runner_var=external; return 0; }
  local out name value
  if ! out="$(env "${NO_SECRETS[@]}" GH_TOKEN="${GH_TOKEN:-${GITHUB_TOKEN:-}}" GITHUB_REPOSITORY="$GITHUB_REPOSITORY" node scripts/repo-vars.js)"; then
    echo "realtime: could not read the repository variables (the last values are kept)"
    return 0
  fi
  pause_var=""; approval_var=""; override_var=""; reset_var=""; runner_var=""
  while IFS=$'\t' read -r name value; do
    case "$name" in
      METYU_PAUSE) pause_var="$value" ;;
      METYU_LIVE_APPROVED) approval_var="$value" ;;
      METYU_OWNER_OVERRIDE) override_var="$value" ;;
      METYU_RESET_HALT) reset_var="$value" ;;
      METYU_RUNNER) runner_var="$value" ;;
    esac
  done <<< "$out"
}

# One writer: wait for METYU_RUNNER=external before touching the published state.
read_vars
waited=0
while [ "$stop" = 0 ] && [ "$runner_var" != external ]; do
  [ "$waited" = 1 ] || echo "realtime: waiting: set the repository variable METYU_RUNNER=external so the GitHub workflow stops writing the state (checked every minute)"
  waited=1
  nap 60
  read_vars
done
[ "$stop" = 0 ] || exit 0
if [ "$waited" = 1 ]; then
  echo "realtime: METYU_RUNNER=external: letting a GitHub tick that may still be running finish (5 minutes)"
  nap 300
  [ "$stop" = 0 ] || exit 0
fi
mkdir -p data
if [ "$publish" = 1 ]; then
  # The workflow wrote last (or this machine starts empty): take its state; else keep our own newer one.
  if [ "$waited" = 1 ] || [ ! -s data/exchange.json ]; then scripts/restore-state.sh data --all || true; else scripts/restore-state.sh data || true; fi
fi

i=0
echo "realtime: Metyu in real time (virtual money) · exchange every minute · Polymarket, account, board and phone controls every 5 minutes"
while [ "$stop" = 0 ]; do
  started=$SECONDS
  if [ $((i % 5)) -eq 0 ] && [ "$i" -gt 0 ]; then
    read_vars
    if [ "$runner_var" != external ]; then echo "realtime: METYU_RUNNER is no longer external: the GitHub workflow writes the state again; stopping"; break; fi
  fi
  PAUSE=(--learn)
  if is_on "$local_pause" || is_on "$pause_var"; then PAUSE=(--learn --pause); fi
  env "${NO_SECRETS[@]}" METYU_LIVE_APPROVED="$approval_var" METYU_OWNER_OVERRIDE="$override_var" METYU_RESET_HALT="$reset_var" \
    node exchange-autopilot.js --once "${EXCHANGE_ARGS[@]}" --exec-probes "$(probes_for "$i")" "${PAUSE[@]}" --state data/exchange.json \
    --status-out data/exchange-status.json --account-public data/account-public.json || echo "realtime: exchange tick failed"
  if [ $((i % 5)) -eq 0 ]; then
    env "${NO_SECRETS[@]}" METYU_RESET_HALT="$reset_var" node autopilot.js --once --train 1500 --retrain 24 "${PAUSE[@]}" --state data/autopilot.json \
      --status-out data/status.json || echo "realtime: Polymarket tick failed"
    env "${NO_GITHUB[@]}" node account-sync.js --out data/account.enc.json --public-out data/account-public.json || echo "realtime: account sync failed"
    [ "$publish" = 1 ] && { scripts/publish-state.sh data || echo "realtime: publish failed (will retry)"; }
  fi
  # Once an hour, a few minutes after a publish: start the watchdog, so an alert (a withdrawal, a
  # silent agent) reaches the owner's phone within the hour, not when GitHub's schedule gets to it.
  if [ "$publish" = 1 ] && [ $((i % 60)) -eq 3 ]; then
    env "${NO_SECRETS[@]}" GH_TOKEN="${GH_TOKEN:-${GITHUB_TOKEN:-}}" GITHUB_REPOSITORY="$GITHUB_REPOSITORY" node scripts/watchdog-dispatch.js || true
  fi
  i=$((i + 1))
  wait_for=$((60 - (SECONDS - started)))
  [ "$wait_for" -lt 5 ] && wait_for=5
  nap "$wait_for"
done
[ "$publish" = 1 ] && [ "$runner_var" = external ] && scripts/publish-state.sh data
echo "realtime: stopped; state saved in data/"
