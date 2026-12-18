import { Component, OnInit, OnDestroy, signal, computed, inject, ViewChild, ElementRef, effect, ChangeDetectionStrategy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { WailsService, SyncSchemasOptions, LoadColumnTemplatesOptions, LoadOntologiesOptions, CommandProgress } from '../../core/services/wails.service';

interface CommandOption {
  key: string;
  label: string;
  type: 'boolean' | 'number' | 'select' | 'choice';
  value: boolean | number | string | string[];
  description: string;
  choices?: { value: string; label: string }[];
}

interface CommandStatus {
  name: string;
  displayName: string;
  description: string;
  running: boolean;
  success: boolean | null;
  count: number | null;
  icon: string;
  expanded: boolean;
  options: CommandOption[];
}

const TERMINAL_LINES_KEPT = 1000;

const MANAGEMENT_COMMANDS: Record<string, string[]> = {
  'sync-schemas': ['sync_schemas'],
  'load-column-templates': ['load_column_templates'],
  'load-ontologies': ['import_mobile_snapshot', 'load_ontologies', 'load_species', 'load_tissue', 'load_human_disease', 'load_subcellular_location', 'load_ms_term', 'load_ms_mod'],
  'import-initial-database': ['migrate'],
};

@Component({
  selector: 'app-management',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './management.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrl: './management.component.scss'
})
export class ManagementComponent implements OnInit, OnDestroy {
  @ViewChild('terminalViewport') private terminalViewport!: ElementRef;
  private wails = inject(WailsService);
  private lastOutputSequence = 0;

  constructor() {
    effect(() => {
      for (const output of this.wails.commandOutputs()) {
        if (output.sequence > this.lastOutputSequence) {
          this.lastOutputSequence = output.sequence;
          this.addOutput(output.output, output.type === 'error' ? 'error' : 'info');
        }
      }
    });
  }

  ontologyTypes = [
    { value: 'psims', label: 'PSIMS' },
    { value: 'cell', label: 'Cell Ontology' },
    { value: 'mondo', label: 'MONDO Disease' },
    { value: 'uberon', label: 'UBERON Anatomy' },
    { value: 'species', label: 'Species' },
    { value: 'unimod', label: 'Unimod' },
    { value: 'tissue', label: 'Tissue' },
    { value: 'msVocab', label: 'MS Vocabularies' },
    { value: 'humanDisease', label: 'Human Disease' },
    { value: 'subcellularLoc', label: 'Subcellular Location' },
    { value: 'ncbi', label: 'NCBI Taxonomy' },
    { value: 'chebi', label: 'ChEBI Compound' }
  ];

  commands = signal<CommandStatus[]>([
    {
      name: 'sync-schemas',
      displayName: 'SDRF Schema Synchronization',
      description: 'Fetch official metadata schemas from centralized repositories',
      running: false,
      success: null,
      count: null,
      icon: 'bi bi-arrow-repeat',
      expanded: false,
      options: [
        { key: 'force', label: 'Force Re-download', type: 'boolean', value: false, description: 'Force re-download of schema files (schemas update by default)' }
      ]
    },
    {
      name: 'load-column-templates',
      displayName: 'Column Template Provisioning',
      description: 'Import standardized column definitions into local storage',
      running: false,
      success: null,
      count: null,
      icon: 'bi bi-file-earmark-text',
      expanded: false,
      options: [
        { key: 'clear', label: 'Clear Existing', type: 'boolean', value: true, description: 'Remove existing templates before importing (prevents duplicates)' }
      ]
    },
    {
      name: 'load-ontologies',
      displayName: 'Ontology Initialization',
      description: 'Import all ontology terminologies (OBO, UniProt, Unimod)',
      running: false,
      success: null,
      count: null,
      icon: 'bi bi-diagram-3',
      expanded: false,
      options: [
        {
          key: 'source', label: 'Source', type: 'choice', value: 'snapshot',
          description: 'A prebuilt snapshot loads in seconds; the original sources give the newest terms and full hierarchies but can take a long time',
          choices: [
            { value: 'snapshot', label: 'Prebuilt snapshot' },
            { value: 'sources', label: 'Original sources' }
          ]
        },
        { key: 'noLimit', label: 'Load All Terms', type: 'boolean', value: true, description: 'Load all ontology terms without limit' },
        { key: 'limit', label: 'Term Limit', type: 'number', value: 1000, description: 'Maximum number of terms to load (when not loading all)' },
        { key: 'types', label: 'Ontology Types', type: 'select', value: [], description: 'Specific ontology types to load (empty = all)' }
      ]
    },
    {
      name: 'import-initial-database',
      displayName: 'Import Pre-built Database',
      description: 'Replace the current database with a pre-populated SQLite file',
      running: false,
      success: null,
      count: null,
      icon: 'bi bi-database-add',
      expanded: false,
      options: []
    }
  ]);

  backendPort = signal<number | null>(null);
  schemaCount = signal(0);
  columnTemplateCount = signal(0);
  ontologyCounts = signal<Record<string, number>>({});

  ontologyTotal = computed(() => this.ontologyCounts()['total'] || 0);

  ontologyBreakdown = computed(() => {
    const counts = this.ontologyCounts();
    const labels: Record<string, string> = {
      psims: 'PSIMS',
      cell: 'Cell',
      mondo: 'MONDO',
      uberon: 'UBERON',
      species: 'Species',
      unimod: 'Unimod',
      tissue: 'Tissue',
      msVocab: 'MS Vocab',
      humanDisease: 'Human Disease',
      subcellularLoc: 'Subcellular',
      ncbi: 'NCBI',
      chebi: 'ChEBI'
    };
    return Object.keys(labels)
      .map(key => ({
        name: labels[key],
        count: counts[key] || 0
      }))
      .filter(item => item.count > 0);
  });

  outputLines = signal<{text: string; type: string}[]>([]);

  async ngOnInit(): Promise<void> {
    this.wails.getBackendPort().then(port => this.backendPort.set(port)).catch(() => undefined);
    await this.refreshStats();
  }

  ngOnDestroy(): void {}

  openBackupUpdate(): void {
    void this.wails.openBackupUpdatePanel();
  }

  async refreshStats(): Promise<void> {
    try {
      const [schemas, templates, ontologies] = await Promise.all([
        this.wails.getSchemaCount(),
        this.wails.getColumnTemplateCount(),
        this.wails.getOntologyCounts()
      ]);

      this.schemaCount.set(schemas);
      this.columnTemplateCount.set(templates);
      this.ontologyCounts.set(ontologies);

      this.updateCommandCount('sync-schemas', schemas);
      this.updateCommandCount('load-column-templates', templates);
      this.updateCommandCount('load-ontologies', ontologies['total'] || 0);

    } catch (error) {
      this.wails.logToFile(`Stat refresh failure: ${error}`);
    }
  }

  private updateCommandCount(name: string, count: number): void {
    this.commands.update(cmds =>
      cmds.map(cmd => cmd.name === name ? { ...cmd, count } : cmd)
    );
  }

  toggleExpanded(name: string): void {
    this.commands.update(cmds =>
      cmds.map(cmd => cmd.name === name ? { ...cmd, expanded: !cmd.expanded } : cmd)
    );
  }

  getOptionValue(cmdName: string, optionKey: string): boolean | number | string | string[] {
    const cmd = this.commands().find(c => c.name === cmdName);
    const option = cmd?.options.find(o => o.key === optionKey);
    return option?.value ?? false;
  }

  setOptionValue(cmdName: string, optionKey: string, value: boolean | number | string | string[]): void {
    this.commands.update(cmds =>
      cmds.map(cmd => {
        if (cmd.name !== cmdName) return cmd;
        return {
          ...cmd,
          options: cmd.options.map(opt =>
            opt.key === optionKey ? { ...opt, value } : opt
          )
        };
      })
    );
  }

  toggleOntologyType(type: string): void {
    const currentTypes = this.getOptionValue('load-ontologies', 'types') as string[];
    const newTypes = currentTypes.includes(type)
      ? currentTypes.filter(t => t !== type)
      : [...currentTypes, type];
    this.setOptionValue('load-ontologies', 'types', newTypes);
  }

  isOntologyTypeSelected(type: string): boolean {
    const types = this.getOptionValue('load-ontologies', 'types') as string[];
    return types.includes(type);
  }

  usesSnapshot(name: string, key: string): boolean {
    return name === 'load-ontologies' && (key === 'noLimit' || key === 'limit') && this.getOptionValue(name, 'source') === 'snapshot';
  }

  commandProgress(name: string): CommandProgress | null {
    const progress = this.wails.commandProgress();
    for (const command of MANAGEMENT_COMMANDS[name] ?? []) {
      if (progress[command]) {
        return progress[command];
      }
    }
    return null;
  }

  progressLabel(progress: CommandProgress): string {
    return progress.text.replace(/\|[^|]*\|/, ' ').replace(/\s+/g, ' ').trim();
  }

  async runCommand(name: string): Promise<void> {
    this.wails.clearCommandProgress(MANAGEMENT_COMMANDS[name] ?? []);
    this.setCommandStatus(name, true);
    this.addOutput(`Initiating ${name} process...`, 'info');

    const cmd = this.commands().find(c => c.name === name);
    const options = cmd?.options.reduce((acc, opt) => ({ ...acc, [opt.key]: opt.value }), {}) ?? {};

    try {
      switch (name) {
        case 'sync-schemas':
          await this.wails.runSyncSchemas(options as SyncSchemasOptions);
          break;
        case 'load-column-templates':
          await this.wails.runLoadColumnTemplates(options as LoadColumnTemplatesOptions);
          break;
        case 'load-ontologies':
          await this.wails.runLoadAllOntologies(options as LoadOntologiesOptions);
          break;
        case 'import-initial-database':
          await this.wails.importInitialDatabase();
          break;
      }

      this.wails.clearCommandProgress(MANAGEMENT_COMMANDS[name] ?? []);
      this.setCommandStatus(name, false, true);
      this.addOutput('Process completed successfully.', 'success');
      await this.refreshStats();
    } catch (error) {
      this.wails.clearCommandProgress(MANAGEMENT_COMMANDS[name] ?? []);
      this.setCommandStatus(name, false, false);
      this.addOutput(`Process failed: ${error}`, 'error');
    }
  }


  private setCommandStatus(name: string, running: boolean, success: boolean | null = null): void {
    this.commands.update(cmds =>
      cmds.map(cmd => cmd.name === name ? { ...cmd, running, success: success ?? cmd.success } : cmd)
    );
  }

  private addOutput(text: string, type: string): void {
    this.outputLines.update(lines => [...lines.slice(1 - TERMINAL_LINES_KEPT), { text, type }]);
    setTimeout(() => this.scrollToBottom(), 10);
  }

  private scrollToBottom(): void {
    if (this.terminalViewport) {
      const el = this.terminalViewport.nativeElement;
      el.scrollTop = el.scrollHeight;
    }
  }
}
