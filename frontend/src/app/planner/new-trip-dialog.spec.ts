import { TestBed } from '@angular/core/testing';
import { MatDialogRef } from '@angular/material/dialog';
import { NewTripDialog } from './new-trip-dialog';

describe('NewTripDialog visual date range picker', () => {
  let ref: { close: ReturnType<typeof vi.fn> };

  beforeEach(() => {
    ref = { close: vi.fn() };
    TestBed.configureTestingModule({
      imports: [NewTripDialog],
      providers: [{ provide: MatDialogRef, useValue: ref }],
    });
  });

  it('renders an Angular Material date range picker instead of raw native date inputs', () => {
    const fixture = TestBed.createComponent(NewTripDialog);
    fixture.detectChanges();
    const el: HTMLElement = fixture.nativeElement;
    expect(el.querySelector('mat-date-range-input')).not.toBeNull();
    expect(el.querySelector('mat-datepicker-toggle')).not.toBeNull();
    expect(el.querySelector('mat-date-range-picker')).not.toBeNull();
    expect(el.querySelector('input[type="date"]')).toBeNull();
  });

  it('formats a readable summary and submits YYYY-MM-DD dates', () => {
    const fixture = TestBed.createComponent(NewTripDialog);
    const comp = fixture.componentInstance;
    comp.form.setValue({
      name: '  Paris with Friends  ',
      destination: '  Paris  ',
      startDate: new Date(2026, 4, 12), // May 12, 2026
      endDate: new Date(2026, 4, 15),   // May 15, 2026
    });
    comp.anchors = ['Louvre'];
    fixture.detectChanges();

    expect(comp.form.valid).toBe(true);
    expect(comp.dateSummary()).toBe('Tue, May 12 – Fri, May 15, 2026 (4 days)');
    expect(fixture.nativeElement.textContent).toContain('Tue, May 12 – Fri, May 15, 2026 (4 days)');

    comp.submit();
    expect(ref.close).toHaveBeenCalledWith({
      name: 'Paris with Friends',
      destination: 'Paris',
      startDate: '2026-05-12',
      endDate: '2026-05-15',
      anchors: ['Louvre'],
      memberEmails: [],
    });
  });

  it('rejects inverted date ranges and trips longer than 14 days', () => {
    const fixture = TestBed.createComponent(NewTripDialog);
    const comp = fixture.componentInstance;

    comp.form.setValue({
      name: 'Too Long',
      destination: 'Tokyo',
      startDate: new Date(2026, 5, 1),
      endDate: new Date(2026, 5, 20), // 20 days
    });
    expect(comp.form.hasError('maxTripDays')).toBe(true);
    expect(comp.form.invalid).toBe(true);
    comp.submit();
    expect(ref.close).not.toHaveBeenCalled();

    comp.form.setValue({
      name: 'Backwards',
      destination: 'Tokyo',
      startDate: new Date(2026, 5, 10),
      endDate: new Date(2026, 5, 5),
    });
    expect(comp.form.hasError('dateOrder')).toBe(true);
    expect(comp.form.invalid).toBe(true);
    comp.submit();
    expect(ref.close).not.toHaveBeenCalled();
  });
});
