import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { DictationTerms } from '../../../shared/components/dictation-terms/dictation-terms';

@Component({
  selector: 'app-dictation-terms-modal',
  imports: [DictationTerms],
  template: `
    <div class="modal-header">
      <h5 class="modal-title"><i class="bi bi-chat-square-text me-2"></i>Dictation terms</h5>
      <button type="button" class="btn-close" aria-label="Close" (click)="activeModal.close()"></button>
    </div>
    <div class="modal-body">
      <app-dictation-terms
        scope="protocol"
        [protocolId]="protocolId"
        [canAdd]="canEdit"
        footer="Shared with everyone who can open this protocol and used first for dictated notes and recording transcriptions in its sessions, along with the reagent names from its steps.">
      </app-dictation-terms>
    </div>
    <div class="modal-footer">
      <button type="button" class="btn btn-primary" data-testid="dictation-terms-done" (click)="activeModal.close()">Done</button>
    </div>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class DictationTermsModal {
  activeModal = inject(NgbActiveModal);
  protocolId: number | null = null;
  canEdit = false;
}
