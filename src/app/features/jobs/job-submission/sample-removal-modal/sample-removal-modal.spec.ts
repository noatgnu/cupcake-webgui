import { ComponentFixture, TestBed } from '@angular/core/testing';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import type { MetadataTable } from '@noatgnu/cupcake-vanilla';
import { SampleRemovalModal, sampleIndicesOf, sampleNames } from './sample-removal-modal';

describe('SampleRemovalModal', () => {
  let component: SampleRemovalModal;
  let fixture: ComponentFixture<SampleRemovalModal>;
  let activeModal: jasmine.SpyObj<NgbActiveModal>;

  const table = {
    id: 1,
    sampleCount: 4,
    columns: [
      { name: 'source name', value: '', modifiers: [
        { samples: '1-2', value: 'D-HEp3' }, { samples: '4', value: 'T-HEp3 #2' }
      ] },
      { name: 'characteristics[organism]', value: 'homo sapiens', modifiers: [] }
    ]
  } as unknown as MetadataTable;

  beforeEach(async () => {
    activeModal = jasmine.createSpyObj('NgbActiveModal', ['close', 'dismiss']);
    await TestBed.configureTestingModule({
      imports: [SampleRemovalModal],
      providers: [{ provide: NgbActiveModal, useValue: activeModal }]
    }).compileComponents();

    fixture = TestBed.createComponent(SampleRemovalModal);
    component = fixture.componentInstance;
    component.samples.set(sampleNames(table));
    component.removeCount.set(2);
    fixture.detectChanges();
    await fixture.whenStable();
  });

  it('should read sample ranges', () => {
    expect(sampleIndicesOf('1-3,5')).toEqual([1, 2, 3, 5]);
    expect(sampleIndicesOf('')).toEqual([]);
  });

  it('should name each sample by its source name', () => {
    expect(sampleNames(table).map(sample => sample.name)).toEqual(['D-HEp3', 'D-HEp3', 'Sample 3', 'T-HEp3 #2']);
  });

  it('should remove only once exactly the samples asked for are chosen', () => {
    const button = (): HTMLButtonElement => fixture.nativeElement.querySelector('.btn-danger');
    expect(button().disabled).toBeTrue();
    component.toggle(4, true);
    fixture.detectChanges();
    expect(button().disabled).toBeTrue();
    component.toggle(2, true);
    fixture.detectChanges();
    expect(button().disabled).toBeFalse();
    const third: HTMLInputElement = fixture.nativeElement.querySelector('input[data-sample="3"]');
    expect(third.disabled).toBeTrue();
    button().click();
    expect(activeModal.close).toHaveBeenCalledWith([2, 4]);
  });

  it('should leave the table unchanged when cancelled', () => {
    fixture.nativeElement.querySelector('.btn-outline-secondary').click();
    expect(activeModal.dismiss).toHaveBeenCalled();
    expect(activeModal.close).not.toHaveBeenCalled();
  });
});
