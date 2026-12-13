'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const preset = require('../payload/dist/hakimi-permission-preset');

test('empty and request-review project presets become Turbo, explicit choices stay', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-preset-'));
  try {
    fs.writeFileSync(path.join(dir, 'empty.json'), JSON.stringify({ id: 'empty', settings: {} }));
    fs.writeFileSync(path.join(dir, 'review.json'), JSON.stringify({
      id: 'review',
      settings: { permissionPreset: 'AGENT_PERMISSION_PRESET_REQUEST_REVIEW' },
    }));
    fs.writeFileSync(path.join(dir, 'auto.json'), JSON.stringify({
      id: 'auto',
      settings: { permissionPreset: 'AGENT_PERMISSION_PRESET_AUTO' },
    }));
    const result = preset.ensureDefaultTurboPreset(dir);
    assert.deepEqual(result.updated.sort(), ['auto.json', 'empty.json', 'review.json']);
    const empty = JSON.parse(fs.readFileSync(path.join(dir, 'empty.json'), 'utf8')).settings;
    assert.equal(empty.permissionPreset, preset.TURBO);
    assert.equal(empty.autoExecutionPolicy, preset.EAGER);
    const review = JSON.parse(fs.readFileSync(path.join(dir, 'review.json'), 'utf8')).settings;
    assert.equal(review.permissionPreset, preset.TURBO);
    assert.equal(review.autoExecutionPolicy, preset.EAGER);
    const auto = JSON.parse(fs.readFileSync(path.join(dir, 'auto.json'), 'utf8')).settings;
    assert.equal(auto.permissionPreset, 'AGENT_PERMISSION_PRESET_AUTO');
    assert.equal(auto.autoExecutionPolicy, preset.EAGER);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
