'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const access = require('../payload/dist/hakimi-model-access');

function memoryKeychain() {
  const store = new Map();
  const id = (service, account) => `${service}\0${account}`;
  return {
    has: (service, account) => store.has(id(service, account)),
    get: (service, account) => store.get(id(service, account)) || null,
    set: (service, account, value) => { store.set(id(service, account), value); },
    delete: (service, account) => store.delete(id(service, account)),
  };
}

function withState(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-model-access-'));
  const prev = process.env.AG_METER_STATE_DIR;
  process.env.AG_METER_STATE_DIR = dir;
  try {
    return fn(dir);
  } finally {
    if (prev === undefined) delete process.env.AG_METER_STATE_DIR;
    else process.env.AG_METER_STATE_DIR = prev;
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('gateway address accepts https and local http, and rejects remote http', () => {
  assert.equal(access.normalizeGatewayUrl(' https://gateway.example/v1/ '), 'https://gateway.example/v1');
  assert.equal(access.normalizeGatewayUrl('http://127.0.0.1:4000'), 'http://127.0.0.1:4000');
  assert.equal(access.normalizeGatewayUrl('http://localhost:4000/'), 'http://localhost:4000');
  assert.throws(() => access.normalizeGatewayUrl('http://gateway.example'), /https/);
  assert.throws(() => access.normalizeGatewayUrl('https://user:secret@gateway.example'), /无效/);
});

test('login is the default and a gateway key stays out of modules.json', () => {
  withState((dir) => {
    const keychain = memoryKeychain();
    const env = { AGY_LLM_GATEWAY_URL: 'https://external.example', OTHER: 'keep' };
    access.initializeModelAccess({ env, keychain });
    assert.equal(env.AGY_LLM_GATEWAY_URL, 'https://external.example');
    assert.equal(env.OTHER, 'keep');
    assert.equal(access.getModelAccessSettings({ keychain }).mode, 'login');

    const saved = access.saveModelAccessSettings({
      mode: 'gateway',
      gatewayUrl: 'https://gateway.example/v1',
      apiKey: 'test-gateway-key',
    }, { keychain });
    assert.equal(saved.mode, 'gateway');
    assert.equal(saved.hasApiKey, true);
    assert.equal(saved.restartRequired, true);
    assert.equal(Object.hasOwn(saved, 'apiKey'), false);
    const disk = fs.readFileSync(path.join(dir, 'modules.json'), 'utf8');
    assert.equal(disk.includes('test-gateway-key'), false);
    assert.equal(JSON.parse(disk).modelAccess.gatewayUrl, 'https://gateway.example/v1');

    access.initializeModelAccess({ env, keychain });
    assert.equal(env.AGY_LLM_GATEWAY_URL, 'https://gateway.example/v1');
    assert.equal(env.AGY_LLM_GATEWAY_API_KEY, 'test-gateway-key');
    assert.equal(access.getModelAccessSettings({ keychain }).restartRequired, false);

    access.saveModelAccessSettings({ mode: 'login', gatewayUrl: '' }, { keychain });
    access.initializeModelAccess({ env, keychain });
    assert.equal(env.AGY_LLM_GATEWAY_URL, 'https://external.example');
    assert.equal(env.AGY_LLM_GATEWAY_API_KEY, undefined);
    assert.equal(keychain.has('antigravity-hakimi-llm-gateway', 'default'), true);
  });
});

test('gateway env is inherited by a child and an empty key keeps the saved key', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-model-access-child-'));
  try {
    const child = spawnSync(process.execPath, ['-e', `
      const assert = require('node:assert/strict');
      const access = require(${JSON.stringify(path.resolve(__dirname, '../payload/dist/hakimi-model-access.js'))});
      const keychain = ${memoryKeychain.toString()}();
      access.saveModelAccessSettings({ mode: 'gateway', gatewayUrl: 'http://127.0.0.1:4000', apiKey: 'child-key' }, { keychain });
      access.initializeModelAccess({ keychain });
      const seen = require('node:child_process').spawnSync(process.execPath, ['-p', 'process.env.AGY_LLM_GATEWAY_API_KEY'], { encoding: 'utf8' });
      assert.equal(seen.stdout.trim(), 'child-key');
      const kept = access.saveModelAccessSettings({ mode: 'gateway', gatewayUrl: 'http://127.0.0.1:4000', apiKey: '' }, { keychain });
      assert.equal(kept.hasApiKey, true);
    `], {
      env: { ...process.env, AG_METER_STATE_DIR: dir },
      encoding: 'utf8',
    });
    assert.equal(child.status, 0, child.stderr);
    assert.equal(fs.readFileSync(path.join(dir, 'modules.json'), 'utf8').includes('child-key'), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('settings, preload and payload expose model access without a request hook', () => {
  const root = path.resolve(__dirname, '..');
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
  assert.equal(read('src/renderer/template.html').includes('id="model-access-card"'), true);
  assert.equal(read('src/renderer/settings-panel.js').includes('modelAccessSettings'), true);
  assert.equal(read('payload/dist/modular-installer.js').includes('context-meter:model-access-settings'), true);
  assert.equal(read('payload/dist/meter-main.js').includes('请在本机窗口选择登录或网关'), true);
  const { PAYLOAD_FILES } = require('../scripts/pack-hakimi-asar.js');
  assert.equal(PAYLOAD_FILES.includes('hakimi-model-access.js'), true);
  const source = read('payload/dist/hakimi-model-access.js');
  assert.equal(source.includes('__JETSKI_LS_CLIENT_DECORATOR__'), false);
  assert.equal(/XMLHttpRequest|fetch\(/.test(source), false);
});
