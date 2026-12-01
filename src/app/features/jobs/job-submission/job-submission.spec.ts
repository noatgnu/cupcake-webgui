import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of } from 'rxjs';
import { CUPCAKE_CORE_CONFIG, ToastService, LabGroupService } from '@noatgnu/cupcake-core';
import { InstrumentJobService } from '@noatgnu/cupcake-macaron';
import { ProjectService } from '@noatgnu/cupcake-red-velvet';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { MetadataTableService, MetadataTableTemplateService } from '@noatgnu/cupcake-vanilla';
import { JobSubmission } from './job-submission';

describe('JobSubmission', () => {
  let component: JobSubmission;
  let fixture: ComponentFixture<JobSubmission>;
  let mockInstrumentJobService: jasmine.SpyObj<InstrumentJobService>;
  let tables: jasmine.SpyObj<MetadataTableService>;
  let modal: jasmine.SpyObj<NgbModal>;

  beforeEach(async () => {
    mockInstrumentJobService = jasmine.createSpyObj('InstrumentJobService', [
      'getInstrumentJob', 'getInstrumentJobs', 'createInstrumentJob', 'updateInstrumentJob', 'patchInstrumentJob'
    ]);
    mockInstrumentJobService.patchInstrumentJob.and.returnValue(of({ id: 3, sampleNumber: 2 } as any));
    tables = jasmine.createSpyObj('MetadataTableService', ['getMetadataTable', 'updateSampleCount', 'removeSamples']);
    tables.getMetadataTable.and.returnValue(of({ id: 9, sampleCount: 4, columns: [] } as any));
    tables.updateSampleCount.and.returnValue(of({} as any));
    tables.removeSamples.and.returnValue(of({ oldSampleCount: 4, newSampleCount: 2, removed: [1, 3] }));
    modal = jasmine.createSpyObj('NgbModal', ['open']);
    mockInstrumentJobService.getInstrumentJobs.and.returnValue(of({ count: 0, results: [] }));

    const mockProjectService = jasmine.createSpyObj('ProjectService', ['getProject', 'getProjects', 'createProject']);
    mockProjectService.getProjects.and.returnValue(of({ count: 0, results: [] }));

    const mockToastService = jasmine.createSpyObj('ToastService', ['success', 'error', 'info', 'show']);

    const mockLabGroupService = jasmine.createSpyObj('LabGroupService', ['getLabGroups', 'getLabGroupMembers']);
    mockLabGroupService.getLabGroups.and.returnValue(of({ count: 0, results: [] }));
    mockLabGroupService.getLabGroupMembers.and.returnValue(of({ count: 0, results: [] }));

    const mockTemplateService = jasmine.createSpyObj('MetadataTableTemplateService', ['getMetadataTableTemplates']);
    mockTemplateService.getMetadataTableTemplates.and.returnValue(of({ count: 0, results: [] }));

    await TestBed.configureTestingModule({
      imports: [JobSubmission],
      providers: [
        { provide: CUPCAKE_CORE_CONFIG, useValue: { apiUrl: 'http://localhost:8000' } },
        provideRouter([]),
        { provide: InstrumentJobService, useValue: mockInstrumentJobService },
        { provide: ProjectService, useValue: mockProjectService },
        { provide: ToastService, useValue: mockToastService },
        { provide: LabGroupService, useValue: mockLabGroupService },
        { provide: MetadataTableTemplateService, useValue: mockTemplateService },
        { provide: MetadataTableService, useValue: tables },
        { provide: NgbModal, useValue: modal }
      ]
    }).compileComponents();

    fixture = TestBed.createComponent(JobSubmission);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  it('currentStep starts at 1', () => {
    expect(component.currentStep()).toBe(1);
  });

  it('totalSteps is 6', () => {
    expect(component.totalSteps).toBe(6);
  });

  function draftWithTable(sampleNumber: number): void {
    component.state.jobId.set(3);
    component.state.metadataTableId.set(9);
    component.state.metadataTableCreated.set(true);
    component.state.sampleNumber.set(sampleNumber);
  }

  function removalDialog(result: Promise<number[]>) {
    const instance = { samples: { set: jasmine.createSpy('samples') }, removeCount: { set: jasmine.createSpy('removeCount') } };
    modal.open.and.returnValue({ componentInstance: instance, result } as any);
    return instance;
  }

  it('adds rows to the table when a draft has more samples', () => {
    draftWithTable(6);
    component.resizeTableThenSave(3, { sampleNumber: 6 }, 3);
    expect(tables.updateSampleCount).toHaveBeenCalledWith(9, 6, true);
    expect(modal.open).not.toHaveBeenCalled();
    expect(mockInstrumentJobService.patchInstrumentJob).toHaveBeenCalledWith(3, { sampleNumber: 6 });
  });

  it('removes the samples the user chooses when a draft has fewer', async () => {
    draftWithTable(2);
    const result = Promise.resolve([1, 3]);
    const instance = removalDialog(result);
    component.resizeTableThenSave(3, { sampleNumber: 2 }, 3);
    expect(instance.removeCount.set).toHaveBeenCalledWith(2);
    await result;
    expect(tables.removeSamples).toHaveBeenCalledWith(9, [1, 3]);
    expect(mockInstrumentJobService.patchInstrumentJob).toHaveBeenCalledWith(3, { sampleNumber: 2 });
  });

  it('keeps the table and its sample number when the removal is cancelled', async () => {
    draftWithTable(2);
    const result = Promise.reject('cancel');
    removalDialog(result);
    component.resizeTableThenSave(3, { sampleNumber: 2 }, 3);
    await result.catch(() => undefined);
    await Promise.resolve();
    expect(tables.removeSamples).not.toHaveBeenCalled();
    expect(mockInstrumentJobService.patchInstrumentJob).not.toHaveBeenCalled();
    expect(component.state.sampleNumber()).toBe(4);
  });

  it('remembers whether the steps are hidden', () => {
    localStorage.removeItem('cupcake.jobSubmission.stepsCollapsed');
    component.toggleSteps();
    expect(component.stepsCollapsed()).toBeTrue();
    expect(localStorage.getItem('cupcake.jobSubmission.stepsCollapsed')).toBe('true');
    component.toggleSteps();
    expect(localStorage.getItem('cupcake.jobSubmission.stepsCollapsed')).toBe('false');
  });
});
