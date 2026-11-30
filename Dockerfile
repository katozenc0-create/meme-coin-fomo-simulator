# Metyu's real-time runner (VIRTUAL money) as a container, for a phone-managed host such as
# DigitalOcean App Platform (a "worker": no web port). It runs scripts/realtime.sh: crypto ticks every
# minute, Polymarket + account + board + the owner's phone controls every 5 minutes. It waits until the
# repository variable METYU_RUNNER=external is set (one writer). Settings come from the platform's
# encrypted environment fields: GITHUB_REPOSITORY, GH_TOKEN, SOLANA_WALLET_ADDRESS, HYPERLIQUID_ADDRESS,
# METYU_BOARD_PASSPHRASE. No order code, no keys that can trade or move funds. See docs/PHONE-SETUP.md.
FROM node:22-bookworm-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends git ca-certificates \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY . .
RUN useradd --system --create-home metyu && mkdir -p data && chown -R metyu: /app/data
USER metyu
CMD ["bash", "scripts/realtime.sh"]
