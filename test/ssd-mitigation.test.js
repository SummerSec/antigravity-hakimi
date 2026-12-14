'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const ssdMit = require(path.join(ROOT, 'payload', 'dist', 'hakimi-ssd-mitigation.js'));
const cliUnlock = require(path.join(ROOT, 'payload', 'dist', 'meter-cli-unlock.js'));

function writeSyntheticGopclntab(buf, pclnBase, textVA, functions, sentinelEndOff = 0x1000) {
  const fnOff = 0x100;
  const pclnOff = 0x500;

  Buffer.from([0xf1, 0xff, 0xff, 0xff, 0x00, 0x00, 0x04, 0x08]).copy(buf, pclnBase);
  buf.writeBigUInt64LE(BigInt(functions.length), pclnBase + 8);
  buf.writeBigUInt64LE(textVA, pclnBase + 24);
  buf.writeBigUInt64LE(BigInt(fnOff), pclnBase + 32);
  buf.writeBigUInt64LE(BigInt(pclnOff), pclnBase + 64);

  const fnstart = pclnBase + fnOff;
  const pcln = pclnBase + pclnOff;
  const recBaseRelToPcln = (functions.length + 1) * 8 + 16;

  let nameCursor = 0;
  for (let i = 0; i < functions.length; i++) {
    const fn = functions[i];
    const nameBytes = Buffer.from(`${fn.name}\0`, 'ascii');
    nameBytes.copy(buf, fnstart + nameCursor);

    const funcoff = recBaseRelToPcln + i * 8;
    buf.writeUInt32LE(fn.entryoff, pcln + i * 8);
    buf.writeUInt32LE(funcoff, pcln + i * 8 + 4);
    buf.writeUInt32LE(fn.entryoff, pcln + funcoff);
    buf.writeInt32LE(nameCursor, pcln + funcoff + 4);

    nameCursor += nameBytes.length;
  }
  buf.writeUInt32LE(sentinelEndOff, pcln + functions.length * 8);
}

function initSyntheticMachOHeader(buf, textVA = 0x100001000n, textSize = 0x1000n, textOff = 0x1000) {
  buf.writeUInt32LE(0xfeedfacf, 0);
  buf.writeUInt32LE(0x0100000c, 4);
  buf.writeUInt32LE(2, 12);
  buf.writeUInt32LE(2, 16);
  buf.writeUInt32LE(24 + 152, 20);

  buf.writeUInt32LE(0x1b, 32);
  buf.writeUInt32LE(24, 36);
  Buffer.from('11223344556677889900aabbccddeeff', 'hex').copy(buf, 40);

  buf.writeUInt32LE(0x19, 56);
  buf.writeUInt32LE(152, 60);
  buf.write('__TEXT\0', 64, 'ascii');
  buf.writeUInt32LE(1, 56 + 64);

  const sectOff = 56 + 72;
  buf.write('__text\0', sectOff, 'ascii');
  buf.write('__TEXT\0', sectOff + 16, 'ascii');
  buf.writeBigUInt64LE(textVA, sectOff + 32);
  buf.writeBigUInt64LE(textSize, sectOff + 40);
  buf.writeUInt32LE(textOff, sectOff + 48);
}

function encodeAdrp(rd, instrVA, targetVA) {
  const pageDelta = Number((BigInt(targetVA) & ~0xfffn) - (BigInt(instrVA) & ~0xfffn)) >> 12;
  const imm21 = pageDelta & 0x1fffff;
  const immlo = imm21 & 0x3;
  const immhi = (imm21 >>> 2) & 0x7ffff;
  return (0x90000000 | (immlo << 29) | (immhi << 5) | (rd & 0x1f)) >>> 0;
}

function encodeAddImm12(rd, rn, imm12) {
  return (0x91000000 | ((imm12 & 0xfff) << 10) | ((rn & 0x1f) << 5) | (rd & 0x1f)) >>> 0;
}

function encodeBl(fromOff, toOff) {
  const imm26 = ((toOff - fromOff) / 4) & 0x03ffffff;
  return (0x94000000 | imm26) >>> 0;
}

function encodeStr64Unsigned(rt, rn, byteOffset) {
  const imm12 = (byteOffset / 8) & 0xfff;
  return (0xf9000000 | (imm12 << 10) | ((rn & 0x1f) << 5) | (rt & 0x1f)) >>> 0;
}

function encodeBCond(cond, fromOff, toOff) {
  const imm19 = ((toOff - fromOff) / 4) & 0x7ffff;
  return (0x54000000 | (imm19 << 5) | (cond & 0x0f)) >>> 0;
}

function buildSyntheticSsdBinary(options = {}) {
  const {
    pagePragma = 'PRAGMA page_size = 32768',
    streamerRd = 9,
    streamerFixed = false,
    tickerFixed = false,
    duplicateStreamer = false,
    includeRegionFn = false,
  } = options;

  const buf = Buffer.alloc(0x6000, 0);
  const textOff = 0x1000;
  const textVA = 0x100001000n;
  const vaBias = Number(textVA) - textOff;
  initSyntheticMachOHeader(buf, textVA, 0x1000n, textOff);

  const fns = [
    { entryoff: 0x000, name: 'time.NewTicker' },
    { entryoff: 0x100, name: 'google3/third_party/jetski/cortex/trajectory/dbtrajectory/dbtrajectory.setPageSizeAndWAL' },
    { entryoff: 0x200, name: 'google3/third_party/oneharness/internal/tools/tools.(*RunCommandTool).Execute' },
    { entryoff: 0x300, name: 'google3/third_party/oneharness/internal/tools/tools.(*runningCommand).waitInBackground' },
  ];
  if (includeRegionFn) {
    fns.push({ entryoff: 0x400, name: 'exa.google/internal/authclient.ValidateAndOnboardAccount' });
  }
  fns.push({ entryoff: 0x600, name: 'google3/pkg.afterFn' });

  writeSyntheticGopclntab(buf, 0x3000, textVA, fns, 0x700);

  // Place pragma string in __rodata area
  const strOff = 0x4823;
  Buffer.from(pagePragma, 'utf8').copy(buf, strOff);
  const strVA = strOff + vaBias;

  // 1. dbtrajectory.setPageSizeAndWAL: adrp+add referencing pragma string
  const setPageOff = textOff + 0x120;
  buf.writeUInt32LE(encodeAdrp(3, setPageOff + vaBias, strVA), setPageOff);
  buf.writeUInt32LE(encodeAddImm12(3, 3, strVA & 0xfff), setPageOff + 4);

  // 2. tools.(*RunCommandTool).Execute: movz+movk 150ms (or custom) + str x<rd>, [x0, #0x38]
  const execOff = textOff + 0x220;
  if (!streamerFixed) {
    buf.writeUInt32LE(ssdMit.encodeMovz64(streamerRd, 0xd180, 0), execOff);
    buf.writeUInt32LE(ssdMit.encodeMovk64(streamerRd, 0x08f0, 1), execOff + 4);
    buf.writeUInt32LE(encodeStr64Unsigned(streamerRd, 0, 0x38), execOff + 8);
    if (duplicateStreamer) {
      buf.writeUInt32LE(ssdMit.encodeMovz64(streamerRd, 0xd180, 0), execOff + 0x20);
      buf.writeUInt32LE(ssdMit.encodeMovk64(streamerRd, 0x08f0, 1), execOff + 0x24);
      buf.writeUInt32LE(encodeStr64Unsigned(streamerRd, 0, 0x40), execOff + 0x28);
    }
  } else {
    // Upstream changed to 500ms (0x1dcd6500)
    buf.writeUInt32LE(ssdMit.encodeMovz64(streamerRd, 0x6500, 0), execOff);
    buf.writeUInt32LE(ssdMit.encodeMovk64(streamerRd, 0x1dcd, 1), execOff + 4);
    buf.writeUInt32LE(encodeStr64Unsigned(streamerRd, 0, 0x38), execOff + 8);
  }

  // 3. tools.(*runningCommand).waitInBackground: movz+movk 1s + bl time.NewTicker
  const waitOff = textOff + 0x320;
  if (!tickerFixed) {
    buf.writeUInt32LE(ssdMit.encodeMovz64(0, 0xca00, 0), waitOff);
    buf.writeUInt32LE(ssdMit.encodeMovk64(0, 0x3b9a, 1), waitOff + 4);
    buf.writeUInt32LE(encodeBl(waitOff + 8, textOff + 0x000), waitOff + 8);
  } else {
    // Upstream changed to 5s (0x1_2a05_f200)
    buf.writeUInt32LE(ssdMit.encodeMovz64(0, 0x2a06, 1), waitOff);
    buf.writeUInt32LE(ssdMit.encodeMovk64(0, 0x0001, 2), waitOff + 4);
    buf.writeUInt32LE(encodeBl(waitOff + 8, textOff + 0x000), waitOff + 8);
  }

  // Optional region unlock function (already patched with unconditional branch to match real CLI scenario)
  if (includeRegionFn) {
    const fnStart = textOff + 0x400;
    buf.writeUInt32LE(0x528e4cc9, fnStart + 0x04); // "fr" hint

    const T1 = fnStart + 0x20;
    const p1 = T1 + 0x0c;
    const tailEnd1 = p1 + 0x14;
    buf.writeUInt32LE(encodeBCond(0x0a, T1, tailEnd1), T1);
    buf.writeUInt32LE(0xf100251f, p1);
    buf.writeUInt32LE(encodeBCond(0x01, p1 + 4, T1), p1 + 4);
    buf.writeUInt32LE(encodeBCond(0x01, p1 + 8, T1), p1 + 8);
    buf.writeUInt32LE(0x7101c95f, p1 + 0x0c);
    buf.writeUInt32LE(encodeBCond(0x01, p1 + 0x10, T1), p1 + 0x10);

    const T2 = fnStart + 0xc0;
    const p2 = T2 + 0x0c;
    const tailEnd2 = p2 + 0x14;
    buf.writeUInt32LE(encodeBCond(0x0a, T2, tailEnd2 + 0x20), T2);
    buf.writeUInt32LE(0xf100251f, p2);
    // Already patched to unconditional `b T2`
    const imm26 = ((T2 - (p2 + 4)) / 4) & 0x03ffffff;
    buf.writeUInt32LE((0x14000000 | imm26) >>> 0, p2 + 4);
    buf.writeUInt32LE(encodeBCond(0x01, p2 + 8, T2), p2 + 8);
    buf.writeUInt32LE(0x7101c95f, p2 + 0x0c);
    buf.writeUInt32LE(encodeBCond(0x01, p2 + 0x10, T2), p2 + 0x10);
  }

  return { buf, strOff, execOff, waitOff };
}

test('hakimi-ssd-mitigation patches all 3 sites, preserves register allocation, and is idempotent', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-ssd-mit-'));
  try {
    const binPath = path.join(tmpDir, 'language_server');
    const fixture = buildSyntheticSsdBinary({ streamerRd: 9 });
    fs.writeFileSync(binPath, fixture.buf);

    const pre = ssdMit.analyzeSsdMitigation(binPath);
    assert.equal(pre.ok, true);
    assert.equal(pre.status, 'unpatched');
    assert.deepEqual(pre.unpatchedSites, ['sqlitePageSize', 'commandStreamerInterval', 'taskLogTicker']);
    assert.equal(pre.sites.commandStreamerInterval.rd, 9);

    const applied = ssdMit.applySsdMitigation(binPath);
    assert.equal(applied.ok, true);
    assert.equal(applied.changed, true);
    assert.deepEqual(applied.appliedSites, ['sqlitePageSize', 'commandStreamerInterval', 'taskLogTicker']);
    assert.equal(applied.analysis.status, 'patched');

    const patchedBuf = fs.readFileSync(binPath);
    assert.equal(
      patchedBuf.subarray(fixture.strOff, fixture.strOff + 24).toString('utf8'),
      'PRAGMA page_size =  4096'
    );
    assert.equal(patchedBuf.readUInt32LE(fixture.execOff), ssdMit.encodeMovz64(9, 0x9400, 0));
    assert.equal(patchedBuf.readUInt32LE(fixture.execOff + 4), ssdMit.encodeMovk64(9, 0x7735, 1));
    assert.equal(patchedBuf.readUInt32LE(fixture.waitOff), ssdMit.encodeMovz64(0, 0x540c, 1));
    assert.equal(patchedBuf.readUInt32LE(fixture.waitOff + 4), ssdMit.encodeMovk64(0, 0x0002, 2));

    // Re-running is strictly idempotent
    const second = ssdMit.applySsdMitigation(binPath);
    assert.equal(second.ok, true);
    assert.equal(second.changed, false);
    assert.equal(second.beforeSha256, second.afterSha256);
    assert.deepEqual(second.alreadyPatchedSites, ['sqlitePageSize', 'commandStreamerInterval', 'taskLogTicker']);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('hakimi-ssd-mitigation self-retires fixed or ambiguous sites without failing', () => {
  // Upstream fixed page_size (23B) and ticker (5s), and streamer has ambiguous duplicate
  const fixture = buildSyntheticSsdBinary({
    pagePragma: 'PRAGMA page_size = 4096\0',
    tickerFixed: true,
    duplicateStreamer: true,
  });
  const pre = ssdMit.analyzeSsdMitigation(fixture.buf);
  assert.equal(pre.ok, true);
  assert.equal(pre.status, 'skipped');
  assert.equal(pre.sites.sqlitePageSize.reason, 'upstream_changed_or_fixed');
  assert.equal(pre.sites.taskLogTicker.reason, 'upstream_changed_or_fixed');
  assert.equal(pre.sites.commandStreamerInterval.reason, 'ambiguous_match');

  const res = ssdMit.applySsdMitigationToBuffer(Buffer.from(fixture.buf));
  assert.equal(res.ok, true);
  assert.equal(res.changed, false);

  // Partial upstream fix: only page_size still unpatched -> patches only that site cleanly
  const partial = buildSyntheticSsdBinary({
    streamerFixed: true,
    tickerFixed: true,
  });
  const partialBuf = Buffer.from(partial.buf);
  const partialRes = ssdMit.applySsdMitigationToBuffer(partialBuf);
  assert.equal(partialRes.ok, true);
  assert.equal(partialRes.changed, true);
  assert.deepEqual(partialRes.appliedSites, ['sqlitePageSize']);
  assert.deepEqual(partialRes.skippedSites, ['commandStreamerInterval', 'taskLogTicker']);
});

test('hakimi-ssd-mitigation strictly blocks official Antigravity.app paths', () => {
  assert.throws(
    () => ssdMit.applySsdMitigation('/Applications/Antigravity.app/Contents/Resources/bin/language_server'),
    /Antigravity\.app|官方/
  );
});

test('applyAgyCliUnlock applies SSD mitigation to already-region-unlocked Mach-O CLI binary', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-cli-ssd-'));
  try {
    const cliPath = path.join(tmpDir, 'agy');
    const fixture = buildSyntheticSsdBinary({ includeRegionFn: true });
    fs.writeFileSync(cliPath, fixture.buf, { mode: 0o755 });

    const pre = cliUnlock.analyzeAgyCli(cliPath);
    assert.equal(pre.status, 'patched');
    assert.equal(pre.ssdMitigation.status, 'unpatched');

    const res = cliUnlock.applyAgyCliUnlock({
      binaryPath: cliPath,
      skipCodesign: true,
      skipBackup: true,
    });
    assert.equal(res.ok, true);
    assert.equal(res.changed, true);
    assert.deepEqual(res.ssdPatchedSites, ['sqlitePageSize', 'commandStreamerInterval', 'taskLogTicker']);
    assert.equal(res.analysis.ssdMitigation.status, 'patched');

    // Second run is a clean no-op
    const res2 = cliUnlock.applyAgyCliUnlock({
      binaryPath: cliPath,
      skipCodesign: true,
      skipBackup: true,
    });
    assert.equal(res2.ok, true);
    assert.equal(res2.changed, false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
