import { TestBed } from '@angular/core/testing';
import { HotelCards } from './hotel-cards';
import { HotelSuggestion } from '../core/models';

describe('Hotel cards', () => {
  const hotel = (id: string, name: string, extra: Partial<HotelSuggestion> = {}): HotelSuggestion => ({
    id, name, place: { name }, area: 'Centre', reason: 'Close to everything.', nightlyCostCents: 18000,
    travel: [{ anchor: 'Louvre', minutes: 12, mode: 'TRANSIT' }], longestTravelMinutes: 12,
    overBudget: false, overTravel: false, ...extra,
  });

  function render(hotels: HotelSuggestion[], active = true) {
    const fixture = TestBed.createComponent(HotelCards);
    fixture.componentRef.setInput('hotels', hotels);
    fixture.componentRef.setInput('active', active);
    fixture.componentRef.setInput('hasAnchors', true);
    fixture.detectChanges();
    return fixture;
  }

  it('allows only one hotel to be chosen and emits it', () => {
    const fixture = render([hotel('a', 'Alpha'), hotel('b', 'Beta')]);
    const picked: string[] = [];
    fixture.componentInstance.picked.subscribe(id => picked.push(id));
    const radios = fixture.nativeElement.querySelectorAll('input[type="radio"]') as NodeListOf<HTMLInputElement>;
    radios[0].click();
    radios[1].click();
    fixture.detectChanges();
    expect(fixture.componentInstance.selected()).toBe('b');
    expect([...radios].filter(r => r.checked).length).toBe(1);
    (fixture.nativeElement.querySelector('.actions button') as HTMLButtonElement).click();
    expect(picked).toEqual(['b']);
  });

  it('shows travel times to each must-do, the nightly price and broken limits', () => {
    const fixture = render([hotel('a', 'Alpha', { overTravel: true, longestTravelMinutes: 55,
      travel: [{ anchor: 'Louvre', minutes: 55, mode: 'TRANSIT' }] })]);
    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain('Louvre: 55 min transit');
    expect(text).toContain('~USD 180/night');
    expect(text).toContain('Up to 55 min to your must-dos');
    expect(text).toContain('Over travel limit');
    expect(text).not.toContain('Over budget');
  });

  it('says when travel times are unavailable and disables picking for old offers', () => {
    const fixture = render([hotel('a', 'Alpha', { travel: [], longestTravelMinutes: null })], false);
    expect(fixture.nativeElement.textContent).toContain('Travel times unavailable');
    expect(fixture.nativeElement.querySelector('.actions')).toBeNull();
    expect(fixture.nativeElement.textContent).toContain('Previous hotel options');
  });
});
