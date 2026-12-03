#!/usr/bin/env node
'use strict';
/**
 * The owner's phone controls for an always-on machine. The GitHub workflow reads the repository
 * variables (METYU_PAUSE, METYU_LIVE_APPROVED, ...) itself; scripts/realtime.sh runs elsewhere, so it
 * asks GitHub for them every few minutes with this helper. Pausing or withdrawing the approval from
 * the phone then works the same on the VPS.
 *
 *   GITHUB_REPOSITORY=owner/repo GH_TOKEN=... node scripts/repo-vars.js
 *
 * Prints one `NAME<TAB>value` line per known variable that is set (unknown names and odd values are
 * dropped, so nothing else can reach the shell). Exit 0 on success, 1 when GitHub could not be read:
 * the caller then keeps the values it had. The token needs "Variables: read-only" on this repository.
 */
const KNOWN = ['METYU_PAUSE', 'METYU_LIVE_APPROVED', 'METYU_OWNER_OVERRIDE', 'METYU_RESET_HALT', 'METYU_RUNNER'];
const SAFE_VALUE = /^[A-Za-z0-9 ._:/-]{0,100}$/;

function pickVariables(answer) {
  const list = answer && Array.isArray(answer.variables) ? answer.variables : null;
  if (!list) throw new Error('unexpected GitHub answer');
  const out = {};
  for (const variable of list) {
    if (!variable || !KNOWN.includes(variable.name) || typeof variable.value !== 'string') continue;
    const value = variable.value.trim();
    if (SAFE_VALUE.test(value)) out[variable.name] = value;
  }
  return out;
}

async function readRepoVariables({ repo, token, fetchImpl = fetch, timeoutMs = 15000 }) {
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo || '')) throw new Error('set GITHUB_REPOSITORY=owner/repo');
  if (!token) throw new Error('set GH_TOKEN');
  // A token pasted on a phone can pick up spaces, a line break or a word typed after it (a Turkish
  // "ı" broke one on 1 Dec 2026). Spaces are trimmed; anything else that a token cannot hold is named.
  token = String(token).trim();
  if (!/^[A-Za-z0-9_]+$/.test(token)) throw new Error('GH_TOKEN holds characters a GitHub token never has (a space, a word or a letter like "ı" pasted with it): paste the token alone');
  const response = await fetchImpl(`https://api.github.com/repos/${repo}/actions/variables?per_page=30`, {
    headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${token}`, 'User-Agent': 'metyu-realtime' },
    signal: AbortSignal.timeout(timeoutMs)
  });
  if (!response.ok) throw new Error(`GitHub variables: HTTP ${response.status}${response.status === 401 ? ' (the token is wrong, expired or deleted)' : response.status === 403 || response.status === 404 ? ' (the token needs Variables: read-only on this repository)' : ''}`);
  return pickVariables(await response.json());
}

if (require.main === module) {
  readRepoVariables({ repo: process.env.GITHUB_REPOSITORY, token: process.env.GH_TOKEN || process.env.GITHUB_TOKEN })
    .then(vars => { for (const [name, value] of Object.entries(vars)) process.stdout.write(`${name}\t${value}\n`); })
    .catch(error => { process.stderr.write(`repo-vars: ${error.message}\n`); process.exit(1); });
}

module.exports = { KNOWN, pickVariables, readRepoVariables };
