import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { BehaviorSubject, of } from 'rxjs';
import { AuthService, BackupReplayService, CUPCAKE_CORE_CONFIG, ToastService } from '@noatgnu/cupcake-core';
import { SidebarControl } from '../../../core/services/sidebar-control';
import { BackupReplayRequests } from './backup-replay-requests';

describe('BackupReplayRequests', () => {
  let fixture: ComponentFixture<BackupReplayRequests>;
  let service: jasmine.SpyObj<BackupReplayService>;

  const pending = {
    id: 3,
    requester: 2,
    requesterUsername: 'jane.doe',
    sourceUsername: 'john.doe',
    sourceUserId: 9,
    backupCreatedAt: '2026-12-01T10:00:00Z',
    operationIds: ['a', 'b'],
    operationSummary: { createSession: 1, createTextAnnotation: 1 },
    reason: 'Colleague left',
    status: 'pending' as const,
    decidedBy: null,
    decidedByUsername: null,
    decidedAt: null,
    decisionNote: '',
    expiresAt: null,
    usedAt: null,
    createdAt: '2026-12-15T09:00:00Z'
  };

  beforeEach(async () => {
    service = jasmine.createSpyObj('BackupReplayService', ['listRequests', 'approve', 'deny']);
    service.listRequests.and.returnValue(of({ count: 1, next: null, previous: null, results: [pending] }));
    service.approve.and.returnValue(of({ ...pending, status: 'approved' as const }));

    await TestBed.configureTestingModule({
      imports: [BackupReplayRequests],
      providers: [
        provideRouter([]),
        { provide: BackupReplayService, useValue: service },
        { provide: ToastService, useValue: jasmine.createSpyObj('ToastService', ['success', 'error']) },
        { provide: CUPCAKE_CORE_CONFIG, useValue: { apiUrl: 'https://api.test.com', siteName: 'Test' } },
        { provide: AuthService, useValue: { currentUser$: new BehaviorSubject<any>({ isStaff: true }), currentUser: () => ({ isStaff: true }) } },
        { provide: SidebarControl, useValue: jasmine.createSpyObj('SidebarControl', ['toggle']) }
      ]
    }).compileComponents();

    fixture = TestBed.createComponent(BackupReplayRequests);
    fixture.detectChanges();
  });

  it('loads pending requests and shows who asked for what', () => {
    expect(service.listRequests).toHaveBeenCalledWith({ status: 'pending', limit: 100 });
    const card: HTMLElement = fixture.nativeElement.querySelector('[data-testid="replay-request-3"]');
    expect(card.textContent).toContain('jane.doe');
    expect(card.textContent).toContain('john.doe');
    expect(card.textContent).toContain('createSession: 1');
  });

  it('approves with the typed note and removes the request from the pending list', () => {
    fixture.componentInstance.setNote(3, 'Checked with the lab');
    fixture.componentInstance.decide(pending, true);
    fixture.detectChanges();

    expect(service.approve).toHaveBeenCalledWith(3, 'Checked with the lab');
    expect(fixture.nativeElement.querySelector('[data-testid="no-replay-requests"]')).not.toBeNull();
  });
});
