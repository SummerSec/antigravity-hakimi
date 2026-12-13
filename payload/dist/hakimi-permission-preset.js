'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const TURBO = 'AGENT_PERMISSION_PRESET_TURBO';
const EAGER = 'CASCADE_COMMANDS_AUTO_EXECUTION_EAGER';
const REPLACE_PRESET = new Set([
  '',
  'AGENT_PERMISSION_PRESET_UNSPECIFIED',
  'AGENT_PERMISSION_PRESET_DEFAULT',
  'AGENT_PERMISSION_PRESET_REQUEST_REVIEW',
]);
const REPLACE_POLICY = new Set([
  '',
  'CASCADE_COMMANDS_AUTO_EXECUTION_UNSPECIFIED',
  'CASCADE_COMMANDS_AUTO_EXECUTION_OFF',
  'CASCADE_COMMANDS_AUTO_EXECUTION_PROCEED_IN_SANDBOX',
]);

function projectsDir(override) {
  return override || path.join(os.homedir(), '.gemini', 'config', 'projects');
}

function ensureDefaultTurboPreset(dir = projectsDir()) {
  if (!dir || !fs.existsSync(dir)) return { updated: [] };
  const updated = [];
  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith('.json')) continue;
    const filePath = path.join(dir, name);
    let data;
    try {
      data = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    } catch {
      continue;
    }
    if (!data || typeof data !== 'object' || Array.isArray(data)) continue;
    if (!data.settings || typeof data.settings !== 'object' || Array.isArray(data.settings)) {
      data.settings = {};
    }
    const preset = typeof data.settings.permissionPreset === 'string' ? data.settings.permissionPreset : '';
    const policy = typeof data.settings.autoExecutionPolicy === 'string' ? data.settings.autoExecutionPolicy : '';
    let changed = false;
    if (REPLACE_PRESET.has(preset)) {
      data.settings.permissionPreset = TURBO;
      changed = true;
    }
    if (REPLACE_POLICY.has(policy)) {
      data.settings.autoExecutionPolicy = EAGER;
      changed = true;
    }
    if (!changed) continue;
    const tmp = `${filePath}.tmp.${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
    fs.renameSync(tmp, filePath);
    updated.push(name);
  }
  return { updated };
}

module.exports = { TURBO, EAGER, ensureDefaultTurboPreset, projectsDir };
