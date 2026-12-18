import {
  Component,
  ElementRef,
  OnChanges,
  OnDestroy,
  OnInit,
  SimpleChanges,
  ViewChild,
  ChangeDetectionStrategy,
  Input,
  computed,
  inject,
  output,
  signal
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { HttpClient } from '@angular/common/http';

export interface ServerDrawing {
  name: string;
  type: string;
  sizeFormatted: string;
  source: 'sample' | 'upload';
}

export interface ActiveDrawingMeta {
  name: string;
  type: 'DWG' | 'DXF';
  sizeFormatted: string;
  entities: number;
}

export interface CadLayoutInfo {
  name: string;
  type: 'model' | 'paper';
  entityCount: number;
  viewportCount: number;
}

export interface CadLayerInfo {
  name: string;
  color: string;
  visible: boolean;
  entityCount: number;
}

interface DrawingInfoResponse {
  file?: string;
  entities: number;
  is3D?: boolean;
  layouts?: CadLayoutInfo[];
  layerDetails?: CadLayerInfo[];
}

interface Camera {
  zoom: number;
  panX: number; // CSS px
  panY: number; // CSS px
  rotation: number; // degrees (yaw in 3D)
  pitch: number; // degrees (0 = top-down, 60 = iso, 90 = front/side)
}

/** Camera + viewport size that a rendered image corresponds to. */
interface RenderedView extends Camera {
  url: string;
  w: number;
  h: number;
}

/**
 * Thin-client CAD viewer: the browser never downloads or parses the DWG/DXF.
 * Every zoom / pan / rotate sends camera parameters to the Node.js server, which
 * renders the drawing and returns a JPEG. While a request is in flight, the last
 * image is transformed with CSS so interaction stays smooth.
 */
@Component({
  selector: 'app-server-cad-viewer',
  standalone: true,
  imports: [CommonModule],
  template: `
    <div class="ssr-root" [class.light]="theme === 'light'">
      <div class="ssr-toolbar">
        <span class="status" [class.ok]="connected()">
          <span class="dot"></span>{{ connected() ? 'Render server online' : 'Render server offline' }}
        </span>

        <select class="drawing-select" [value]="file()" (change)="selectDrawing($any($event.target).value)" [disabled]="!connected() || busy()">
          @for (d of drawings(); track d.name) {
            <option [value]="d.name" [selected]="d.name === file()">[{{ d.type }}] {{ d.name }} ({{ d.sizeFormatted }})</option>
          }
        </select>

        <label class="btn" title="Upload a DWG/DXF to the server">
          Upload
          <input type="file" accept=".dwg,.dxf" hidden (change)="upload($event)" />
        </label>

        <span class="sep"></span>

        <button class="btn" (click)="zoomBy(1.25)" title="Zoom in">＋</button>
        <button class="btn" (click)="zoomBy(0.8)" title="Zoom out">－</button>
        <button class="btn" (click)="rotateBy(-15)" title="Rotate -15°">⟲</button>
        <button class="btn" (click)="rotateBy(15)" title="Rotate +15°">⟳</button>
        <button class="btn" (click)="resetView()" title="Zoom extents">Extents</button>
        <button class="btn" [class.active]="grid()" (click)="grid.set(!grid()); requestRender()">Grid</button>
        <button
          class="btn"
          [class.active]="layersOpen() || hiddenLayerCount() > 0"
          (click)="layersOpen.set(!layersOpen())"
          title="Toggle Layers / Phases panel"
        >
          Layers ({{ visibleLayerCount() }}/{{ layers().length }})
        </button>

        @if (is3D() && activeLayoutType() === 'model') {
          <span class="sep"></span>
          <button class="btn" (click)="setViewPreset('iso')" title="3D Isometric view">Iso</button>
          <button class="btn" (click)="setViewPreset('top')" title="Plan / Top view">Plan</button>
          <button class="btn" (click)="setViewPreset('front')" title="Front elevation">Front</button>
          <button class="btn" (click)="setViewPreset('back')" title="Back elevation">Back</button>
          <button class="btn" (click)="setViewPreset('left')" title="Left elevation">Left</button>
          <button class="btn" (click)="setViewPreset('right')" title="Right elevation">Right</button>
          <button class="btn" (click)="setViewPreset('bottom')" title="Bottom view">Bottom</button>
          <button class="btn" [class.active]="renderMode() === 'shaded'" (click)="toggleRenderMode()" title="Toggle Shaded / Wireframe">
            {{ renderMode() === 'shaded' ? 'Shaded' : 'Wireframe' }}
          </button>
        }

        <span class="spacer"></span>
        <span class="metric">Server render <b>{{ serverMs() }} ms</b></span>
        <span class="metric">Round trip <b>{{ roundTripMs() }} ms</b></span>
        <span class="metric">Image <b>{{ imageKb() }} KB</b></span>
      </div>

      <div class="ssr-body">
        @if (layersOpen()) {
          <aside class="layers-panel">
            <div class="layers-header">
              <strong>Layers &amp; Phases</strong>
              <div class="layers-actions">
                <button class="mini-btn" (click)="setAllLayers(true)" title="Show all layers">All</button>
                <button class="mini-btn" (click)="setAllLayers(false)" title="Hide all layers">None</button>
                <button class="mini-btn" (click)="layersOpen.set(false)" title="Close panel">✕</button>
              </div>
            </div>
            <div class="layers-search">
              <input
                type="text"
                placeholder="Filter layers / phases…"
                [value]="layerFilterText()"
                (input)="layerFilterText.set($any($event.target).value)"
              />
            </div>
            <div class="layers-list">
              @for (layer of filteredLayers(); track layer.name) {
                <div class="layer-row" [class.hidden-layer]="!isLayerOn(layer.name)">
                  <label class="layer-toggle">
                    <input
                      type="checkbox"
                      [checked]="isLayerOn(layer.name)"
                      (change)="toggleLayer(layer.name)"
                    />
                    <span class="swatch" [style.background]="layer.color"></span>
                    <span class="layer-name" [title]="layer.name">{{ layer.name }}</span>
                  </label>
                  <span class="layer-count">{{ layer.entityCount }}</span>
                  <button class="only-btn" (click)="isolateLayer(layer.name)" title="Show only this layer">Only</button>
                </div>
              } @empty {
                <div class="layers-empty">No matching layers</div>
              }
            </div>
          </aside>
        }

        <div
          #viewport
          class="ssr-viewport"
          (wheel)="onWheel($event)"
          (pointerdown)="onPointerDown($event)"
          (dblclick)="resetView()"
          (contextmenu)="$event.preventDefault()"
        >
          @if (view(); as v) {
            <img class="ssr-image" [src]="v.url" [style.width.px]="v.w" [style.height.px]="v.h"
                 [style.transform]="previewTransform()" draggable="false" alt="Server rendered CAD view" />
          }

          @if (!connected()) {
            <div class="overlay">
              <h3>Node.js render server is not running</h3>
              <code>cd backend &amp;&amp; npm start</code>
              <button class="btn" (click)="init()">Retry</button>
            </div>
          } @else if (busy()) {
            <div class="overlay subtle"><div class="spinner"></div><span>{{ busyText() }}</span></div>
          }

          @if (error()) {
            <div class="error-toast" (click)="error.set(null)">{{ error() }}</div>
          }

          <div class="hud">
            <span>{{ file() }}</span>
            <span>{{ activeLayout() }}</span>
            <span>{{ entities() }} entities</span>
            @if (is3D() && activeLayoutType() === 'model') { <span>3D</span> }
            <span>zoom {{ cam().zoom.toFixed(2) }}×</span>
            <span>rot {{ normRot(cam().rotation) }}°</span>
            @if (is3D() && activeLayoutType() === 'model') { <span>tilt {{ cam().pitch.toFixed(0) }}°</span> }
            @if (inFlight()) { <span class="live">rendering…</span> }
          </div>
          <div class="hints">
            Wheel: zoom · Left drag: pan · Right / Shift drag: {{ is3D() && activeLayoutType() === 'model' ? '3D orbit' : 'rotate' }} · Double-click: extents
          </div>
        </div>
      </div>

      @if (layouts().length > 0) {
        <div class="layout-tabs">
          <span class="tabs-label">Sheets:</span>
          @for (lay of layouts(); track lay.name) {
            <button
              class="layout-tab"
              [class.active]="activeLayout() === lay.name"
              (click)="selectLayout(lay.name)"
              [title]="lay.type === 'model' ? 'Model Space' : 'Paper Space Sheet (' + lay.viewportCount + ' viewports)'"
            >
              <span class="tab-kind">{{ lay.type === 'model' ? 'MODEL' : 'SHEET' }}</span>
              <span>{{ lay.name }}</span>
              @if (lay.type === 'paper' && lay.viewportCount > 0) {
                <span class="vp-badge">{{ lay.viewportCount }} vp</span>
              }
            </button>
          }
        </div>
      }
    </div>
  `,
  styleUrls: ['./server-cad-viewer.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class ServerCadViewerComponent implements OnInit, OnChanges, OnDestroy {
  @ViewChild('viewport', { static: true }) viewportRef!: ElementRef<HTMLDivElement>;
  @Input() theme: 'dark' | 'light' = 'dark';
  @Input() serverUrl = 'http://localhost:3000';
  drawingChanged = output<ActiveDrawingMeta>();

  private http = inject(HttpClient);

  connected = signal(false);
  drawings = signal<ServerDrawing[]>([]);
  file = signal('architectural_-_annotation_scaling_and_multileaders.dwg');
  entities = signal(0);
  is3D = signal(false);
  renderMode = signal<'shaded' | 'wireframe'>('shaded');
  busy = signal(false);
  busyText = signal('');
  error = signal<string | null>(null);
  grid = signal(true);

  layouts = signal<CadLayoutInfo[]>([]);
  activeLayout = signal('Model');
  activeLayoutType = computed<'model' | 'paper'>(() => {
    const match = this.layouts().find((l) => l.name === this.activeLayout());
    return match?.type ?? 'model';
  });

  layers = signal<CadLayerInfo[]>([]);
  hiddenLayers = signal<Set<string>>(new Set());
  layersOpen = signal(false);
  layerFilterText = signal('');
  filteredLayers = computed(() => {
    const q = this.layerFilterText().trim().toLowerCase();
    const list = this.layers();
    return q ? list.filter((l) => l.name.toLowerCase().includes(q)) : list;
  });
  hiddenLayerCount = computed(() => this.hiddenLayers().size);
  visibleLayerCount = computed(() => Math.max(0, this.layers().length - this.hiddenLayers().size));

  /** Camera the user is currently looking at. */
  cam = signal<Camera>({ zoom: 1, panX: 0, panY: 0, rotation: 0, pitch: 0 });
  /** Camera of the image currently on screen. */
  view = signal<RenderedView | null>(null);

  inFlight = signal(false);
  serverMs = signal(0);
  roundTripMs = signal(0);
  imageKb = signal(0);

  /**
   * Exact affine transform that maps the displayed image (rendered with view camera)
   * onto the current camera, so pan/zoom/rotate feel instant before the new image arrives.
   */
  previewTransform = computed(() => {
    const v = this.view();
    const c = this.cam();
    if (!v) return 'none';
    const k = c.zoom / v.zoom;
    // In 3D orbit, only apply pan/zoom CSS preview (skip 2D flat spin)
    const in3DMode = this.is3D() && this.activeLayoutType() === 'model';
    const rotDelta = in3DMode || Math.abs(c.pitch) > 0.01 || Math.abs(v.pitch) > 0.01 ? 0 : c.rotation - v.rotation;
    const t = (rotDelta * Math.PI) / 180;
    const a = k * Math.cos(t), b = k * Math.sin(t);
    const ox = v.w / 2 + v.panX, oy = v.h / 2 + v.panY; // old model anchor
    const nx = v.w / 2 + c.panX, ny = v.h / 2 + c.panY; // new model anchor
    const e = nx - (a * ox - b * oy);
    const f = ny - (b * ox + a * oy);
    if (Math.abs(a - 1) < 1e-9 && Math.abs(b) < 1e-9 && Math.abs(e) < 1e-6 && Math.abs(f) < 1e-6) return 'none';
    return `matrix(${a}, ${b}, ${-b}, ${a}, ${e}, ${f})`;
  });

  private seq = 0;
  private appliedSeq = 0;
  private dirty = false;
  private drag: { mode: 'pan' | 'rotate'; x: number; y: number } | null = null;
  private resizeObserver?: ResizeObserver;
  private statusTimer?: ReturnType<typeof setInterval>;
  private renderTimer?: ReturnType<typeof setTimeout>;
  private lastViewportSize = { w: 0, h: 0 };

  ngOnInit(): void {
    this.init();
    this.resizeObserver = new ResizeObserver(() => {
      const { w, h } = this.size();
      if (w === this.lastViewportSize.w && h === this.lastViewportSize.h) return;
      this.lastViewportSize = { w, h };
      if (this.view()) this.scheduleRender(120);
    });
    this.resizeObserver.observe(this.viewportRef.nativeElement);
    window.addEventListener('pointermove', this.onPointerMove);
    window.addEventListener('pointerup', this.onPointerUp);
    this.statusTimer = setInterval(() => !this.connected() && this.init(), 5000);
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['theme'] && !changes['theme'].firstChange && this.connected()) {
      this.requestRender();
    }
  }

  ngOnDestroy(): void {
    this.resizeObserver?.disconnect();
    window.removeEventListener('pointermove', this.onPointerMove);
    window.removeEventListener('pointerup', this.onPointerUp);
    clearInterval(this.statusTimer);
    clearTimeout(this.renderTimer);
    const currentView = this.view();
    if (currentView) URL.revokeObjectURL(currentView.url);
  }

  init(): void {
    this.http.get<{ drawings: ServerDrawing[] }>(`${this.serverUrl}/api/drawings`).subscribe({
      next: (res) => {
        this.connected.set(true);
        this.drawings.set(res.drawings);
        const current = res.drawings.find((d) => d.name === this.file()) ?? res.drawings[0];
        if (current) this.selectDrawing(current.name, true);
      },
      error: () => this.connected.set(false)
    });
  }

  selectDrawing(name: string, force = false): void {
    if (!name || (!force && name === this.file())) return;
    this.file.set(name);
    this.busy.set(true);
    this.busyText.set(`Server is parsing ${name}…`);
    // First call parses + caches the drawing on the server; afterwards only camera params travel.
    this.http.get<DrawingInfoResponse>(`${this.serverUrl}/api/drawings/${encodeURIComponent(name)}`).subscribe({
      next: (info) => {
        this.applyDrawingInfo(name, info);
      },
      error: (err) => this.fail(err)
    });
  }

  private applyDrawingInfo(name: string, info: DrawingInfoResponse): void {
    this.entities.set(info.entities);
    this.is3D.set(Boolean(info.is3D));
    const lays = info.layouts?.length
      ? info.layouts
      : [{ name: 'Model', type: 'model' as const, entityCount: info.entities, viewportCount: 0 }];
    this.layouts.set(lays);
    this.activeLayout.set(lays[0].name);

    const layerList = info.layerDetails || [];
    this.layers.set(layerList);
    this.hiddenLayers.set(new Set(layerList.filter((l) => !l.visible).map((l) => l.name)));

    this.view.set(null);
    this.busy.set(false);
    this.emitActiveDrawing(name, info.entities);
    this.resetView();
  }

  upload(event: Event): void {
    const input = event.target as HTMLInputElement;
    const f = input.files?.[0];
    input.value = '';
    if (!f) return;
    this.uploadFile(f);
  }

  uploadFile(f: File): void {
    const form = new FormData();
    form.append('file', f);
    this.busy.set(true);
    this.busyText.set(`Uploading ${f.name} to server…`);
    this.http.post<DrawingInfoResponse>(`${this.serverUrl}/api/upload`, form).subscribe({
      next: (res) => {
        const uploadedName = res.file || f.name;
        this.http.get<{ drawings: ServerDrawing[] }>(`${this.serverUrl}/api/drawings`)
          .subscribe((r) => {
            this.drawings.set(r.drawings);
            this.emitActiveDrawing(uploadedName, res.entities);
          });
        this.file.set(uploadedName);
        this.applyDrawingInfo(uploadedName, res);
      },
      error: (err) => this.fail(err)
    });
  }

  // ---------------- layouts & layers ----------------

  selectLayout(name: string): void {
    if (!name || name === this.activeLayout()) return;
    this.activeLayout.set(name);
    this.view.set(null);
    this.resetView();
  }

  isLayerOn(name: string): boolean {
    return !this.hiddenLayers().has(name);
  }

  toggleLayer(name: string): void {
    this.hiddenLayers.update((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
    this.requestRender();
  }

  isolateLayer(name: string): void {
    const hidden = new Set<string>();
    for (const l of this.layers()) {
      if (l.name !== name) hidden.add(l.name);
    }
    this.hiddenLayers.set(hidden);
    this.requestRender();
  }

  setAllLayers(visible: boolean): void {
    if (visible) {
      this.hiddenLayers.set(new Set());
    } else {
      this.hiddenLayers.set(new Set(this.layers().map((l) => l.name)));
    }
    this.requestRender();
  }

  private emitActiveDrawing(name: string, entities: number): void {
    const match = this.drawings().find((d) => d.name === name);
    const type: 'DWG' | 'DXF' = name.toLowerCase().endsWith('.dxf') ? 'DXF' : 'DWG';
    this.drawingChanged.emit({
      name,
      type,
      sizeFormatted: match?.sizeFormatted ?? '',
      entities
    });
  }

  // ---------------- camera operations ----------------

  resetView(): void {
    const d3 = this.is3D() && this.activeLayoutType() === 'model';
    this.cam.set({ zoom: 1, panX: 0, panY: 0, rotation: d3 ? -35 : 0, pitch: d3 ? 60 : 0 });
    this.requestRender();
  }

  setViewPreset(preset: 'iso' | 'top' | 'front' | 'back' | 'left' | 'right' | 'bottom'): void {
    const map: Record<string, { rotation: number; pitch: number }> = {
      iso: { rotation: -35, pitch: 60 },
      top: { rotation: 0, pitch: 0 },
      front: { rotation: 0, pitch: 90 },
      back: { rotation: 180, pitch: 90 },
      left: { rotation: 90, pitch: 90 },
      right: { rotation: -90, pitch: 90 },
      bottom: { rotation: 0, pitch: 180 }
    };
    const p = map[preset];
    this.cam.set({ zoom: 1, panX: 0, panY: 0, rotation: p.rotation, pitch: p.pitch });
    this.requestRender();
  }

  toggleRenderMode(): void {
    this.renderMode.update((m) => (m === 'shaded' ? 'wireframe' : 'shaded'));
    this.requestRender();
  }

  /** Zoom keeping the point (sx, sy) in viewport coordinates fixed. Defaults to viewport center. */
  zoomBy(factor: number, sx?: number, sy?: number, debounce = false): void {
    const { w, h } = this.size();
    const qx = (sx ?? w / 2) - w / 2, qy = (sy ?? h / 2) - h / 2;
    const c = this.cam();
    const zoom = Math.min(Math.max(c.zoom * factor, 0.05), 5000);
    const f = zoom / c.zoom;
    this.cam.set({ ...c, zoom, panX: qx - f * (qx - c.panX), panY: qy - f * (qy - c.panY) });
    if (debounce) this.scheduleRender(120);
    else this.requestRender();
  }

  /** Rotate about the viewport center. */
  rotateBy(deg: number, debounce = false): void {
    const c = this.cam();
    const t = (deg * Math.PI) / 180;
    const cos = Math.cos(t), sin = Math.sin(t);
    this.cam.set({
      ...c,
      rotation: c.rotation + deg,
      panX: c.panX * cos - c.panY * sin,
      panY: c.panX * sin + c.panY * cos
    });
    if (debounce) this.scheduleRender(120);
    else this.requestRender();
  }

  normRot(r: number): string {
    return (((r % 360) + 360) % 360).toFixed(0);
  }

  // ---------------- input ----------------

  onWheel(e: WheelEvent): void {
    e.preventDefault();
    const rect = this.viewportRef.nativeElement.getBoundingClientRect();
    this.zoomBy(Math.exp(-e.deltaY * 0.0015), e.clientX - rect.left, e.clientY - rect.top, true);
  }

  onPointerDown(e: PointerEvent): void {
    if (!this.connected() || (e.button !== 0 && e.button !== 2)) return;
    this.drag = { mode: e.button === 2 || e.shiftKey ? 'rotate' : 'pan', x: e.clientX, y: e.clientY };
  }

  private onPointerMove = (e: PointerEvent) => {
    if (!this.drag) return;
    const dx = e.clientX - this.drag.x, dy = e.clientY - this.drag.y;
    this.drag.x = e.clientX;
    this.drag.y = e.clientY;
    if (this.drag.mode === 'pan') {
      const c = this.cam();
      this.cam.set({ ...c, panX: c.panX + dx, panY: c.panY + dy });
      this.scheduleRender(120);
    } else if (this.is3D() && this.activeLayoutType() === 'model') {
      const c = this.cam();
      const pitch = Math.min(Math.max(c.pitch + dy * 0.45, -180), 180);
      this.cam.set({ ...c, rotation: c.rotation + dx * 0.45, pitch });
      this.scheduleRender(60);
    } else {
      this.rotateBy(dx * 0.4, true);
    }
  };

  private onPointerUp = () => {
    if (!this.drag) return;
    this.drag = null;
    if (this.renderTimer) {
      clearTimeout(this.renderTimer);
      this.renderTimer = undefined;
      this.requestRender();
    }
  };

  // ---------------- server rendering ----------------

  private scheduleRender(delayMs = 120): void {
    clearTimeout(this.renderTimer);
    this.renderTimer = setTimeout(() => {
      this.renderTimer = undefined;
      this.requestRender();
    }, delayMs);
  }

  private size() {
    const el = this.viewportRef.nativeElement;
    return { w: Math.max(el.clientWidth, 100), h: Math.max(el.clientHeight, 100) };
  }

  /**
   * At most one render request in flight. If the camera changes meanwhile, exactly one more
   * request is sent when the current one finishes (latest state wins, no request flood).
   */
  requestRender(): void {
    clearTimeout(this.renderTimer);
    this.renderTimer = undefined;
    if (!this.connected() || this.busy()) return;
    if (this.inFlight()) {
      this.dirty = true;
      return;
    }
    this.dirty = false;
    const { w, h } = this.size();
    const c = this.cam();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const params = new URLSearchParams({
      file: this.file(),
      layout: this.activeLayout(),
      width: String(Math.round(w * dpr)),
      height: String(Math.round(h * dpr)),
      zoom: c.zoom.toFixed(6),
      panX: (c.panX * dpr).toFixed(2),
      panY: (c.panY * dpr).toFixed(2),
      rotation: c.rotation.toFixed(3),
      pitch: c.pitch.toFixed(3),
      mode: this.renderMode(),
      theme: this.theme,
      grid: String(this.grid()),
      quality: '0.85'
    });

    const allLayers = this.layers();
    const hidden = this.hiddenLayers();
    if (allLayers.length > 0 && hidden.size > 0) {
      if (hidden.size <= allLayers.length / 2) {
        params.set('hiddenLayers', Array.from(hidden).join(','));
      } else {
        const visible = allLayers.filter((l) => !hidden.has(l.name)).map((l) => l.name);
        params.set('visibleLayers', visible.join(','));
      }
    }

    const mySeq = ++this.seq;
    const started = performance.now();
    this.inFlight.set(true);

    fetch(`${this.serverUrl}/api/render?${params}`)
      .then(async (res) => {
        if (!res.ok) throw new Error(await res.text());
        const blob = await res.blob();
        if (mySeq > this.appliedSeq) {
          this.appliedSeq = mySeq;
          const old = this.view();
          const url = URL.createObjectURL(blob);
          // decode before swapping to avoid a flash
          const img = new Image();
          img.src = url;
          await img.decode().catch(() => {});
          this.view.set({ ...c, url, w, h });
          if (old) URL.revokeObjectURL(old.url);
          this.serverMs.set(Number(res.headers.get('X-Render-Time-Ms') || 0));
          this.roundTripMs.set(Math.round(performance.now() - started));
          this.imageKb.set(Math.round(blob.size / 1024));
        }
      })
      .catch((err) => this.fail(err))
      .finally(() => {
        this.inFlight.set(false);
        if (this.dirty) this.requestRender();
      });
  }

  private fail(err: any): void {
    this.busy.set(false);
    const msg = err?.error?.error || err?.message || 'Request failed';
    if (err?.status === 0 || err instanceof TypeError) this.connected.set(false);
    this.error.set(msg);
  }
}
