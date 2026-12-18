import { expect, test } from '@playwright/test';
import { execFileSync } from 'child_process';
import { readFileSync, statSync } from 'fs';
import { join } from 'path';

import { alive, commandLine, descendants, IsolatedApp, listeningPorts, launchIsolated, listeningAddresses, processRunning, provisionBackend, zombies } from '../helpers/isolated-app';
import * as mcp from '../helpers/mcp-client';
import { captureWindow } from '../helpers/screenshots';

const BINARY = process.env['WAILS_APP_BINARY'] ?? '';
const BACKEND_SOURCE = process.env['CUPCAKE_BACKEND_SOURCE'] ?? '';
const BACKEND_PYTHON = process.env['CUPCAKE_BACKEND_PYTHON'] ?? '';
const CONFIG_HOME = process.env['APP_CONFIG_HOME'] ?? join(process.cwd(), 'test-results', 'desktop-sign-in-home');
const DISPLAY = Number(process.env['APP_DISPLAY'] ?? 97);
const WAILS_CONFIG = JSON.parse(readFileSync(join(__dirname, '..', '..', '..', 'wails.json'), 'utf8'));
const APP_NAME: string = WAILS_CONFIG.name;
const MAIN_TITLE: string = WAILS_CONFIG.info.productName;
const LINEUP = `${APP_NAME}-desktop`;
const STARTUP_TIMEOUT = 10 * 60 * 1000;
const DECOY = `cupcake-decoy-${process.pid}`;
const OWNER = { username: 'bench-owner', email: 'owner@lab.example.org', password: 'correct-horse-battery' };

test.describe.configure({ mode: 'serial' });
test.skip(!BINARY || !BACKEND_SOURCE || !BACKEND_PYTHON, 'set WAILS_APP_BINARY, CUPCAKE_BACKEND_SOURCE and CUPCAKE_BACKEND_PYTHON');

let app: IsolatedApp;
let listeningBefore = new Set<string>();

async function startValkeyDownloadIfAsked(): Promise<void> {
  if (!(await mcp.windowNames()).includes('downloader')) {
    return;
  }
  if (!(await mcp.elementExists('.panel-footer .btn-primary:not([disabled])', 'downloader'))) {
    return;
  }
  await captureClean('downloader', 'Download Valkey', 'valkey-download', 'Downloading Valkey, the background task service, on first launch');
  await mcp.click('.panel-footer .btn-primary', 'downloader');
}

async function start(decoys = false): Promise<void> {
  app = launchIsolated(BINARY, CONFIG_HOME, DISPLAY, decoys ? DECOY : '');
  expect(await mcp.waitFor(async () => {
    try {
      await startValkeyDownloadIfAsked();
      return await mcp.callBoundMethod('main.App.IsBackendReady');
    } catch {
      return false;
    }
  }, STARTUP_TIMEOUT, 3000)).toBe(true);
  expect(await mcp.waitForWindow('main', 60000)).toBe(true);
}

async function mainState(): Promise<{ hash: string; signedIn: boolean }> {
  return mcp.evaluate(
    `return { hash: location.hash, signedIn: !!localStorage.getItem('ccvAccessToken') && !location.hash.includes('login') };`,
    'main',
  );
}

async function reloadMain(): Promise<void> {
  await mcp.evaluate('location.reload(); return true;', 'main').catch(() => undefined);
  await mcp.waitFor(async () => {
    try {
      return (await mcp.evaluate('return document.readyState;', 'main')) === 'complete';
    } catch {
      return false;
    }
  }, 30000, 500);
}

async function captureClean(window: string, title: string, name: string, caption: string): Promise<void> {
  await mcp.evaluate(
    `const cursor = document.getElementById('__wails-mcp-cursor'); if (cursor) cursor.style.display = 'none'; document.activeElement?.blur?.(); return true;`,
    window,
  );
  await new Promise(resolve => setTimeout(resolve, 800));
  captureWindow(DISPLAY, title, LINEUP, name, caption);
}

function recordedProcesses(): { pid: number; type: string }[] {
  return JSON.parse(readFileSync(join(app.dataDir, 'processes.json'), 'utf8'));
}

async function waitUntil(check: () => boolean, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) {
      return true;
    }
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  return check();
}

function expectDecoysRunning(): void {
  for (const decoy of ['rqworker', 'valkey-server', 'uvicorn']) {
    expect(processRunning(`${decoy}.*${DECOY}`), `the ${decoy} decoy was stopped`).toBe(true);
  }
}

function refreshTokenDays(token: string): number {
  const payload = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString());
  return (payload.exp - payload.iat) / 86400;
}

test.describe('Desktop app: local-only backend and sign-in choices', () => {
  test.beforeAll(() => {
    provisionBackend(CONFIG_HOME, BINARY, BACKEND_SOURCE, BACKEND_PYTHON);
  });

  test.afterAll(() => {
    app?.stop();
  });

  test('a first launch starts every service without touching other programs', async () => {
    test.setTimeout(STARTUP_TIMEOUT + 120000);
    listeningBefore = listeningAddresses();
    await start(true);
    expectDecoysRunning();
  });

  test('the backend, Redis and every other port the app opened listen only on this computer', async () => {
    const port: number = await mcp.callBoundMethod('main.App.GetBackendPort');
    const opened = [...listeningAddresses()].filter(address => !listeningBefore.has(address));
    expect(opened).toContain(`127.0.0.1:${port}`);
    expect(opened.length).toBeGreaterThanOrEqual(2);
    expect(opened.filter(address => !address.startsWith('127.0.0.1:') && !address.startsWith('[::1]:'))).toEqual([]);
    const records = JSON.parse(readFileSync(join(app.dataDir, 'processes.json'), 'utf8')) as { type: string }[];
    expect(records.map(record => record.type).sort()).toEqual(['django', 'redis', 'rqworker']);
  });

  test('the signing key is kept, readable only by its owner', () => {
    const key = join(app.dataDir, 'backend', 'cupcake-vanilla', 'secret_key');
    expect(statSync(key).mode & 0o777).toBe(0o600);
    expect(readFileSync(key, 'utf8').trim().length).toBeGreaterThanOrEqual(64);
  });

  test('creating the admin account and choosing automatic sign-in', async () => {
    expect(await mcp.waitForWindow('superuser', 60000)).toBe(true);
    await mcp.fill('#username', OWNER.username, 'superuser');
    await mcp.fill('#email', OWNER.email, 'superuser');
    await mcp.fill('#password', OWNER.password, 'superuser');
    await mcp.fill('#confirmPassword', OWNER.password, 'superuser');
    await mcp.click('#signInAutomatically', 'superuser');
    expect(await mcp.evaluate(`return document.querySelector('#signInAutomatically').checked;`, 'superuser')).toBe(true);
    await captureClean('superuser', 'Create Admin Account', 'first-run-admin-account', 'Creating the admin account on first launch, with automatic sign-in');
    await mcp.click('.panel-footer .btn-primary', 'superuser');
    expect(await mcp.waitForWindowClosed('superuser', 120000)).toBe(true);
    const settings = await mcp.callBoundMethod('main.App.GetSignInSettings');
    expect(settings).toEqual(expect.objectContaining({ mode: 'automatic', username: OWNER.username }));
  });

  test('the main window opens signed in', async () => {
    await reloadMain();
    expect(await mcp.waitFor(async () => (await mainState()).signedIn, 30000, 1000)).toBe(true);
    expect(await mcp.waitForElement('router-outlet + *', 30000, 'main')).toBe(true);
    await captureClean('main', MAIN_TITLE, 'main-signed-in-automatically', `${MAIN_TITLE} opened and signed in automatically`);
  });

  test('automatic sign-in survives restarting the app', async () => {
    test.setTimeout(STARTUP_TIMEOUT + 60000);
    app.stop();
    await start();
    expect(await mcp.waitFor(async () => (await mainState()).signedIn, 60000, 1000)).toBe(true);
  });

  test('switching to the login screen with a 7 day sign-in', async () => {
    await mcp.callBoundMethod('main.App.OpenSignInPanel');
    expect(await mcp.waitForWindow('sign-in', 30000)).toBe(true);
    expect(await mcp.waitForElement('.choice[data-mode="login"]', 30000, 'sign-in')).toBe(true);
    await mcp.click('.choice[data-mode="login"] input[type="radio"]', 'sign-in');
    await mcp.evaluate(
      `const select = document.querySelector('#sessionDays'); select.value = '7'; select.dispatchEvent(new Event('change', { bubbles: true })); return true;`,
      'sign-in',
    );
    await captureClean('sign-in', 'Sign-in', 'sign-in-window', 'Choosing the login screen and how long a sign-in lasts');
    await mcp.click('.panel-footer .btn-primary', 'sign-in');
    expect(await mcp.waitForElement('.msg-bar.success', 120000, 'sign-in')).toBe(true);
    const settings = await mcp.callBoundMethod('main.App.GetSignInSettings');
    expect(settings).toEqual(expect.objectContaining({ mode: 'login', sessionDays: 7 }));
    await mcp.click('.panel-footer .btn-outline', 'sign-in').catch(() => undefined);
    expect(await mcp.waitForWindowClosed('sign-in', 30000)).toBe(true);
  });

  test('the main window asks for a login, and a sign-in lasts exactly 7 days', async () => {
    await mcp.evaluate(`localStorage.removeItem('ccvAccessToken'); localStorage.removeItem('ccvRefreshToken'); return true;`, 'main');
    await reloadMain();
    expect(await mcp.waitForElement('#username', 60000, 'main')).toBe(true);
    await captureClean('main', MAIN_TITLE, 'main-login-screen', 'The login screen when automatic sign-in is off');
    await mcp.fill('#username', OWNER.username, 'main');
    await mcp.fill('#password', OWNER.password, 'main');
    await mcp.click('button[type="submit"]', 'main');
    expect(await mcp.waitFor(async () => (await mainState()).signedIn, 30000, 1000)).toBe(true);
    const refresh: string = await mcp.evaluate(`return localStorage.getItem('ccvRefreshToken');`, 'main');
    expect(refreshTokenDays(refresh)).toBeCloseTo(7, 3);
  });

  test('a sign-in from the login screen survives restarting the app', async () => {
    test.setTimeout(STARTUP_TIMEOUT + 60000);
    app.stop();
    await start();
    await reloadMain();
    expect(await mcp.waitFor(async () => (await mainState()).signedIn, 60000, 1000)).toBe(true);
    expect((await mainState()).hash).not.toContain('login');
  });

  test('the running app leaves no zombie processes', () => {
    const pid = app.pid();
    expect(pid).toBeDefined();
    const parents = new Set([pid, ...descendants(pid!)]);
    expect(zombies().filter(zombie => parents.has(zombie.ppid))).toEqual([]);
  });

  test('after the app crashes, the next start stops the services it left behind', async () => {
    test.setTimeout(STARTUP_TIMEOUT + 60000);
    const orphans = recordedProcesses();
    expect(orphans.map(record => record.type).sort()).toEqual(['django', 'redis', 'rqworker']);
    process.kill(app.pid()!, 'SIGKILL');
    expect(await waitUntil(() => !alive(app.pid() ?? -1) || zombies().some(zombie => zombie.pid === app.pid()), 10000)).toBe(true);
    expect(orphans.filter(record => alive(record.pid)).length, 'services outlive a crash before the next start').toBeGreaterThan(0);
    app.stop();
    await start(true);
    expect(await waitUntil(() => orphans.every(record => !alive(record.pid)), 30000), 'services from the crashed run still running').toBe(true);
    expect(recordedProcesses().map(record => record.type).sort()).toEqual(['django', 'redis', 'rqworker']);
    expectDecoysRunning();
  });

  test('quitting during a long background job and an ontology import stops every process the app started', async () => {
    test.setTimeout(240000);
    const pid = app.pid()!;
    const redis = recordedProcesses().find(record => record.type === 'redis')!;
    const worker = recordedProcesses().find(record => record.type === 'rqworker')!;
    const redisPort = listeningPorts(redis.pid)[0];
    expect(redisPort).toBeGreaterThan(0);
    execFileSync(BACKEND_PYTHON, [
      '-c',
      `from redis import Redis; from rq import Queue; Queue('default', connection=Redis(port=${redisPort}, db=3)).enqueue('time.sleep', 300, job_timeout=600)`,
    ]);
    expect(await waitUntil(() => descendants(worker.pid).length > 0, 30000), 'the worker did not start the job').toBe(true);
    mcp.callBoundMethod('main.App.RunLoadOntologies', { noLimit: true, types: ['ncbi'] }).catch(() => undefined);
    const importing = () => descendants(pid).filter(child => commandLine(child).includes('load_ontologies'));
    expect(await waitUntil(() => importing().length > 0, 30000), 'the ontology import did not start').toBe(true);
    await new Promise(resolve => setTimeout(resolve, 3000));
    expect(importing().length, 'the ontology import finished before the app quit').toBeGreaterThan(0);
    expect(descendants(worker.pid).length, 'the job finished before the app quit').toBeGreaterThan(0);

    const started = descendants(pid);
    const services = recordedProcesses();
    expect(services.every(record => started.includes(record.pid))).toBe(true);
    const port: number = await mcp.callBoundMethod('main.App.GetBackendPort');
    expect(listeningAddresses()).toContain(`127.0.0.1:${port}`);

    expect(await app.quit(90000), 'the app did not quit within 90 seconds').toBe(true);

    expect(await waitUntil(() => started.every(child => !alive(child)), 15000), 'processes the app started are still running').toBe(true);
    expect([...listeningAddresses()].filter(address => address.endsWith(`:${port}`))).toEqual([]);
    const parents = new Set([pid, ...started]);
    expect(zombies().filter(zombie => parents.has(zombie.ppid) && zombie.pid !== pid)).toEqual([]);
    expectDecoysRunning();
  });
});
