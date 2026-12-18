import { expect, test } from '@playwright/test';
import { readFileSync, statSync } from 'fs';
import { join } from 'path';

import { apiGet, apiSend, AsyncTask, getTable } from '../../helpers/backend-api';
import { MISSING_ENV, MISSING_ENV_REASON } from '../../helpers/features-app';
import * as mcp from '../../helpers/mcp-client';

const FIXTURES_DIR = process.env['E2E_FIXTURES_DIR'] || join(__dirname, '..', '..', '..', '..', '..', 'e2e', 'fixtures', 'sdrf');
const FIXTURE = 'PXD019185_PXD018883.sdrf.tsv';
const TASK_TIMEOUT = 10 * 60 * 1000;

interface Queued {
  task_id: string;
}

interface Named {
  id: number;
  name: string;
}

interface Download {
  download_url: string;
  filename: string;
}

interface Vocabulary {
  key: string;
  term_count: number;
}

const unique = () => `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
const fixture = readFileSync(join(FIXTURES_DIR, FIXTURE));
const fixtureRows = fixture.toString('utf8').split(/\r?\n/).filter(line => line.trim() !== '').length - 1;

async function finished(taskId: string): Promise<AsyncTask> {
  let task: AsyncTask | undefined;
  const done = await mcp.waitFor(async () => {
    task = await apiGet<AsyncTask>(`async-tasks/${taskId}/`);
    return ['SUCCESS', 'FAILURE', 'CANCELLED'].includes(task.status);
  }, TASK_TIMEOUT, 2000);
  expect(done, `task ${taskId} did not finish`).toBe(true);
  expect(task!.status, task!.error_message ?? '').toBe('SUCCESS');
  return task!;
}

async function queue(path: string, body: unknown): Promise<AsyncTask> {
  const queued = await apiSend<Queued>('POST', path, body);
  expect(queued?.task_id, `${path} did not queue a task`).toBeTruthy();
  return finished(queued!.task_id);
}

async function saveResult(task: AsyncTask): Promise<string> {
  const link = await apiGet<Download>(`async-tasks/${task.id}/download_url/`);
  const saved: string = await mcp.callBoundMethod('main.App.DownloadFile', link.download_url, link.filename);
  expect(statSync(saved).size, `${link.filename} is empty`).toBeGreaterThan(0);
  return saved;
}

async function newTable(name: string): Promise<number> {
  const table = await apiSend<Named>('POST', 'metadata-tables/', { name, sample_count: 1 });
  expect(table?.id).toBeTruthy();
  return table!.id;
}

async function importSdrf(tableId: number): Promise<AsyncTask> {
  const form = new FormData();
  form.append('file', new Blob([fixture]), FIXTURE);
  form.append('metadata_table_id', String(tableId));
  form.append('import_type', 'user_metadata');
  form.append('replace_existing', 'true');
  form.append('async_processing', 'true');
  return queue('async-import/sdrf_file/', form);
}

test.describe.configure({ mode: 'serial' });
test.skip(MISSING_ENV, MISSING_ENV_REASON);

const tables: number[] = [];

test.describe('Background jobs run by the desktop task worker', () => {
  test('an SDRF import fills a table', async () => {
    test.setTimeout(TASK_TIMEOUT + 60000);
    for (const name of [`Jobs A ${unique()}`, `Jobs B ${unique()}`]) {
      tables.push(await newTable(name));
    }
    for (const tableId of tables) {
      await importSdrf(tableId);
      const table = await getTable(tableId);
      expect(table.sample_count).toBe(fixtureRows);
      expect(table.columns.length).toBeGreaterThan(5);
    }
  });

  test('an SDRF export is saved to the Downloads folder with every sample', async () => {
    test.setTimeout(TASK_TIMEOUT + 60000);
    const table = await getTable(tables[0]);
    const task = await queue('async-export/sdrf_file/', {
      metadata_table_id: table.id,
      metadata_column_ids: table.columns.map(column => column.id),
      sample_number: table.sample_count,
      export_format: 'sdrf',
      async_processing: true,
    });
    const saved = await saveResult(task);
    const rows = readFileSync(saved, 'utf8').split(/\r?\n/).filter(line => line.trim() !== '').length - 1;
    expect(rows).toBe(fixtureRows);
  });

  test('an Excel export is saved as a workbook', async () => {
    test.setTimeout(TASK_TIMEOUT + 60000);
    const table = await getTable(tables[0]);
    const task = await queue('async-export/excel_template/', {
      metadata_table_id: table.id,
      metadata_column_ids: table.columns.map(column => column.id),
      sample_number: table.sample_count,
      export_format: 'excel',
      async_processing: true,
    });
    const saved = await saveResult(task);
    expect(readFileSync(saved).subarray(0, 2).toString()).toBe('PK');
  });

  test('exporting several tables at once produces one archive', async () => {
    test.setTimeout(2 * TASK_TIMEOUT);
    for (const path of ['async-export/multiple_sdrf_files/', 'async-export/multiple_excel_templates/']) {
      const saved = await saveResult(await queue(path, { metadata_table_ids: tables }));
      expect(readFileSync(saved).subarray(0, 2).toString(), path).toBe('PK');
    }
  });

  test('validating a table finishes with a report', async () => {
    test.setTimeout(TASK_TIMEOUT + 60000);
    const task = await queue('async-validation/metadata_table/', {
      metadata_table_id: tables[0],
      validate_sdrf_format: true,
      async_processing: true,
    });
    expect(task.status).toBe('SUCCESS');
  });

  test('reordering columns by schema keeps every column', async () => {
    test.setTimeout(TASK_TIMEOUT + 60000);
    const before = await getTable(tables[0]);
    if ((await mcp.callBoundMethod('main.App.GetSchemaCount')) === 0) {
      await mcp.callBoundMethod('main.App.RunSyncSchemas', { force: false });
    }
    const schemas = await apiGet<{ results: Named[] }>('schemas/?limit=50');
    const schema = schemas.results.find(item => item.name === 'minimum') ?? schemas.results[0];
    expect(schema, 'load the SDRF schemas first').toBeTruthy();
    await queue(`metadata-tables/${tables[0]}/reorder_columns_by_schema_async/`, { schema_ids: [schema.id] });
    const after = await getTable(tables[0]);
    expect(after.columns.map(column => column.id).sort()).toEqual(before.columns.map(column => column.id).sort());
  });

  test('importing terms into a custom vocabulary', async () => {
    test.setTimeout(TASK_TIMEOUT + 60000);
    const vocabulary = await apiSend<Vocabulary>('POST', 'vocabularies/', { label: `Lab strains ${unique()}` });
    const form = new FormData();
    form.append('file', new Blob(['name,id\nstrain alpha,S1\nstrain beta,S2\nstrain gamma,S3\n']), 'strains.csv');
    form.append('id_column', 'id');
    form.append('name_column', 'name');
    await queue(`vocabularies/${vocabulary!.key}/import/`, form);
    const loaded = await apiGet<Vocabulary>(`vocabularies/${vocabulary!.key}/`);
    expect(loaded.term_count).toBe(3);
  });

  test('cancelling a job stops it, or removes it once it has finished', async () => {
    const table = await getTable(tables[1]);
    const queued = await apiSend<Queued>('POST', 'async-export/multiple_sdrf_files/', { metadata_table_ids: [table.id, tables[0]] });
    const answer = await apiSend<{ message: string }>('DELETE', `async-tasks/${queued!.task_id}/cancel/`);
    if (answer!.message === 'Task deleted successfully') {
      await expect(apiGet<AsyncTask>(`async-tasks/${queued!.task_id}/`)).rejects.toThrow('returned 404');
      return;
    }
    expect(answer!.message).toBe('Task cancelled successfully');
    let task: AsyncTask | undefined;
    expect(await mcp.waitFor(async () => {
      task = await apiGet<AsyncTask>(`async-tasks/${queued!.task_id}/`);
      return ['SUCCESS', 'FAILURE', 'CANCELLED'].includes(task.status);
    }, 60000, 1000)).toBe(true);
    expect(task!.status).toBe('CANCELLED');
  });
});
