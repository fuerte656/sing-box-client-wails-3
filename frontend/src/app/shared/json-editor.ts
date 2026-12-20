import {
  Component,
  DestroyRef,
  ElementRef,
  OutputEmitterRef,
  InputSignal,
  WritableSignal,
  afterNextRender,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
} from '@angular/core';
import { MatIconModule } from '@angular/material/icon';
import { MatIconButton } from '@angular/material/button';
import { MatTooltipModule } from '@angular/material/tooltip';
import { autocompletion } from '@codemirror/autocomplete';
import { json } from '@codemirror/lang-json';
import { Diagnostic, linter, lintGutter } from '@codemirror/lint';
import { Compartment, EditorState, Extension } from '@codemirror/state';
import { oneDark } from '@codemirror/theme-one-dark';
import { EditorView, keymap } from '@codemirror/view';
import { indentWithTab } from '@codemirror/commands';
import { basicSetup } from 'codemirror';
import { clipboard } from '../core/host/clipboard';
import { jsonErrorOffset, parseConfig, toStrictJson } from '../core/json';
import { SchemaService } from '../core/schema.service';
import { SettingsService, ThemeMode } from '../core/settings.service';
import { deprecationDiagnostics } from './json-deprecation';
import { schemaCompletion } from './json-schema-completion';

/**
 * Lints JSON while tolerating comments and trailing commas, which sing-box accepts, and adds
 * warnings for fields sing-box 1.16 removes (see json-deprecation.ts).
 */
const jsonWithCommentsLinter: Extension = linter((view): Diagnostic[] => {
  const text: string = view.state.doc.toString();
  if (!text.trim()) return [];
  const diagnostics: Diagnostic[] = [];
  try {
    JSON.parse(toStrictJson(text));
  } catch (e) {
    const offset: number = Math.min(jsonErrorOffset(e, text) ?? 0, text.length);
    diagnostics.push({
      from: offset,
      to: Math.min(offset + 1, text.length),
      severity: 'error',
      message: (e as Error).message,
    });
  }
  diagnostics.push(...deprecationDiagnostics(text));
  return diagnostics;
});

/**
 * CodeMirror 6 based JSON editor (the desktop equivalent of SFA's sora-editor screen):
 * syntax highlighting, folding, bracket matching, search (Ctrl+F), undo history and live lint.
 */
@Component({
  selector: 'app-json-editor',
  imports: [MatIconButton, MatIconModule, MatTooltipModule],
  template: `
    <button mat-icon-button class="copy" matTooltip="Copy configuration" aria-label="Copy configuration" (click)="copy()">
      <mat-icon>{{ copied() ? 'check' : 'content_copy' }}</mat-icon>
    </button>
  `,
  styles: `
    :host {
      display: block;
      overflow: hidden;
      border: 1px solid var(--mat-sys-outline-variant);
      border-radius: 12px;
      position: relative;
    }
    :host .copy {
      position: absolute;
      top: 4px;
      right: 4px;
      z-index: 1;
    }
    :host ::ng-deep .cm-editor {
      height: 100%;
      font-size: 13px;
    }
    :host ::ng-deep .cm-scroller {
      font-family: 'Cascadia Mono', Consolas, 'Courier New', monospace;
    }
    :host ::ng-deep .cm-editor.cm-focused {
      outline: none;
    }
  `,
})
export class JsonEditor {
  private readonly host: ElementRef<HTMLElement> = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly settingsService: SettingsService = inject(SettingsService);
  private readonly schemaService: SchemaService = inject(SchemaService);

  readonly value: InputSignal<string> = input('');
  readonly readOnly: InputSignal<boolean> = input(false);
  readonly valueChange: OutputEmitterRef<string> = output<string>();
  /** True briefly after a copy, so the icon confirms it. */
  readonly copied: WritableSignal<boolean> = signal(false);

  private view?: EditorView;
  private readonly themeCompartment: Compartment = new Compartment();
  private readonly readOnlyCompartment: Compartment = new Compartment();
  private readonly darkQuery: MediaQueryList = matchMedia('(prefers-color-scheme: dark)');
  private copiedTimer?: ReturnType<typeof setTimeout>;

  constructor() {
    afterNextRender(() => {
      this.view = new EditorView({
        parent: this.host.nativeElement,
        state: EditorState.create({
          doc: untracked(this.value),
          extensions: [
            basicSetup,
            keymap.of([indentWithTab]),
            json(),
            // Schema-driven completion from the installed core; replaces the default sources.
            autocompletion({ override: [schemaCompletion(this.schemaService)], activateOnTyping: true }),
            lintGutter(),
            jsonWithCommentsLinter,
            this.themeCompartment.of(this.isDark() ? oneDark : []),
            this.readOnlyCompartment.of(this.readOnlyExtensions(untracked(this.readOnly))),
            EditorView.updateListener.of((update) => {
              if (update.docChanged) this.valueChange.emit(update.state.doc.toString());
            }),
          ],
        }),
      });
    });

    // External value changes (initial load, Format) replace the document.
    effect(() => {
      const value: string = this.value();
      const view: EditorView | undefined = this.view;
      if (view && value !== view.state.doc.toString()) {
        view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: value } });
      }
    });
    effect(() => {
      const readOnly: boolean = this.readOnly();
      this.view?.dispatch({ effects: this.readOnlyCompartment.reconfigure(this.readOnlyExtensions(readOnly)) });
    });
    effect(() => {
      void this.settingsService.values().theme;
      this.applyTheme();
    });

    const onSchemeChange: () => void = () => this.applyTheme();
    this.darkQuery.addEventListener('change', onSchemeChange);
    inject(DestroyRef).onDestroy(() => {
      this.darkQuery.removeEventListener('change', onSchemeChange);
      clearTimeout(this.copiedTimer);
      this.view?.destroy();
    });
  }

  /** Copies the document to the system clipboard; the icon confirms it for a moment. */
  async copy(): Promise<void> {
    const view: EditorView | undefined = this.view;
    if (!view) return;
    await clipboard.writeText(view.state.doc.toString());
    this.copied.set(true);
    clearTimeout(this.copiedTimer);
    this.copiedTimer = setTimeout(() => this.copied.set(false), 1500);
  }

  /** Pretty-prints the document with 2-space indentation; throws on invalid JSON. */
  format(): void {
    const view: EditorView | undefined = this.view;
    if (!view) return;
    const formatted: string = JSON.stringify(parseConfig(view.state.doc.toString()), null, 2) + '\n';
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: formatted } });
  }

  focus(): void {
    this.view?.focus();
  }

  private readOnlyExtensions(readOnly: boolean) {
    return [EditorState.readOnly.of(readOnly), EditorView.editable.of(!readOnly)];
  }

  private isDark(): boolean {
    const theme: ThemeMode = this.settingsService.values().theme;
    return theme === 'dark' || (theme === 'system' && this.darkQuery.matches);
  }

  private applyTheme(): void {
    this.view?.dispatch({ effects: this.themeCompartment.reconfigure(this.isDark() ? oneDark : []) });
  }
}
