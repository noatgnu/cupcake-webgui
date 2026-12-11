import { ChangeDetectionStrategy, Component, inject, Input, signal } from '@angular/core';

import { FormBuilder, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { SessionService } from '@noatgnu/cupcake-red-velvet';
import type { Session, ProtocolModel } from '@noatgnu/cupcake-red-velvet';
import { ProjectPicker } from '../../../shared/components/project-picker';
import { ToastService } from '@noatgnu/cupcake-core';
import { Router } from '@angular/router';

@Component({
  selector: 'app-session-create-modal',
  imports: [ReactiveFormsModule, ProjectPicker],
  templateUrl: './session-create-modal.html',
  styleUrl: './session-create-modal.scss',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class SessionCreateModal {
  private fb = inject(FormBuilder);
  private sessionService = inject(SessionService);
  private toastService = inject(ToastService);
  private router = inject(Router);
  activeModal = inject(NgbActiveModal);

  @Input() protocol!: ProtocolModel;

  sessionForm: FormGroup = this.fb.group({
    name: ['', Validators.required],
    enabled: [false]
  });

  saving = signal(false);
  projectIds = signal<number[]>([]);

  createSession(): void {
    if (!this.sessionForm.valid) {
      this.toastService.error('Please fill in required fields');
      return;
    }

    this.saving.set(true);
    const formValue = this.sessionForm.value;

    this.sessionService.createSession({
      name: formValue.name,
      enabled: formValue.enabled,
      protocols: [this.protocol.id],
      ...(this.projectIds().length ? { projects: this.projectIds() } : {})
    }).subscribe({
      next: (session: Session) => {
        this.toastService.success('Session created successfully');
        this.activeModal.close(session);
      },
      error: () => {
        this.toastService.error('Failed to create session');
        this.saving.set(false);
      }
    });
  }

  cancel(): void {
    this.activeModal.dismiss();
  }
}
