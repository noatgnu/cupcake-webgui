import { Component, inject, OnInit, signal, computed, OnDestroy, AfterViewInit, ViewChildren, QueryList, ElementRef, ChangeDetectionStrategy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { NgbModal, NgbDropdown, NgbDropdownToggle, NgbDropdownMenu, NgbDropdownItem } from '@ng-bootstrap/ng-bootstrap';
import { HttpClient } from '@angular/common/http';
import { SessionService, ProtocolService, ProtocolSectionService, ProtocolStepService, StepReagentService, StepAnnotationService, TimeKeeperService, AnnotationChunkedUploadService, CCRVNotificationWebSocketService, InstrumentUsageStepAnnotationService, TimeKeeperWebSocketService, StepVariationService } from '@noatgnu/cupcake-red-velvet';
import type { Session, ProtocolModel, ProtocolSection, ProtocolStep, StepReagent, StepVariation, StepAnnotation, TimeKeeper, TimeKeeperStartedEvent, TimeKeeperStoppedEvent, TimeKeeperUpdatedEvent, TranscriptionStartedEvent, TranscriptionCompletedEvent, TranscriptionFailedEvent } from '@noatgnu/cupcake-red-velvet';
import { InstrumentUsageService, InstrumentUsageCreateRequest, InstrumentUsage, ReagentActionService, ReagentAction, InstrumentService, ReagentService } from '@noatgnu/cupcake-macaron';
import { ToastService, AuthService, AnnotationType, AsyncTaskStatus, TaskType, SiteConfigService, ThemeService, ConfirmDialogService } from '@noatgnu/cupcake-core';
import { MetadataTable, MetadataColumn, Websocket as CCVWebSocketService } from '@noatgnu/cupcake-vanilla';
import { DurationFormatPipe } from '../../../shared/pipes/duration-format-pipe';
import { DurationInput } from '../../../shared/components/duration-input/duration-input';
import { StepTemplatePipe } from '../../../shared/pipes/step-template-pipe';
import { TimerService } from '../../../shared/services/timer';
import { AnnotationModal } from '../annotation-modal/annotation-modal';
import { SessionDateEditModal } from '../session-date-edit-modal/session-date-edit-modal';
import { ReagentBookingModal } from '../reagent-booking-modal/reagent-booking-modal';
import { WebvttEditor } from '../webvtt-editor/webvtt-editor';
import { SessionWebrtcPanel } from '../session-webrtc-panel/session-webrtc-panel';
import { SessionNotesPanel } from '../session-notes-panel/session-notes-panel';
import { PeerRole } from '@noatgnu/cupcake-mint-chocolate';
import { forkJoin, Subject } from 'rxjs';
import { filter, takeUntil } from 'rxjs/operators';
import { environment } from '../../../../environments/environment';
import { AccessUtils } from '../../../shared/utils/access.utils';
import { fetchAllPages } from '../../../shared/utils/fetch-all-pages';

interface CalculatorHistoryData {
  history: any[];
}

interface MolarityHistoryData {
  history: any[];
}

@Component({
  selector: 'app-session-detail',
  imports: [CommonModule, FormsModule, RouterLink, DurationFormatPipe, DurationInput, StepTemplatePipe, WebvttEditor, SessionWebrtcPanel, SessionNotesPanel, NgbDropdown, NgbDropdownToggle, NgbDropdownMenu, NgbDropdownItem],
  templateUrl: './session-detail.html',
  styleUrl: './session-detail.scss',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class SessionDetail implements OnInit, OnDestroy, AfterViewInit {
  @ViewChildren('sketchCanvas') sketchCanvases!: QueryList<ElementRef<HTMLCanvasElement>>;
  private route = inject(ActivatedRoute);
  private confirmDialog = inject(ConfirmDialogService);
  private router = inject(Router);
  private modalService = inject(NgbModal);
  private http = inject(HttpClient);
  private sessionService = inject(SessionService);
  private protocolService = inject(ProtocolService);
  private sectionService = inject(ProtocolSectionService);
  private stepService = inject(ProtocolStepService);
  private stepReagentService = inject(StepReagentService);
  private stepVariationService = inject(StepVariationService);
  private stepAnnotationService = inject(StepAnnotationService);
  private instrumentUsageStepAnnotationService = inject(InstrumentUsageStepAnnotationService);
  private instrumentUsageService = inject(InstrumentUsageService);
  private instrumentService = inject(InstrumentService);
  private reagentActionService = inject(ReagentActionService);
  private reagentService = inject(ReagentService);
  private timeKeeperService = inject(TimeKeeperService);
  private annotationUploadService = inject(AnnotationChunkedUploadService);
  private toastService = inject(ToastService);
  private authService = inject(AuthService);
  private siteConfigService = inject(SiteConfigService);
  private themeService = inject(ThemeService);
  private notificationWs = inject(CCRVNotificationWebSocketService);
  private timeKeeperWs = inject(TimeKeeperWebSocketService);
  private lastLocalTimerAction = 0;
  private ccvWsService = inject(CCVWebSocketService);
  public timer = inject(TimerService);

  private destroy$ = new Subject<void>();

  readonly Math = Math;
  readonly AnnotationType = AnnotationType;
  readonly PeerRole = PeerRole;

  siteConfig = this.siteConfigService.siteConfig;
  session = signal<Session | null>(null);
  protocols = signal<ProtocolModel[]>([]);
  selectedProtocolIndex = signal(0);
  useSketchColorCorrection = signal(true);

  webrtcRole = computed(() => {
    const currentSession = this.session();
    const currentUser = this.authService.currentUser();

    if (!currentSession || !currentUser) {
      return PeerRole.PARTICIPANT;
    }

    if (currentUser.isSuperuser || currentUser.isStaff) {
      return PeerRole.HOST;
    }

    if (currentSession.owner === currentUser.id) {
      return PeerRole.HOST;
    }

    if (currentSession.editors && currentSession.editors.includes(currentUser.id)) {
      return PeerRole.HOST;
    }

    return PeerRole.VIEWER;
  });
  sections = signal<ProtocolSection[]>([]);
  selectedSectionIndex = signal(0);
  steps = signal<Map<number, ProtocolStep[]>>(new Map());
  currentStepIndex = signal(0);
  stepReagents = signal<Map<number, StepReagent[]>>(new Map());
  reagentActions = signal<Map<number, ReagentAction[]>>(new Map());
  stepAnnotations = signal<StepAnnotation[]>([]);
  leftTab = signal<'sections' | 'notes'>('sections');
  sessionNotesCount = signal(0);
  currentAnnotationIndex = signal(0);
  annotationsLimit = signal(10);
  annotationsOffset = signal(0);
  annotationsTotal = signal(0);
  hideScratched = signal(false);
  annotationDisplayMode = signal<'single' | 'list'>('list');
  bookingDataCache = signal<Map<number, InstrumentUsage>>(new Map());
  metadataTableCache = signal<Map<number, MetadataTable>>(new Map());
  reagentMetadataCache = signal<Map<number, MetadataTable>>(new Map());
  storedReagentCache = signal<Map<number, any>>(new Map());
  mediaCurrentTimes = signal<Map<number, number>>(new Map());
  transcribingAnnotations = signal<Set<number>>(new Set());
  loadingBookings = signal<Set<number>>(new Set());
  loadingInstrumentMetadata = signal<Set<number>>(new Set());
  loadingReagentMetadata = signal<Set<number>>(new Set());

  loading = signal(false);
  loadingSections = signal(false);
  loadingSteps = signal(false);
  loadingAnnotations = signal(false);

  uploading = signal(false);
  uploadProgress = signal(0);

  showWebRTC = signal(false);

  webrtcFeatureEnabled = computed(() => {
    if (environment.isWails) {
      return false;
    }
    const config = this.siteConfig();
    return config?.uiFeaturesWithDefaults?.['showWebrtc'] !== false;
  });

  isSessionCompleted = computed(() => {
    const currentSession = this.session();
    if (!currentSession?.startedAt || !currentSession?.endedAt) {
      return false;
    }
    const endDate = new Date(currentSession.endedAt);
    const now = new Date();
    return endDate <= now;
  });

  transcriptionStatus = signal<Map<number, 'started' | 'completed' | 'failed'>>(new Map());
  transcriptionProgress = signal<Map<number, { percentage: number; description: string }>>(new Map());

  selectedProtocol = computed(() => {
    const index = this.selectedProtocolIndex();
    const protocolsList = this.protocols();
    return index >= 0 && index < protocolsList.length ? protocolsList[index] : null;
  });

  selectedSection = computed(() => {
    const index = this.selectedSectionIndex();
    const sectionsList = this.sections();
    return index >= 0 && index < sectionsList.length ? sectionsList[index] : null;
  });

  currentSectionSteps = computed(() => {
    const section = this.selectedSection();
    if (!section) return [];
    return this.steps().get(section.id) || [];
  });

  currentStepIndexInSection = computed(() => {
    const step = this.currentStep();
    const sectionSteps = this.currentSectionSteps();
    if (!step || sectionSteps.length === 0) return -1;
    return sectionSteps.findIndex(s => s.id === step.id);
  });

  allSteps = computed(() => {
    const sectionsList = this.sections();
    const stepsMap = this.steps();
    const allStepsArray: ProtocolStep[] = [];

    sectionsList.forEach(section => {
      const sectionSteps = stepsMap.get(section.id) || [];
      allStepsArray.push(...sectionSteps);
    });

    return allStepsArray;
  });

  currentStep = computed(() => {
    const steps = this.allSteps();
    const index = this.currentStepIndex();
    return index >= 0 && index < steps.length ? steps[index] : null;
  });

  currentStepReagents = computed(() => {
    const step = this.currentStep();
    if (!step) return [];
    return this.stepReagents().get(step.id) || [];
  });

  stepVariations = signal<Map<number, StepVariation[]>>(new Map());
  variationFormStepId = signal<number | null>(null);
  variationFormOpen = computed(() => {
    const step = this.currentStep();
    return !!step && this.variationFormStepId() === step.id;
  });
  variationDescription = signal('');
  variationDuration = signal(0);
  savingVariation = signal(false);

  currentStepVariations = computed(() => {
    const step = this.currentStep();
    if (!step) return [];
    return this.stepVariations().get(step.id) || [];
  });

  canSaveVariation = computed(() =>
    !this.savingVariation() && this.variationDescription().trim().length > 0 && this.variationDuration() >= 0
  );

  currentStepReagentActions = computed(() => {
    const step = this.currentStep();
    if (!step) return [];
    return this.reagentActions().get(step.id) || [];
  });

  currentStepAnnotations = computed(() => {
    const step = this.currentStep();
    if (!step) return [];
    return this.stepAnnotations().filter(sa => sa.step === step.id);
  });

  currentAnnotation = computed(() => {
    const stepAnns = this.currentStepAnnotations();
    const index = this.currentAnnotationIndex();
    if (stepAnns.length === 0 || index < 0 || index >= stepAnns.length) return null;
    return stepAnns[index];
  });

  currentAnnotationDetails = computed(() => {
    return this.currentAnnotation();
  });

  canEditSession = computed(() => AccessUtils.canChange(this.session(), this.authService.currentUser()));
  readonly denied = AccessUtils.OWNER_OR_EDITOR_ONLY;

  currentTranscriptionStatus = computed(() => {
    const ann = this.currentAnnotation();
    if (!ann || !ann.annotation) return null;
    return this.transcriptionStatus().get(ann.annotation) || null;
  });

  ngOnInit(): void {

    const id = this.route.snapshot.paramMap.get('id');

    if (!id) {
      this.toastService.error('Invalid session ID');
      this.router.navigate(['/protocols/sessions']);
      return;
    }

    const numericId = parseInt(id, 10);
    if (!isNaN(numericId)) {
      this.loadSession(numericId);
    } else {
      this.loadSessionByUniqueId(id);
    }

    this.connectToNotificationWebSocket();
    this.setupTranscriptionListeners();
    this.setupTimerListeners();

    const annotationId = this.route.snapshot.queryParamMap.get('annotationId');
    if (annotationId) {
      const numericAnnotationId = parseInt(annotationId, 10);
      if (!isNaN(numericAnnotationId)) {
        this.navigateToAnnotation(numericAnnotationId);
      }
    }
  }

  connectToNotificationWebSocket(): void {
    const token = this.authService.getAccessToken();
    if (token && environment.websocketUrl) {
      this.notificationWs.connect(environment.websocketUrl, token);
      this.timeKeeperWs.connect(environment.websocketUrl, token);
    }
  }

  /**
   * Reload this session's timers when a participant starts, stops or changes one of them.
   */
  setupTimerListeners(): void {
    this.timeKeeperWs.messages$
      .pipe(
        filter((event): event is TimeKeeperStartedEvent | TimeKeeperStoppedEvent | TimeKeeperUpdatedEvent =>
          (event.type === 'timekeeper.started' || event.type === 'timekeeper.stopped' || event.type === 'timekeeper.updated')
          && !!this.session()
          && String(event.sessionId) === String(this.session()!.id)
        ),
        filter(event => !this.timerAlreadyShows(event)),
        takeUntil(this.destroy$)
      )
      .subscribe(() => this.loadTimersFromBackend(true));
  }

  /**
   * Whether this page's timer for the event's step already shows the state the event reports.
   */
  timerAlreadyShows(event: TimeKeeperStartedEvent | TimeKeeperStoppedEvent | TimeKeeperUpdatedEvent): boolean {
    const local = event.stepId ? this.timer.timeKeeper[String(event.stepId)] : undefined;
    if (!local) {
      return false;
    }
    if (event.type === 'timekeeper.started') {
      return local.started;
    }
    if (event.type === 'timekeeper.stopped') {
      return !local.started;
    }
    const sameState = event.started === undefined || event.started === local.started;
    const sameDuration = event.duration === undefined || local.started || Math.abs(local.current - event.duration) <= 1;
    return sameState && sameDuration;
  }

  setupTranscriptionListeners(): void {
    this.notificationWs.transcriptionStarted$
      .pipe(takeUntil(this.destroy$))
      .subscribe(event => {
        const statusMap = new Map(this.transcriptionStatus());
        statusMap.set(event.annotation_id, 'started');
        this.transcriptionStatus.set(statusMap);

        const transcribing = this.transcribingAnnotations();
        transcribing.add(event.annotation_id);
        this.transcribingAnnotations.set(new Set(transcribing));

        this.toastService.info(`Transcription started for annotation`);
      });

    this.notificationWs.transcriptionCompleted$
      .pipe(takeUntil(this.destroy$))
      .subscribe(event => {
        const statusMap = new Map(this.transcriptionStatus());
        statusMap.set(event.annotation_id, 'completed');
        this.transcriptionStatus.set(statusMap);

        const transcribing = this.transcribingAnnotations();
        transcribing.delete(event.annotation_id);
        this.transcribingAnnotations.set(new Set(transcribing));

        const progress = this.transcriptionProgress();
        progress.delete(event.annotation_id);
        this.transcriptionProgress.set(new Map(progress));

        const message = event.has_translation
          ? `Transcription and translation completed`
          : `Transcription completed`;
        this.toastService.success(message);

        this.refreshAnnotationById(event.annotation_id);
      });

    this.notificationWs.transcriptionFailed$
      .pipe(takeUntil(this.destroy$))
      .subscribe(event => {
        const statusMap = new Map(this.transcriptionStatus());
        statusMap.set(event.annotation_id, 'failed');
        this.transcriptionStatus.set(statusMap);

        const transcribing = this.transcribingAnnotations();
        transcribing.delete(event.annotation_id);
        this.transcribingAnnotations.set(new Set(transcribing));

        const progress = this.transcriptionProgress();
        progress.delete(event.annotation_id);
        this.transcriptionProgress.set(new Map(progress));

        this.toastService.error(`Transcription failed: ${event.error}`);
      });

    this.ccvWsService.filterMessages('async_task.update')
      .pipe(takeUntil(this.destroy$))
      .subscribe(message => {
        this.handleAsyncTaskUpdate(message);
      });
  }

  private handleAsyncTaskUpdate(message: any): void {
    const task = message as AsyncTaskStatus;

    if (!task || !task.result || !task.result['annotation_id']) return;

    if (task.taskType !== TaskType.TRANSCRIBE_AUDIO && task.taskType !== TaskType.TRANSCRIBE_VIDEO) {
      return;
    }

    const annotationId = task.result['annotation_id'] as number;
    const stepAnns = this.stepAnnotations();
    const stepAnn = stepAnns.find(sa => sa.annotation === annotationId);

    if (stepAnn) {
      const progress = this.transcriptionProgress();
      progress.set(annotationId, {
        percentage: task.progressPercentage || 0,
        description: task.progressDescription || ''
      });
      this.transcriptionProgress.set(new Map(progress));
    }
  }

  refreshAnnotationById(annotationId: number): void {
    const stepAnns = this.stepAnnotations();
    const stepAnn = stepAnns.find(sa => sa.annotation === annotationId);

    if (stepAnn) {
      this.stepAnnotationService.getStepAnnotation(stepAnn.id).subscribe({
        next: (updatedStepAnnotation) => {
          const updated = stepAnns.map(sa =>
            sa.id === updatedStepAnnotation.id ? updatedStepAnnotation : sa
          );
          this.stepAnnotations.set(updated);
        },
        error: () => {
        }
      });
    }
  }

  navigateToAnnotation(stepAnnotationId: number): void {
    this.stepAnnotationService.getStepAnnotation(stepAnnotationId).subscribe({
      next: (annotation: StepAnnotation) => {
        this.stepService.getProtocolStep(annotation.step).subscribe({
          next: (step: ProtocolStep) => {
            const allStepsList = this.allSteps();
            const stepIndex = allStepsList.findIndex(s => s.id === step.id);

            if (stepIndex === -1) {
              this.toastService.error('This annotation belongs to a step not in this session');
              return;
            }

            this.updateSelectedSectionByStep(step);
            this.currentStepIndex.set(stepIndex);

            this.annotationDisplayMode.set('single');

            const params: any = {
              session: annotation.session,
              step: annotation.step,
              ordering: '-created_at'
            };

            if (this.hideScratched()) {
              params.scratched = false;
            }

            this.stepAnnotationService.getStepAnnotations(params).subscribe({
              next: (response) => {
                const index = response.results.findIndex(a => a.id === stepAnnotationId);
                if (index !== -1) {
                  this.annotationsOffset.set(index);
                  this.annotationsLimit.set(1);
                  this.loadStepAnnotations();
                } else {
                  this.toastService.error('Annotation not found in current filters');
                  this.annotationsOffset.set(0);
                  this.annotationsLimit.set(1);
                  this.loadStepAnnotations();
                }
              },
              error: (err: any) => {
                this.toastService.error('Failed to navigate to annotation');
                this.annotationsOffset.set(0);
                this.annotationsLimit.set(1);
                this.loadStepAnnotations();
              }
            });
          },
          error: (err: any) => {
            this.toastService.error('Failed to load step details');
          }
        });
      },
      error: (err: any) => {
        this.toastService.error('Failed to load annotation');
      }
    });
  }

  loadSession(id: number): void {
    this.loading.set(true);
    this.sessionService.getSession(id).subscribe({
      next: (session) => {
        this.session.set(session);
        if (session.protocols && session.protocols.length > 0) {
          this.loadProtocols(session.protocols);
        } else {
          this.loading.set(false);
          this.toastService.error('No protocols associated with this session');
        }
      },
      error: (err) => {
        this.toastService.error('Failed to load session');
        this.router.navigate(['/protocols/sessions']);
      }
    });
  }

  loadSessionByUniqueId(uniqueId: string): void {
    this.loading.set(true);
    this.sessionService.getSessions({ uniqueId: uniqueId, limit: 1 }).subscribe({
      next: (response) => {
        if (response.results.length > 0) {
          const session = response.results[0];
          this.session.set(session);
          if (session.protocols && session.protocols.length > 0) {
            this.loadProtocols(session.protocols);
          } else {
            this.loading.set(false);
            this.toastService.error('No protocols associated with this session');
          }
        } else {
          this.toastService.error('Session not found');
          this.router.navigate(['/protocols/sessions']);
          this.loading.set(false);
        }
      },
      error: (err) => {
        this.toastService.error('Failed to load session');
        this.router.navigate(['/protocols/sessions']);
        this.loading.set(false);
      }
    });
  }

  loadProtocols(protocolIds: number[]): void {
    const protocolRequests = protocolIds.map(id =>
      this.protocolService.getProtocol(id)
    );

    forkJoin(protocolRequests).subscribe({
      next: (protocols) => {
        const validProtocols = protocols.filter((p): p is ProtocolModel => p !== undefined);
        this.protocols.set(validProtocols);
        this.loading.set(false);

        if (validProtocols.length > 0) {
          this.selectProtocol(0);
        }
      },
      error: (err) => {
        this.toastService.error('Failed to load protocols');
        this.loading.set(false);
      }
    });
  }

  selectProtocol(index: number): void {
    this.selectedProtocolIndex.set(index);
    const protocol = this.protocols()[index];

    if (protocol) {
      this.loadSections(protocol.id);
    }
  }

  loadSections(protocolId: number): void {
    this.loadingSections.set(true);
    this.sectionService.getProtocolSections({ protocol: protocolId, ordering: 'order' }).subscribe({
      next: (response) => {
        this.sections.set(response.results);
        this.loadingSections.set(false);

        if (response.results.length > 0) {
          this.loadAllSteps(response.results);
        }
      },
      error: (err) => {
        this.toastService.error('Failed to load sections');
        this.loadingSections.set(false);
      }
    });
  }

  loadAllSteps(sections: ProtocolSection[]): void {
    this.loadingSteps.set(true);
    const protocolId = sections[0].protocol;

    fetchAllPages((limit, offset) =>
      this.stepService.getProtocolSteps({ protocol: protocolId, ordering: 'order', limit, offset })
    ).subscribe({
      next: (protocolSteps) => {
        const stepsMap = new Map<number, ProtocolStep[]>(sections.map(section => [section.id, []]));
        protocolSteps.forEach(step => {
          if (step.stepSection != null) {
            stepsMap.get(step.stepSection)?.push(step);
          }
        });
        this.loadProtocolStepReagents(protocolId);
        this.loadSessionReagentActions();
        this.steps.set(stepsMap);
        this.loadingSteps.set(false);
        this.currentStepIndex.set(0);

        const firstStep = this.currentStep();
        if (firstStep) {
          this.updateSelectedSectionByStep(firstStep);
        }

        this.initializeTimers();
        this.loadTimersFromBackend();
        this.loadStepAnnotations();
        this.loadSessionVariations();
      },
      error: (err) => {
        this.toastService.error('Failed to load steps');
        this.loadingSteps.set(false);
      }
    });
  }

  loadSessionVariations(): void {
    const sessionId = this.session()?.id;
    if (!sessionId) return;
    fetchAllPages((limit, offset) =>
      this.stepVariationService.getStepVariations({ session: sessionId, limit, offset })
    ).subscribe({
      next: (variations) => {
        this.stepVariations.set(this.groupByStep(variations));
      },
      error: () => {
        this.toastService.error('Failed to load step variations');
      }
    });
  }

  loadProtocolStepReagents(protocolId: number): void {
    fetchAllPages((limit, offset) => this.stepReagentService.getReagentsByProtocol(protocolId, limit, offset)).subscribe({
      next: (reagents) => {
        const reagentsMap = new Map(this.stepReagents());
        this.groupByStep(reagents).forEach((stepReagents, stepId) => reagentsMap.set(stepId, stepReagents));
        this.stepReagents.set(reagentsMap);
      },
      error: () => {
        this.toastService.error('Failed to load step reagents');
      }
    });
  }

  loadSessionReagentActions(): void {
    const sessionId = this.session()?.id;
    if (!sessionId) return;
    fetchAllPages((limit, offset) =>
      this.reagentActionService.getReagentActions({ session: sessionId, limit, offset })
    ).subscribe({
      next: (actions) => {
        this.reagentActions.set(this.groupByStep(actions.filter(action => action.step != null) as (ReagentAction & { step: number })[]));
        actions.forEach(action => {
          if (action.reagent) {
            this.loadStoredReagentMetadata(action.reagent);
            this.loadStoredReagent(action.reagent);
          }
        });
      },
      error: () => {
        this.toastService.error('Failed to load reagent bookings');
      }
    });
  }

  private groupByStep<T extends { step: number }>(items: T[]): Map<number, T[]> {
    const grouped = new Map<number, T[]>();
    items.forEach(item => grouped.set(item.step, [...(grouped.get(item.step) || []), item]));
    return grouped;
  }

  openVariationForm(): void {
    this.variationDescription.set('');
    this.variationDuration.set(this.currentStep()?.stepDuration || 0);
    this.variationFormStepId.set(this.currentStep()?.id ?? null);
  }

  closeVariationForm(): void {
    this.variationFormStepId.set(null);
  }

  saveVariation(): void {
    const step = this.currentStep();
    const sessionId = this.session()?.id;
    if (!step || !sessionId || !this.variationFormOpen() || !this.canSaveVariation()) return;
    if (!this.canEditSession()) {
      this.toastService.error(this.denied);
      return;
    }
    this.savingVariation.set(true);
    this.stepVariationService.createStepVariation({
      step: step.id,
      session: sessionId,
      variationDescription: this.variationDescription().trim(),
      variationDuration: this.variationDuration()
    }).subscribe({
      next: (variation) => {
        const variationsMap = new Map(this.stepVariations());
        variationsMap.set(variation.step, [...(variationsMap.get(variation.step) || []), variation]);
        this.stepVariations.set(variationsMap);
        this.savingVariation.set(false);
        this.variationFormStepId.set(null);
        this.toastService.success('Variation added');
      },
      error: () => {
        this.savingVariation.set(false);
        this.toastService.error('Failed to add variation');
      }
    });
  }

  loadReagentActions(stepId: number): void {
    const sessionId = this.session()?.id;
    if (!sessionId) return;

    this.reagentActionService.getReagentActions({ step: stepId, session: sessionId, limit: 100 }).subscribe({
      next: (response) => {
        const actionsMap = new Map(this.reagentActions());
        actionsMap.set(stepId, response.results);
        this.reagentActions.set(actionsMap);

        response.results.forEach(action => {
          if (action.reagent) {
            this.loadStoredReagentMetadata(action.reagent);
            this.loadStoredReagent(action.reagent);
          }
        });
      },
      error: () => {
      }
    });
  }

  openReagentBookingModal(stepReagent: StepReagent): void {
    const currentSession = this.session();
    const step = this.currentStep();
    if (!currentSession || !step) return;

    const modalRef = this.modalService.open(ReagentBookingModal, {
      size: 'lg',
      backdrop: 'static'
    });

    const reagentTemplateId = stepReagent.reagent?.id ?? stepReagent.reagentId;
    const booked = this.getActionsForStepReagent(stepReagent);
    const sameReagent = booked.filter(action => this.storedReagentCache().get(action.reagent)?.reagent === reagentTemplateId);

    modalRef.componentInstance.stepReagent = stepReagent;
    modalRef.componentInstance.sessionId = currentSession.id;
    modalRef.componentInstance.stepId = step.id;
    modalRef.componentInstance.alreadyBooked = sameReagent.reduce((total, action) => total + action.quantity, 0);
    modalRef.componentInstance.alternativeBookings = booked.length - sameReagent.length;

    modalRef.result.then(
      () => this.loadReagentActions(step.id),
      () => {}
    );
  }

  async deleteReagentAction(action: ReagentAction): Promise<void> {
    if (!action.isDeletable) {
      this.toastService.error('This reagent booking can no longer be deleted (outside deletion window)');
      return;
    }

    if (!(await this.confirmDialog.confirm({ title: 'Delete reagent booking', message: 'Are you sure you want to delete this reagent booking?', confirmLabel: 'Delete' }))) {
      return;
    }

    this.reagentActionService.deleteReagentAction(action.id).subscribe({
      next: () => {
        const step = this.currentStep();
        if (step) {
          this.loadReagentActions(step.id);
        }
        this.toastService.success('Reagent booking deleted');
      },
      error: (err) => {
        const errorMsg = err.error?.detail || err.error?.message || 'Failed to delete reagent booking';
        this.toastService.error(errorMsg);
      }
    });
  }

  updateSelectedSectionByStep(step: ProtocolStep): void {
    const sectionsList = this.sections();
    const stepSectionId = step.stepSection ?? null;
    const sectionIndex = sectionsList.findIndex(s => s.id === stepSectionId);
    if (sectionIndex >= 0) {
      this.selectedSectionIndex.set(sectionIndex);
    }
  }

  selectSection(index: number): void {
    this.selectedSectionIndex.set(index);
    const section = this.sections()[index];

    if (section) {
      const allStepsList = this.allSteps();
      const sectionSteps = this.steps().get(section.id) || [];
      if (sectionSteps.length > 0) {
        const firstStepOfSection = sectionSteps[0];
        const stepIndex = allStepsList.findIndex(s => s.id === firstStepOfSection.id);
        if (stepIndex >= 0) {
          this.currentStepIndex.set(stepIndex);
        }
      }
    }
  }

  nextStep(): void {
    const steps = this.allSteps();
    const currentIndex = this.currentStepIndex();

    if (currentIndex < steps.length - 1) {
      this.currentStepIndex.set(currentIndex + 1);
      const newStep = this.currentStep();
      if (newStep) {
        this.updateSelectedSectionByStep(newStep);
        this.currentAnnotationIndex.set(0);
      }
    }
  }

  previousStep(): void {
    const currentIndex = this.currentStepIndex();

    if (currentIndex > 0) {
      this.currentStepIndex.set(currentIndex - 1);
      const newStep = this.currentStep();
      if (newStep) {
        this.updateSelectedSectionByStep(newStep);
        this.currentAnnotationIndex.set(0);
      }
    }
  }

  backToList(): void {
    this.router.navigate(['/protocols/sessions']);
  }

  exportSessionHtml(): void {
    const sessionValue = this.session();
    if (!sessionValue?.id) {
      this.toastService.error('No session available to export');
      return;
    }

    this.toastService.info('Generating export URL...');
    this.sessionService.getExportUrl(sessionValue.id).subscribe({
      next: (response) => {
        if (response && response.downloadUrl) {
          const opened = window.open(response.downloadUrl, '_blank');
          if (!opened) {
            this.toastService.warning('Please allow popups to download the export');
          }
        } else {
          this.toastService.error('Invalid export URL response');
        }
      },
      error: (err) => {
        const errorMsg = err.error?.detail || err.error?.message || 'Failed to get export URL';
        this.toastService.error(errorMsg);
      }
    });
  }

  editSessionDates(): void {
    const currentSession = this.session();
    if (!currentSession) {
      this.toastService.error('No session available to edit');
      return;
    }

    const modalRef = this.modalService.open(SessionDateEditModal, {
      size: 'md',
      centered: true
    });
    const modalInstance = modalRef.componentInstance as any;
    modalInstance.session = currentSession;

    modalRef.result.then(
      (updatedSession: Session) => {
        this.session.set(updatedSession);
      },
      () => {}
    );
  }

  loadStepAnnotations(): void {
    const currentSession = this.session();
    if (!currentSession) return;

    this.loadingAnnotations.set(true);
    const params: any = {
      ordering: '-created_at',
      limit: this.annotationsLimit(),
      offset: this.annotationsOffset()
    };

    if (this.hideScratched()) {
      params.scratched = false;
    }

    this.stepAnnotationService.getAnnotationsForSession(currentSession.id, params).subscribe({
      next: (response) => {
        const allStepsList = this.allSteps();
        const validStepIds = new Set(allStepsList.map(s => s.id));

        const filteredResults = response.results.filter(annotation =>
          validStepIds.has(annotation.step)
        );

        const filteredCount = Math.floor(response.count * (filteredResults.length / Math.max(response.results.length, 1)));

        this.stepAnnotations.set(filteredResults);
        this.annotationsTotal.set(filteredCount);
        this.loadingAnnotations.set(false);
        this.currentAnnotationIndex.set(0);

        filteredResults.forEach(annotation => {
          if (annotation.annotationType === AnnotationType.Booking && annotation.instrumentUsageIds) {
            annotation.instrumentUsageIds.forEach(usageId => {
              this.loadBookingData(usageId);
            });
          }
        });
      },
      error: () => {
        this.loadingAnnotations.set(false);
      }
    });
  }

  toggleHideScratched(): void {
    this.hideScratched.update(v => !v);
    this.annotationsOffset.set(0);
    this.loadStepAnnotations();
  }

  nextAnnotationsPage(): void {
    const newOffset = this.annotationsOffset() + this.annotationsLimit();
    if (newOffset < this.annotationsTotal()) {
      this.annotationsOffset.set(newOffset);
      this.loadStepAnnotations();
    }
  }

  previousAnnotationsPage(): void {
    const newOffset = Math.max(0, this.annotationsOffset() - this.annotationsLimit());
    this.annotationsOffset.set(newOffset);
    this.loadStepAnnotations();
  }

  goToAnnotationsPage(page: number): void {
    const newOffset = (page - 1) * this.annotationsLimit();
    this.annotationsOffset.set(newOffset);
    this.loadStepAnnotations();
  }

  toggleAnnotationDisplayMode(): void {
    const newMode = this.annotationDisplayMode() === 'single' ? 'list' : 'single';
    this.annotationDisplayMode.set(newMode);
    if (newMode === 'single') {
      this.currentAnnotationIndex.set(0);
      this.annotationsLimit.set(1);
      this.annotationsOffset.set(0);
      this.loadStepAnnotations();
    } else {
      this.currentAnnotationIndex.set(0);
      this.annotationsLimit.set(10);
      this.annotationsOffset.set(0);
      this.loadStepAnnotations();
    }
  }

  nextAnnotation(): void {
    if (this.annotationDisplayMode() === 'single') {
      if (this.annotationsOffset() + 1 < this.annotationsTotal()) {
        this.annotationsOffset.set(this.annotationsOffset() + 1);
        this.loadStepAnnotations();
      }
    } else {
      const stepAnns = this.currentStepAnnotations();
      const currentIndex = this.currentAnnotationIndex();
      if (currentIndex < stepAnns.length - 1) {
        this.currentAnnotationIndex.set(currentIndex + 1);
      }
    }
  }

  previousAnnotation(): void {
    if (this.annotationDisplayMode() === 'single') {
      if (this.annotationsOffset() > 0) {
        this.annotationsOffset.set(this.annotationsOffset() - 1);
        this.loadStepAnnotations();
      }
    } else {
      const currentIndex = this.currentAnnotationIndex();
      if (currentIndex > 0) {
        this.currentAnnotationIndex.set(currentIndex - 1);
      }
    }
  }

  getAnnotationTypeLabel(type: string | undefined): string {
    if (!type) return 'Note';

    switch(type.toLowerCase()) {
      case 'image':
        return 'Image';
      case 'video':
        return 'Video';
      case 'audio':
        return 'Audio';
      case 'document':
        return 'Document';
      case 'text':
        return 'Text Note';
      default:
        return type;
    }
  }

  getAnnotationTypeIcon(type: string | undefined): string {
    if (!type) return 'bi-sticky';

    switch(type.toLowerCase()) {
      case 'image':
        return 'bi-image';
      case 'video':
        return 'bi-camera-video';
      case 'audio':
        return 'bi-mic';
      case 'document':
        return 'bi-file-earmark-text';
      case 'text':
        return 'bi-sticky';
      default:
        return 'bi-paperclip';
    }
  }

  initializeTimers(): void {
    const steps = this.allSteps();
    steps.forEach(step => {
      if (step.stepDuration) {
        this.timer.initializeTimer(step.id, step.stepDuration);
      }
    });
  }

  loadTimersFromBackend(liveUpdate = false): void {
    const currentSession = this.session();
    if (!currentSession) return;

    const requestedAt = Date.now();
    this.timeKeeperService.getTimeKeepersBySession(currentSession.id).subscribe({
      next: (response) => {
        if (liveUpdate && this.lastLocalTimerAction > requestedAt) {
          return;
        }
        response.results.forEach(tk => {
          if (tk.step) {
            const stepKey = tk.step.toString();
            this.timer.remoteTimeKeeper[stepKey] = tk;

            if (!this.timer.timeKeeper[stepKey]) {
              const step = this.allSteps().find(s => s.id === tk.step);
              if (step && step.stepDuration) {
                this.timer.initializeTimer(tk.step, step.stepDuration);
              }
            }

            if (this.timer.timeKeeper[stepKey]) {
              if (tk.started && tk.startTime) {
                const utcDate = new Date(tk.startTime).getTime();
                if (utcDate > 0) {
                  this.timer.timeKeeper[stepKey].startTime = utcDate;
                  this.timer.timeKeeper[stepKey].started = true;
                  if (tk.currentDuration !== undefined && tk.currentDuration !== null) {
                    this.timer.timeKeeper[stepKey].previousStop = tk.currentDuration;
                  }
                  if (!this.timer.currentTrackingStep.includes(tk.step)) {
                    this.timer.currentTrackingStep.push(tk.step);
                  }
                } else {
                  if (tk.currentDuration !== undefined && tk.currentDuration !== null) {
                    this.timer.timeKeeper[stepKey].current = tk.currentDuration;
                    this.timer.timeKeeper[stepKey].previousStop = tk.currentDuration;
                  }
                }
              } else {
                this.timer.timeKeeper[stepKey].started = false;
                this.timer.currentTrackingStep = this.timer.currentTrackingStep.filter(id => id !== tk.step);
                const drift = Math.abs(this.timer.timeKeeper[stepKey].current - (tk.currentDuration ?? 0));
                if (tk.currentDuration !== undefined && tk.currentDuration !== null && (!liveUpdate || drift > 1)) {
                  this.timer.timeKeeper[stepKey].current = tk.currentDuration;
                  this.timer.timeKeeper[stepKey].previousStop = tk.currentDuration;
                }
              }
            }
          }
        });
      },
      error: () => {
      }
    });
  }

  startTimer(stepId: number): void {
    this.lastLocalTimerAction = Date.now();
    const currentSession = this.session();
    if (!currentSession) return;

    const step = this.allSteps().find(s => s.id === stepId);
    if (!step) return;

    const localTimer = this.timer.timeKeeper[stepId.toString()];
    if (localTimer?.started) {
      this.toastService.info('Timer is already running');
      return;
    }

    const doStart = (timekeeperId: number) => {
      this.timeKeeperService.startTimer(timekeeperId).subscribe({
        next: (response) => {
          this.lastLocalTimerAction = Date.now();
          this.timer.remoteTimeKeeper[stepId.toString()] = response.timeKeeper;
          const utcDate = new Date(response.timeKeeper.startTime).getTime();
          this.timer.timeKeeper[stepId.toString()].previousStop = this.timer.timeKeeper[stepId.toString()].current;
          this.timer.timeKeeper[stepId.toString()].startTime = utcDate;
          this.timer.timeKeeper[stepId.toString()].started = true;
          if (!this.timer.currentTrackingStep.includes(stepId)) {
            this.timer.currentTrackingStep.push(stepId);
          }
        },
        error: () => {
          this.lastLocalTimerAction = Date.now();
          this.toastService.error('Failed to start timer');
        }
      });
    };

    const remoteTimer = this.timer.remoteTimeKeeper[stepId.toString()];

    if (!remoteTimer) {
      this.timeKeeperService.createTimeKeeper({
        session: currentSession.id,
        step: stepId,
        started: false,
        currentDuration: step.stepDuration || 0,
        originalDuration: step.stepDuration || 0
      }).subscribe({
        next: (created) => {
          this.timer.remoteTimeKeeper[stepId.toString()] = created;
          const dur = created.currentDuration ?? step.stepDuration ?? 0;
          this.timer.timeKeeper[stepId.toString()].current = dur;
          this.timer.timeKeeper[stepId.toString()].previousStop = dur;
          if (created.started) {
            this.timeKeeperService.resetTimer(created.id).subscribe({
              next: (res) => {
                this.timer.remoteTimeKeeper[stepId.toString()] = res.timeKeeper;
                const resetDur = res.timeKeeper.currentDuration ?? step.stepDuration ?? 0;
                this.timer.timeKeeper[stepId.toString()].current = resetDur;
                this.timer.timeKeeper[stepId.toString()].previousStop = resetDur;
                doStart(created.id);
              },
              error: () => this.toastService.error('Failed to reset timer')
            });
          } else {
            doStart(created.id);
          }
        },
        error: () => {
          this.lastLocalTimerAction = Date.now();
          this.toastService.error('Failed to start timer');
        }
      });
    } else if (remoteTimer.started) {
      this.timeKeeperService.resetTimer(remoteTimer.id).subscribe({
        next: (response) => {
          this.lastLocalTimerAction = Date.now();
          this.timer.remoteTimeKeeper[stepId.toString()] = response.timeKeeper;
          const dur = response.timeKeeper.currentDuration ?? step.stepDuration ?? 0;
          this.timer.timeKeeper[stepId.toString()].current = dur;
          this.timer.timeKeeper[stepId.toString()].previousStop = dur;
          doStart(remoteTimer.id);
        },
        error: () => {
          this.lastLocalTimerAction = Date.now();
          this.toastService.error('Failed to reset timer');
        }
      });
    } else {
      doStart(remoteTimer.id);
    }
  }

  pauseTimer(stepId: number): void {
    this.lastLocalTimerAction = Date.now();
    this.timer.timeKeeper[stepId.toString()].started = false;
    this.timer.timeKeeper[stepId.toString()].previousStop = this.timer.timeKeeper[stepId.toString()].current;

    if (this.timer.remoteTimeKeeper[stepId.toString()]) {
      const timeKeeperId = this.timer.remoteTimeKeeper[stepId.toString()].id;
      this.timeKeeperService.stopTimer(timeKeeperId).subscribe({
        next: (response) => {
          this.lastLocalTimerAction = Date.now();
          this.timer.remoteTimeKeeper[stepId.toString()] = response.timeKeeper;
        },
        error: () => {
          this.lastLocalTimerAction = Date.now();
          this.toastService.error('Failed to pause timer');
        }
      });
    }
  }

  resetTimer(stepId: number): void {
    this.lastLocalTimerAction = Date.now();
    const step = this.allSteps().find(s => s.id === stepId);
    if (!step || !step.stepDuration) return;

    this.timer.timeKeeper[stepId.toString()].current = step.stepDuration;
    this.timer.timeKeeper[stepId.toString()].duration = step.stepDuration;
    this.timer.timeKeeper[stepId.toString()].previousStop = step.stepDuration;
    this.timer.timeKeeper[stepId.toString()].started = false;

    const remoteTimer = this.timer.remoteTimeKeeper[stepId.toString()];
    if (remoteTimer) {
      this.timeKeeperService.resetTimer(remoteTimer.id).subscribe({
        next: (response) => {
          this.lastLocalTimerAction = Date.now();
          this.timer.remoteTimeKeeper[stepId.toString()] = response.timeKeeper;
          this.toastService.success('Timer reset successfully');
        },
        error: (err) => {
          this.lastLocalTimerAction = Date.now();
          this.toastService.error('Failed to reset timer on server');
        }
      });
    }
  }

  openAnnotationModal(): void {
    const step = this.currentStep();
    if (!step) {
      this.toastService.error('No step selected');
      return;
    }

    const modalRef = this.modalService.open(AnnotationModal, { size: 'lg', backdrop: 'static' });
    modalRef.componentInstance.stepId = step.id;

    modalRef.result.then(
      (result) => {
        if (result) {
          if (result.bookingData) {
            this.createAndLinkBooking(result.bookingData);
          } else if (result.calculatorData) {
            this.saveCalculatorAnnotation(result.calculatorData);
          } else if (result.molarityData) {
            this.saveMolarityAnnotation(result.molarityData);
          } else if (result.annotationType === AnnotationType.Text) {
            this.saveTextAnnotation(result.text);
          } else {
            this.uploadAnnotation(result.file, result.annotationType, result.annotationText, result.autoTranscribe);
          }
        }
      },
      () => {}
    );
  }

  createAndLinkBooking(bookingData: InstrumentUsageCreateRequest): void {
    const step = this.currentStep();
    const currentSession = this.session();

    if (!step || !currentSession) {
      this.toastService.error('Missing required information');
      return;
    }

    this.uploading.set(true);

    this.instrumentUsageService.createInstrumentUsage(bookingData).subscribe({
      next: (usage) => {
        this.stepAnnotationService.createStepAnnotation({
          session: currentSession.id,
          step: step.id,
          annotationData: {
            annotation: `Instrument booking: ${usage.instrumentName || 'Unknown'}`,
            annotationType: AnnotationType.Booking
          }
        }).subscribe({
          next: (annotation) => {
            this.instrumentUsageStepAnnotationService.linkStepAnnotationToBooking(annotation.id, usage.id).subscribe({
              next: () => {
                this.bookingDataCache.update(cache => {
                  const newCache = new Map(cache);
                  newCache.set(usage.id, usage);
                  return newCache;
                });
                this.toastService.success('Instrument booked and linked to step');
                this.uploading.set(false);
                this.loadStepAnnotations();
              },
              error: (err) => {
                this.toastService.error('Failed to link booking to step annotation');
                this.uploading.set(false);
              }
            });
          },
          error: (err) => {
            this.toastService.error('Failed to create step annotation for booking');
            this.uploading.set(false);
          }
        });
      },
      error: (err) => {
        this.toastService.error('Failed to create instrument booking');
        this.uploading.set(false);
      }
    });
  }

  saveCalculatorAnnotation(calculatorData: CalculatorHistoryData): void {
    const step = this.currentStep();
    const currentSession = this.session();

    if (!step || !currentSession) {
      this.toastService.error('Missing required information');
      return;
    }

    this.uploading.set(true);

    this.stepAnnotationService.createStepAnnotation({
      session: currentSession.id,
      step: step.id,
      annotationData: {
        annotation: JSON.stringify(calculatorData.history),
        annotationType: AnnotationType.Calculator
      }
    }).subscribe({
      next: () => {
        this.toastService.success('Calculator annotation saved');
        this.uploading.set(false);
        this.loadStepAnnotations();
      },
      error: (err) => {
        this.toastService.error('Failed to save calculator annotation');
        this.uploading.set(false);
      }
    });
  }

  saveMolarityAnnotation(molarityData: MolarityHistoryData): void {
    const step = this.currentStep();
    const currentSession = this.session();

    if (!step || !currentSession) {
      this.toastService.error('Missing required information');
      return;
    }

    this.uploading.set(true);

    this.stepAnnotationService.createStepAnnotation({
      session: currentSession.id,
      step: step.id,
      annotationData: {
        annotation: JSON.stringify(molarityData.history),
        annotationType: AnnotationType.MolarityCalculator
      }
    }).subscribe({
      next: () => {
        this.toastService.success('Molarity calculator annotation saved');
        this.uploading.set(false);
        this.loadStepAnnotations();
      },
      error: (err) => {
        this.toastService.error('Failed to save molarity annotation');
        this.uploading.set(false);
      }
    });
  }

  saveTextAnnotation(text: string): void {
    const step = this.currentStep();
    const currentSession = this.session();

    if (!step || !currentSession) {
      this.toastService.error('Missing required information');
      return;
    }

    this.uploading.set(true);

    this.stepAnnotationService.createStepAnnotation({
      session: currentSession.id,
      step: step.id,
      annotationData: {
        annotation: text,
        annotationType: AnnotationType.Text
      }
    }).subscribe({
      next: () => {
        this.toastService.success('Annotation added successfully');
        this.uploading.set(false);
        this.loadStepAnnotations();
      },
      error: (err) => {
        this.toastService.error('Failed to add annotation');
        this.uploading.set(false);
      }
    });
  }

  uploadAnnotation(file: File | null, annotationType: string, annotationText: string, autoTranscribe: boolean = true): void {
    const step = this.currentStep();
    const currentSession = this.session();

    if (!step || !currentSession || !file) {
      this.toastService.error('Missing required information for upload');
      return;
    }

    this.uploading.set(true);
    this.uploadProgress.set(0);

    this.annotationUploadService.uploadStepAnnotationFileInChunks(
      file,
      currentSession.id,
      step.id,
      1024 * 1024,
      {
        annotation: annotationText || `Uploaded file: ${file.name}`,
        annotationType: annotationType,
        autoTranscribe: annotationType === AnnotationType.Sketch ? false : autoTranscribe,
        onProgress: (progress: number) => {
          this.uploadProgress.set(Math.round(progress));
        }
      } as any
    ).subscribe({
      next: () => {
        this.toastService.success('Annotation added successfully');
        this.uploading.set(false);
        this.uploadProgress.set(0);
        this.loadStepAnnotations();
      },
      error: (err) => {
        this.toastService.error('Failed to add annotation');
        this.uploading.set(false);
        this.uploadProgress.set(0);
      }
    });
  }

  onTranscriptionContentChanged(content: string): void {
    const currentAnn = this.currentAnnotation();
    if (!currentAnn) return;

    this.stepAnnotationService.patchStepAnnotation(currentAnn.id, {
      annotationData: {
        transcription: content
      }
    }).subscribe({
      next: (updatedAnnotation) => {
        this.toastService.success('Transcription updated');
        const annotations = this.stepAnnotations();
        const index = annotations.findIndex(a => a.id === currentAnn.id);
        if (index !== -1) {
          const updated = [...annotations];
          updated[index] = updatedAnnotation;
          this.stepAnnotations.set(updated);
        }
      },
      error: (err) => {
        this.toastService.error('Failed to update transcription');
      }
    });
  }

  onTranslationContentChanged(content: string): void {
    const currentAnn = this.currentAnnotation();
    if (!currentAnn) return;

    this.stepAnnotationService.patchStepAnnotation(currentAnn.id, {
      annotationData: {
        translation: content
      }
    }).subscribe({
      next: (updatedAnnotation) => {
        this.toastService.success('Translation updated');
        const annotations = this.stepAnnotations();
        const index = annotations.findIndex(a => a.id === currentAnn.id);
        if (index !== -1) {
          const updated = [...annotations];
          updated[index] = updatedAnnotation;
          this.stepAnnotations.set(updated);
        }
      },
      error: (err) => {
        this.toastService.error('Failed to update translation');
      }
    });
  }

  toggleAnnotationScratch(annotation: StepAnnotation): void {
    const newScratchedState = !annotation.scratched;

    this.stepAnnotationService.patchStepAnnotation(annotation.id, {
      annotationData: {
        scratched: newScratchedState
      }
    }).subscribe({
      next: (updatedAnnotation) => {
        const annotations = this.stepAnnotations();
        const index = annotations.findIndex(a => a.id === annotation.id);
        if (index !== -1) {
          const updated = [...annotations];
          updated[index] = updatedAnnotation;
          this.stepAnnotations.set(updated);
        }
        const action = newScratchedState ? 'scratched' : 'unscratched';
        this.toastService.success(`Annotation ${action}`);
      },
      error: (err) => {
        this.toastService.error('Failed to toggle scratch status');
      }
    });
  }

  parseCalculatorHistory(annotationText: string | undefined): any[] {
    if (!annotationText) return [];
    try {
      return JSON.parse(annotationText);
    } catch (err) {
      return [];
    }
  }

  getBookingData(bookingId: number): InstrumentUsage | null {
    const cached = this.bookingDataCache().get(bookingId);
    if (cached) {
      return cached;
    }

    if (!this.loadingBookings().has(bookingId)) {
      setTimeout(() => this.loadBookingData(bookingId), 0);
    }
    return null;
  }

  loadBookingData(bookingId: number): void {
    if (this.bookingDataCache().has(bookingId) || this.loadingBookings().has(bookingId)) {
      return;
    }

    this.loadingBookings.update(loading => {
      const newSet = new Set(loading);
      newSet.add(bookingId);
      return newSet;
    });

    this.instrumentUsageService.getInstrumentUsageRecord(bookingId).subscribe({
      next: (booking) => {
        this.bookingDataCache.update(cache => {
          const newCache = new Map(cache);
          newCache.set(bookingId, booking);
          return newCache;
        });

        this.loadingBookings.update(loading => {
          const newSet = new Set(loading);
          newSet.delete(bookingId);
          return newSet;
        });

        if (booking.instrument) {
          this.loadInstrumentData(booking.instrument);
        }
      },
      error: () => {
        this.loadingBookings.update(loading => {
          const newSet = new Set(loading);
          newSet.delete(bookingId);
          return newSet;
        });
      }
    });
  }

  private loadInstrumentData(instrumentId: number): void {
    if (this.metadataTableCache().has(instrumentId) || this.loadingInstrumentMetadata().has(instrumentId)) {
      return;
    }

    this.loadingInstrumentMetadata.update(loading => {
      const newSet = new Set(loading);
      newSet.add(instrumentId);
      return newSet;
    });

    this.instrumentService.getInstrumentMetadata(instrumentId).subscribe({
      next: (metadataTable) => {
        this.metadataTableCache.update(cache => {
          const newCache = new Map(cache);
          newCache.set(instrumentId, metadataTable);
          return newCache;
        });

        this.loadingInstrumentMetadata.update(loading => {
          const newSet = new Set(loading);
          newSet.delete(instrumentId);
          return newSet;
        });
      },
      error: () => {
        this.loadingInstrumentMetadata.update(loading => {
          const newSet = new Set(loading);
          newSet.delete(instrumentId);
          return newSet;
        });
      }
    });
  }

  getMetadataForInstrument(instrumentId: number): MetadataTable | null {
    return this.metadataTableCache().get(instrumentId) || null;
  }

  private loadStoredReagentMetadata(storedReagentId: number): void {
    if (this.reagentMetadataCache().has(storedReagentId) || this.loadingReagentMetadata().has(storedReagentId)) {
      return;
    }

    this.loadingReagentMetadata.update(loading => {
      const newSet = new Set(loading);
      newSet.add(storedReagentId);
      return newSet;
    });

    this.reagentService.getStoredReagentMetadata(storedReagentId).subscribe({
      next: (metadataTable) => {
        this.reagentMetadataCache.update(cache => {
          const newCache = new Map(cache);
          newCache.set(storedReagentId, metadataTable);
          return newCache;
        });

        this.loadingReagentMetadata.update(loading => {
          const newSet = new Set(loading);
          newSet.delete(storedReagentId);
          return newSet;
        });
      },
      error: () => {
        this.loadingReagentMetadata.update(loading => {
          const newSet = new Set(loading);
          newSet.delete(storedReagentId);
          return newSet;
        });
      }
    });
  }

  getMetadataForStoredReagent(storedReagentId: number): MetadataTable | null {
    return this.reagentMetadataCache().get(storedReagentId) || null;
  }

  private loadStoredReagent(storedReagentId: number): void {
    if (this.storedReagentCache().has(storedReagentId)) {
      return;
    }

    this.reagentService.getStoredReagent(storedReagentId).subscribe({
      next: (storedReagent) => {
        this.storedReagentCache.update(cache => {
          const newCache = new Map(cache);
          newCache.set(storedReagentId, storedReagent);
          return newCache;
        });
      },
      error: () => {
      }
    });
  }

  getActionsForStepReagent(stepReagent: any): ReagentAction[] {
    const step = this.currentStep();
    if (!step) return [];

    const stepActions = this.reagentActions().get(step.id) || [];
    const reagentTemplateId = stepReagent.reagent?.id || stepReagent.reagentId;

    return stepActions.filter(action => {
      if (action.stepReagent) {
        return action.stepReagent === stepReagent.id;
      }
      const storedReagent = this.storedReagentCache().get(action.reagent);
      return !!reagentTemplateId && !!storedReagent && storedReagent.reagent === reagentTemplateId;
    });
  }

  toggleHistoryEntryScratched(annotation: StepAnnotation, entryId: string): void {
    const history = this.parseCalculatorHistory(annotation.annotationText);
    const updatedHistory = history.map(entry =>
      entry.id === entryId ? { ...entry, scratched: !entry.scratched } : entry
    );

    this.stepAnnotationService.patchStepAnnotation(annotation.id, {
      annotationData: {
        annotation: JSON.stringify(updatedHistory)
      }
    }).subscribe({
      next: () => {
        annotation.annotationText = JSON.stringify(updatedHistory);
        this.toastService.success('Entry updated');
      },
      error: (err) => {
        this.toastService.error('Failed to update entry');
      }
    });
  }

  formatCalculatorExpression(entry: any): string {
    if (entry.inputPromptSecondValue !== undefined && entry.inputPromptSecondValue !== 0) {
      const opSymbol = this.getOperationSymbol(entry.operation);
      return `${entry.inputPromptFirstValue} ${opSymbol} ${entry.inputPromptSecondValue} = ${this.formatNumber(entry.result)}`;
    } else {
      return `${entry.operation}(${entry.inputPromptFirstValue}) = ${this.formatNumber(entry.result)}`;
    }
  }

  formatMolarityCalculatorExpression(entry: any): string {
    if (!entry.data) return `Result: ${this.formatNumber(entry.result)}`;

    const data = entry.data;
    const resultStr = `${this.formatNumber(entry.result)} ${entry.calculatedField || ''}`;

    switch (entry.operationType) {
      case 'massFromVolumeAndConcentration':
        return `Mass = ${resultStr} (from ${data.concentration} ${data.concentrationUnit}, ${data.volume} ${data.volumeUnit}, MW: ${data.molecularWeight})`;
      case 'volumeFromMassAndConcentration':
        return `Volume = ${resultStr} (from ${data.weight} ${data.weightUnit}, ${data.concentration} ${data.concentrationUnit}, MW: ${data.molecularWeight})`;
      case 'concentrationFromMassAndVolume':
        return `Concentration = ${resultStr} (from ${data.weight} ${data.weightUnit}, ${data.volume} ${data.volumeUnit}, MW: ${data.molecularWeight})`;
      case 'volumeFromStockVolumeAndConcentration':
        return `Volume = ${resultStr} (from stock: ${data.stockConcentration} ${data.stockConcentrationUnit}, target: ${data.targetConcentration} ${data.targetConcentrationUnit})`;
      default:
        return resultStr;
    }
  }

  private getOperationSymbol(operation: string): string {
    switch (operation) {
      case '+': return '+';
      case '-': return '−';
      case '*': return '×';
      case '/': return '÷';
      case '^': return '^';
      default: return operation;
    }
  }

  private formatNumber(value: number): string {
    if (Math.abs(value) < 1e-10 && value !== 0) {
      return value.toExponential(6);
    }
    if (Math.abs(value) > 1e12) {
      return value.toExponential(6);
    }
    return parseFloat(value.toPrecision(12)).toString();
  }

  shareAnnotation(annotation: StepAnnotation): void {
    const currentSession = this.session();
    if (!currentSession) return;

    const baseUrl = window.location.origin;
    const url = `${baseUrl}/#/protocols/sessions/${currentSession.uniqueId}?annotationId=${annotation.id}`;

    navigator.clipboard.writeText(url).then(() => {
      this.toastService.success('Annotation link copied to clipboard');
    }).catch(err => {
      this.toastService.error('Failed to copy link');
    });
  }

  async deleteAnnotation(annotation: StepAnnotation): Promise<void> {
    if (!this.canEditSession()) {
      this.toastService.error(this.denied);
      return;
    }

    const confirmMessage = `Are you sure you want to delete this annotation? This action cannot be undone.`;
    if (!(await this.confirmDialog.confirm({ title: 'Delete annotation', message: confirmMessage, confirmLabel: 'Delete' }))) {
      return;
    }

    this.stepAnnotationService.deleteStepAnnotation(annotation.id).subscribe({
      next: () => {
        this.toastService.success('Annotation deleted successfully');
        this.loadStepAnnotations();
      },
      error: (err) => {
        this.toastService.error('Failed to delete annotation');
      }
    });
  }

  onMediaTimeUpdate(annotationId: number, event: Event): void {
    const media = event.target as HTMLMediaElement;
    const times = this.mediaCurrentTimes();
    times.set(annotationId, media.currentTime);
    this.mediaCurrentTimes.set(new Map(times));
  }

  getMediaCurrentTime(annotationId: number): number {
    return this.mediaCurrentTimes().get(annotationId) || 0;
  }

  toggleWebRTC(): void {
    this.showWebRTC.update(show => !show);
  }

  downloadAnnotation(annotation: StepAnnotation): void {
    if (!annotation.id) {
      this.toastService.error('Invalid annotation');
      return;
    }

    this.stepAnnotationService.getStepAnnotation(annotation.id).subscribe({
      next: (freshAnnotation) => {
        if (freshAnnotation.fileUrl) {
          const link = document.createElement('a');
          link.href = freshAnnotation.fileUrl;
          link.download = freshAnnotation.annotationName || 'file';
          link.click();
        } else {
          this.toastService.error('No file URL available');
        }
      },
      error: (err) => {
        this.toastService.error('Failed to download file');
      }
    });
  }

  isStaffUser = computed(() => {
    const user = this.authService.currentUser();
    return !!user && (user.isStaff || user.isSuperuser);
  });

  canTranscribeStepAnnotation(annotation: StepAnnotation): boolean {
    return (annotation.annotationType === AnnotationType.Audio || annotation.annotationType === AnnotationType.Video) && !!annotation.fileUrl;
  }

  canRetranscribeStepAnnotation(annotation: StepAnnotation): boolean {
    return this.isStaffUser() || (this.canEditSession() && !annotation.transcribed);
  }

  retranscribeStepTitle(annotation: StepAnnotation): string {
    if (this.canRetranscribeStepAnnotation(annotation)) {
      return annotation.transcribed ? 'Transcribe again' : 'Transcribe';
    }
    return this.canEditSession() ? 'Only staff can transcribe a recording again' : this.denied;
  }

  retranscribeStepAnnotation(annotation: StepAnnotation): void {
    this.stepAnnotationService.retriggerTranscription(annotation.id).subscribe({
      next: () => {
        if (annotation.annotation) {
          this.transcribingAnnotations.set(new Set(this.transcribingAnnotations()).add(annotation.annotation));
        }
        this.stepAnnotations.set(this.stepAnnotations().map(existing => existing.id === annotation.id
          ? { ...existing, transcribed: false, transcription: undefined, translation: undefined, language: undefined }
          : existing));
        this.toastService.info('Transcription queued');
      },
      error: () => this.toastService.error('Failed to queue transcription')
    });
  }

  isTranscribing(annotation: StepAnnotation): boolean {
    if (!annotation.annotation) return false;
    return this.transcribingAnnotations().has(annotation.annotation);
  }

  getTranscriptionProgress(annotation: StepAnnotation): { percentage: number; description: string } | null {
    if (!annotation.annotation) return null;
    return this.transcriptionProgress().get(annotation.annotation) || null;
  }

  exportSketchAsSVG(annotation: StepAnnotation): void {
    if (!annotation.fileUrl) {
      this.toastService.error('No sketch file available');
      return;
    }

    fetch(annotation.fileUrl, {
      credentials: 'include',
      mode: 'cors'
    })
      .then(response => {
        if (!response.ok) {
          throw new Error(`Failed to load sketch: ${response.status}`);
        }
        return response.text();
      })
      .then(vectorDataString => {
        const vectorData = JSON.parse(vectorDataString);
        const svg = this.reconstructSVG(vectorData);
        const blob = new Blob([svg], { type: 'image/svg+xml' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = `sketch_${annotation.id}.svg`;
        link.click();
        URL.revokeObjectURL(url);
        this.toastService.success('SVG exported successfully');
      })
      .catch(error => {
        this.toastService.error('Failed to export SVG');
      });
  }

  exportSketchAtResolution(annotation: StepAnnotation, targetWidth: number, targetHeight: number): void {
    if (!annotation.fileUrl) {
      this.toastService.error('No sketch file available');
      return;
    }

    fetch(annotation.fileUrl, {
      credentials: 'include',
      mode: 'cors'
    })
      .then(response => {
        if (!response.ok) {
          throw new Error(`Failed to load sketch: ${response.status}`);
        }
        return response.text();
      })
      .then(vectorDataString => {
        const vectorData = JSON.parse(vectorDataString);
        const canvas = this.reconstructCanvas(vectorData, targetWidth, targetHeight);
        canvas.toBlob((blob) => {
          if (blob) {
            const url = URL.createObjectURL(blob);
            const link = document.createElement('a');
            link.href = url;
            link.download = `sketch_${annotation.id}_${targetWidth}x${targetHeight}.png`;
            link.click();
            URL.revokeObjectURL(url);
            this.toastService.success(`Exported as ${targetWidth}x${targetHeight} PNG`);
          }
        }, 'image/png');
      })
      .catch(error => {
        this.toastService.error('Failed to export high-resolution image');
      });
  }

  private reconstructSVG(vectorData: any): string {
    const { width, height, strokes, backgroundColor } = vectorData;
    const bgColor = backgroundColor || 'white';
    let svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`;
    svg += `<rect width="100%" height="100%" fill="${bgColor}"/>`;

    for (const stroke of strokes) {
      if (stroke.points.length < 2) continue;

      const pathData = stroke.points.map((point: any, index: number) => {
        return index === 0 ? `M ${point.x} ${point.y}` : `L ${point.x} ${point.y}`;
      }).join(' ');

      if (stroke.color === 'eraser') {
        svg += `<path d="${pathData}" stroke="white" stroke-width="${stroke.width}" stroke-linecap="round" stroke-linejoin="round" fill="none"/>`;
      } else {
        const adjustedColor = this.getContrastAdjustedColor(stroke.color);
        svg += `<path d="${pathData}" stroke="${adjustedColor}" stroke-width="${stroke.width}" stroke-linecap="round" stroke-linejoin="round" fill="none"/>`;
      }
    }

    svg += '</svg>';
    return svg;
  }

  private reconstructCanvas(vectorData: any, targetWidth: number, targetHeight: number): HTMLCanvasElement {
    const { width: originalWidth, height: originalHeight, strokes, backgroundColor } = vectorData;
    const scaleX = targetWidth / originalWidth;
    const scaleY = targetHeight / originalHeight;

    const canvas = document.createElement('canvas');
    canvas.width = targetWidth;
    canvas.height = targetHeight;
    const ctx = canvas.getContext('2d')!;

    ctx.fillStyle = backgroundColor || 'white';
    ctx.fillRect(0, 0, targetWidth, targetHeight);

    for (const stroke of strokes) {
      if (stroke.points.length < 2) continue;

      ctx.beginPath();
      ctx.moveTo(stroke.points[0].x * scaleX, stroke.points[0].y * scaleY);

      for (let i = 1; i < stroke.points.length; i++) {
        ctx.lineTo(stroke.points[i].x * scaleX, stroke.points[i].y * scaleY);
      }

      if (stroke.color === 'eraser') {
        ctx.globalCompositeOperation = 'destination-out';
        ctx.strokeStyle = 'rgba(0,0,0,1)';
      } else {
        ctx.globalCompositeOperation = 'source-over';
        ctx.strokeStyle = this.getContrastAdjustedColor(stroke.color);
      }

      ctx.lineWidth = stroke.width * Math.min(scaleX, scaleY);
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.stroke();
    }

    ctx.globalCompositeOperation = 'source-over';
    return canvas;
  }

  ngAfterViewInit(): void {
    this.renderAllSketches();

    this.sketchCanvases.changes.subscribe(() => {
      this.renderAllSketches();
    });
  }

  renderAllSketches(): void {
    this.sketchCanvases.forEach(canvasRef => {
      const canvas = canvasRef.nativeElement;
      const annotationId = canvas.getAttribute('data-annotation-id');
      if (annotationId) {
        const annotation = this.stepAnnotations().find(a => a.id === parseInt(annotationId));
        if (annotation && annotation.fileUrl) {
          this.loadAndRenderSketch(canvas, annotation.fileUrl);
        }
      }
    });
  }

  private loadAndRenderSketch(canvas: HTMLCanvasElement, fileUrl: string): void {
    fetch(fileUrl, {
      credentials: 'include',
      mode: 'cors'
    })
      .then(response => {
        if (!response.ok) {
          throw new Error(`Failed to load sketch: ${response.status}`);
        }
        return response.text();
      })
      .then(vectorDataString => {
        this.renderSketchOnCanvas(canvas, vectorDataString);
      })
      .catch(error => {
      });
  }

  private getContrastAdjustedColor(color: string): string {
    if (!this.useSketchColorCorrection()) {
      return color;
    }

    const isDark = this.themeService.isDark();

    if (color === '#000000' || color === '#000') {
      return isDark ? '#FFFFFF' : '#000000';
    }

    if (color === '#FFFFFF' || color === '#FFF' || color.toLowerCase() === 'white') {
      return isDark ? '#FFFFFF' : '#000000';
    }

    return color;
  }

  private renderSketchOnCanvas(canvas: HTMLCanvasElement, vectorDataString: string): void {
    try {
      const vectorData = JSON.parse(vectorDataString);
      const { width, height, strokes, backgroundColor } = vectorData;

      canvas.width = width;
      canvas.height = height;

      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      ctx.fillStyle = backgroundColor || 'white';
      ctx.fillRect(0, 0, width, height);

      for (const stroke of strokes) {
        if (stroke.points.length < 2) continue;

        ctx.beginPath();
        ctx.moveTo(stroke.points[0].x, stroke.points[0].y);

        for (let i = 1; i < stroke.points.length; i++) {
          ctx.lineTo(stroke.points[i].x, stroke.points[i].y);
        }

        if (stroke.color === 'eraser') {
          ctx.globalCompositeOperation = 'destination-out';
          ctx.strokeStyle = 'rgba(0,0,0,1)';
        } else {
          ctx.globalCompositeOperation = 'source-over';
          ctx.strokeStyle = this.getContrastAdjustedColor(stroke.color);
        }

        ctx.lineWidth = stroke.width;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.stroke();
      }

      ctx.globalCompositeOperation = 'source-over';
    } catch (error) {
    }
  }

  downloadSketchJSON(annotation: StepAnnotation): void {
    if (!annotation.fileUrl) {
      this.toastService.error('No sketch file available');
      return;
    }

    const link = document.createElement('a');
    link.href = annotation.fileUrl;
    link.download = `sketch_${annotation.id}.json`;
    link.click();
    this.toastService.success('JSON downloaded successfully');
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
    this.notificationWs.disconnect();
    this.timeKeeperWs.disconnect();
  }
}
