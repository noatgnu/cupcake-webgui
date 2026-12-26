import { ComponentFixture, TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { Subject, of } from 'rxjs';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { AuthService, ConfirmDialogService, ToastService } from '@noatgnu/cupcake-core';
import { AnnotationChunkedUploadService, CCRVNotificationWebSocketService, SessionAnnotationService } from '@noatgnu/cupcake-red-velvet';
import type { SessionAnnotation } from '@noatgnu/cupcake-red-velvet';
import { SessionNotesPanel } from './session-notes-panel';

function note(overrides: Partial<SessionAnnotation>): SessionAnnotation {
  return { id: 1, session: 48, annotation: 100, annotationType: 'text', annotationText: 'Fridge was at 6 °C', order: 0, ...overrides } as SessionAnnotation;
}

describe('SessionNotesPanel', () => {
  let fixture: ComponentFixture<SessionNotesPanel>;
  let component: SessionNotesPanel;
  let notesService: jasmine.SpyObj<SessionAnnotationService>;
  let uploadService: jasmine.SpyObj<AnnotationChunkedUploadService>;
  let modal: jasmine.SpyObj<NgbModal>;
  let confirmDialog: jasmine.SpyObj<ConfirmDialogService>;
  let completed: Subject<any>;
  let currentUser: ReturnType<typeof signal<any>>;
  const recording = note({ id: 2, annotation: 200, annotationType: 'audio', annotationText: 'Voice memo', fileUrl: '/media/memo.m4a', transcribed: true, transcription: 'WEBVTT' });

  beforeEach(async () => {
    notesService = jasmine.createSpyObj('SessionAnnotationService', [
      'getSessionAnnotations', 'getSessionAnnotation', 'createSessionAnnotation', 'patchSessionAnnotation', 'deleteSessionAnnotation', 'retriggerTranscription'
    ]);
    notesService.getSessionAnnotations.and.returnValue(of({ count: 2, results: [note({}), recording] }));
    uploadService = jasmine.createSpyObj('AnnotationChunkedUploadService', ['uploadSessionAnnotationFileInChunks']);
    modal = jasmine.createSpyObj('NgbModal', ['open']);
    confirmDialog = jasmine.createSpyObj('ConfirmDialogService', ['confirm']);
    completed = new Subject<any>();
    currentUser = signal<any>({ id: 5, isStaff: false, isSuperuser: false });

    await TestBed.configureTestingModule({
      imports: [SessionNotesPanel],
      providers: [
        { provide: SessionAnnotationService, useValue: notesService },
        { provide: AnnotationChunkedUploadService, useValue: uploadService },
        { provide: NgbModal, useValue: modal },
        { provide: ConfirmDialogService, useValue: confirmDialog },
        { provide: ToastService, useValue: jasmine.createSpyObj('ToastService', ['success', 'error', 'info']) },
        { provide: AuthService, useValue: { currentUser } },
        {
          provide: CCRVNotificationWebSocketService,
          useValue: {
            transcriptionStarted$: new Subject<any>(),
            transcriptionCompleted$: completed,
            transcriptionFailed$: new Subject<any>()
          }
        }
      ]
    }).compileComponents();

    fixture = TestBed.createComponent(SessionNotesPanel);
    component = fixture.componentInstance;
    fixture.componentRef.setInput('sessionId', 48);
    fixture.componentRef.setInput('canEdit', true);
    fixture.detectChanges();
  });

  it('loads every note for the session', () => {
    expect(notesService.getSessionAnnotations).toHaveBeenCalledWith({ session: 48, ordering: 'created_at', limit: 500, offset: 0 });
    const shown = fixture.nativeElement.querySelectorAll('[data-testid^="session-note-"]');
    expect(Array.from(shown).filter((el: any) => /^session-note-\d+$/.test(el.dataset.testid)).length).toBe(2);
    expect(fixture.nativeElement.textContent).toContain('Fridge was at 6 °C');
  });

  it('opens the add dialog without the step-only modes', async () => {
    const instance: any = {};
    modal.open.and.returnValue({ componentInstance: instance, result: Promise.resolve(undefined) } as any);

    component.openAddModal();
    await Promise.resolve();

    expect(instance.allowStepModes).toBeFalse();
  });

  it('saves a text note to the session', () => {
    notesService.createSessionAnnotation.and.returnValue(of(note({ id: 3, annotationText: 'Power cut at 14:00' })));

    component.saveText('Power cut at 14:00');

    expect(notesService.createSessionAnnotation).toHaveBeenCalledWith({
      session: 48,
      annotationData: { annotation: 'Power cut at 14:00', annotationType: 'text' }
    });
    expect(component.notes().map(n => n.id)).toEqual([1, 2, 3]);
  });

  it('uploads a recording with the transcription choice', () => {
    uploadService.uploadSessionAnnotationFileInChunks.and.returnValue(of({} as any));
    const file = new File(['a'], 'memo.m4a', { type: 'audio/mp4' });

    component.uploadFile(file, 'audio', '', false);

    const [sentFile, sessionId, , options] = uploadService.uploadSessionAnnotationFileInChunks.calls.mostRecent().args;
    expect(sentFile).toBe(file);
    expect(sessionId).toBe(48);
    expect(options).toEqual(jasmine.objectContaining({ annotationType: 'audio', autoTranscribe: false, annotation: 'Uploaded file: memo.m4a' }));
  });

  it('scratches a note', () => {
    notesService.patchSessionAnnotation.and.returnValue(of(note({ scratched: true })));

    component.toggleScratch(note({}));

    expect(notesService.patchSessionAnnotation).toHaveBeenCalledWith(1, { annotationData: { scratched: true } });
    expect(component.notes()[0].scratched).toBeTrue();
  });

  it('hides scratched notes when asked', () => {
    component.notes.set([note({ scratched: true }), recording]);
    component.hideScratched.set(true);

    expect(component.visibleNotes().map(n => n.id)).toEqual([2]);
  });

  it('deletes a note only after confirmation', async () => {
    confirmDialog.confirm.and.returnValue(Promise.resolve(false));
    await component.deleteNote(note({}));
    expect(notesService.deleteSessionAnnotation).not.toHaveBeenCalled();

    confirmDialog.confirm.and.returnValue(Promise.resolve(true));
    notesService.deleteSessionAnnotation.and.returnValue(of(undefined));
    await component.deleteNote(note({}));
    expect(component.notes().map(n => n.id)).toEqual([2]);
  });

  it('lets only staff transcribe a recording again', () => {
    expect(component.canTranscribe(recording)).toBeTrue();
    expect(component.canTranscribe(note({}))).toBeFalse();
    expect(component.canRetranscribe(recording)).toBeFalse();
    expect(component.canRetranscribe({ ...recording, transcribed: false })).toBeTrue();

    currentUser.set({ id: 9, isStaff: true, isSuperuser: false });
    expect(component.canRetranscribe(recording)).toBeTrue();
  });

  it('queues a transcription and shows the result when it finishes', () => {
    currentUser.set({ id: 9, isStaff: true, isSuperuser: false });
    notesService.retriggerTranscription.and.returnValue(of({ message: 'queued', annotationId: 200 }));

    component.retranscribe(recording);

    expect(notesService.retriggerTranscription).toHaveBeenCalledWith(2);
    expect(component.isTranscribing(component.notes()[1])).toBeTrue();
    expect(component.notes()[1].transcription).toBeUndefined();

    notesService.getSessionAnnotation.and.returnValue(of({ ...recording, transcription: 'WEBVTT\n\nnew' }));
    completed.next({ annotation_id: 200 });

    expect(component.isTranscribing(component.notes()[1])).toBeFalse();
    expect(component.notes()[1].transcription).toBe('WEBVTT\n\nnew');
  });
});
