import {
  Component,
  ElementRef,
  Input,
  OnChanges,
  OnDestroy,
  OnInit,
  SimpleChanges,
  ViewChild,
  ChangeDetectionStrategy,
  output,
  signal
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { createApp, h, reactive, App as VueApp } from 'vue';
import { MlCadViewer, i18n } from '@mlightcad/cad-viewer';
import ElementPlus from 'element-plus';
import { CadEngineService } from '../../services/cad-engine.service';

@Component({
  selector: 'app-cad-viewer',
  standalone: true,
  imports: [CommonModule],
  template: `
    <div class="cad-viewer-wrapper" [class.theme-dark]="theme === 'dark'" [class.theme-light]="theme === 'light'">
      @if (isLoading()) {
        <div class="viewer-loader">
          <div class="spinner"></div>
          <p>Processing AutoCAD Drawing via WebAssembly & WebGL...</p>
          <span class="sub-loader">{{ loadingFileName() || 'Initializing drawing viewport' }}</span>
        </div>
      }

      @if (errorMessage()) {
        <div class="viewer-error">
          <div class="error-card">
            <svg class="error-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <circle cx="12" cy="12" r="10"></circle>
              <line x1="12" y1="8" x2="12" y2="12"></line>
              <line x1="12" y1="16" x2="12.01" y2="16"></line>
            </svg>
            <h3>Drawing View Notice</h3>
            <p>{{ errorMessage() }}</p>
            <button class="retry-btn" (click)="retryLoad()">Reload Drawing</button>
          </div>
        </div>
      }

      <div #viewerMount class="viewer-canvas-host"></div>
    </div>
  `,
  styleUrls: ['./cad-viewer.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class CadViewerComponent implements OnInit, OnChanges, OnDestroy {
  @ViewChild('viewerMount', { static: true }) viewerMount!: ElementRef<HTMLDivElement>;

  @Input() url?: string;
  @Input() localFile?: File;
  @Input() theme: 'dark' | 'light' = 'dark';
  @Input() locale: 'en' | 'zh' = 'en';
  @Input() background: number = 0x14171d;

  fileLoaded = output<{ name: string; size?: number }>();
  loadingError = output<string>();

  isLoading = signal<boolean>(false);
  loadingFileName = signal<string>('');
  errorMessage = signal<string | null>(null);

  private vueApp: VueApp | null = null;
  private vueState: any = null;

  constructor(private cadEngine: CadEngineService) {}

  ngOnInit(): void {
    this.cadEngine.initConverters();
    this.mountVueViewer();
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['url'] || changes['localFile']) {
      const fileName = this.localFile?.name || (this.url ? this.url.split('/').pop() : '');
      this.loadingFileName.set(fileName || 'Drawing');
      this.errorMessage.set(null);
    }

    if (this.vueState) {
      if (changes['url'] && this.url !== undefined) {
        this.vueState.url = this.url;
        this.vueState.localFile = undefined;
      }
      if (changes['localFile'] && this.localFile !== undefined) {
        this.vueState.localFile = this.localFile;
        this.vueState.url = undefined;
      }
      if (changes['theme'] && this.theme) {
        this.vueState.theme = this.theme;
      }
      if (changes['locale'] && this.locale) {
        this.vueState.locale = this.locale;
      }
      if (changes['background'] && this.background !== undefined) {
        this.vueState.background = this.background;
      }
    }
  }

  private mountVueViewer(): void {
    if (typeof window === 'undefined' || !this.viewerMount) return;

    this.vueState = reactive({
      url: this.url,
      localFile: this.localFile,
      theme: this.theme,
      locale: this.locale,
      background: this.background,
      baseUrl: '/samples/',
      useMainThreadDraw: false,
      disableExport: false,
      progressiveRendering: true
    });

    try {
      this.vueApp = createApp({
        render: () => {
          return h(MlCadViewer, {
            url: this.vueState.url,
            localFile: this.vueState.localFile,
            theme: this.vueState.theme,
            locale: this.vueState.locale,
            background: this.vueState.background,
            baseUrl: this.vueState.baseUrl,
            useMainThreadDraw: this.vueState.useMainThreadDraw,
            disableExport: this.vueState.disableExport,
            progressiveRendering: this.vueState.progressiveRendering
          });
        }
      });

      this.vueApp.config.errorHandler = (err: any) => {
        console.error('[Vue MlCadViewer Error]:', err);
        this.errorMessage.set(String(err?.message || err));
      };

      // Install Vue plugins required by MlCadViewer
      this.vueApp.use(i18n);
      this.vueApp.use(ElementPlus);

      this.vueApp.mount(this.viewerMount.nativeElement);
    } catch (err: any) {
      console.error('[CadViewer] Failed to mount CAD viewer component:', err);
      this.errorMessage.set('Could not initialize CAD canvas engine: ' + err.message);
    }
  }

  retryLoad(): void {
    this.errorMessage.set(null);
    if (this.vueApp) {
      this.vueApp.unmount();
      this.vueApp = null;
    }
    this.mountVueViewer();
  }

  ngOnDestroy(): void {
    if (this.vueApp) {
      try {
        this.vueApp.unmount();
      } catch (e) {
        console.warn('[CadViewer] Unmount notice:', e);
      }
      this.vueApp = null;
    }
  }
}
