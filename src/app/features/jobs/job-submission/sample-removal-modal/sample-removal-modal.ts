import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import type { MetadataColumn, MetadataTable } from '@noatgnu/cupcake-vanilla';

export interface SampleChoice {
  index: number;
  name: string;
}

/**
 * The 1-based sample indices a modifier's sample ranges cover, such as [1, 2, 3, 5] for "1-3,5".
 */
export function sampleIndicesOf(ranges: string): number[] {
  return (ranges || '').split(',').flatMap(part => {
    const [start, end] = part.trim().split('-').map(value => parseInt(value, 10));
    if (isNaN(start)) {
      return [];
    }
    return isNaN(end) ? [start] : Array.from({ length: end - start + 1 }, (_, offset) => start + offset);
  });
}

/**
 * Each sample of a table with its source name, or "Sample n" when it has none.
 */
export function sampleNames(table: MetadataTable): SampleChoice[] {
  const source: MetadataColumn | undefined = (table.columns || []).find(column => column.name === 'source name');
  return Array.from({ length: table.sampleCount }, (_, offset) => {
    const index = offset + 1;
    const modifier = (source?.modifiers || []).find(item => sampleIndicesOf(item.samples).includes(index));
    const name = (modifier ? modifier.value : source?.value) || '';
    return { index, name: name || `Sample ${index}` };
  });
}

@Component({
  imports: [],
  selector: 'app-sample-removal-modal',
  styleUrl: './sample-removal-modal.scss',
  templateUrl: './sample-removal-modal.html',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class SampleRemovalModal {
  activeModal = inject(NgbActiveModal);

  samples = signal<SampleChoice[]>([]);
  removeCount = signal(0);
  selected = signal<ReadonlySet<number>>(new Set());
  ready = computed(() => this.selected().size === this.removeCount());

  toggle(index: number, checked: boolean): void {
    const next = new Set(this.selected());
    if (checked) {
      next.add(index);
    } else {
      next.delete(index);
    }
    this.selected.set(next);
  }

  remove(): void {
    if (this.ready()) {
      this.activeModal.close([...this.selected()].sort((a, b) => a - b));
    }
  }
}
