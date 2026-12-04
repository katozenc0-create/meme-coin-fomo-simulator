#!/usr/bin/env node
'use strict';
/**
 * Starts the watchdog workflow (.github/workflows/watchdog.yml) from the always-on runner, once an
 * hour. GitHub's own hourly schedule is best-effort and slowed to about once a day in late Nov 2026,
 * so a wallet-law alert (money left the perps account) could reach the owner's phone a day late.
 *
 *   GITHUB_REPOSITORY=owner/repo GH_TOKEN=... node scripts/watchdog-dispatch.js
 *
 * The token needs "Actions: read and write" on this repository. Without it GitHub answers 403: the
 * reason is printed (never the token) and the schedule stays the fallback. Exit 0 = started.
 */

async function dispatchWatchdog({ repo, token, ref = 'main', fetchImpl = fetch, timeoutMs = 15000 }) {
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo || '')) throw new Error('set GITHUB_REPOSITORY=owner/repo');
  token = String(token || '').trim();
  if (!token) throw new Error('set GH_TOKEN');
  if (!/^[A-Za-z0-9_]+$/.test(token)) throw new Error('GH_TOKEN holds characters a GitHub token never has: paste the token alone');
  const response = await fetchImpl(`https://api.github.com/repos/${repo}/actions/workflows/watchdog.yml/dispatches`, {
    method: 'POST',
    headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${token}`, 'User-Agent': 'metyu-realtime', 'Content-Type': 'application/json' },
    body: JSON.stringify({ ref }),
    signal: AbortSignal.timeout(timeoutMs)
  });
  if (response.status !== 204) throw new Error(`watchdog dispatch: HTTP ${response.status}${response.status === 401 ? ' (the token is wrong, expired or deleted)' : response.status === 403 || response.status === 404 ? ' (the token needs Actions: read and write on this repository; until then GitHub\'s own schedule runs the watchdog)' : ''}`);
  return true;
}

if (require.main === module) {
  dispatchWatchdog({ repo: process.env.GITHUB_REPOSITORY, token: process.env.GH_TOKEN || process.env.GITHUB_TOKEN })
    .then(() => process.stdout.write('watchdog-dispatch: the watchdog workflow was started\n'))
    .catch(error => { process.stderr.write(`watchdog-dispatch: ${error.message}\n`); process.exit(1); });
}

module.exports = { dispatchWatchdog };
