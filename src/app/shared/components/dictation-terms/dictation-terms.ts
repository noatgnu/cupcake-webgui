import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { HttpErrorResponse } from '@angular/common/http';
import { TranscriptionTermService } from '@noatgnu/cupcake-red-velvet';
import type { TranscriptionTerm, TranscriptionTermScope } from '@noatgnu/cupcake-red-velvet';
import { ConfirmDialogService, ToastService } from '@noatgnu/cupcake-core';
import { fetchAllPages } from '../../utils/fetch-all-pages';

const NO_PERMISSION: Record<TranscriptionTermScope, string> = {
  global: 'You cannot change these terms',
  project: 'Only people who can edit this project can change its dictation terms',
  protocol: 'Only the owner or an editor of this protocol can change its dictation terms'
};

@Component({
  selector: 'app-dictation-terms',
  imports: [FormsModule],
  templateUrl: './dictation-terms.html',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class DictationTerms {
  private termService = inject(TranscriptionTermService);
  private toastService = inject(ToastService);
  private confirmDialog = inject(ConfirmDialogService);

  scope = input.required<TranscriptionTermScope>();
  projectId = input<number | null>(null);
  protocolId = input<number | null>(null);
  canAdd = input(true);
  footer = input('');

  terms = signal<TranscriptionTerm[]>([]);
  loading = signal(false);
  saving = signal(false);
  newText = signal('');
  newSpokenForm = signal('');
  editingId = signal<number | null>(null);
  editText = signal('');
  editSpokenForm = signal('');

  canSubmitNew = computed(() => this.newText().trim().length > 0 && !this.saving());
  showOwner = computed(() => this.scope() !== 'global');

  constructor() {
    effect(() => {
      const scope = this.scope();
      const project = this.projectId();
      const protocol = this.protocolId();
      untracked(() => this.load(scope, project, protocol));
    });
  }

  load(scope: TranscriptionTermScope, project: number | null, protocol: number | null): void {
    if ((scope === 'project' && !project) || (scope === 'protocol' && !protocol)) {
      this.terms.set([]);
      return;
    }
    this.loading.set(true);
    fetchAllPages((limit, offset) => this.termService.getTranscriptionTerms({
      scope,
      project: scope === 'project' ? project! : undefined,
      protocol: scope === 'protocol' ? protocol! : undefined,
      limit,
      offset
    })).subscribe({
      next: terms => {
        this.terms.set(terms);
        this.loading.set(false);
      },
      error: () => {
        this.loading.set(false);
        this.toastService.error('Failed to load dictation terms');
      }
    });
  }

  addTerm(): void {
    const text = this.newText().trim();
    if (!text || this.saving()) {
      return;
    }
    if (this.terms().some(term => term.text.toLowerCase() === text.toLowerCase())) {
      this.toastService.error(`"${text}" is already in this list`);
      return;
    }
    const scope = this.scope();
    this.saving.set(true);
    this.termService.createTranscriptionTerm({
      text,
      spokenForm: this.newSpokenForm().trim(),
      scope,
      project: scope === 'project' ? this.projectId() : null,
      protocol: scope === 'protocol' ? this.protocolId() : null
    }).subscribe({
      next: term => {
        this.terms.update(terms => [...terms, term]);
        this.newText.set('');
        this.newSpokenForm.set('');
        this.saving.set(false);
      },
      error: error => {
        this.saving.set(false);
        this.toastService.error(this.errorMessage(error, 'Failed to add the term'));
      }
    });
  }

  startEdit(term: TranscriptionTerm): void {
    this.editingId.set(term.id);
    this.editText.set(term.text);
    this.editSpokenForm.set(term.spokenForm);
  }

  cancelEdit(): void {
    this.editingId.set(null);
  }

  saveEdit(term: TranscriptionTerm): void {
    const text = this.editText().trim();
    if (!text) {
      return;
    }
    this.saving.set(true);
    this.termService.updateTranscriptionTerm(term.id, { text, spokenForm: this.editSpokenForm().trim() }).subscribe({
      next: updated => {
        this.terms.update(terms => terms.map(existing => existing.id === updated.id ? updated : existing));
        this.editingId.set(null);
        this.saving.set(false);
      },
      error: error => {
        this.saving.set(false);
        this.toastService.error(this.errorMessage(error, 'Failed to save the term'));
      }
    });
  }

  async removeTerm(term: TranscriptionTerm): Promise<void> {
    const confirmed = await this.confirmDialog.confirm({
      title: 'Remove dictation term',
      message: `Remove "${term.text}" from this list?`,
      confirmLabel: 'Remove'
    });
    if (!confirmed) {
      return;
    }
    this.termService.deleteTranscriptionTerm(term.id).subscribe({
      next: () => this.terms.update(terms => terms.filter(existing => existing.id !== term.id)),
      error: error => this.toastService.error(this.errorMessage(error, 'Failed to remove the term'))
    });
  }

  noPermissionMessage(): string {
    return NO_PERMISSION[this.scope()];
  }

  private errorMessage(error: unknown, fallback: string): string {
    if (error instanceof HttpErrorResponse && error.status === 403) {
      return this.noPermissionMessage();
    }
    return fallback;
  }
}
