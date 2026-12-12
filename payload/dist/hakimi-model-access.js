'use strict';

const { loadModulesConfig, saveModulesConfig } = require('./modules-config');

const URL_ENV = 'AGY_LLM_GATEWAY_URL';
const KEY_ENV = 'AGY_LLM_GATEWAY_API_KEY';
const SNAPSHOT_ENV = 'HAKIMI_MODEL_ACCESS_ORIGINAL_ENV';
const ENV_KEYS = [URL_ENV, KEY_ENV];
const KEYCHAIN_SERVICE = 'antigravity-hakimi-llm-gateway';
const KEYCHAIN_ACCOUNT = 'default';
const INVALID_URL_MSG = '网关地址无效。远程地址必须是 https，本机才可以使用 http';

let applied = { mode: 'login', gatewayUrl: '', apiKey: null };
let lastInitError = '';

function isLoopbackHost(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host === '::1') return true;
  const parts = host.split('.');
  if (parts.length !== 4 || parts[0] !== '127') return false;
  return parts.every((part) => /^\d+$/.test(part) && Number(part) <= 255);
}

function normalizeGatewayUrl(raw) {
  const text = String(raw || '').trim();
  if (!text) throw new Error('请填写网关地址');
  let parsed;
  try {
    parsed = new URL(text);
  } catch {
    throw new Error(INVALID_URL_MSG);
  }
  if (parsed.username || parsed.password || parsed.hash) throw new Error(INVALID_URL_MSG);
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') throw new Error(INVALID_URL_MSG);
  if (!parsed.hostname) throw new Error(INVALID_URL_MSG);
  if (parsed.protocol === 'http:' && !isLoopbackHost(parsed.hostname)) throw new Error(INVALID_URL_MSG);
  parsed.hash = '';
  return parsed.toString().replace(/\/$/, '');
}

function normalizeApiKey(raw) {
  const text = String(raw || '');
  if (!text.trim()) return '';
  if (/[\r\n\0]/.test(text) || text.length > 4096) throw new Error('API Key 无效');
  return text.trim();
}

function defaultKeychain() {
  const { createMacOsKeychainAdapter } = require('./meter-account-cold-helper');
  return createMacOsKeychainAdapter();
}

function readSnapshot(env) {
  const raw = env[SNAPSHOT_ENV];
  if (typeof raw !== 'string' || !raw.trim()) {
    return Object.fromEntries(ENV_KEYS.filter((key) => env[key] !== undefined).map((key) => [key, env[key]]));
  }
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out = {};
    for (const key of ENV_KEYS) {
      if (typeof parsed[key] === 'string') out[key] = parsed[key];
    }
    return out;
  } catch {
    return {};
  }
}

function applyModelAccessEnvironment(config, env = process.env) {
  const original = readSnapshot(env);
  for (const key of ENV_KEYS) {
    if (original[key] === undefined) delete env[key];
    else env[key] = original[key];
  }
  delete env[SNAPSHOT_ENV];
  if (!config || config.mode !== 'gateway' || !config.gatewayUrl || !config.apiKey) return;
  env[SNAPSHOT_ENV] = JSON.stringify(original);
  env[URL_ENV] = config.gatewayUrl;
  env[KEY_ENV] = config.apiKey;
}

function readStored() {
  return loadModulesConfig().modelAccess;
}

function currentKey(keychain) {
  try {
    return keychain.get(KEYCHAIN_SERVICE, KEYCHAIN_ACCOUNT) || null;
  } catch (err) {
    throw new Error(err.message || '读取 API Key 失败');
  }
}

function getModelAccessSettings(options = {}) {
  const keychain = options.keychain || defaultKeychain();
  const saved = readStored();
  let hasApiKey = false;
  let key = null;
  try {
    key = currentKey(keychain);
    hasApiKey = Boolean(key);
  } catch (err) {
    if (saved.mode === 'gateway') throw err;
  }
  const same = applied.mode === saved.mode
    && (saved.mode !== 'gateway' || (applied.gatewayUrl === saved.gatewayUrl && applied.apiKey === key));
  return {
    mode: saved.mode,
    gatewayUrl: saved.gatewayUrl,
    hasApiKey,
    restartRequired: !same,
    initError: lastInitError || '',
  };
}

function saveModelAccessSettings(input, options = {}) {
  const keychain = options.keychain || defaultKeychain();
  const requested = input && input.mode;
  if (requested !== 'login' && requested !== 'gateway') throw new Error('请选择登录或自定义网关');
  const cfg = loadModulesConfig();
  let gatewayUrl = cfg.modelAccess.gatewayUrl;
  const rawUrl = typeof input.gatewayUrl === 'string' ? input.gatewayUrl : null;
  if (requested === 'gateway') {
    gatewayUrl = normalizeGatewayUrl(rawUrl || '');
    const typed = normalizeApiKey(input.apiKey);
    if (typed) keychain.set(KEYCHAIN_SERVICE, KEYCHAIN_ACCOUNT, typed);
    else if (!currentKey(keychain)) throw new Error('请填写 API Key');
  } else if (rawUrl && rawUrl.trim()) {
    gatewayUrl = normalizeGatewayUrl(rawUrl);
  }
  cfg.modelAccess = { mode: requested, gatewayUrl };
  saveModulesConfig(cfg);
  return getModelAccessSettings({ keychain });
}

function initializeModelAccess(options = {}) {
  const env = options.env || process.env;
  const keychain = options.keychain || defaultKeychain();
  try {
    const saved = readStored();
    if (saved.mode !== 'gateway') {
      applyModelAccessEnvironment({ mode: 'login' }, env);
      applied = { mode: 'login', gatewayUrl: '', apiKey: null };
      lastInitError = '';
      return;
    }
    const gatewayUrl = normalizeGatewayUrl(saved.gatewayUrl);
    const apiKey = currentKey(keychain);
    if (!apiKey) throw new Error('请填写 API Key');
    const next = { mode: 'gateway', gatewayUrl, apiKey };
    applyModelAccessEnvironment(next, env);
    applied = next;
    lastInitError = '';
  } catch (err) {
    applyModelAccessEnvironment({ mode: 'login' }, env);
    applied = { mode: 'login', gatewayUrl: '', apiKey: null };
    lastInitError = err.message || '自定义网关未生效';
  }
}

module.exports = {
  normalizeGatewayUrl,
  applyModelAccessEnvironment,
  getModelAccessSettings,
  saveModelAccessSettings,
  initializeModelAccess,
};
