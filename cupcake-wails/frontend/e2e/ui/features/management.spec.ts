import { expect, test } from '@playwright/test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { ADMIN } from '../../helpers/admin';
import { apiGet, apiSend, passwordAccepted } from '../../helpers/backend-api';
import { featuresState, MISSING_ENV, MISSING_ENV_REASON } from '../../helpers/features-app';
import { runManagementCommand } from '../../helpers/main-app';
import * as mcp from '../../helpers/mcp-client';

const MANAGEMENT = 'management';
const LONG = 20 * 60 * 1000;

interface Backup {
  name: string;
  path: string;
  size: number;
  type: string;
}

interface Named {
  id: number;
  name: string;
}

const unique = () => `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

async function backups(): Promise<Backup[]> {
  return (await mcp.callBoundMethod('main.App.ListBackups')) ?? [];
}

async function openManagement(): Promise<void> {
  if (!(await mcp.windowNames()).includes(MANAGEMENT)) {
    await mcp.callBoundMethod('main.App.OpenManagementPanel');
  }
  expect(await mcp.waitForWindow(MANAGEMENT, 30000)).toBe(true);
}

async function recordProgress(): Promise<void> {
  await mcp.evaluate(
    `clearInterval(window.__progressTimer);
     window.__progressSeen = [];
     window.__progressTimer = setInterval(() => {
       const bar = document.querySelector('.command-progress');
       if (bar) window.__progressSeen.push(bar.textContent.trim());
     }, 100);
     return true;`,
    MANAGEMENT,
  );
}

async function recordedProgress(): Promise<string[]> {
  return mcp.evaluate('clearInterval(window.__progressTimer); return window.__progressSeen;', MANAGEMENT);
}

async function outputLines(): Promise<string[]> {
  return mcp.evaluate(`return [...document.querySelectorAll('.term-line')].map(line => line.textContent.trim());`, MANAGEMENT);
}

function commandOutput(lines: string[]): string[] {
  return lines.filter(line => !/^>?(Initiating .* process\.\.\.|Process completed successfully\.)$/.test(line));
}

async function expandOptions(displayName: string): Promise<void> {
  await mcp.evaluate(
    `const row = [...document.querySelectorAll('.command-row')].find(r => r.querySelector('.cmd-name')?.textContent.includes(${JSON.stringify(displayName)}));
     if (!row.classList.contains('expanded')) row.querySelector('.btn-opt').click();
     return true;`,
    MANAGEMENT,
  );
}

const CHIP_LABELS: Record<string, string> = {
  psims: 'PSIMS', cell: 'Cell Ontology', unimod: 'Unimod', tissue: 'Tissue', subcellularLoc: 'Subcellular Location',
  msVocab: 'MS Vocabularies', humanDisease: 'Human Disease', species: 'Species', mondo: 'MONDO Disease',
  uberon: 'UBERON Anatomy', ncbi: 'NCBI Taxonomy', chebi: 'ChEBI Compound',
};

async function chooseOntologies(chosen: string[], source?: 'snapshot' | 'sources'): Promise<void> {
  await openManagement();
  await expandOptions('Ontology Initialization');
  await mcp.evaluate(
    `const wanted = new Set(${JSON.stringify(chosen.map(type => CHIP_LABELS[type]))});
     for (const chip of document.querySelectorAll('.chip')) {
       if (wanted.has(chip.textContent.trim()) !== chip.classList.contains('selected')) chip.click();
     }
     const source = ${JSON.stringify(source ?? null)};
     if (source) {
       const select = document.querySelector('.opt-choice select');
       select.value = source;
       select.dispatchEvent(new Event('change', { bubbles: true }));
     }
     return true;`,
    MANAGEMENT,
  );
}

async function labGroupNamed(name: string): Promise<Named | undefined> {
  const page = await apiGet<{ results: Named[] }>(`lab-groups/?search=${encodeURIComponent(name)}&limit=10`);
  return page.results.find(group => group.name === name);
}

test.describe.configure({ mode: 'serial' });
test.skip(MISSING_ENV, MISSING_ENV_REASON);

test.describe('Management window', () => {
  test('opens and reports the port the backend really listens on', async () => {
    await openManagement();
    const port: number = await mcp.callBoundMethod('main.App.GetBackendPort');
    expect(await mcp.elementText('.status-text', MANAGEMENT)).toContain(String(port));
  });

  test('loads the SDRF schemas and column templates', async () => {
    test.setTimeout(LONG);
    await openManagement();
    await runManagementCommand('SDRF Schema Synchronization', LONG);
    await runManagementCommand('Column Template Provisioning', LONG);
    expect(await mcp.callBoundMethod('main.App.GetSchemaCount')).toBeGreaterThan(0);
    expect(await mcp.callBoundMethod('main.App.GetColumnTemplateCount')).toBeGreaterThan(0);
  });

  test('imports only the chosen ontology types from the prebuilt snapshot by default', async () => {
    test.setTimeout(LONG);
    const chosen = ['psims', 'cell', 'unimod', 'tissue', 'subcellularLoc', 'msVocab', 'humanDisease', 'species'];
    const before: Record<string, number> = await mcp.callBoundMethod('main.App.GetOntologyCounts');
    await chooseOntologies(chosen);
    expect(await mcp.evaluate(`return document.querySelector('.opt-choice select').value;`, MANAGEMENT)).toBe('snapshot');
    await runManagementCommand('Ontology Initialization', LONG);
    expect(commandOutput(await outputLines()), 'the import printed nothing in the window').not.toEqual([]);
    const after: Record<string, number> = await mcp.callBoundMethod('main.App.GetOntologyCounts');
    for (const type of chosen) {
      expect(after[type], `${type} terms`).toBeGreaterThan(0);
    }
    for (const type of ['mondo', 'uberon', 'ncbi', 'chebi']) {
      expect(after[type], `${type} should not have been loaded`).toBe(before[type] ?? 0);
    }
    expect(await mcp.elementText('.stat-row.primary .stat-val', MANAGEMENT)).not.toBe('0');
  });

  test('loading from the original sources shows progress instead of flooding the output', async () => {
    test.setTimeout(LONG);
    const chosen = ['psims', 'cell', 'unimod'];
    await chooseOntologies(chosen, 'sources');
    await recordProgress();
    await runManagementCommand('Ontology Initialization', LONG);
    const progress = await recordedProgress();
    const lines = await outputLines();
    expect(commandOutput(lines), 'the load printed nothing in the window').not.toEqual([]);
    expect(progress.length, 'no progress was shown while the ontologies loaded').toBeGreaterThan(0);
    expect(progress.some(text => /\d+%/.test(text)), `progress never showed a percentage: ${progress.slice(-3).join(' | ')}`).toBe(true);
    expect(lines.filter(line => line.includes('%|')).length, 'progress redraws should not be written as output lines').toBeLessThan(40);
    expect(lines.filter(line => line.includes('UNIQUE constraint')), 'terms already loaded should be updated, not fail').toEqual([]);
    const after: Record<string, number> = await mcp.callBoundMethod('main.App.GetOntologyCounts');
    for (const type of chosen) {
      expect(after[type], `${type} terms`).toBeGreaterThan(0);
    }
  });

  test('database, media and full backups are written and listed', async () => {
    test.setTimeout(10 * 60 * 1000);
    const existing = new Set((await backups()).map(backup => backup.path));
    await mcp.callBoundMethod('main.App.CreateDatabaseBackup');
    await mcp.callBoundMethod('main.App.CreateMediaBackup');
    await mcp.callBoundMethod('main.App.CreateFullBackup');
    const created = (await backups()).filter(backup => !existing.has(backup.path));
    expect(created.map(backup => backup.type).sort()).toEqual(expect.arrayContaining(['database', 'media']));
    expect(created.length).toBeGreaterThanOrEqual(4);
    for (const backup of created) {
      expect(statSync(backup.path).size, backup.name).toBeGreaterThan(0);
    }
  });

  test('restoring the database brings back what was deleted after the backup', async () => {
    test.setTimeout(10 * 60 * 1000);
    const name = `Restore check ${unique()}`;
    const group = await apiSend<Named>('POST', 'lab-groups/', { name });
    expect(group?.name).toBe(name);
    await mcp.callBoundMethod('main.App.CreateDatabaseBackup');
    const [backup] = (await backups()).filter(item => item.type === 'database');
    await apiSend('DELETE', `lab-groups/${group!.id}/`);
    expect(await labGroupNamed(name)).toBeUndefined();
    await mcp.callBoundMethod('main.App.RestoreBackup', backup.path);
    expect(await mcp.waitFor(async () => !!(await labGroupNamed(name)), 60000, 2000)).toBe(true);
  });

  test('restoring media brings back a removed file', async () => {
    test.setTimeout(10 * 60 * 1000);
    const media = join(featuresState().dataDir, 'backend', 'cupcake-vanilla', 'media', 'restore-check');
    mkdirSync(media, { recursive: true });
    const file = join(media, `${unique()}.txt`);
    writeFileSync(file, 'kept by the media backup');
    await mcp.callBoundMethod('main.App.CreateMediaBackup');
    const [backup] = (await backups()).filter(item => item.type === 'media');
    rmSync(file);
    await mcp.callBoundMethod('main.App.RestoreBackup', backup.path);
    expect(existsSync(file)).toBe(true);
    expect(readFileSync(file, 'utf8')).toBe('kept by the media backup');
  });

  test('deleting a backup removes its file and its entry', async () => {
    const [newest] = (await backups()).filter(backup => backup.type === 'database');
    expect(newest).toBeTruthy();
    await mcp.callBoundMethod('main.App.DeleteBackup', newest.path);
    expect(existsSync(newest.path)).toBe(false);
    expect((await backups()).map(backup => backup.path)).not.toContain(newest.path);
  });

  test('backups go to a chosen folder until it is reset', async () => {
    test.setTimeout(10 * 60 * 1000);
    const defaultDir: string = await mcp.callBoundMethod('main.App.GetDefaultBackupDirectory');
    const chosen = mkdtempSync(join(tmpdir(), 'cupcake-backups-'));
    try {
      await mcp.callBoundMethod('main.App.SetBackupDirectory', chosen);
      expect(await mcp.callBoundMethod('main.App.GetBackupDirectory')).toBe(chosen);
      await mcp.callBoundMethod('main.App.CreateDatabaseBackup');
      const listed = await backups();
      expect(listed.length).toBeGreaterThan(0);
      expect(listed.every(backup => backup.path.startsWith(chosen))).toBe(true);
    } finally {
      await mcp.callBoundMethod('main.App.ResetBackupDirectory');
      rmSync(chosen, { recursive: true, force: true });
    }
    expect(await mcp.callBoundMethod('main.App.GetBackupDirectory')).toBe(defaultDir);
  });

  test('the password reset window changes a password', async () => {
    const users: string[] = await mcp.callBoundMethod('main.App.ListUsers');
    expect(users).toContain(ADMIN.username);
    const temporary = `Temp-${unique()}`;
    await mcp.callBoundMethod('main.App.OpenPasswordResetPanel');
    expect(await mcp.waitForWindow('password-reset', 30000)).toBe(true);
    expect(await mcp.waitFor(
      () => mcp.evaluate(`return [...document.querySelectorAll('#user option')].some(o => o.value === ${JSON.stringify(ADMIN.username)});`, 'password-reset'),
      30000,
      500,
    )).toBe(true);
    await mcp.evaluate(
      `const select = document.querySelector('#user'); select.value = ${JSON.stringify(ADMIN.username)}; select.dispatchEvent(new Event('change', { bubbles: true })); return true;`,
      'password-reset',
    );
    await mcp.fill('#newPassword', temporary, 'password-reset');
    await mcp.fill('#confirmPassword', temporary, 'password-reset');
    await mcp.click('.panel-footer .btn-primary', 'password-reset');
    expect(await mcp.waitForElement('.msg-bar.success', 60000, 'password-reset')).toBe(true);
    expect(await passwordAccepted(ADMIN.username, temporary)).toBe(true);
    expect(await passwordAccepted(ADMIN.username, ADMIN.password)).toBe(false);
    await mcp.callBoundMethod('main.App.ResetPassword', ADMIN.username, ADMIN.password);
    expect(await passwordAccepted(ADMIN.username, ADMIN.password)).toBe(true);
    await mcp.callBoundMethodIn('main', 'main.App.ClosePasswordResetWindow');
  });

  test('the debug window opens and closes', async () => {
    await mcp.callBoundMethod('main.App.OpenDebugPanel');
    expect(await mcp.waitForWindow('debug', 30000)).toBe(true);
    await mcp.callBoundMethodIn('main', 'main.App.CloseDebugWindow');
    expect(await mcp.waitForWindowClosed('debug', 30000)).toBe(true);
  });
});
