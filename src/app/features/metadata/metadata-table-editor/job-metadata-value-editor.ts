import {
  ChangeDetectionStrategy, Component, DestroyRef, EventEmitter, inject, OnInit, signal, ViewChild,
  ViewEncapsulation
} from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { CUPCAKE_CORE_CONFIG } from '@noatgnu/cupcake-core';
import { MetadataValueEditConfig, MetadataValueEditModal, MetadataValueSuggestionGroup } from '@noatgnu/cupcake-vanilla';

interface ProjectColumnHistory {
  values: string[];
  session_annotation_values?: string[];
}

@Component({
  selector: 'app-job-metadata-value-editor',
  imports: [MetadataValueEditModal],
  changeDetection: ChangeDetectionStrategy.OnPush,
  encapsulation: ViewEncapsulation.None,
  styles: [`
    app-job-metadata-value-editor { display: flex; flex-direction: column; }
    app-job-metadata-value-editor > ccv-metadata-value-edit-modal { display: contents; }
    app-job-metadata-value-editor > ccv-metadata-value-edit-modal > .modal-footer { order: 1; }
  `],
  template: `
    <ccv-metadata-value-edit-modal #editor [config]="config" (valueSaved)="valueSaved.emit($event)" />
    @if (loading()) {
      <p class="px-3 pb-3 text-body-secondary mb-0" role="status">Loading project suggestions…</p>
    }
  `
})
export class JobMetadataValueEditor implements OnInit {
  private http = inject(HttpClient);
  private coreConfig = inject(CUPCAKE_CORE_CONFIG);
  private destroyRef = inject(DestroyRef);

  @ViewChild('editor', { static: true }) editor!: MetadataValueEditModal;
  config!: MetadataValueEditConfig;
  jobId!: number;
  readonly valueSaved = new EventEmitter<string | { value: string; sampleIndices: number[] }>();
  readonly loading = signal(true);

  ngOnInit(): void {
    this.http.get<ProjectColumnHistory>(
      `${this.coreConfig.apiUrl.replace(/\/$/, '')}/instrument-jobs/project_column_values/`,
      { params: { job_id: this.jobId, column_name: this.config.columnName } }
    ).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: response => {
        const annotations = [...new Set(response.session_annotation_values ?? [])];
        const history = response.values.filter(value => !annotations.includes(value));
        const groups: MetadataValueSuggestionGroup[] = [
          { label: 'Project Session Annotations', values: annotations },
          { label: 'Project History', values: history }
        ];
        this.editor.suggestionGroups.set(groups.filter(group => group.values.length > 0));
        this.loading.set(false);
      },
      error: () => this.loading.set(false)
    });
  }

  onClose(): void {
    this.editor.onClose();
  }
}
