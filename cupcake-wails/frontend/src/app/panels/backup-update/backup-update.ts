import { ChangeDetectionStrategy, Component, ElementRef, OnInit, computed, effect, inject, signal, viewChild } from '@angular/core';
import { DatePipe, DecimalPipe } from '@angular/common';
import { FormsModule } from '@angular/forms';

import { BackupInfo, ReleaseInfo, WailsService } from '../../core/services/wails.service';
import { DialogKeysDirective } from '../../core/dialog-keys.directive';

export type PendingAction = { kind: 'restore' | 'delete'; backup: BackupInfo } | { kind: 'rollback' };

export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value.toFixed(value < 10 ? 1 : 0)} ${units[unit]}`;
}

@Component({
  selector: 'app-backup-update',
  imports: [FormsModule, DatePipe, DecimalPipe, DialogKeysDirective],
  templateUrl: './backup-update.html',
  styleUrl: './backup-update.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class BackupUpdateComponent implements OnInit {
  private wails = inject(WailsService);
  private activity = viewChild<ElementRef<HTMLElement>>('activity');

  readonly formatSize = formatSize;

  status = this.wails.updateStatus;
  log = this.wails.updateLog;
  progress = this.wails.updateProgress;
  finished = this.wails.updateFinished;

  releases = signal<ReleaseInfo[]>([]);
  releasesError = signal<string | null>(null);
  version = signal('');
  backups = signal<BackupInfo[]>([]);
  backupDir = signal('');
  defaultDir = signal('');
  pending = signal<PendingAction | null>(null);
  working = signal<string | null>(null);
  error = signal<string | null>(null);
  notice = signal<string | null>(null);
  starting = signal(false);

  busy = computed(() => this.starting() || !!this.status()?.busy || this.working() !== null);
  updating = computed(() => this.starting() || !!this.status()?.busy);
  usingDefaultDir = computed(() => !this.backupDir() || this.backupDir() === this.defaultDir());
  canInstall = computed(() => !!this.version() && !this.busy() && this.version() !== this.status()?.currentVersion);
  installHint = computed(() => {
    if (!this.version()) return 'Choose a version';
    if (this.version() === this.status()?.currentVersion) return 'This version is already installed';
    return '';
  });

  constructor() {
    effect(() => {
      const result = this.finished();
      if (!result) return;
      this.starting.set(false);
      if (result.success) {
        this.notice.set(result.message);
        this.error.set(null);
      } else {
        this.error.set(result.message);
      }
      void this.refreshBackups();
    });
    effect(() => {
      this.log();
      const element = this.activity()?.nativeElement;
      if (element) {
        queueMicrotask(() => (element.scrollTop = element.scrollHeight));
      }
    });
  }

  async ngOnInit(): Promise<void> {
    await Promise.all([this.wails.getBackendUpdateStatus(), this.refreshBackups(), this.loadReleases()]);
  }

  async loadReleases(): Promise<void> {
    this.releasesError.set(null);
    try {
      const releases = await this.wails.getBackendReleases();
      this.releases.set(releases);
      if (!this.version() && releases.length > 0) {
        this.version.set(releases[0].tag);
      }
    } catch (err) {
      this.releasesError.set(`Could not list the versions: ${err}`);
    }
  }

  async refreshBackups(): Promise<void> {
    try {
      const [backups, dir, defaultDir] = await Promise.all([
        this.wails.listBackups(),
        this.wails.getBackupDirectory(),
        this.wails.getDefaultBackupDirectory(),
      ]);
      this.backups.set([...(backups ?? [])].sort((a, b) => b.createdAt.localeCompare(a.createdAt)));
      this.backupDir.set(dir);
      this.defaultDir.set(defaultDir);
    } catch (err) {
      this.error.set(`Could not read the backups: ${err}`);
    }
  }

  async install(): Promise<void> {
    if (!this.canInstall()) return;
    this.clearMessages();
    this.starting.set(true);
    try {
      await this.wails.updateBackend(this.version());
    } catch (err) {
      this.starting.set(false);
      this.error.set(`${err}`);
    }
  }

  async confirm(): Promise<void> {
    const action = this.pending();
    if (!action) return;
    this.pending.set(null);
    this.clearMessages();
    if (action.kind === 'rollback') {
      this.starting.set(true);
      try {
        await this.wails.rollbackBackend();
      } catch (err) {
        this.starting.set(false);
        this.error.set(`${err}`);
      }
      return;
    }
    const { backup } = action;
    if (action.kind === 'restore') {
      await this.run('restore', async () => {
        await this.wails.restoreBackup(backup.path);
        this.notice.set(`Restored ${backup.name}. Reload the main window to see the restored data.`);
      });
    } else {
      await this.run('delete', async () => {
        await this.wails.deleteBackup(backup.path);
        this.notice.set(`Deleted ${backup.name}.`);
      });
    }
  }

  async backUpNow(): Promise<void> {
    this.clearMessages();
    await this.run('backup', async () => {
      await this.wails.createFullBackup();
      this.notice.set('Backed up the database and files.');
    });
  }

  async chooseFolder(): Promise<void> {
    this.clearMessages();
    await this.run('folder', async () => {
      await this.wails.selectBackupDirectory();
    });
  }

  async resetFolder(): Promise<void> {
    this.clearMessages();
    await this.run('folder', async () => {
      await this.wails.resetBackupDirectory();
    });
  }

  async openFolder(): Promise<void> {
    await this.wails.openBackupFolder();
  }

  ask(action: PendingAction): void {
    this.clearMessages();
    this.pending.set(action);
  }

  isPending(kind: 'restore' | 'delete', backup: BackupInfo): boolean {
    const action = this.pending();
    return !!action && action.kind === kind && action.backup.path === backup.path;
  }

  typeLabel(type: string): string {
    return type === 'database' ? 'Database' : type === 'media' ? 'Files' : 'Other';
  }

  close(): void {
    void this.wails.closeBackupUpdatePanel();
  }

  private clearMessages(): void {
    this.error.set(null);
    this.notice.set(null);
  }

  private async run(name: string, action: () => Promise<void>): Promise<void> {
    this.working.set(name);
    try {
      await action();
    } catch (err) {
      this.error.set(`${err}`);
    } finally {
      this.working.set(null);
      await this.refreshBackups();
    }
  }
}
