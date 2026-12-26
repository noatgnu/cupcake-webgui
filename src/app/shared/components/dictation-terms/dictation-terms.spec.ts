import { ComponentFixture, TestBed } from '@angular/core/testing';
import { HttpErrorResponse } from '@angular/common/http';
import { of, throwError } from 'rxjs';
import { ConfirmDialogService, ToastService } from '@noatgnu/cupcake-core';
import { TranscriptionTermService } from '@noatgnu/cupcake-red-velvet';
import type { TranscriptionTerm } from '@noatgnu/cupcake-red-velvet';
import { DictationTerms } from './dictation-terms';

function term(overrides: Partial<TranscriptionTerm>): TranscriptionTerm {
  return {
    id: 1, text: 'RAB8A', spokenForm: 'rab eight A', scope: 'protocol', project: null, protocol: 43,
    owner: 5, ownerUsername: 'alex', canEdit: true, createdAt: '', updatedAt: '', ...overrides
  } as TranscriptionTerm;
}

describe('DictationTerms', () => {
  let fixture: ComponentFixture<DictationTerms>;
  let component: DictationTerms;
  let service: jasmine.SpyObj<TranscriptionTermService>;
  let toast: jasmine.SpyObj<ToastService>;
  let confirmDialog: jasmine.SpyObj<ConfirmDialogService>;

  function create(inputs: Record<string, unknown>): void {
    fixture = TestBed.createComponent(DictationTerms);
    component = fixture.componentInstance;
    for (const [name, value] of Object.entries(inputs)) {
      fixture.componentRef.setInput(name, value);
    }
    fixture.detectChanges();
  }

  beforeEach(async () => {
    service = jasmine.createSpyObj('TranscriptionTermService', [
      'getTranscriptionTerms', 'createTranscriptionTerm', 'updateTranscriptionTerm', 'deleteTranscriptionTerm'
    ]);
    service.getTranscriptionTerms.and.returnValue(of({ count: 2, results: [term({}), term({ id: 2, text: 'Superdex 75', spokenForm: '', canEdit: false, ownerUsername: 'sam' })] }));
    toast = jasmine.createSpyObj('ToastService', ['success', 'error', 'info']);
    confirmDialog = jasmine.createSpyObj('ConfirmDialogService', ['confirm']);

    await TestBed.configureTestingModule({
      imports: [DictationTerms],
      providers: [
        { provide: TranscriptionTermService, useValue: service },
        { provide: ToastService, useValue: toast },
        { provide: ConfirmDialogService, useValue: confirmDialog }
      ]
    }).compileComponents();
  });

  it('loads the protocol terms and shows who added them', () => {
    create({ scope: 'protocol', protocolId: 43 });

    expect(service.getTranscriptionTerms).toHaveBeenCalledWith({ scope: 'protocol', project: undefined, protocol: 43, limit: 500, offset: 0 });
    const text = fixture.nativeElement.textContent;
    expect(text).toContain('RAB8A');
    expect(text).toContain('said as "rab eight A"');
    expect(text).toContain('Added by sam');
  });

  it('does not show who added personal terms', () => {
    create({ scope: 'global' });

    expect(service.getTranscriptionTerms).toHaveBeenCalledWith(jasmine.objectContaining({ scope: 'global', project: undefined, protocol: undefined }));
    expect(fixture.nativeElement.textContent).not.toContain('Added by');
  });

  it('waits for a project before loading its terms', () => {
    create({ scope: 'project' });
    expect(service.getTranscriptionTerms).not.toHaveBeenCalled();

    fixture.componentRef.setInput('projectId', 3);
    fixture.detectChanges();
    expect(service.getTranscriptionTerms).toHaveBeenCalledWith(jasmine.objectContaining({ scope: 'project', project: 3 }));
  });

  it('adds a term to the project', () => {
    create({ scope: 'project', projectId: 3 });
    service.createTranscriptionTerm.and.returnValue(of(term({ id: 9, text: 'HEK293', scope: 'project', project: 3, protocol: null })));
    component.newText.set('  HEK293 ');
    component.newSpokenForm.set('hek two nine three');

    component.addTerm();

    expect(service.createTranscriptionTerm).toHaveBeenCalledWith({
      text: 'HEK293', spokenForm: 'hek two nine three', scope: 'project', project: 3, protocol: null
    });
    expect(component.terms().map(t => t.id)).toEqual([1, 2, 9]);
    expect(component.newText()).toBe('');
  });

  it('refuses a term already in the list', () => {
    create({ scope: 'protocol', protocolId: 43 });
    component.newText.set('rab8a');

    component.addTerm();

    expect(service.createTranscriptionTerm).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith('"rab8a" is already in this list');
  });

  it('explains when the server refuses because of permissions', () => {
    create({ scope: 'project', projectId: 3 });
    service.createTranscriptionTerm.and.returnValue(throwError(() => new HttpErrorResponse({ status: 403 })));
    component.newText.set('HEK293');

    component.addTerm();

    expect(toast.error).toHaveBeenCalledWith('Only people who can edit this project can change its dictation terms');
  });

  it('hides the add form when the user cannot add', () => {
    create({ scope: 'protocol', protocolId: 43, canAdd: false });

    expect(fixture.nativeElement.querySelector('[data-testid=new-dictation-term]')).toBeNull();
  });

  it('lets people edit and remove only the terms they may change', () => {
    create({ scope: 'protocol', protocolId: 43 });
    const rows = fixture.nativeElement.querySelectorAll('[data-testid^=dictation-term-]');

    expect(rows[0].querySelector('[data-testid=edit-dictation-term]').disabled).toBeFalse();
    expect(rows[1].querySelector('[data-testid=edit-dictation-term]').disabled).toBeTrue();
    expect(rows[1].querySelector('[data-testid=remove-dictation-term]').disabled).toBeTrue();
  });

  it('saves an edited term', () => {
    create({ scope: 'protocol', protocolId: 43 });
    service.updateTranscriptionTerm.and.returnValue(of(term({ text: 'RAB8B', spokenForm: '' })));
    component.startEdit(component.terms()[0]);
    component.editText.set('RAB8B');
    component.editSpokenForm.set(' ');

    component.saveEdit(component.terms()[0]);

    expect(service.updateTranscriptionTerm).toHaveBeenCalledWith(1, { text: 'RAB8B', spokenForm: '' });
    expect(component.terms()[0].text).toBe('RAB8B');
    expect(component.editingId()).toBeNull();
  });

  it('removes a term only after confirmation', async () => {
    create({ scope: 'protocol', protocolId: 43 });
    confirmDialog.confirm.and.returnValue(Promise.resolve(false));
    await component.removeTerm(component.terms()[0]);
    expect(service.deleteTranscriptionTerm).not.toHaveBeenCalled();

    confirmDialog.confirm.and.returnValue(Promise.resolve(true));
    service.deleteTranscriptionTerm.and.returnValue(of(undefined));
    await component.removeTerm(component.terms()[0]);
    expect(component.terms().map(t => t.id)).toEqual([2]);
  });
});
