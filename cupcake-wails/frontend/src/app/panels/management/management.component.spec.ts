import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ManagementComponent } from './management.component';
import { WailsService, NumberedCommandOutput, SyncSchemasOptions, LoadColumnTemplatesOptions, LoadOntologiesOptions, CommandProgress } from '../../core/services/wails.service';
import { signal, WritableSignal } from '@angular/core';

describe('ManagementComponent', () => {
  let component: ManagementComponent;
  let fixture: ComponentFixture<ManagementComponent>;
  let mockWailsService: jasmine.SpyObj<WailsService>;
  let commandOutputSignal: WritableSignal<NumberedCommandOutput[]>;
  let progressSignal: WritableSignal<Record<string, CommandProgress>>;

  const mockOntologyCounts = {
    psims: 100,
    cell: 200,
    mondo: 300,
    uberon: 400,
    total: 1000
  };

  beforeEach(async () => {
    commandOutputSignal = signal<NumberedCommandOutput[]>([]);
    progressSignal = signal<Record<string, CommandProgress>>({});

    mockWailsService = jasmine.createSpyObj('WailsService', [
      'getBackendPort',
      'getSchemaCount',
      'getColumnTemplateCount',
      'getOntologyCounts',
      'runSyncSchemas',
      'runLoadColumnTemplates',
      'runLoadAllOntologies',
      'logToFile',
      'openBackupUpdatePanel',
      'importInitialDatabase',
      'clearCommandProgress'
    ], {
      commandOutputs: commandOutputSignal.asReadonly(),
      commandProgress: progressSignal.asReadonly(),
      isWails: false
    });

    mockWailsService.getBackendPort.and.resolveTo(8123);
    mockWailsService.getSchemaCount.and.resolveTo(10);
    mockWailsService.getColumnTemplateCount.and.resolveTo(50);
    mockWailsService.getOntologyCounts.and.resolveTo(mockOntologyCounts);
    mockWailsService.runSyncSchemas.and.resolveTo();
    mockWailsService.runLoadColumnTemplates.and.resolveTo();
    mockWailsService.runLoadAllOntologies.and.resolveTo();
    mockWailsService.importInitialDatabase.and.resolveTo();

    await TestBed.configureTestingModule({
      imports: [ManagementComponent],
      providers: [
        { provide: WailsService, useValue: mockWailsService }
      ]
    }).compileComponents();

    fixture = TestBed.createComponent(ManagementComponent);
    component = fixture.componentInstance;
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  it('should have four commands', () => {
    expect(component.commands().length).toBe(4);
  });

  it('should have sync-schemas command', () => {
    const cmd = component.commands().find(c => c.name === 'sync-schemas');
    expect(cmd).toBeTruthy();
    expect(cmd?.displayName).toBe('SDRF Schema Synchronization');
  });

  it('should have load-column-templates command', () => {
    const cmd = component.commands().find(c => c.name === 'load-column-templates');
    expect(cmd).toBeTruthy();
  });

  it('should have load-ontologies command', () => {
    const cmd = component.commands().find(c => c.name === 'load-ontologies');
    expect(cmd).toBeTruthy();
  });

  it('should have import-initial-database command', () => {
    const cmd = component.commands().find(c => c.name === 'import-initial-database');
    expect(cmd).toBeTruthy();
    expect(cmd?.displayName).toBe('Import Pre-built Database');
  });

  it('should start with empty output lines', () => {
    expect(component.outputLines().length).toBe(0);
  });

  describe('command progress', () => {
    it('shows a bar with the percentage while an ontology loader runs', () => {
      component.commands.update(cmds => cmds.map(cmd => cmd.name === 'load-ontologies' ? { ...cmd, running: true } : cmd));
      progressSignal.set({ load_tissue: { command: 'load_tissue', text: 'Loading tissues:  37%|███▋      | 370/1000 [00:10<00:20]', percent: 37 } });
      fixture.detectChanges();
      const bar = fixture.nativeElement.querySelector('.command-progress progress') as HTMLProgressElement;
      expect(bar.value).toBe(37);
      expect(fixture.nativeElement.querySelector('.progress-text').textContent.trim()).toBe('Loading tissues: 37% 370/1000 [00:10<00:20]');
    });

    it('shows a moving bar when the command reports no percentage', () => {
      component.commands.update(cmds => cmds.map(cmd => cmd.name === 'import-initial-database' ? { ...cmd, running: true } : cmd));
      progressSignal.set({ migrate: { command: 'migrate', text: 'Applying migrations', percent: -1 } });
      fixture.detectChanges();
      const bar = fixture.nativeElement.querySelector('.command-progress progress') as HTMLProgressElement;
      expect(bar.hasAttribute('value')).toBe(false);
    });

    it('ignores progress from a command that belongs to another row', () => {
      component.commands.update(cmds => cmds.map(cmd => cmd.name === 'sync-schemas' ? { ...cmd, running: true } : cmd));
      progressSignal.set({ migrate: { command: 'migrate', text: 'Applying migrations', percent: -1 } });
      fixture.detectChanges();
      expect(fixture.nativeElement.querySelector('.command-progress')).toBeNull();
    });

    it('clears old progress when a command starts', async () => {
      mockWailsService.runSyncSchemas.and.resolveTo();
      await component.runCommand('sync-schemas');
      expect(mockWailsService.clearCommandProgress).toHaveBeenCalledWith(['sync_schemas']);
    });
  });

  describe('ontology source', () => {
    it('imports from the prebuilt snapshot by default', async () => {
      mockWailsService.runLoadAllOntologies.and.resolveTo();
      await component.runCommand('load-ontologies');
      expect(mockWailsService.runLoadAllOntologies).toHaveBeenCalledWith(jasmine.objectContaining({ source: 'snapshot' }));
    });

    it('turns off the term limit options while the snapshot is chosen', () => {
      expect(component.usesSnapshot('load-ontologies', 'limit')).toBe(true);
      component.setOptionValue('load-ontologies', 'source', 'sources');
      expect(component.usesSnapshot('load-ontologies', 'limit')).toBe(false);
      expect(component.usesSnapshot('load-ontologies', 'types')).toBe(false);
    });
  });

  describe('ngOnInit', () => {
    it('shows the port the backend listens on', async () => {
      await component.ngOnInit();
      fixture.detectChanges();
      expect(component.backendPort()).toBe(8123);
      expect(fixture.nativeElement.querySelector('.status-text').textContent).toContain('8123');
    });

    it('should refresh stats on init', async () => {
      await component.ngOnInit();
      expect(mockWailsService.getSchemaCount).toHaveBeenCalled();
      expect(mockWailsService.getColumnTemplateCount).toHaveBeenCalled();
      expect(mockWailsService.getOntologyCounts).toHaveBeenCalled();
    });

    it('should set schema count', async () => {
      await component.ngOnInit();
      expect(component.schemaCount()).toBe(10);
    });

    it('should set column template count', async () => {
      await component.ngOnInit();
      expect(component.columnTemplateCount()).toBe(50);
    });

    it('should set ontology counts', async () => {
      await component.ngOnInit();
      expect(component.ontologyCounts()).toEqual(mockOntologyCounts);
    });
  });

  describe('ontologyTotal', () => {
    it('should return total from ontology counts', async () => {
      await component.ngOnInit();
      expect(component.ontologyTotal()).toBe(1000);
    });

    it('should return 0 when no counts', () => {
      expect(component.ontologyTotal()).toBe(0);
    });
  });

  describe('ontologyBreakdown', () => {
    it('should return breakdown with counts > 0', async () => {
      await component.ngOnInit();
      const breakdown = component.ontologyBreakdown();
      expect(breakdown.length).toBeGreaterThan(0);
      expect(breakdown.every(item => item.count > 0)).toBeTrue();
    });

  });

  describe('refreshStats', () => {
    it('should update command counts', async () => {
      await component.refreshStats();
      const syncCmd = component.commands().find(c => c.name === 'sync-schemas');
      expect(syncCmd?.count).toBe(10);
    });
  });

  describe('runCommand', () => {
    beforeEach(async () => {
      fixture.detectChanges();
    });

    it('should run sync-schemas command with options', async () => {
      await component.runCommand('sync-schemas');
      expect(mockWailsService.runSyncSchemas).toHaveBeenCalledWith(jasmine.objectContaining({ force: false }));
    });

    it('should run load-column-templates command with options', async () => {
      await component.runCommand('load-column-templates');
      expect(mockWailsService.runLoadColumnTemplates).toHaveBeenCalledWith(jasmine.objectContaining({ clear: true }));
    });

    it('should run load-ontologies command with options', async () => {
      await component.runCommand('load-ontologies');
      expect(mockWailsService.runLoadAllOntologies).toHaveBeenCalledWith(jasmine.objectContaining({ noLimit: true }));
    });

    it('should set command to running', async () => {
      const promise = component.runCommand('sync-schemas');
      const cmd = component.commands().find(c => c.name === 'sync-schemas');
      expect(cmd?.running).toBeTrue();
      await promise;
    });

    it('should set command to not running after completion', async () => {
      await component.runCommand('sync-schemas');
      const cmd = component.commands().find(c => c.name === 'sync-schemas');
      expect(cmd?.running).toBeFalse();
    });

    it('should add output line on start', async () => {
      await component.runCommand('sync-schemas');
      const lines = component.outputLines();
      expect(lines.some(l => l.text.includes('sync-schemas'))).toBeTrue();
    });

    it('should add success output on completion', async () => {
      await component.runCommand('sync-schemas');
      const lines = component.outputLines();
      expect(lines.some(l => l.type === 'success')).toBeTrue();
    });

    it('should handle command error', async () => {
      mockWailsService.runSyncSchemas.and.rejectWith(new Error('Command failed'));
      await component.runCommand('sync-schemas');
      const lines = component.outputLines();
      expect(lines.some(l => l.type === 'error')).toBeTrue();
    });

    it('should refresh stats after command completion', async () => {
      await component.runCommand('sync-schemas');
      expect(mockWailsService.getSchemaCount).toHaveBeenCalled();
    });
  });

  describe('command output signal', () => {
    it('should add output from service', () => {
      fixture.detectChanges();
      commandOutputSignal.set([{ command: 'test', output: 'Test output', type: 'info', sequence: 1 }]);
      fixture.detectChanges();

      const lines = component.outputLines();
      expect(lines.some(l => l.text === 'Test output')).toBeTrue();
    });

    it('keeps every line that arrives at once, in order, and shows each only once', () => {
      fixture.detectChanges();
      commandOutputSignal.set([
        { command: 'sync-schemas', output: 'first', type: 'info', sequence: 1 },
        { command: 'sync-schemas', output: 'second', type: 'info', sequence: 2 },
        { command: 'sync-schemas', output: 'third', type: 'info', sequence: 3 },
      ]);
      fixture.detectChanges();
      commandOutputSignal.update(lines => [...lines, { command: 'sync-schemas', output: 'fourth', type: 'info', sequence: 4 }]);
      fixture.detectChanges();

      const texts = component.outputLines().map(line => line.text);
      expect(texts.filter(text => ['first', 'second', 'third', 'fourth'].includes(text))).toEqual(['first', 'second', 'third', 'fourth']);
    });

    it('keeps the terminal to its last 1000 lines', () => {
      fixture.detectChanges();
      commandOutputSignal.set(Array.from({ length: 1200 }, (_, i) => ({ command: 'load', output: `line ${i + 1}`, type: 'info', sequence: i + 1 })));
      fixture.detectChanges();

      const lines = component.outputLines();
      expect(lines.length).toBe(1000);
      expect(lines[lines.length - 1].text).toBe('line 1200');
    });

    it('should handle error type output', () => {
      fixture.detectChanges();
      commandOutputSignal.set([{ command: 'test', output: 'Error message', type: 'error', sequence: 1 }]);
      fixture.detectChanges();

      const lines = component.outputLines();
      const errorLine = lines.find(l => l.text === 'Error message');
      expect(errorLine?.type).toBe('error');
    });
  });

  describe('pre-built database and backups', () => {
    beforeEach(async () => {
      fixture.detectChanges();
      await component.ngOnInit();
    });

    it('no longer lists backup or restore commands', () => {
      const names = component.commands().map(c => c.name);
      for (const name of ['backup-database', 'backup-media', 'restore-database', 'restore-media']) {
        expect(names).not.toContain(name);
      }
    });

    it('opens the Backup and Update window from the header', () => {
      fixture.nativeElement.querySelector('#openBackupUpdate').click();
      expect(mockWailsService.openBackupUpdatePanel).toHaveBeenCalled();
    });

    it('should run import-initial-database command', async () => {
      await component.runCommand('import-initial-database');
      expect(mockWailsService.importInitialDatabase).toHaveBeenCalled();
    });

    it('should handle import-initial-database error', async () => {
      mockWailsService.importInitialDatabase.and.rejectWith(new Error('Import failed'));
      await component.runCommand('import-initial-database');
      const lines = component.outputLines();
      expect(lines.some(l => l.type === 'error')).toBeTrue();
    });

    it('should refresh stats after import-initial-database', async () => {
      mockWailsService.getSchemaCount.calls.reset();
      await component.runCommand('import-initial-database');
      expect(mockWailsService.getSchemaCount).toHaveBeenCalled();
    });
  });
});
