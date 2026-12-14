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

test('recordModelCalls appends to NDJSON journal without rewriting base pricing_ledger_v1.json', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-ledger-journal-'));
  try {
    const collector = loadFreshCollector();
    const baseTime = Date.parse('2026-12-10T10:00:00Z');
    const seedCalls = {};
    for (let i = 0; i < 40; i++) {
      seedCalls[`seed_${i}`] = {
        callId: `seed_${i}`,
        source: 'desktop',
        model: 'Gemini 4 Neon',
        inputTokens: 1000,
        outputTokens: 200,
        totalTokens: 1200,
        status: 'final',
        date: '2026-12-10',
        created_at: '2026-12-10T10:00:00.000Z',
        timestamp: baseTime,
        updatedAt: baseTime,
      };
    }

    const saveRes = collector.savePricingLedger({
      version: '1.0.0',
      updatedAt: '2026-12-10T10:00:00.000Z',
      calls: seedCalls,
    }, tmpDir);
    assert.equal(saveRes.ok, true);

    const ledgerPath = collector.getPricingLedgerPath(tmpDir);
    const journalPath = collector.getPricingLedgerJournalPath(ledgerPath);
    assert.equal(fs.existsSync(journalPath), false);
    const beforeStat = fs.statSync(ledgerPath);

    // Append a single new call; snapshot file must NOT be rewritten
    const recRes = collector.recordModelCalls([
      {
        callId: 'new_call_1',
        source: 'desktop',
        model: 'Gemini 4 Neon',
        inputTokens: 2000,
        outputTokens: 300,
        totalTokens: 2300,
        ttftSec: 0.8,
        durationSec: 2.5,
        tps: 120,
        status: 'final',
        date: '2026-12-14',
        created_at: '2026-12-14T05:00:00.000Z',
        timestamp: Date.parse('2026-12-14T05:00:00.000Z'),
      },
    ], { agDir: tmpDir });
    assert.equal(recRes.ok, true);
    assert.equal(recRes.changed, true);

    const afterStat = fs.statSync(ledgerPath);
    assert.equal(afterStat.ino, beforeStat.ino, 'snapshot inode must remain unchanged');
    assert.equal(afterStat.size, beforeStat.size, 'snapshot size must remain unchanged');
    assert.equal(afterStat.mtimeMs, beforeStat.mtimeMs, 'snapshot mtime must remain unchanged');

    assert.equal(fs.existsSync(journalPath), true);
    const journalSize = fs.statSync(journalPath).size;
    assert.ok(journalSize > 0 && journalSize < 2048, `expected small journal append, got ${journalSize} bytes`);

    const loaded = collector.loadPricingLedger(tmpDir);
    assert.equal(Object.keys(loaded.calls).length, 41);
    assert.equal(loaded.calls.new_call_1.outputTokens, 300);
    assert.equal(loaded.calls.new_call_1.tps, 120);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('streaming updates stay in memory until final call or flushPricingLedger()', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-ledger-stream-'));
  const prevAgDir = process.env.AG_DIR;
  process.env.AG_DIR = tmpDir;
  try {
    const collector = loadFreshCollector();
    const ledgerPath = collector.getPricingLedgerPath();
    const journalPath = collector.getPricingLedgerJournalPath(ledgerPath);

    // 1. Streaming-only update must perform zero disk writes
    const s1 = collector.recordModelCalls([
      {
        callId: 'stream_call_1',
        source: 'desktop',
        model: 'Gemini 4 Neon',
        inputTokens: 1000,
        outputTokens: 50,
        totalTokens: 1050,
        status: 'streaming',
        date: '2026-12-14',
        created_at: '2026-12-14T05:10:00.000Z',
        timestamp: Date.parse('2026-12-14T05:10:00.000Z'),
      },
    ]);
    assert.equal(s1.ok, true);
    assert.equal(s1.changed, true);
    assert.equal(fs.existsSync(ledgerPath), false);
    assert.equal(fs.existsSync(journalPath), false);

    // In-memory ledger already reflects streaming call
    assert.equal(collector.loadPricingLedger().calls.stream_call_1.outputTokens, 50);

    // 2. Final update appends once to journal
    const s2 = collector.recordModelCalls([
      {
        callId: 'stream_call_1',
        source: 'desktop',
        model: 'Gemini 4 Neon',
        inputTokens: 1000,
        outputTokens: 400,
        totalTokens: 1400,
        ttftSec: 0.6,
        durationSec: 3.0,
        tps: 133,
        status: 'final',
        date: '2026-12-14',
        created_at: '2026-12-14T05:10:00.000Z',
        timestamp: Date.parse('2026-12-14T05:10:00.000Z'),
      },
    ]);
    assert.equal(s2.ok, true);
    assert.equal(fs.existsSync(journalPath), true);
    const linesAfterFinal = fs.readFileSync(journalPath, 'utf8').trim().split('\n');
    assert.equal(linesAfterFinal.length, 1);

    // 3. Another unfinished streaming call is persisted on flushPricingLedger()
    collector.recordModelCalls([
      {
        callId: 'stream_call_aborted',
        source: 'desktop',
        model: 'Gemini 4 Neon',
        inputTokens: 500,
        outputTokens: 20,
        totalTokens: 520,
        status: 'streaming',
        date: '2026-12-14',
        created_at: '2026-12-14T05:12:00.000Z',
        timestamp: Date.parse('2026-12-14T05:12:00.000Z'),
      },
    ]);
    assert.equal(fs.readFileSync(journalPath, 'utf8').trim().split('\n').length, 1);

    const flushed = collector.flushPricingLedger();
    assert.equal(flushed.ok, true);
    assert.equal(flushed.flushed, true);
    assert.equal(fs.readFileSync(journalPath, 'utf8').trim().split('\n').length, 2);

    // Fresh reload sees both calls
    const fresh = loadFreshCollector();
    const reloaded = fresh.loadPricingLedger();
    assert.equal(reloaded.calls.stream_call_1.outputTokens, 400);
    assert.equal(reloaded.calls.stream_call_aborted.outputTokens, 20);
  } finally {
    if (prevAgDir === undefined) delete process.env.AG_DIR;
    else process.env.AG_DIR = prevAgDir;
    delete require.cache[require.resolve(collectorPath)];
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('compaction prunes old non-speed calls while preserving speed samples and recent calls in compact JSON', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-ledger-compact-'));
  try {
    const collector = loadFreshCollector();
    const oldTs = Date.parse('2026-11-01T10:00:00Z');
    const recentTs = Date.parse('2026-12-14T10:00:00Z');

    collector.savePricingLedger({
      version: '1.0.0',
      updatedAt: '2026-11-01T10:00:00.000Z',
      calls: {
        old_dead_no_speed: {
          callId: 'old_dead_no_speed',
          source: 'desktop',
          model: 'Gemini 4 Neon',
          inputTokens: 5000,
          outputTokens: 500,
          totalTokens: 5500,
          status: 'final',
          date: '2026-11-01',
          created_at: '2026-11-01T10:00:00.000Z',
          timestamp: oldTs,
          updatedAt: oldTs,
        },
        old_with_speed: {
          callId: 'old_with_speed',
          source: 'desktop',
          model: 'Gemini 4 Neon',
          inputTokens: 5000,
          outputTokens: 500,
          totalTokens: 5500,
          ttftSec: 0.7,
          durationSec: 4.0,
          tps: 125,
          status: 'final',
          date: '2026-11-01',
          created_at: '2026-11-01T10:00:00.000Z',
          timestamp: oldTs,
          updatedAt: oldTs,
        },
      },
    }, tmpDir);

    // Trigger compaction immediately by setting compactThresholdBytes=1
    const res = collector.recordModelCalls([
      {
        callId: 'recent_call_1',
        source: 'ssh',
        remoteHostId: 'devbox',
        accountEmail: 'user@example.com',
        model: 'Gemini 4 Neon',
        inputTokens: 1200,
        outputTokens: 300,
        totalTokens: 1500,
        status: 'final',
        date: '2026-12-14',
        created_at: '2026-12-14T10:00:00.000Z',
        timestamp: recentTs,
      },
    ], { agDir: tmpDir, compactThresholdBytes: 1 });
    assert.equal(res.ok, true);

    const ledgerPath = collector.getPricingLedgerPath(tmpDir);
    const journalPath = collector.getPricingLedgerJournalPath(ledgerPath);
    assert.equal(fs.existsSync(journalPath), false, 'journal must be removed after compaction');

    // Compact JSON must not be pretty-printed with multiline indentation
    const raw = fs.readFileSync(ledgerPath, 'utf8');
    assert.equal(raw.trim().includes('\n  '), false, 'compacted snapshot should use compact JSON');

    const loaded = collector.loadPricingLedger(tmpDir);
    assert.equal(loaded.calls.old_dead_no_speed, undefined, 'expired non-speed call must be pruned');
    assert.ok(loaded.calls.old_with_speed, 'old call with speed metrics must be preserved');
    assert.ok(loaded.calls.recent_call_1, 'recent call within retention window must be preserved');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('journal replay tolerates truncated last line and preserves corrupted snapshot guard', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-ledger-corrupt-'));
  try {
    const collector = loadFreshCollector();
    const ledgerPath = collector.getPricingLedgerPath(tmpDir);
    const journalPath = collector.getPricingLedgerJournalPath(ledgerPath);

    fs.writeFileSync(
      journalPath,
      JSON.stringify({
        id: 'good_1',
        call: { callId: 'good_1', model: 'Gemini 4 Neon', outputTokens: 123, status: 'final', timestamp: Date.now() },
      }) + '\n{"id":"truncated_tail","call":',
      'utf8'
    );

    const loaded = collector.loadPricingLedger(tmpDir);
    assert.equal(loaded.__corrupted, undefined);
    assert.equal(loaded.calls.good_1.outputTokens, 123);

    // Corrupted snapshot without backup must still block writes
    fs.writeFileSync(ledgerPath, '{broken json', 'utf8');
    const corruptLoad = collector.loadPricingLedger(tmpDir);
    assert.equal(corruptLoad.__corrupted, true);
    const blocked = collector.recordModelCalls([
      { callId: 'after_corrupt', model: 'Gemini 4 Neon', outputTokens: 10, status: 'final', timestamp: Date.now() },
    ], { agDir: tmpDir });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.phase, 'corrupted_guard');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
