import { expect, test } from '@playwright/test';
import { readFileSync } from 'fs';

import { apiGet, apiSend, AsyncTask, getTable } from '../../helpers/backend-api';
import { MISSING_ENV, MISSING_ENV_REASON } from '../../helpers/features-app';
import * as mcp from '../../helpers/mcp-client';

const MAIN = 'main';

interface Row {
  id: number;
  [key: string]: unknown;
}

interface Page<T> {
  count?: number;
  results: T[];
}

const unique = () => `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

async function create(path: string, body: unknown): Promise<Row> {
  const row = await apiSend<Row>('POST', path, body);
  expect(row?.id, `${path} did not create a row`).toBeTruthy();
  return row!;
}

async function upload(fields: Record<string, string>, name: string, content: Uint8Array, type: string): Promise<Row> {
  const form = new FormData();
  for (const [key, value] of Object.entries(fields)) {
    form.append(key, value);
  }
  form.append('file', new Blob([content], { type }), name);
  return create('annotations/', form);
}

async function navigationLinks(): Promise<string[]> {
  return mcp.evaluate(
    `return [...new Set([...document.querySelectorAll('a[href^="#/"]')]
       .map(link => link.getAttribute('href'))
       .filter(href => !/logout|login|register|shared|:/.test(href)))];`,
    MAIN,
  );
}

test.describe.configure({ mode: 'serial' });
test.skip(MISSING_ENV, MISSING_ENV_REASON);

test.describe('Main window and lab features', () => {
  test('every page in the navigation opens without a script error', async () => {
    test.setTimeout(10 * 60 * 1000);
    await mcp.evaluate("window.location.hash = '#/'; return true;", MAIN);
    expect(await mcp.waitForElement('a[href^="#/"]', 30000, MAIN)).toBe(true);
    const visited = new Set<string>();
    const failures: string[] = [];
    let queue = await navigationLinks();
    while (queue.length > 0) {
      const href = queue.shift()!;
      if (visited.has(href)) {
        continue;
      }
      visited.add(href);
      await mcp.evaluate(
        `window.__featureErrors = [];
         if (!window.__featureErrorsHooked) {
           window.addEventListener('error', event => window.__featureErrors.push(String(event.message)));
           window.addEventListener('unhandledrejection', event => window.__featureErrors.push(String(event.reason?.message ?? event.reason)));
           window.__featureErrorsHooked = true;
         }
         window.location.hash = ${JSON.stringify(href)};
         return true;`,
        MAIN,
      );
      await new Promise(resolve => setTimeout(resolve, 2500));
      const errors: string[] = await mcp.evaluate('return window.__featureErrors;', MAIN);
      if (errors.length > 0) {
        failures.push(`${href}: ${errors.join(' | ')}`);
      }
      queue = queue.concat((await navigationLinks()).filter(link => !visited.has(link)));
    }
    expect(visited.size).toBeGreaterThan(3);
    expect(failures).toEqual([]);
  });

  test('an instrument can be created and booked', async () => {
    const instrument = await create('instruments/', { instrument_name: `Orbitrap ${unique()}`, accepts_bookings: true, enabled: true });
    const start = new Date(Date.now() + 2 * 86400000);
    const end = new Date(start.getTime() + 3600000);
    await create('instrument-usage/', { instrument: instrument.id, time_started: start.toISOString(), time_ended: end.toISOString() });
    const usage = await apiGet<Page<Row>>(`instrument-usage/?instrument=${instrument.id}&limit=10`);
    expect(usage.results.length).toBe(1);
  });

  test('a reagent stored in a freezer is reserved from stock', async () => {
    const freezer = await create('storage-objects/', { object_type: 'freezer', object_name: `Freezer ${unique()}` });
    const reagent = await create('reagents/', { name: `Trypsin ${unique()}`, unit: 'ug' });
    const stored = await create('stored-reagents/', { reagent: reagent.id, storage_object: freezer.id, quantity: 10 });
    await create('reagent-actions/', { reagent: stored.id, action_type: 'reserve', quantity: 3 });
    const after = await apiGet<Row>(`stored-reagents/${stored.id}/`);
    expect(Number(after['current_quantity'])).toBe(7);
  });

  test('a protocol session keeps an uploaded file', async () => {
    const protocol = await create('protocols/', { protocol_title: `Digestion ${unique()}` });
    const session = await create('sessions/', { name: `Run ${unique()}`, protocols: [protocol.id] });
    const content = new TextEncoder().encode('plate layout\nA1,sample 1\n');
    const annotation = await upload({ annotation: 'Plate layout', annotation_type: 'file' }, 'layout.csv', content, 'text/csv');
    await create('session-annotations/', { session: session.id, annotation: annotation.id });
    const linked = await apiGet<Page<Row>>(`session-annotations/?session=${session.id}&limit=10`);
    expect(linked.results.length).toBe(1);
    const fileUrl = linked.results[0]['file_url'] as string;
    expect(fileUrl, 'the session file has no download link').toBeTruthy();
    const saved: string = await mcp.callBoundMethod('main.App.DownloadFile', fileUrl, 'layout.csv');
    expect(readFileSync(saved, 'utf8')).toBe('plate layout\nA1,sample 1\n');
  });

  test('audio uploads are kept but not sent for transcription', async () => {
    const before = await apiGet<Page<AsyncTask>>('async-tasks/?limit=50');
    const audio = await upload(
      { annotation: 'Bench note', annotation_type: 'audio', auto_transcribe: 'true' },
      'note.m4a',
      new Uint8Array(2048),
      'audio/mp4',
    );
    await new Promise(resolve => setTimeout(resolve, 3000));
    const after = await apiGet<Page<AsyncTask>>('async-tasks/?limit=50');
    const known = new Set(before.results.map(task => task.id));
    expect(after.results.filter(task => !known.has(task.id) && task.task_type.startsWith('TRANSCRIBE'))).toEqual([]);
    const stored = await apiGet<Row>(`annotations/${audio.id}/`);
    expect(stored['transcribed']).toBe(false);
    expect(stored['file']).toBeTruthy();
  });

  test('the site settings have no transcription section on the desktop', async () => {
    await mcp.evaluate("window.location.hash = '#/admin/site-config'; return true;", MAIN);
    expect(await mcp.waitFor(
      () => mcp.evaluate(`return [...document.querySelectorAll('h5')].some(heading => heading.textContent.includes('UI Feature Visibility'));`, MAIN),
      30000,
      500,
    )).toBe(true);
    expect(await mcp.evaluate(`return document.body.textContent.includes('Whisper');`, MAIN)).toBe(false);
    expect(await mcp.elementExists('#whisperCppModel', MAIN)).toBe(false);
    expect(await mcp.elementExists('#showWebrtc', MAIN)).toBe(false);
  });

  test('a protocol session has no live session on the desktop', async () => {
    const protocol = await create('protocols/', { protocol_title: `Live ${unique()}` });
    const session = await create('sessions/', { name: `Run ${unique()}`, protocols: [protocol.id] });
    await mcp.evaluate(`window.location.hash = '#/protocols/sessions/${session.id}'; return true;`, MAIN);
    expect(await mcp.waitFor(
      () => mcp.evaluate(`return !!document.querySelector('[title="Export session with all protocols and annotations as HTML"]');`, MAIN),
      30000,
      500,
    )).toBe(true);
    expect(await mcp.elementExists('[title="Toggle Live Session"]', MAIN)).toBe(false);
  });

  test('task progress reaches the main window over the notification socket', async () => {
    test.setTimeout(5 * 60 * 1000);
    const port: number = await mcp.callBoundMethod('main.App.GetBackendPort');
    await mcp.evaluate(
      `window.__featureMessages = [];
       const socket = new WebSocket('ws://127.0.0.1:${port}/ws/ccc/notifications/?token=' + encodeURIComponent(localStorage.getItem('ccvAccessToken')));
       socket.onmessage = event => window.__featureMessages.push(event.data);
       socket.onopen = () => { socket.send(JSON.stringify({ type: 'subscribe', subscription_type: 'async_task_updates' })); };
       window.__featureSocket = socket;
       return true;`,
      MAIN,
    );
    expect(
      await mcp.waitFor(
        () => mcp.evaluate(`return window.__featureMessages.some(message => message.includes('subscription.confirmed'));`, MAIN),
        30000,
        500,
      ),
    ).toBe(true);
    const table = await create('metadata-tables/', { name: `Socket ${unique()}`, sample_count: 2 });
    const queued = await apiSend<{ task_id: string }>('POST', 'async-export/sdrf_file/', {
      metadata_table_id: table.id,
      metadata_column_ids: (await getTable(table.id)).columns.map(column => column.id),
      sample_number: 2,
      export_format: 'sdrf',
      async_processing: true,
    });
    const heard = await mcp.waitFor(
      () => mcp.evaluate(`return window.__featureMessages.some(message => message.includes(${JSON.stringify(queued!.task_id)}));`, MAIN),
      3 * 60 * 1000,
      1000,
    );
    await mcp.evaluate('window.__featureSocket?.close(); return true;', MAIN);
    expect(heard, 'no notification mentioned the export task').toBe(true);
  });
});
