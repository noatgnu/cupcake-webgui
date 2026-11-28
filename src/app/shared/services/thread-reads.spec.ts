import { TestBed } from '@angular/core/testing';
import { ThreadReads } from './thread-reads';

describe('ThreadReads', () => {
  let service: ThreadReads;

  beforeEach(() => {
    TestBed.configureTestingModule({});
    service = TestBed.inject(ThreadReads);
  });

  it('should be created', () => {
    expect(service).toBeTruthy();
  });

  it('changes its version each time a thread is read', () => {
    const before = service.version();
    service.read();
    service.read();
    expect(service.version()).toBe(before + 2);
  });
});
