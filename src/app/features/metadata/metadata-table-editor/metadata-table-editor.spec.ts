import { ComponentFixture, TestBed } from '@angular/core/testing';
import { EventEmitter, signal } from '@angular/core';
import { Subject, of } from 'rxjs';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { CUPCAKE_CORE_CONFIG, ToastService, SiteConfigService } from '@noatgnu/cupcake-core';
import {
  MetadataTableService, MetadataColumnService, ChunkedUploadService,
  AsyncTaskUIService, SamplePoolService
} from '@noatgnu/cupcake-vanilla';
import { MetadataTableEditor } from './metadata-table-editor';

describe('MetadataTableEditor', () => {
  let component: MetadataTableEditor;
  let fixture: ComponentFixture<MetadataTableEditor>;

  beforeEach(async () => {
    const mockMetadataTableService = jasmine.createSpyObj('MetadataTableService', ['getMetadataTable', 'updateMetadataTable']);
    const mockMetadataColumnService = jasmine.createSpyObj('MetadataColumnService', ['updateMetadataColumn', 'deleteMetadataColumn']);
    const mockChunkedUploadService = jasmine.createSpyObj('ChunkedUploadService', ['upload']);
    const mockSamplePoolService = jasmine.createSpyObj('SamplePoolService', ['getSamplePools', 'createSamplePool']);
    const mockModalService = jasmine.createSpyObj('NgbModal', ['open']);
    const mockToastService = jasmine.createSpyObj('ToastService', ['success', 'error', 'info', 'show']);
    const mockSiteConfigService = jasmine.createSpyObj('SiteConfigService', ['getMaxChunkedUploadSize', 'formatFileSize'], {
      siteConfig: signal({ uiFeaturesWithDefaults: {} })
    });
    mockSiteConfigService.getMaxChunkedUploadSize.and.returnValue(100 * 1024 * 1024);
    mockSiteConfigService.formatFileSize.and.returnValue('100 MB');

    const mockAsyncTaskService = jasmine.createSpyObj('AsyncTaskUIService', ['monitorTask', 'queueSdrfExport', 'queueExcelExport'], {
      tasks: signal([]),
      activeTasks: signal([]),
      metadataTableRefresh$: new Subject<number>().asObservable(),
      taskCompleted$: new Subject<any>().asObservable(),
      exportTaskCompleted$: new Subject<any>().asObservable()
    });

    await TestBed.configureTestingModule({
      imports: [MetadataTableEditor],
      providers: [
        { provide: CUPCAKE_CORE_CONFIG, useValue: { apiUrl: 'http://localhost:8000' } },
        { provide: MetadataTableService, useValue: mockMetadataTableService },
        { provide: MetadataColumnService, useValue: mockMetadataColumnService },
        { provide: ChunkedUploadService, useValue: mockChunkedUploadService },
        { provide: AsyncTaskUIService, useValue: mockAsyncTaskService },
        { provide: SamplePoolService, useValue: mockSamplePoolService },
        { provide: NgbModal, useValue: mockModalService },
        { provide: ToastService, useValue: mockToastService },
        { provide: SiteConfigService, useValue: mockSiteConfigService }
      ]
    }).compileComponents();

    fixture = TestBed.createComponent(MetadataTableEditor);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  it('sends no import scope for tables outside a job', () => {
    component.jobId = null;
    expect(component.effectiveImportType()).toBeUndefined();
  });

  it('limits a submitter\'s job import to submitter columns', () => {
    component.jobId = 8;
    component.canEditStaffOnly = false;
    component.importScope.set('both');
    expect(component.effectiveImportType()).toBe('user_metadata');
  });

  it('lets core staff choose the job import scope', () => {
    component.jobId = 8;
    component.canEditStaffOnly = true;
    expect(component.effectiveImportType()).toBe('both');
    component.importScope.set('user_metadata');
    expect(component.effectiveImportType()).toBe('user_metadata');
  });

  describe('naming Cupcake in an SDRF export', () => {
    const preference = 'cupcake.sdrfExport.includeAnnotationTool';
    let queueSdrfExport: jasmine.Spy;

    beforeEach(() => {
      localStorage.removeItem(preference);
      queueSdrfExport = (TestBed.inject(AsyncTaskUIService) as jasmine.SpyObj<AsyncTaskUIService>).queueSdrfExport;
      queueSdrfExport.and.returnValue(of({ taskId: 'export-1' } as any));
      component.table.set({ id: 7, name: 'HEp-3 dormancy', canEdit: true, sampleCount: 13, columns: [], samplePools: [] } as any);
    });

    afterEach(() => localStorage.removeItem(preference));

    it('leaves the tool out by default', () => {
      component.exportToSdrf('sdrf');
      expect(queueSdrfExport.calls.mostRecent().args[0].includeAnnotationTool).toBeFalse();
    });

    it('asks for the tool once switched on and remembers the choice', () => {
      component.setIncludeAnnotationTool(true);
      component.exportToSdrf('sdrf');
      expect(queueSdrfExport.calls.mostRecent().args[0].includeAnnotationTool).toBeTrue();
      expect(localStorage.getItem(preference)).toBe('true');
    });

    it('starts from the remembered choice', () => {
      localStorage.setItem(preference, 'true');
      const next = TestBed.createComponent(MetadataTableEditor).componentInstance;
      expect(next.includeAnnotationTool()).toBeTrue();
    });
  });

  it('table signal starts as null', () => {
    expect(component.table()).toBeNull();
  });

  it('isLoading starts as false', () => {
    expect(component.isLoading()).toBeFalse();
  });

  it('saves a pool\'s value before showing it', () => {
    const columns = TestBed.inject(MetadataColumnService) as jasmine.SpyObj<MetadataColumnService>;
    (columns as any).patchMetadataColumn = jasmine.createSpy('patchMetadataColumn').and.returnValue(of({}));
    const pool = { id: 3, poolName: 'T-HEp3 reference', metadataColumns: [{ id: 41, name: 'comment[data file]', type: 'comment', value: '' }] } as any;
    component.table.set({ id: 7, name: 'HEp-3 dormancy', canEdit: true, columns: [], samplePools: [pool] } as any);
    const valueSaved = new EventEmitter<string>();
    (TestBed.inject(NgbModal) as jasmine.SpyObj<NgbModal>).open.and.returnValue({ componentInstance: { valueSaved, onClose: () => {} }, result: Promise.resolve() } as any);
    component.editPoolColumnValue(pool, { name: 'comment[data file]' } as any);
    valueSaved.emit('180615_554_AN_Tref.raw');
    expect((columns as any).patchMetadataColumn).toHaveBeenCalledWith(41, { value: '180615_554_AN_Tref.raw' });
    expect(component.table()!.samplePools![0].metadataColumns[0].value).toBe('180615_554_AN_Tref.raw');
  });
});

