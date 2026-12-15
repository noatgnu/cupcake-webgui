import { ChangeDetectionStrategy, Component, inject, OnInit, signal } from '@angular/core';
import { DatePipe, KeyValuePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { BackupReplayService, ToastService } from '@noatgnu/cupcake-core';
import type { BackupReplayRequest, BackupReplayRequestStatus } from '@noatgnu/cupcake-core';
import { AdminNavbar } from '../admin-navbar/admin-navbar';

@Component({
  selector: 'app-backup-replay-requests',
  imports: [DatePipe, KeyValuePipe, FormsModule, AdminNavbar],
  templateUrl: './backup-replay-requests.html',
  styleUrl: './backup-replay-requests.scss',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class BackupReplayRequests implements OnInit {
  private backupReplayService = inject(BackupReplayService);
  private toastService = inject(ToastService);

  readonly filters: { value: BackupReplayRequestStatus | ''; label: string }[] = [
    { value: 'pending', label: 'Pending' },
    { value: '', label: 'All' }
  ];

  requests = signal<BackupReplayRequest[]>([]);
  total = signal(0);
  loading = signal(false);
  statusFilter = signal<BackupReplayRequestStatus | ''>('pending');
  notes = signal<Record<number, string>>({});
  decidingId = signal<number | null>(null);

  ngOnInit(): void {
    this.load();
  }

  setFilter(value: BackupReplayRequestStatus | ''): void {
    this.statusFilter.set(value);
    this.load();
  }

  load(): void {
    this.loading.set(true);
    const status = this.statusFilter();
    this.backupReplayService.listRequests(status ? { status, limit: 100 } : { limit: 100 }).subscribe({
      next: page => {
        this.requests.set(page.results);
        this.total.set(page.count);
        this.loading.set(false);
      },
      error: () => {
        this.toastService.error('Failed to load replay requests');
        this.loading.set(false);
      }
    });
  }

  setNote(id: number, note: string): void {
    this.notes.update(current => ({ ...current, [id]: note }));
  }

  decide(request: BackupReplayRequest, approve: boolean): void {
    const note = this.notes()[request.id] ?? '';
    this.decidingId.set(request.id);
    const call = approve
      ? this.backupReplayService.approve(request.id, note)
      : this.backupReplayService.deny(request.id, note);
    call.subscribe({
      next: updated => {
        this.toastService.success(approve ? 'Request approved' : 'Request denied');
        this.decidingId.set(null);
        if (this.statusFilter() === 'pending') {
          this.requests.update(rows => rows.filter(row => row.id !== updated.id));
          this.total.update(count => Math.max(0, count - 1));
        } else {
          this.requests.update(rows => rows.map(row => (row.id === updated.id ? updated : row)));
        }
      },
      error: () => {
        this.toastService.error('Could not update the request. It may already have been decided.');
        this.decidingId.set(null);
        this.load();
      }
    });
  }

  operationCount(request: BackupReplayRequest): number {
    return request.operationIds.length;
  }

  statusBadge(status: BackupReplayRequestStatus): string {
    switch (status) {
      case 'approved': return 'bg-success';
      case 'denied': return 'bg-danger';
      case 'used': return 'bg-primary';
      case 'expired': return 'bg-secondary';
      default: return 'bg-warning text-dark';
    }
  }
}
