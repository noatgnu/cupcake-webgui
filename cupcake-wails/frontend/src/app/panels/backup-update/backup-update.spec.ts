import { ComponentFixture, TestBed } from '@angular/core/testing';
import { signal, WritableSignal } from '@angular/core';

import { BackupUpdateComponent, formatSize } from './backup-update';
import { BackendUpdateStatus, BackupInfo, DownloadProgress, LogMessage, UpdateResult, WailsService } from '../../core/services/wails.service';

describe('BackupUpdateComponent', () => {
  let fixture: ComponentFixture<BackupUpdateComponent>;
  let component: BackupUpdateComponent;
  let wails: jasmine.SpyObj<WailsService>;
  let status: WritableSignal<BackendUpdateStatus | null>;
  let finished: WritableSignal<UpdateResult | null>;
  let log: WritableSignal<LogMessage[]>;
  let progress: WritableSignal<DownloadProgress | null>;

  const backups: BackupInfo[] = [
    { name: 'default-2026-12-16.sqlite3', path: '/b/default-2026-12-16.sqlite3', size: 2048, createdAt: '2026-12-16T10:00:00Z', type: 'database' },
    { name: 'media-2026-12-17.tar', path: '/b/media-2026-12-17.tar', size: 5 * 1024 * 1024, createdAt: '2026-12-17T10:00:00Z', type: 'media' },
  ];

  const installed = (overrides: Partial<BackendUpdateStatus> = {}): BackendUpdateStatus => ({
    currentVersion: '0.0.51',
    portable: true,
    busy: false,
    lastUpdate: null,
    canRollBack: false,
    ...overrides,
  });

  const element = (selector: string): HTMLElement => fixture.nativeElement.querySelector(selector);

  const settle = async (): Promise<void> => {
    await fixture.whenStable();
    await new Promise(resolve => setTimeout(resolve));
    fixture.detectChanges();
  };

  beforeEach(async () => {
    status = signal(installed());
    finished = signal(null);
    log = signal([]);
    progress = signal(null);
    wails = jasmine.createSpyObj(
      'WailsService',
      [
        'getBackendUpdateStatus',
        'getBackendReleases',
        'listBackups',
        'getBackupDirectory',
        'getDefaultBackupDirectory',
        'updateBackend',
        'rollbackBackend',
        'restoreBackup',
        'deleteBackup',
        'createFullBackup',
        'selectBackupDirectory',
        'resetBackupDirectory',
        'openBackupFolder',
        'closeBackupUpdatePanel',
      ],
      { updateStatus: status, updateFinished: finished, updateLog: log, updateProgress: progress },
    );
    wails.getBackendUpdateStatus.and.callFake(async () => status());
    wails.getBackendReleases.and.resolveTo([
      { tag: '0.0.52', name: '0.0.52', publishedAt: '', hasPortable: true },
      { tag: '0.0.51', name: '0.0.51', publishedAt: '', hasPortable: true },
    ]);
    wails.listBackups.and.resolveTo(backups);
    wails.getBackupDirectory.and.resolveTo('/b');
    wails.getDefaultBackupDirectory.and.resolveTo('/b');
    for (const method of ['updateBackend', 'rollbackBackend', 'restoreBackup', 'deleteBackup', 'createFullBackup', 'resetBackupDirectory', 'openBackupFolder', 'closeBackupUpdatePanel'] as const) {
      (wails[method] as jasmine.Spy).and.resolveTo();
    }
    wails.selectBackupDirectory.and.resolveTo('');

    await TestBed.configureTestingModule({
      imports: [BackupUpdateComponent],
      providers: [{ provide: WailsService, useValue: wails }],
    }).compileComponents();

    fixture = TestBed.createComponent(BackupUpdateComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
    await settle();
  });

  it('shows the installed version and picks the latest release', () => {
    expect(element('#currentVersion').textContent).toContain('0.0.51');
    expect(component.version()).toBe('0.0.52');
    expect((element('#install') as HTMLButtonElement).disabled).toBeFalse();
  });

  it('does not offer to install the version already installed', () => {
    component.version.set('0.0.51');
    fixture.detectChanges();
    const install = element('#install') as HTMLButtonElement;
    expect(install.disabled).toBeTrue();
    expect(install.title).toBe('This version is already installed');
  });

  it('installs the chosen version and reports the result', async () => {
    element('#install').click();
    await fixture.whenStable();
    expect(wails.updateBackend).toHaveBeenCalledWith('0.0.52');
    expect(component.updating()).toBeTrue();

    finished.set({ success: true, message: 'Updated the backend from 0.0.51 to 0.0.52', previousVersion: '0.0.51', newVersion: '0.0.52', backupCreated: true, rolledBack: false });
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(component.updating()).toBeFalse();
    expect(element('.msg-bar.success').textContent).toContain('0.0.52');
  });

  it('shows a failed update that was rolled back', () => {
    finished.set({ success: false, message: 'Backend 0.0.52 did not start (migration failed). Version 0.0.51 and its data were restored.', previousVersion: '0.0.51', newVersion: '0.0.52', backupCreated: true, rolledBack: true });
    fixture.detectChanges();
    expect(element('.msg-bar.error').textContent).toContain('were restored');
  });

  it('locks the controls while an update runs', () => {
    status.set(installed({ busy: true }));
    fixture.detectChanges();
    expect((element('#install') as HTMLButtonElement).disabled).toBeTrue();
    expect((element('#backUpNow') as HTMLButtonElement).disabled).toBeTrue();
  });

  it('shows download progress and the activity log', () => {
    status.set(installed({ busy: true }));
    progress.set({ downloaded: 50, total: 100, percentage: 50, speed: 0 });
    log.set([{ message: 'Backing up the database and files...', type: 'info' }]);
    fixture.detectChanges();
    expect((element('.progress-row progress') as HTMLProgressElement).value).toBe(50);
    expect(element('.activity').textContent).toContain('Backing up');
  });

  it('asks before going back to the earlier version', async () => {
    status.set(installed({
      currentVersion: '0.0.52',
      canRollBack: true,
      lastUpdate: { previousVersion: '0.0.51', newVersion: '0.0.52', updatedAt: '2026-12-17T10:00:00Z', backup: { database: 'd', media: 'm' } },
    }));
    fixture.detectChanges();
    element('#rollback').click();
    fixture.detectChanges();
    expect(wails.rollbackBackend).not.toHaveBeenCalled();
    expect(element('[data-confirm="rollback"]').textContent).toContain('changes made since then are lost');

    (element('[data-confirm="rollback"] .btn-danger') as HTMLButtonElement).click();
    await fixture.whenStable();
    expect(wails.rollbackBackend).toHaveBeenCalled();
  });

  it('hides going back when there is no earlier version', () => {
    expect(element('#rollback')).toBeNull();
  });

  it('lists backups newest first with their type and size', () => {
    const rows = fixture.nativeElement.querySelectorAll('.backup-row');
    expect(rows.length).toBe(2);
    expect(rows[0].textContent).toContain('media-2026-12-17.tar');
    expect(rows[0].textContent).toContain('Files');
    expect(rows[0].textContent).toContain('5.0 MB');
    expect(rows[1].textContent).toContain('Database');
  });

  it('restores a backup only after it is confirmed', async () => {
    const row = element('[data-backup="default-2026-12-16.sqlite3"]');
    (row.querySelector('[data-action="restore"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(wails.restoreBackup).not.toHaveBeenCalled();

    (element('[data-confirm="restore"] .btn-danger') as HTMLButtonElement).click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(wails.restoreBackup).toHaveBeenCalledWith('/b/default-2026-12-16.sqlite3');
    expect(element('.msg-bar.success').textContent).toContain('Restored default-2026-12-16.sqlite3');
  });

  it('cancelling a delete keeps the backup', () => {
    const row = element('[data-backup="media-2026-12-17.tar"]');
    (row.querySelector('[data-action="delete"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    (element('[data-confirm="delete"] .btn-outline') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(wails.deleteBackup).not.toHaveBeenCalled();
    expect(element('[data-confirm="delete"]')).toBeNull();
  });

  it('backs up now and refreshes the list', async () => {
    wails.listBackups.calls.reset();
    element('#backUpNow').click();
    await fixture.whenStable();
    expect(wails.createFullBackup).toHaveBeenCalled();
    expect(wails.listBackups).toHaveBeenCalled();
  });

  it('offers the default folder only when another one is chosen', async () => {
    expect(element('#resetFolder')).toBeNull();
    wails.getBackupDirectory.and.resolveTo('/elsewhere');
    await component.refreshBackups();
    fixture.detectChanges();
    element('#resetFolder').click();
    await fixture.whenStable();
    expect(wails.resetBackupDirectory).toHaveBeenCalled();
  });

  it('shows an error when a restore fails', async () => {
    wails.restoreBackup.and.rejectWith(new Error('no such file'));
    component.ask({ kind: 'restore', backup: backups[0] });
    await component.confirm();
    fixture.detectChanges();
    expect(element('.msg-bar.error').textContent).toContain('no such file');
  });

  it('formats sizes', () => {
    expect(formatSize(512)).toBe('512 B');
    expect(formatSize(2048)).toBe('2.0 KB');
    expect(formatSize(300 * 1024 * 1024)).toBe('300 MB');
  });
});
