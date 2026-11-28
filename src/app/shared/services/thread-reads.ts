import { Service, signal } from '@angular/core';

/**
 * Announces when the current user has read a message thread, so unread counts shown elsewhere reload.
 */
@Service()
export class ThreadReads {
  readonly version = signal(0);

  /**
   * Record that a thread was read.
   */
  read(): void {
    this.version.update(value => value + 1);
  }
}
