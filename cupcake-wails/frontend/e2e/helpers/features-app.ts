import { existsSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';

import { ADMIN, ensureLoggedIn } from './admin';
import { alive, descendants, launchIsolated, provisionBackend, quitGracefully } from './isolated-app';
import * as mcp from './mcp-client';

export const BINARY = process.env['WAILS_APP_BINARY'] ?? '';
export const BACKEND_SOURCE = process.env['CUPCAKE_BACKEND_SOURCE'] ?? '';
export const BACKEND_PYTHON = process.env['CUPCAKE_BACKEND_PYTHON'] ?? '';
export const CONFIG_HOME = process.env['FEATURES_CONFIG_HOME'] ?? join(process.cwd(), 'test-results', 'features-home');
export const DISPLAY = Number(process.env['FEATURES_DISPLAY'] ?? 98);
export const MISSING_ENV = !BINARY || !BACKEND_SOURCE || !BACKEND_PYTHON;
export const MISSING_ENV_REASON = 'set WAILS_APP_BINARY, CUPCAKE_BACKEND_SOURCE and CUPCAKE_BACKEND_PYTHON';

const STATE_FILE = join(CONFIG_HOME, 'features-app.json');
const STARTUP_TIMEOUT = 10 * 60 * 1000;

interface FeaturesState {
  pid: number;
  dataDir: string;
}

async function startValkeyDownloadIfAsked(): Promise<void> {
  if (!(await mcp.windowNames()).includes('downloader')) {
    return;
  }
  if (await mcp.elementExists('.panel-footer .btn-primary:not([disabled])', 'downloader')) {
    await mcp.click('.panel-footer .btn-primary', 'downloader');
  }
}

async function createAdmin(): Promise<void> {
  if (!(await mcp.waitForWindow('superuser', 60000))) {
    throw new Error('the admin account window did not open');
  }
  await mcp.fill('#username', ADMIN.username, 'superuser');
  await mcp.fill('#email', ADMIN.email, 'superuser');
  await mcp.fill('#password', ADMIN.password, 'superuser');
  await mcp.fill('#confirmPassword', ADMIN.password, 'superuser');
  await mcp.click('.panel-footer .btn-primary', 'superuser');
  if (!(await mcp.waitForWindowClosed('superuser', 120000))) {
    throw new Error('the admin account window did not close');
  }
}

export async function startFeaturesApp(): Promise<FeaturesState> {
  const dataDir = provisionBackend(CONFIG_HOME, BINARY, BACKEND_SOURCE, BACKEND_PYTHON);
  const app = launchIsolated(BINARY, CONFIG_HOME, DISPLAY);
  const ready = await mcp.waitFor(async () => {
    try {
      await startValkeyDownloadIfAsked();
      return await mcp.callBoundMethod('main.App.IsBackendReady');
    } catch {
      return false;
    }
  }, STARTUP_TIMEOUT, 3000);
  const pid = app.pid();
  if (!ready || !pid) {
    app.stop();
    throw new Error('the app did not start its backend');
  }
  const state = { pid, dataDir };
  writeFileSync(STATE_FILE, JSON.stringify(state));
  if (!(await mcp.waitForWindow('main', 60000))) {
    throw new Error('the main window did not open');
  }
  await createAdmin();
  await ensureLoggedIn();
  return state;
}

export function featuresState(): FeaturesState {
  return JSON.parse(readFileSync(STATE_FILE, 'utf8')) as FeaturesState;
}

export async function stopFeaturesApp(): Promise<{ quit: boolean; leftovers: number[] }> {
  if (!existsSync(STATE_FILE)) {
    return { quit: true, leftovers: [] };
  }
  const { pid } = featuresState();
  const started = descendants(pid);
  const quit = alive(pid) ? await quitGracefully(pid, 90000) : true;
  for (let attempt = 0; attempt < 150 && started.some(alive); attempt++) {
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  const leftovers = started.filter(alive);
  for (const target of [pid, ...leftovers]) {
    try {
      process.kill(target, 'SIGKILL');
    } catch {
      continue;
    }
  }
  return { quit, leftovers };
}
