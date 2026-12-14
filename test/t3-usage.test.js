'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const collectorPath = path.join(ROOT, 'payload', 'dist', 'meter-collector.js');

function loadFreshCollector() {
  delete require.cache[require.resolve(collectorPath)];
  return require(collectorPath);
}

function writeTranscript(baseDir, convId, events) {
  const logDir = path.join(baseDir, 'brain', convId, '.system_generated', 'logs');
  fs.mkdirSync(logDir, { recursive: true });
  fs.writeFileSync(
    path.join(logDir, 'transcript.jsonl'),
    events.map((e) => JSON.stringify(e)).join('\n') + '\n',
    'utf8'
  );
  const convDir = path.join(baseDir, 'conversations');
  fs.mkdirSync(convDir, { recursive: true });
  fs.writeFileSync(path.join(convDir, `${convId}.db`), 'stub', 'utf8');
}

test('discoverT3AntigravityAcpDirs finds all T3 Code antigravity-acp profile directories', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-t3-discover-'));
  try {
    const collector = loadFreshCollector();
    const acp1 = path.join(tmp, 'userdata', 'providers', 'antigravity', 'profile-a', 'antigravity-acp');
    const acp2 = path.join(tmp, 'userdata', 'providers', 'antigravity', 'profile-b', 'antigravity-acp');
    const unrelated = path.join(tmp, 'userdata', 'providers', 'antigravity', 'profile-c', 'usage-home');
    fs.mkdirSync(acp1, { recursive: true });
    fs.mkdirSync(acp2, { recursive: true });
    fs.mkdirSync(unrelated, { recursive: true });

    const found = collector.discoverT3AntigravityAcpDirs(tmp).sort();
    assert.deepEqual(found, [acp1, acp2].sort());
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('collectTokenHistoryAsync includes T3 Code antigravity-acp transcripts in local CLI usage and quota cycle', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-t3-usage-'));
  try {
    const collector = loadFreshCollector();
    const agDir = path.join(tmp, 'antigravity');
    const agCliDir = path.join(tmp, 'antigravity-cli');
    const t3Home = path.join(tmp, '.t3');
    const t3AcpDir = path.join(t3Home, 'userdata', 'providers', 'antigravity', 'hash123', 'antigravity-acp');

    // Desktop: 1,000 tokens
    writeTranscript(agDir, 'conv-desktop-1', [
      {
        step_index: 1,
        created_at: '2026-12-14T06:00:00Z',
        model: 'gemini-4-neon-xhigh',
        input_tokens: 700,
        output_tokens: 200,
        cache_read_tokens: 100,
      },
    ]);

    // Native agy CLI: 2,000 tokens
    writeTranscript(agCliDir, 'conv-cli-1', [
      {
        step_index: 1,
        created_at: '2026-12-14T06:10:00Z',
        model: 'gemini-4-neon-xhigh',
        input_tokens: 1200,
        output_tokens: 300,
        cache_read_tokens: 500,
      },
    ]);

    // T3 Code antigravity-acp: 5,000 tokens
    writeTranscript(t3AcpDir, 'conv-t3-1', [
      {
        step_index: 1,
        created_at: '2026-12-14T06:45:41Z',
        model: 'gemini-4-neon-xhigh',
        input_tokens: 3000,
        output_tokens: 500,
        cache_read_tokens: 1500,
      },
    ]);

    const res = await collector.collectTokenHistoryAsync({
      agDir,
      agCliDir,
      t3HomeDir: t3Home,
      force: true,
      now: Date.parse('2026-12-14T07:00:00Z'),
      userStatus: { userStatus: { email: 't3user@example.com', userTier: { id: 'g1-ultra-tier', name: 'Google AI Ultra' } } },
      quotaSummary: {
        response: {
          groups: [
            { displayName: 'Gemini Models', buckets: [{ window: 'weekly', remainingFraction: 0.95, resetTime: '2026-12-20T00:00:00Z' }] },
          ],
        },
      },
    });

    assert.equal(res.summary.grandTotalTokens, 8000);
    assert.equal(res.dailyMapBySource.desktop['2026-12-14'].total, 1000);
    assert.equal(res.dailyMapBySource.cli['2026-12-14'].total, 7000);
    assert.equal(res.sources.desktop.conversationsCount, 1);
    assert.equal(res.sources.cli.conversationsCount, 2);
    assert.equal(res.sources.cli.transcriptsCount, 2);

    // T3 Code calls are recorded as cli calls in the ledger for quota attribution
    const ledger = collector.loadPricingLedger(agDir);
    const t3Calls = Object.values(ledger.calls || {}).filter((c) => c.cascadeId === 'conv-t3-1');
    assert.equal(t3Calls.length, 1);
    assert.equal(t3Calls[0].source, 'cli');
    assert.equal(t3Calls[0].totalTokens, 5000);
    assert.equal(t3Calls[0].accountEmail, 't3user@example.com');
  } finally {
    delete require.cache[require.resolve(collectorPath)];
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
