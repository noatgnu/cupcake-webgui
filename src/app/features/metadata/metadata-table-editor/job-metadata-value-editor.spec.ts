import { Component, EventEmitter, Input, Output, signal } from '@angular/core';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { FormControl, FormGroup } from '@angular/forms';
import { CUPCAKE_CORE_CONFIG } from '@noatgnu/cupcake-core';
import { MetadataValueEditConfig, MetadataValueEditModal, MetadataValueSuggestionGroup } from '@noatgnu/cupcake-vanilla';
import { JobMetadataValueEditor } from './job-metadata-value-editor';

@Component({
  selector: 'ccv-metadata-value-edit-modal',
  template: `<p>Existing value editor</p>
    @for (group of suggestionGroups(); track group.label) {
      <h3>{{ group.label }}</h3>
      @for (value of group.values; track value) {
        <button type="button" (click)="applySuggestedValue(value)">{{ value }}</button>
      }
    }`
})
class EditorStub {
  @Input() config!: MetadataValueEditConfig;
  @Output() valueSaved = new EventEmitter<string>();
  readonly editForm = new FormGroup({ value: new FormControl('') });
  readonly suggestionGroups = signal<readonly MetadataValueSuggestionGroup[]>([]);
  applySuggestedValue(value: string): void {
    this.editForm.get('value')?.setValue(value);
  }
}

describe('JobMetadataValueEditor', () => {
  it('renders before history arrives and prefills without emitting a save', () => {
    TestBed.configureTestingModule({
      imports: [JobMetadataValueEditor],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: CUPCAKE_CORE_CONFIG, useValue: { apiUrl: '/api/v1' } }
      ]
    }).overrideComponent(JobMetadataValueEditor, {
      remove: { imports: [MetadataValueEditModal] },
      add: { imports: [EditorStub] }
    });

    const fixture = TestBed.createComponent(JobMetadataValueEditor);
    const component = fixture.componentInstance;
    component.config = { columnName: 'organism' } as MetadataValueEditConfig;
    component.jobId = 42;
    const save = spyOn(component.valueSaved, 'emit');
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Existing value editor');
    expect(fixture.nativeElement.textContent).toContain('Loading project suggestions');

    const http = TestBed.inject(HttpTestingController);
    const request = http.expectOne(request =>
      request.url === '/api/v1/instrument-jobs/project_column_values/' &&
      request.params.get('job_id') === '42' &&
      request.params.get('column_name') === 'organism'
    );
    request.flush({ values: ['Homo sapiens', 'Previous value'], session_annotation_values: ['Homo sapiens'] });
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).not.toContain('Loading project suggestions');
    expect(component.editor.suggestionGroups()).toEqual([
      { label: 'Project Session Annotations', values: ['Homo sapiens'] },
      { label: 'Project History', values: ['Previous value'] }
    ]);
    const buttons = Array.from(fixture.nativeElement.querySelectorAll('button') as NodeListOf<HTMLButtonElement>);
    expect(buttons.map(button => button.textContent?.trim())).toEqual(['Homo sapiens', 'Previous value']);
    buttons[0].click();

    expect(component.editor.editForm.get('value')?.value).toBe('Homo sapiens');
    expect(save).not.toHaveBeenCalled();
    http.verify();
  });
});
