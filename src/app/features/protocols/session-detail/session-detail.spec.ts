import { ComponentFixture, TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { Subject, of } from 'rxjs';
import { provideRouter } from '@angular/router';
import { provideHttpClient, withXhr } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { CUPCAKE_CORE_CONFIG, ToastService, AuthService, SiteConfigService, ThemeService } from '@noatgnu/cupcake-core';
import {
  SessionService, ProtocolService, ProtocolSectionService, ProtocolStepService,
  StepReagentService, StepAnnotationService, TimeKeeperService, AnnotationChunkedUploadService,
  CCRVNotificationWebSocketService, InstrumentUsageStepAnnotationService, TimeKeeperWebSocketService,
  StepVariationService, SessionAnnotationService
} from '@noatgnu/cupcake-red-velvet';
import { InstrumentUsageService, ReagentActionService, InstrumentService, ReagentService, ActionType } from '@noatgnu/cupcake-macaron';
import type { ReagentAction } from '@noatgnu/cupcake-macaron';
import { Websocket } from '@noatgnu/cupcake-vanilla';
import { SessionDetail } from './session-detail';

describe('SessionDetail', () => {
  let component: SessionDetail;
  let fixture: ComponentFixture<SessionDetail>;
  let timerEvents: Subject<any>;
  let mockStepVariationService: jasmine.SpyObj<StepVariationService>;

  beforeEach(async () => {
    const mockSessionService = jasmine.createSpyObj('SessionService', ['getSession', 'getSessions']);
    const mockProtocolService = jasmine.createSpyObj('ProtocolService', ['getProtocol', 'getProtocols']);
    const mockSectionService = jasmine.createSpyObj('ProtocolSectionService', ['getSections']);
    const mockStepService = jasmine.createSpyObj('ProtocolStepService', ['getProtocolStep', 'getProtocolSteps']);
    const mockStepReagentService = jasmine.createSpyObj('StepReagentService', ['getStepReagents', 'getReagentsByProtocol']);
    mockStepVariationService = jasmine.createSpyObj('StepVariationService', ['getStepVariations', 'createStepVariation']);
    const mockStepAnnotationService = jasmine.createSpyObj('StepAnnotationService', ['getStepAnnotations', 'retriggerTranscription']);
    const mockInstrumentUsageStepAnnotationService = jasmine.createSpyObj('InstrumentUsageStepAnnotationService', ['getLinks']);
    const mockInstrumentUsageService = jasmine.createSpyObj('InstrumentUsageService', ['getInstrumentUsage', 'createInstrumentUsage']);
    const mockInstrumentService = jasmine.createSpyObj('InstrumentService', ['getInstruments']);
    const mockReagentActionService = jasmine.createSpyObj('ReagentActionService', ['getReagentActions']);
    const mockReagentService = jasmine.createSpyObj('ReagentService', ['getReagents']);
    const mockTimeKeeperService = jasmine.createSpyObj('TimeKeeperService', ['getTimeKeepers', 'getTimeKeeper']);
    const mockAnnotationUploadService = jasmine.createSpyObj('AnnotationChunkedUploadService', ['uploadChunk']);
    const mockToastService = jasmine.createSpyObj('ToastService', ['success', 'error', 'info', 'show']);
    const mockModalService = jasmine.createSpyObj('NgbModal', ['open']);
    const mockSessionAnnotationService = jasmine.createSpyObj('SessionAnnotationService', ['getSessionAnnotations']);
    mockSessionAnnotationService.getSessionAnnotations.and.returnValue(of({ count: 0, results: [] }));

    const mockAuthService = jasmine.createSpyObj('AuthService', ['getAccessToken', 'logout'], {
      currentUser: signal(null)
    });
    mockAuthService.getAccessToken.and.returnValue(null);

    const mockSiteConfigService = jasmine.createSpyObj('SiteConfigService', ['getSiteConfig'], {
      siteConfig: signal({ uiFeaturesWithDefaults: {} })
    });

    const mockThemeService = jasmine.createSpyObj('ThemeService', ['toggleMode'], {
      isDark: signal(false)
    });

    const mockNotificationWs = jasmine.createSpyObj('CCRVNotificationWebSocketService', ['connect', 'disconnect'], {
      transcriptionStarted$: new Subject<any>().asObservable(),
      transcriptionCompleted$: new Subject<any>().asObservable(),
      transcriptionFailed$: new Subject<any>().asObservable()
    });

    timerEvents = new Subject<any>();
    const mockTimeKeeperWs = jasmine.createSpyObj('TimeKeeperWebSocketService', ['connect', 'disconnect'], {
      messages$: timerEvents.asObservable()
    });

    const mockCCVWsService = jasmine.createSpyObj('Websocket', ['connect', 'disconnect', 'filterMessages']);
    mockCCVWsService.filterMessages.and.returnValue(new Subject<any>().asObservable());

    await TestBed.configureTestingModule({
      imports: [SessionDetail],
      providers: [
        { provide: CUPCAKE_CORE_CONFIG, useValue: { apiUrl: 'http://localhost:8000' } },
        provideRouter([]),
        provideHttpClient(withXhr()),
        provideHttpClientTesting(),
        { provide: NgbModal, useValue: mockModalService },
        { provide: SessionService, useValue: mockSessionService },
        { provide: ProtocolService, useValue: mockProtocolService },
        { provide: ProtocolSectionService, useValue: mockSectionService },
        { provide: ProtocolStepService, useValue: mockStepService },
        { provide: StepReagentService, useValue: mockStepReagentService },
        { provide: StepVariationService, useValue: mockStepVariationService },
        { provide: StepAnnotationService, useValue: mockStepAnnotationService },
        { provide: SessionAnnotationService, useValue: mockSessionAnnotationService },
        { provide: InstrumentUsageStepAnnotationService, useValue: mockInstrumentUsageStepAnnotationService },
        { provide: InstrumentUsageService, useValue: mockInstrumentUsageService },
        { provide: InstrumentService, useValue: mockInstrumentService },
        { provide: ReagentActionService, useValue: mockReagentActionService },
        { provide: ReagentService, useValue: mockReagentService },
        { provide: TimeKeeperService, useValue: mockTimeKeeperService },
        { provide: AnnotationChunkedUploadService, useValue: mockAnnotationUploadService },
        { provide: ToastService, useValue: mockToastService },
        { provide: AuthService, useValue: mockAuthService },
        { provide: SiteConfigService, useValue: mockSiteConfigService },
        { provide: ThemeService, useValue: mockThemeService },
        { provide: CCRVNotificationWebSocketService, useValue: mockNotificationWs },
        { provide: TimeKeeperWebSocketService, useValue: mockTimeKeeperWs },
        { provide: Websocket, useValue: mockCCVWsService }
      ]
    }).compileComponents();

    fixture = TestBed.createComponent(SessionDetail);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  it('session signal starts as null', () => {
    expect(component.session()).toBeNull();
  });

  it('sections signal starts empty', () => {
    expect(component.sections()).toEqual([]);
  });

  it('loading signal starts as false', () => {
    expect(component.loading()).toBeFalse();
  });

  it('lists bookings under the step reagent they were made for, including alternatives', () => {
    spyOn(component as any, 'currentStep').and.returnValue({ id: 6 });
    const action = (id: number, reagent: number, stepReagent?: number) =>
      ({ id, reagent, quantity: 1, actionType: ActionType.RESERVE, stepReagent }) as ReagentAction;
    component.reagentActions.set(new Map([[6, [action(1, 100, 9), action(2, 200, 9), action(3, 100, 8), action(4, 100)]]]));
    component.storedReagentCache.set(new Map([[100, { reagent: 50 }], [200, { reagent: 70 }]]));

    const listed = component.getActionsForStepReagent({ id: 9, reagentId: 50 }).map(a => a.id);

    expect(listed).toEqual([1, 2, 4]);
  });

  it('reloads the session timers when a participant changes one of them', () => {
    component.session.set({ id: 3 } as any);
    const reload = spyOn(component, 'loadTimersFromBackend');
    component.setupTimerListeners();

    timerEvents.next({ type: 'timekeeper.started', timekeeperId: '1', sessionId: '3', startTime: '', timestamp: '' });
    timerEvents.next({ type: 'timekeeper.stopped', timekeeperId: '2', sessionId: '4', timestamp: '' });

    expect(reload).toHaveBeenCalledOnceWith(true);
  });

  it('ignores the echo of its own timer change and applies others right away', () => {
    component.session.set({ id: 3 } as any);
    const reload = spyOn(component, 'loadTimersFromBackend');
    component.timer.timeKeeper['5'] = { started: false, current: 590, previousStop: 590, duration: 600, startTime: 0 } as any;
    component.setupTimerListeners();

    timerEvents.next({ type: 'timekeeper.stopped', timekeeperId: '1', sessionId: '3', stepId: '5', duration: 590, timestamp: '' });
    expect(reload).not.toHaveBeenCalled();

    timerEvents.next({ type: 'timekeeper.started', timekeeperId: '1', sessionId: '3', stepId: '5', startTime: '', timestamp: '' });
    expect(reload).toHaveBeenCalledOnceWith(true);
  });

  it('shares annotation links through the session unique id', () => {
    const copy = spyOn(navigator.clipboard, 'writeText').and.returnValue(Promise.resolve());
    component.session.set({ id: 3, uniqueId: 'a1b2c3d4-0000-4000-8000-000000000000' } as any);

    component.shareAnnotation({ id: 7 } as any);

    expect(copy.calls.mostRecent().args[0]).toContain('/protocols/sessions/a1b2c3d4-0000-4000-8000-000000000000?annotationId=7');
  });

  it('keeps a reset when a live update sent before the server confirmed it arrives with the old time', () => {
    jasmine.clock().install();
    jasmine.clock().mockDate(new Date('2026-11-29T18:00:00Z'));
    try {
      const timeKeepers = TestBed.inject(TimeKeeperService) as any;
      const reset = new Subject<any>();
      const liveUpdate = new Subject<any>();
      timeKeepers.resetTimer = jasmine.createSpy('resetTimer').and.returnValue(reset.asObservable());
      timeKeepers.getTimeKeepersBySession = jasmine.createSpy('getTimeKeepersBySession').and.returnValue(liveUpdate.asObservable());
      component.session.set({ id: 3 } as any);
      component.sections.set([{ id: 1 } as any]);
      component.steps.set(new Map([[1, [{ id: 5, stepDuration: 600 } as any]]]));
      component.timer.timeKeeper['5'] = { started: false, current: 597.99, previousStop: 597.99, duration: 600, startTime: 0 } as any;
      component.timer.remoteTimeKeeper['5'] = { id: 1, step: 5 } as any;

      component.resetTimer(5);
      jasmine.clock().tick(20);
      component.loadTimersFromBackend(true);
      jasmine.clock().tick(20);
      reset.next({ timeKeeper: { id: 1, step: 5, started: false, currentDuration: 600 } });
      liveUpdate.next({ count: 1, results: [{ id: 1, step: 5, started: false, currentDuration: 597.99 }] });

      expect(component.timer.timeKeeper['5'].current).toBe(600);
    } finally {
      jasmine.clock().uninstall();
    }
  });

  it('loads the steps, step reagents and bookings of a session with one request each', () => {
    const steps = TestBed.inject(ProtocolStepService) as jasmine.SpyObj<ProtocolStepService>;
    const stepReagents = TestBed.inject(StepReagentService) as jasmine.SpyObj<StepReagentService>;
    const bookings = TestBed.inject(ReagentActionService) as jasmine.SpyObj<ReagentActionService>;
    steps.getProtocolSteps.and.returnValue(of({ count: 3, results: [
      { id: 5, stepSection: 1 }, { id: 6, stepSection: 1 }, { id: 7, stepSection: 2 }
    ] } as any));
    stepReagents.getReagentsByProtocol.and.returnValue(of({ count: 2, results: [{ id: 20, step: 5 }, { id: 21, step: 7 }] } as any));
    bookings.getReagentActions.and.returnValue(of({ count: 2, results: [{ id: 30, step: 6 }, { id: 31 }] } as any));
    ['initializeTimers', 'loadTimersFromBackend', 'loadStepAnnotations', 'loadSessionVariations'].forEach(name => spyOn(component as any, name));
    spyOn(component as any, 'loadStoredReagentMetadata');
    spyOn(component as any, 'loadStoredReagent');
    component.session.set({ id: 3 } as any);

    component.loadAllSteps([{ id: 1, protocol: 43 } as any, { id: 2, protocol: 43 } as any, { id: 4, protocol: 43 } as any]);

    expect(steps.getProtocolSteps).toHaveBeenCalledOnceWith({ protocol: 43, ordering: 'order', limit: 500, offset: 0 });
    expect(stepReagents.getReagentsByProtocol).toHaveBeenCalledOnceWith(43, 500, 0);
    expect(bookings.getReagentActions).toHaveBeenCalledOnceWith({ session: 3, limit: 500, offset: 0 });
    expect(component.steps().get(1)!.map(step => step.id)).toEqual([5, 6]);
    expect(component.steps().get(4)).toEqual([]);
    expect(component.stepReagents().get(7)!.map(reagent => reagent.id)).toEqual([21]);
    expect(component.reagentActions().get(6)!.map(action => action.id)).toEqual([30]);
  });

  describe('step variations', () => {
    const variation = (id: number, step: number, variationDuration = 600) =>
      ({ id, step, session: 3, variationDescription: `Change ${id}`, variationDuration }) as any;

    beforeEach(() => {
      (TestBed.inject(AuthService) as any).currentUser.set({ id: 1 });
      component.session.set({ id: 3, owner: 1 } as any);
      component.sections.set([{ id: 1 } as any]);
      component.steps.set(new Map([[1, [{ id: 5, stepDuration: 900 } as any, { id: 6 } as any]]]));
      component.currentStepIndex.set(0);
    });

    it('loads the session variations once and shows those of the current step', () => {
      mockStepVariationService.getStepVariations.and.returnValue(of({ count: 3, results: [variation(1, 5), variation(2, 6), variation(3, 5)] } as any));

      component.loadSessionVariations();

      expect(mockStepVariationService.getStepVariations).toHaveBeenCalledOnceWith({ session: 3, limit: 500, offset: 0 });
      expect(component.currentStepVariations().map(v => v.id)).toEqual([1, 3]);
      component.currentStepIndex.set(1);
      expect(component.currentStepVariations().map(v => v.id)).toEqual([2]);
    });

    it('starts a new variation from the step duration and saves it for this session', () => {
      mockStepVariationService.createStepVariation.and.returnValue(of(variation(4, 5, 5400)));

      component.openVariationForm();
      expect(component.variationDuration()).toBe(900);
      component.variationDescription.set('  Grown at 30 °C instead of 37 °C ');
      component.variationDuration.set(5400);
      component.saveVariation();

      expect(mockStepVariationService.createStepVariation).toHaveBeenCalledOnceWith({
        step: 5, session: 3, variationDescription: 'Grown at 30 °C instead of 37 °C', variationDuration: 5400
      });
      expect(component.currentStepVariations().map(v => v.id)).toEqual([4]);
      expect(component.variationFormOpen()).toBeFalse();
    });

    it('needs a description before saving', () => {
      component.openVariationForm();
      component.variationDescription.set('   ');

      expect(component.canSaveVariation()).toBeFalse();
      component.saveVariation();
      expect(mockStepVariationService.createStepVariation).not.toHaveBeenCalled();
    });

    it('closes the form when moving to another step so nothing is saved to the wrong step', () => {
      component.openVariationForm();
      component.variationDescription.set('Longer spin');

      component.currentStepIndex.set(1);
      component.saveVariation();

      expect(component.variationFormOpen()).toBeFalse();
      expect(mockStepVariationService.createStepVariation).not.toHaveBeenCalled();
    });

    it('does not save for someone who cannot edit the session', () => {
      component.session.set({ id: 3, owner: 2 } as any);
      component.openVariationForm();
      component.variationDescription.set('Longer spin');

      component.saveVariation();

      expect(mockStepVariationService.createStepVariation).not.toHaveBeenCalled();
    });
  });

  describe('transcribing a step recording again', () => {
    const recording = { id: 21, annotation: 210, annotationType: 'audio', fileUrl: '/media/a.m4a', transcribed: true, transcription: 'WEBVTT', order: 0 } as any;

    function signIn(user: any): void {
      (TestBed.inject(AuthService).currentUser as any).set(user);
    }

    it('offers it only for audio and video with a file', () => {
      expect(component.canTranscribeStepAnnotation(recording)).toBeTrue();
      expect(component.canTranscribeStepAnnotation({ ...recording, annotationType: 'image' })).toBeFalse();
      expect(component.canTranscribeStepAnnotation({ ...recording, fileUrl: undefined })).toBeFalse();
    });

    it('lets only staff transcribe a recording that already has a transcription', () => {
      component.session.set({ id: 48, owner: 5, editors: [] } as any);
      signIn({ id: 5, isStaff: false, isSuperuser: false });
      expect(component.canRetranscribeStepAnnotation(recording)).toBeFalse();
      expect(component.canRetranscribeStepAnnotation({ ...recording, transcribed: false })).toBeTrue();

      signIn({ id: 9, isStaff: true, isSuperuser: false });
      expect(component.canRetranscribeStepAnnotation(recording)).toBeTrue();
    });

    it('queues it and clears the old transcription', () => {
      const stepAnnotations = TestBed.inject(StepAnnotationService) as jasmine.SpyObj<StepAnnotationService>;
      stepAnnotations.retriggerTranscription.and.returnValue(of({ message: 'queued', annotationId: 210 }));
      component.stepAnnotations.set([recording]);

      component.retranscribeStepAnnotation(recording);

      expect(stepAnnotations.retriggerTranscription).toHaveBeenCalledWith(21);
      expect(component.stepAnnotations()[0].transcription).toBeUndefined();
      expect(component.isTranscribing(recording)).toBeTrue();
    });
  });
});
