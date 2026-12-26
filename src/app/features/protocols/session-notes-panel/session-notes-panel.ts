import { ChangeDetectionStrategy, Component, computed, effect, inject, input, OnDestroy, OnInit, output, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { AnnotationChunkedUploadService, CCRVNotificationWebSocketService, SessionAnnotationService } from '@noatgnu/cupcake-red-velvet';
import type { SessionAnnotation } from '@noatgnu/cupcake-red-velvet';
import { AnnotationType, AuthService, ConfirmDialogService, ToastService } from '@noatgnu/cupcake-core';
import { Subject } from 'rxjs';
import { takeUntil } from 'rxjs/operators';
import { AnnotationModal } from '../annotation-modal/annotation-modal';
import { WebvttEditor } from '../webvtt-editor/webvtt-editor';
import { AccessUtils } from '../../../shared/utils/access.utils';
import { fetchAllPages } from '../../../shared/utils/fetch-all-pages';

const MEDIA_TYPES: string[] = [AnnotationType.Audio, AnnotationType.Video];

@Component({
  selector: 'app-session-notes-panel',
  imports: [CommonModule, WebvttEditor],
  templateUrl: './session-notes-panel.html',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class SessionNotesPanel implements OnInit, OnDestroy {
  private sessionAnnotationService = inject(SessionAnnotationService);
  private uploadService = inject(AnnotationChunkedUploadService);
  private notificationWs = inject(CCRVNotificationWebSocketService);
  private authService = inject(AuthService);
  private modalService = inject(NgbModal);
  private confirmDialog = inject(ConfirmDialogService);
  private toastService = inject(ToastService);
  private destroy$ = new Subject<void>();

  sessionId = input.required<number>();
  canEdit = input(false);
  countChange = output<number>();

  readonly AnnotationType = AnnotationType;
  readonly denied = AccessUtils.OWNER_OR_EDITOR_ONLY;

  notes = signal<SessionAnnotation[]>([]);
  loading = signal(false);
  uploading = signal(false);
  uploadProgress = signal(0);
  hideScratched = signal(false);
  transcribing = signal<Set<number>>(new Set());

  visibleNotes = computed(() => {
    const notes = this.notes();
    return this.hideScratched() ? notes.filter(note => !note.scratched) : notes;
  });

  isStaff = computed(() => {
    const user = this.authService.currentUser();
    return !!user && (user.isStaff || user.isSuperuser);
  });

  constructor() {
    effect(() => this.countChange.emit(this.notes().length));
  }

  ngOnInit(): void {
    this.loadNotes();

    this.notificationWs.transcriptionStarted$
      .pipe(takeUntil(this.destroy$))
      .subscribe(event => this.setTranscribing(event.annotation_id, true));

    this.notificationWs.transcriptionCompleted$
      .pipe(takeUntil(this.destroy$))
      .subscribe(event => {
        this.setTranscribing(event.annotation_id, false);
        this.refreshByAnnotationId(event.annotation_id);
      });

    this.notificationWs.transcriptionFailed$
      .pipe(takeUntil(this.destroy$))
      .subscribe(event => this.setTranscribing(event.annotation_id, false));
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
  }

  loadNotes(): void {
    this.loading.set(true);
    fetchAllPages((limit, offset) =>
      this.sessionAnnotationService.getSessionAnnotations({ session: this.sessionId(), ordering: 'created_at', limit, offset })
    ).subscribe({
      next: notes => {
        this.notes.set(notes);
        this.loading.set(false);
      },
      error: () => {
        this.toastService.error('Failed to load session notes');
        this.loading.set(false);
      }
    });
  }

  openAddModal(): void {
    if (!this.canEdit()) {
      this.toastService.error(this.denied);
      return;
    }
    const modalRef = this.modalService.open(AnnotationModal, { size: 'lg', backdrop: 'static' });
    modalRef.componentInstance.allowStepModes = false;
    modalRef.result.then(
      result => {
        if (!result) {
          return;
        }
        if (result.annotationType === AnnotationType.Text) {
          this.saveText(result.text);
        } else if (result.file) {
          this.uploadFile(result.file, result.annotationType, result.annotationText, result.autoTranscribe);
        }
      },
      () => {}
    );
  }

  saveText(text: string): void {
    this.uploading.set(true);
    this.sessionAnnotationService.createSessionAnnotation({
      session: this.sessionId(),
      annotationData: { annotation: text, annotationType: AnnotationType.Text }
    }).subscribe({
      next: note => {
        this.notes.update(notes => [...notes, note]);
        this.uploading.set(false);
        this.toastService.success('Session note added');
      },
      error: () => {
        this.uploading.set(false);
        this.toastService.error('Failed to add session note');
      }
    });
  }

  uploadFile(file: File, annotationType: string, annotationText: string, autoTranscribe = true): void {
    this.uploading.set(true);
    this.uploadProgress.set(0);
    const options = {
      annotation: annotationText || `Uploaded file: ${file.name}`,
      annotationType,
      autoTranscribe: annotationType === AnnotationType.Sketch ? false : autoTranscribe,
      onProgress: (progress: number) => this.uploadProgress.set(Math.round(progress))
    };
    this.uploadService.uploadSessionAnnotationFileInChunks(file, this.sessionId(), 1024 * 1024, options).subscribe({
      next: () => {
        this.uploading.set(false);
        this.uploadProgress.set(0);
        this.toastService.success('Session note added');
        this.loadNotes();
      },
      error: () => {
        this.uploading.set(false);
        this.uploadProgress.set(0);
        this.toastService.error('Failed to upload session note');
      }
    });
  }

  toggleScratch(note: SessionAnnotation): void {
    this.sessionAnnotationService.patchSessionAnnotation(note.id, {
      annotationData: { scratched: !note.scratched }
    }).subscribe({
      next: updated => this.replaceNote(updated),
      error: () => this.toastService.error('Failed to update session note')
    });
  }

  saveTranscription(note: SessionAnnotation, field: 'transcription' | 'translation', content: string): void {
    this.sessionAnnotationService.patchSessionAnnotation(note.id, {
      annotationData: { [field]: content }
    }).subscribe({
      next: updated => {
        this.replaceNote(updated);
        this.toastService.success(field === 'transcription' ? 'Transcription updated' : 'Translation updated');
      },
      error: () => this.toastService.error('Failed to save changes')
    });
  }

  async deleteNote(note: SessionAnnotation): Promise<void> {
    if (!this.canEdit()) {
      this.toastService.error(this.denied);
      return;
    }
    const confirmed = await this.confirmDialog.confirm({
      title: 'Delete session note',
      message: 'Delete this session note? This cannot be undone.',
      confirmLabel: 'Delete'
    });
    if (!confirmed) {
      return;
    }
    this.sessionAnnotationService.deleteSessionAnnotation(note.id).subscribe({
      next: () => {
        this.notes.update(notes => notes.filter(existing => existing.id !== note.id));
        this.toastService.success('Session note deleted');
      },
      error: () => this.toastService.error('Failed to delete session note')
    });
  }

  canTranscribe(note: SessionAnnotation): boolean {
    return MEDIA_TYPES.includes(note.annotationType || '') && !!note.fileUrl;
  }

  canRetranscribe(note: SessionAnnotation): boolean {
    return this.isStaff() || (this.canEdit() && !note.transcribed);
  }

  retranscribeTitle(note: SessionAnnotation): string {
    if (this.canRetranscribe(note)) {
      return note.transcribed ? 'Transcribe again' : 'Transcribe';
    }
    return this.canEdit() ? 'Only staff can transcribe a recording again' : this.denied;
  }

  retranscribe(note: SessionAnnotation): void {
    this.sessionAnnotationService.retriggerTranscription(note.id).subscribe({
      next: () => {
        if (note.annotation) {
          this.setTranscribing(note.annotation, true);
        }
        this.replaceNote({ ...note, transcribed: false, transcription: undefined, translation: undefined, language: undefined });
        this.toastService.info('Transcription queued');
      },
      error: () => this.toastService.error('Failed to queue transcription')
    });
  }

  isTranscribing(note: SessionAnnotation): boolean {
    return !!note.annotation && this.transcribing().has(note.annotation);
  }

  typeIcon(type: string | undefined): string {
    switch (type) {
      case AnnotationType.Image: return 'bi bi-image';
      case AnnotationType.Video: return 'bi bi-camera-video';
      case AnnotationType.Audio: return 'bi bi-mic';
      case AnnotationType.Sketch: return 'bi bi-pencil';
      case AnnotationType.File: return 'bi bi-file-earmark';
      default: return 'bi bi-chat-text';
    }
  }

  typeLabel(type: string | undefined): string {
    switch (type) {
      case AnnotationType.Image: return 'Image';
      case AnnotationType.Video: return 'Video';
      case AnnotationType.Audio: return 'Audio';
      case AnnotationType.Sketch: return 'Sketch';
      case AnnotationType.File: return 'File';
      default: return 'Text';
    }
  }

  private replaceNote(updated: SessionAnnotation): void {
    this.notes.update(notes => notes.map(note => note.id === updated.id ? updated : note));
  }

  private setTranscribing(annotationId: number, active: boolean): void {
    const next = new Set(this.transcribing());
    if (active) {
      next.add(annotationId);
    } else {
      next.delete(annotationId);
    }
    this.transcribing.set(next);
  }

  private refreshByAnnotationId(annotationId: number): void {
    const note = this.notes().find(existing => existing.annotation === annotationId);
    if (!note) {
      return;
    }
    this.sessionAnnotationService.getSessionAnnotation(note.id).subscribe({
      next: updated => this.replaceNote(updated)
    });
  }
}
