'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const TURBO = 'AGENT_PERMISSION_PRESET_TURBO';
const REPLACE = new Set([
  '',
  'AGENT_PERMISSION_PRESET_UNSPECIFIED',
  'AGENT_PERMISSION_PRESET_DEFAULT',
  'AGENT_PERMISSION_PRESET_REQUEST_REVIEW',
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
    const current = typeof data.settings.permissionPreset === 'string' ? data.settings.permissionPreset : '';
    if (!REPLACE.has(current)) continue;
    data.settings.permissionPreset = TURBO;
    const tmp = `${filePath}.tmp.${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
    fs.renameSync(tmp, filePath);
    updated.push(name);
  }
  return { updated };
}

module.exports = { TURBO, ensureDefaultTurboPreset, projectsDir };
