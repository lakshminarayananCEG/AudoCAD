import {
  Component,
  OnInit,
  signal,
  computed,
  ChangeDetectionStrategy,
  inject
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { CadViewerComponent } from './components/cad-viewer/cad-viewer.component';
import { CadInspectorComponent } from './components/cad-inspector/cad-inspector.component';
import { ServerCadViewerComponent } from './components/server-cad-viewer/server-cad-viewer.component';
import { CadEngineService, DwgInspectionResult } from './services/cad-engine.service';

export interface SampleDrawing {
  id: string;
  name: string;
  filename: string;
  type: 'DWG' | 'DXF';
  size: string;
  url: string;
  description: string;
  category: 'Architecture' | 'Mechanical' | 'Healthcare' | 'Civil & GIS' | 'Standard';
}

@Component({
  selector: 'app-root',
  standalone: true,
  imports: [CommonModule, FormsModule, CadViewerComponent, CadInspectorComponent, ServerCadViewerComponent],
  templateUrl: './app.html',
  styleUrl: './app.scss',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class App implements OnInit {
  private cadEngine = inject(CadEngineService);

  readonly samples: SampleDrawing[] = [
    {
      id: 'autodesk-arch',
      name: 'Autodesk A-01 Architecture',
      filename: 'autodesk-architectural.dwg',
      type: 'DWG',
      size: '132 KB',
      url: '/samples/autodesk-architectural.dwg',
      description: 'Official Autodesk multi-room building blueprint with 64 layers',
      category: 'Architecture'
    },
    {
      id: 'uae-map',
      name: 'UAE GIS Infrastructure Map',
      filename: 'map-of-uae.dwg',
      type: 'DWG',
      size: '195 KB',
      url: '/samples/map-of-uae.dwg',
      description: 'Geographic information and infrastructure vector layout',
      category: 'Civil & GIS'
    },
    {
      id: 'baseline',
      name: 'Mechanical Baseline',
      filename: 'baseline-sample.dwg',
      type: 'DWG',
      size: '81.6 KB',
      url: '/samples/baseline-sample.dwg',
      description: 'Standard engineering mechanical drafting with dimensions and geometry',
      category: 'Mechanical'
    },
    {
      id: 'canteen',
      name: 'Architectural Canteen Plan',
      filename: 'canteen.dwg',
      type: 'DWG',
      size: '2.6 MB',
      url: '/samples/canteen.dwg',
      description: 'Detailed building architectural floor plan with walls, fixtures, and doors',
      category: 'Architecture'
    },
    {
      id: 'lockers',
      name: 'Office Lockers & Storage',
      filename: 'lockers.dwg',
      type: 'DWG',
      size: '2.2 MB',
      url: '/samples/lockers.dwg',
      description: 'Interior layout with cabinet details, block references, and grid system',
      category: 'Architecture'
    },
    {
      id: 'patient-chairs',
      name: 'Clinic Patient Chairs',
      filename: 'patient-chairs.dwg',
      type: 'DWG',
      size: '568 KB',
      url: '/samples/patient-chairs.dwg',
      description: 'Medical clinic equipment layout with blocks and multi-layer symbols',
      category: 'Healthcare'
    },
    {
      id: 'polyline-survey',
      name: 'Polyline Cadastral Survey',
      filename: 'polyline-survey_2013.dwg',
      type: 'DWG',
      size: '16.3 KB',
      url: '/samples/polyline-survey_2013.dwg',
      description: 'AutoCAD 2013 (AC1027) boundary survey polylines',
      category: 'Civil & GIS'
    },
    {
      id: 'block-color',
      name: 'CAD Color & Blocks Spec',
      filename: 'block-color.dxf',
      type: 'DXF',
      size: '606 KB',
      url: '/samples/block-color.dxf',
      description: 'Standard DXF color index (ACI) palettes and composite CAD block tests',
      category: 'Standard'
    },
    {
      id: 'hatch',
      name: 'Hatch & Fill Matrix',
      filename: 'hatch.dxf',
      type: 'DXF',
      size: '732 KB',
      url: '/samples/hatch.dxf',
      description: 'Complex boundary fills, patterns, and hatch associative boundaries',
      category: 'Standard'
    }
  ];

  readonly onlineQuickLinks = [
    {
      label: 'Autodesk Blueprint (A-01.dwg)',
      url: 'https://raw.githubusercontent.com/Developer-Autodesk/library-sample-autocad.io/master/A-01.dwg'
    },
    {
      label: 'UAE Regional Map (map-of-uae.dwg)',
      url: 'https://raw.githubusercontent.com/mlightcad/cad-data/main/data/map-of-uae.dwg'
    },
    {
      label: 'Canteen Floor Plan (canteen.dwg)',
      url: 'https://raw.githubusercontent.com/mlightcad/cad-data/main/data/canteen.dwg'
    },
    {
      label: 'NextGIS 2013 Polyline (polyline2d_2013.dwg)',
      url: 'https://raw.githubusercontent.com/nextgis/dwg_samples/master/polyline2d_line_2013.dwg'
    }
  ];

  currentUrl = signal<string>('/samples/autodesk-architectural.dwg');
  currentLocalFile = signal<File | undefined>(undefined);
  currentFileName = signal<string>('autodesk-architectural.dwg');
  currentFileType = signal<'DWG' | 'DXF'>('DWG');
  currentFileSize = signal<string>('132 KB');
  activeTab = signal<'server' | 'viewer' | 'inspector' | 'split'>('server');
  currentTheme = signal<'dark' | 'light'>('dark');
  currentBackground = computed(() => (this.currentTheme() === 'dark' ? 0x14171d : 0xf8fafc));
  isDragging = signal<boolean>(false);
  isInspecting = signal<boolean>(false);
  currentInspection = signal<DwgInspectionResult | null>(null);

  // Online URL Modal
  urlModalOpen = signal<boolean>(false);
  customUrlInput = signal<string>('');
  urlLoadingError = signal<string | null>(null);

  ngOnInit(): void {
    // In 'server' mode the browser never downloads the drawing; client-side engines start lazily.
    if (this.activeTab() !== 'server') {
      this.cadEngine.initConverters();
      this.inspectUrlDrawing(this.currentUrl());
    }
  }

  selectSample(sample: SampleDrawing): void {
    this.currentLocalFile.set(undefined);
    this.currentUrl.set(sample.url);
    this.currentFileName.set(sample.filename);
    this.currentFileType.set(sample.type);
    this.currentFileSize.set(sample.size);

    if (sample.type === 'DWG') {
      this.inspectUrlDrawing(sample.url);
    } else {
      this.currentInspection.set({
        version: 'AutoCAD DXF Exchange Format',
        layers: [
          { name: '0', color: 7, colorIndex: 7, lineType: 'Continuous' },
          { name: 'Defpoints', color: 7, colorIndex: 7, lineType: 'Continuous' }
        ],
        blocks: [],
        entityCounts: { DXF_ENTITIES: 1 },
        totalEntities: 1
      });
    }
  }

  openUrlModal(): void {
    this.urlLoadingError.set(null);
    this.urlModalOpen.set(true);
  }

  closeUrlModal(): void {
    this.urlModalOpen.set(false);
  }

  async loadFromOnlineUrl(rawUrl: string): Promise<void> {
    const url = rawUrl.trim();
    if (!url) {
      this.urlLoadingError.set('Please enter a valid URL');
      return;
    }

    this.urlLoadingError.set(null);
    const filename = url.split('/').pop()?.split('?')[0] || 'online-drawing.dwg';
    const ext = filename.toLowerCase().endsWith('.dxf') ? 'DXF' : 'DWG';

    try {
      this.isInspecting.set(true);
      const res = await fetch(url);
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}: ${res.statusText}`);
      }

      const blob = await res.blob();
      const file = new File([blob], filename, { type: ext === 'DWG' ? 'application/acad' : 'application/dxf' });
      await this.handleLoadedFile(file);
      this.closeUrlModal();
    } catch (err: any) {
      console.error('Failed to load online CAD URL:', err);
      this.urlLoadingError.set(
        'Could not fetch file from online URL. Make sure the server supports CORS or allows direct downloading: ' +
          err.message
      );
    } finally {
      this.isInspecting.set(false);
    }
  }

  async onFileInputChange(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    if (input.files && input.files.length > 0) {
      await this.handleLoadedFile(input.files[0]);
    }
    input.value = '';
  }

  async handleLoadedFile(file: File): Promise<void> {
    const ext = file.name.split('.').pop()?.toUpperCase() as 'DWG' | 'DXF' || 'DWG';
    const sizeStr = this.formatFileSize(file.size);

    this.currentUrl.set('');
    this.currentLocalFile.set(file);
    this.currentFileName.set(file.name);
    this.currentFileType.set(ext);
    this.currentFileSize.set(sizeStr);

    if (ext === 'DWG') {
      this.isInspecting.set(true);
      try {
        const buffer = await file.arrayBuffer();
        const result = await this.cadEngine.parseDwgMetadata(buffer);
        this.currentInspection.set(result);
      } catch (e) {
        console.warn('Metadata inspection notice:', e);
      } finally {
        this.isInspecting.set(false);
      }
    } else {
      this.currentInspection.set({
        version: 'AutoCAD DXF Exchange Format',
        layers: [{ name: '0', color: 7, colorIndex: 7, lineType: 'Continuous' }],
        blocks: [],
        entityCounts: { DXF_ENTITIES: 1 },
        totalEntities: 1
      });
    }
  }

  private async inspectUrlDrawing(url: string): Promise<void> {
    if (!url.toLowerCase().endsWith('.dwg')) return;
    this.isInspecting.set(true);
    try {
      const res = await fetch(url);
      if (res.ok) {
        const buffer = await res.arrayBuffer();
        const result = await this.cadEngine.parseDwgMetadata(buffer);
        this.currentInspection.set(result);
      }
    } catch (e) {
      console.warn('Could not inspect sample url:', e);
    } finally {
      this.isInspecting.set(false);
    }
  }

  setTab(tab: 'server' | 'viewer' | 'inspector' | 'split'): void {
    if (tab !== 'server' && !this.currentInspection() && this.currentUrl()) {
      this.cadEngine.initConverters();
      this.inspectUrlDrawing(this.currentUrl());
    }
    this.activeTab.set(tab);
  }

  toggleTheme(): void {
    this.currentTheme.update(t => (t === 'dark' ? 'light' : 'dark'));
  }

  toggleFullscreen(): void {
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen().catch(() => {});
    } else {
      document.exitFullscreen().catch(() => {});
    }
  }

  onDragOver(event: DragEvent): void {
    event.preventDefault();
    event.stopPropagation();
    this.isDragging.set(true);
  }

  onDragLeave(event: DragEvent): void {
    event.preventDefault();
    event.stopPropagation();
    this.isDragging.set(false);
  }

  async onDrop(event: DragEvent): Promise<void> {
    event.preventDefault();
    event.stopPropagation();
    this.isDragging.set(false);

    if (event.dataTransfer && event.dataTransfer.files.length > 0) {
      const file = event.dataTransfer.files[0];
      const lower = file.name.toLowerCase();
      if (lower.endsWith('.dwg') || lower.endsWith('.dxf')) {
        await this.handleLoadedFile(file);
      } else {
        alert('Please drop an AutoCAD file (.dwg or .dxf)');
      }
    }
  }

  private formatFileSize(bytes: number): string {
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
    return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
  }
}
