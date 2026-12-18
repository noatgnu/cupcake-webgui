import { expect, test } from '@playwright/test';
import { existsSync } from 'fs';

import { MISSING_ENV, MISSING_ENV_REASON } from '../../helpers/features-app';
import * as mcp from '../../helpers/mcp-client';

const WINDOW = 'backup-update';

interface Backup {
  name: string;
  path: string;
  type: string;
  createdAt: string;
}

interface Status {
  currentVersion: string;
  busy: boolean;
  canRollBack: boolean;
}

async function backups(): Promise<Backup[]> {
  return (await mcp.callBoundMethod('main.App.ListBackups')) ?? [];
}

async function rowNames(): Promise<string[]> {
  return mcp.evaluate(`return [...document.querySelectorAll('.backup-row')].map(row => row.getAttribute('data-backup'));`, WINDOW);
}

async function openWindow(): Promise<void> {
  if (!(await mcp.windowNames()).includes(WINDOW)) {
    await mcp.callBoundMethodIn('main', 'main.App.OpenBackupUpdatePanel');
  }
  expect(await mcp.waitForWindow(WINDOW, 30000)).toBe(true);
  expect(await mcp.waitForElement('#currentVersion', 30000, WINDOW)).toBe(true);
}

async function closeWindow(): Promise<void> {
  await mcp.callBoundMethodIn('main', 'main.App.CloseBackupUpdateWindow');
  expect(await mcp.waitForWindowClosed(WINDOW, 30000)).toBe(true);
}

async function confirmRowAction(name: string, action: 'restore' | 'delete'): Promise<void> {
  const clicked = await mcp.evaluate(
    `const row = document.querySelector(${JSON.stringify(`[data-backup="${name}"]`)});
     const button = row?.querySelector(${JSON.stringify(`[data-action="${action}"]`)});
     if (!button) return false;
     button.click();
     return true;`,
    WINDOW,
  );
  expect(clicked, `${name} has no ${action} button`).toBe(true);
  expect(await mcp.waitForElement(`[data-confirm="${action}"] .btn-danger`, 10000, WINDOW)).toBe(true);
  await mcp.click(`[data-confirm="${action}"] .btn-danger`, WINDOW);
}

test.describe.configure({ mode: 'serial' });
test.skip(MISSING_ENV, MISSING_ENV_REASON);

test.describe('Backup and Update window', () => {
  test.afterAll(async () => {
    if ((await mcp.windowNames()).includes(WINDOW)) {
      await closeWindow();
    }
  });

  test('opens from the Database Setup window', async () => {
    if (!(await mcp.windowNames()).includes('management')) {
      await mcp.callBoundMethodIn('main', 'main.App.OpenManagementPanel');
    }
    expect(await mcp.waitForWindow('management', 30000)).toBe(true);
    expect(await mcp.waitForElement('#openBackupUpdate', 30000, 'management')).toBe(true);
    await mcp.click('#openBackupUpdate', 'management');
    expect(await mcp.waitForWindow(WINDOW, 30000)).toBe(true);
    expect(await mcp.evaluate(
      `return [...document.querySelectorAll('.cmd-name')].some(name => /backup|restore/i.test(name.textContent));`,
      'management',
    )).toBe(false);
    await mcp.callBoundMethodIn('main', 'main.App.CloseManagementWindow').catch(() => undefined);
  });

  test('shows the installed backend and the versions that can be installed', async () => {
    await openWindow();
    const status: Status = await mcp.callBoundMethod('main.App.GetBackendUpdateStatus');
    expect(status.busy).toBe(false);
    expect(await mcp.waitFor(
      async () => ((await mcp.elementText('#currentVersion', WINDOW)) ?? '').trim() === status.currentVersion,
      15000,
      500,
    )).toBe(true);
    expect(await mcp.waitFor(
      () => mcp.evaluate(`return document.querySelectorAll('#version option[value]:not([value=""])').length > 0 || !!document.querySelector('.msg-bar.error');`, WINDOW),
      60000,
      1000,
    )).toBe(true);
    const versions: string[] = await mcp.evaluate(`return [...document.querySelectorAll('#version option')].map(option => option.value).filter(Boolean);`, WINDOW);
    if (versions.length > 0) {
      expect(await mcp.evaluate(`return document.querySelector('#version').value;`, WINDOW)).toBe(versions[0]);
      expect(await mcp.evaluate(`return document.querySelector('#install').disabled;`, WINDOW)).toBe(versions[0] === status.currentVersion);
    }
    expect(await mcp.elementExists('#rollback', WINDOW)).toBe(status.canRollBack);
  });

  test('backs up now and lists the new backups', async () => {
    await openWindow();
    const before = new Set((await backups()).map(backup => backup.path));
    await mcp.click('#backUpNow', WINDOW);
    expect(await mcp.waitForElement('.msg-bar.success', 5 * 60 * 1000, WINDOW)).toBe(true);
    const added = (await backups()).filter(backup => !before.has(backup.path));
    expect(added.map(backup => backup.type).sort()).toEqual(['database', 'media']);
    const rows = await rowNames();
    for (const backup of added) {
      expect(rows).toContain(backup.name);
    }
  });

  test('restores a chosen backup after confirming', async () => {
    await openWindow();
    const database = (await backups()).find(backup => backup.type === 'database');
    expect(database, 'there is no database backup to restore').toBeTruthy();
    await confirmRowAction(database!.name, 'restore');
    expect(await mcp.waitFor(
      async () => (await mcp.elementExists('.msg-bar.success', WINDOW)) && ((await mcp.elementText('.msg-bar.success', WINDOW)) ?? '').includes(`Restored ${database!.name}`),
      5 * 60 * 1000,
      1000,
    )).toBe(true);
    expect(await mcp.elementExists('.msg-bar.error', WINDOW)).toBe(false);
  });

  test('deletes a backup after confirming', async () => {
    await openWindow();
    const media = (await backups()).find(backup => backup.type === 'media');
    expect(media, 'there is no media backup to delete').toBeTruthy();
    await confirmRowAction(media!.name, 'delete');
    expect(await mcp.waitFor(async () => !(await rowNames()).includes(media!.name), 30000, 500)).toBe(true);
    expect(existsSync(media!.path)).toBe(false);
  });
});
