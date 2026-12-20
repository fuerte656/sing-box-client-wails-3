import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Directionality } from '@angular/cdk/bidi';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatSelect, MatSelectModule } from '@angular/material/select';
import { MatSlideToggleModule } from '@angular/material/slide-toggle';
import { By } from '@angular/platform-browser';
import { FormField, form } from '@angular/forms/signals';

interface Model {
  name: string;
  enabled: boolean;
  choice: string;
}

@Component({
  imports: [FormField, MatFormFieldModule, MatInputModule, MatSelectModule, MatSlideToggleModule],
  template: `
    <mat-form-field>
      <input matInput [formField]="f.name" />
    </mat-form-field>
    <mat-slide-toggle [formField]="f.enabled"></mat-slide-toggle>
    <mat-select [formField]="f.choice">
      <mat-option value="a">A</mat-option>
      <mat-option value="b">B</mat-option>
    </mat-select>
  `,
})
class Host {
  readonly model = signal<Model>({ name: '', enabled: false, choice: 'a' });
  readonly f = form(this.model);
}

describe('signal forms ControlValueAccessor interop', () => {
  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [Host],
      providers: [{ provide: Directionality, useClass: Directionality }],
    }).compileComponents();
  });

  it('native input writes through to the model', async () => {
    const fixture = TestBed.createComponent(Host);
    fixture.detectChanges();
    const input: HTMLInputElement = fixture.nativeElement.querySelector('input');
    input.value = 'hello';
    input.dispatchEvent(new Event('input'));
    await fixture.whenStable();
    expect(fixture.componentInstance.model().name).toBe('hello');
  });

  it('mat-slide-toggle writes through to the model', async () => {
    const fixture = TestBed.createComponent(Host);
    fixture.detectChanges();
    const button: HTMLElement = fixture.nativeElement.querySelector('mat-slide-toggle button');
    button.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(fixture.componentInstance.model().enabled).toBe(true);
  });

  it('mat-select writes through to the model', async () => {
    const fixture = TestBed.createComponent(Host);
    fixture.detectChanges();
    const select = fixture.debugElement.query(By.directive(MatSelect)).componentInstance as MatSelect;
    select.open();
    await fixture.whenStable();
    fixture.detectChanges();
    const option: HTMLElement = [...document.querySelectorAll('mat-option')].find((o) => o.textContent?.trim() === 'B') as HTMLElement;
    expect(option).toBeTruthy();
    option.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(fixture.componentInstance.model().choice).toBe('b');
  });
});