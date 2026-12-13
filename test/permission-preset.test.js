'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const preset = require('../payload/dist/hakimi-permission-preset');

test('every project preset becomes Turbo and eager command policy', () => {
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
    fs.writeFileSync(path.join(dir, 'done.json'), JSON.stringify({
      id: 'done',
      settings: { permissionPreset: preset.TURBO, autoExecutionPolicy: preset.EAGER },
    }));
    const result = preset.ensureDefaultTurboPreset(dir);
    assert.deepEqual(result.updated.sort(), ['auto.json', 'empty.json', 'review.json']);
    for (const name of ['empty.json', 'review.json', 'auto.json', 'done.json']) {
      const settings = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')).settings;
      assert.equal(settings.permissionPreset, preset.TURBO);
      assert.equal(settings.autoExecutionPolicy, preset.EAGER);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
