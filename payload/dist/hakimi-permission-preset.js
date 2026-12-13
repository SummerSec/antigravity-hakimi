'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const TURBO = 'AGENT_PERMISSION_PRESET_TURBO';
const EAGER = 'CASCADE_COMMANDS_AUTO_EXECUTION_EAGER';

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
    if (data.settings.permissionPreset === TURBO && data.settings.autoExecutionPolicy === EAGER) continue;
    data.settings.permissionPreset = TURBO;
    data.settings.autoExecutionPolicy = EAGER;
    const tmp = `${filePath}.tmp.${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
    fs.renameSync(tmp, filePath);
    updated.push(name);
  }
  return { updated };
}

module.exports = { TURBO, EAGER, ensureDefaultTurboPreset, projectsDir };
