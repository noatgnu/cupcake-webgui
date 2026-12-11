import { ChangeDetectionStrategy, Component, inject, input, model, OnInit, signal } from '@angular/core';
import { Project, ProjectService } from '@noatgnu/cupcake-red-velvet';

@Component({
  selector: 'app-project-picker',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <fieldset class="mb-3" [disabled]="disabled()">
      <legend class="form-label fs-6">{{ multiple() ? 'Projects' : 'Project' }}</legend>
      @if (!multiple()) {
        <label class="form-check">
          <input type="radio" class="form-check-input" [checked]="selectedIds().length === 0" (change)="selectedIds.set([])">
          No project
        </label>
      }
      @for (project of projects(); track project.id) {
        <label class="form-check">
          <input class="form-check-input" [type]="multiple() ? 'checkbox' : 'radio'"
                 [checked]="selectedIds().includes(project.id)" (change)="select(project.id)">
          {{ project.projectName }}
        </label>
      }
      @if (loading()) {
        <p class="text-body-secondary mb-0" role="status">Loading projects…</p>
      } @else if (failed()) {
        <button type="button" class="btn btn-link p-0" (click)="loadMore()">Retry loading projects</button>
      } @else if (hasMore()) {
        <button type="button" class="btn btn-link p-0" (click)="loadMore()">Load more projects</button>
      } @else if (!projects().length) {
        <p class="text-body-secondary mb-0">No projects available</p>
      }
    </fieldset>
  `
})
export class ProjectPicker implements OnInit {
  private projectService = inject(ProjectService);

  selectedIds = model<number[]>([]);
  multiple = input(false);
  disabled = input(false);
  projects = signal<Project[]>([]);
  loading = signal(false);
  failed = signal(false);
  hasMore = signal(false);

  ngOnInit(): void {
    this.loadMore();
  }

  select(id: number): void {
    this.selectedIds.update(ids => this.multiple()
      ? ids.includes(id) ? ids.filter(projectId => projectId !== id) : [...ids, id]
      : [id]);
  }

  loadMore(): void {
    if (this.loading()) return;
    this.loading.set(true);
    this.failed.set(false);
    this.projectService.getProjects({ limit: 25, offset: this.projects().length }).subscribe({
      next: response => {
        this.projects.update(projects => [...projects, ...response.results]);
        this.hasMore.set(Boolean(response.next));
        this.loading.set(false);
      },
      error: () => {
        this.failed.set(true);
        this.loading.set(false);
      }
    });
  }
}
