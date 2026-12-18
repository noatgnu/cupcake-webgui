import { Directive, ElementRef, inject, output } from '@angular/core';

@Directive({
  selector: '[appDialogKeys]',
  standalone: true,
  host: {
    '(document:keydown)': 'onKeydown($event)',
  },
})
export class DialogKeysDirective {
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  readonly dismiss = output<void>();

  onKeydown(event: KeyboardEvent): void {
    if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey) {
      return;
    }
    const target = event.target as HTMLElement | null;
    if (event.key === 'Enter') {
      if (target?.closest('textarea, select, button, a, [contenteditable="true"]')) {
        return;
      }
      const accept = this.host.nativeElement.querySelector<HTMLButtonElement>('.panel-footer .btn-primary');
      if (accept && !accept.disabled) {
        event.preventDefault();
        accept.click();
      }
    } else if (event.key === 'Escape') {
      const cancel = this.host.nativeElement.querySelector<HTMLButtonElement>('[data-cancel]');
      event.preventDefault();
      if (cancel) {
        if (!cancel.disabled) {
          cancel.click();
        }
      } else {
        this.dismiss.emit();
      }
    }
  }
}
