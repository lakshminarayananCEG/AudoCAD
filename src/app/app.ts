import {
  Component,
  ViewChild,
  signal,
  ChangeDetectionStrategy
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import {
  ActiveDrawingMeta,
  ServerCadViewerComponent
} from './components/server-cad-viewer/server-cad-viewer.component';

@Component({
  selector: 'app-root',
  standalone: true,
  imports: [CommonModule, FormsModule, ServerCadViewerComponent],
  templateUrl: './app.html',
  styleUrl: './app.scss',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class App {
  @ViewChild(ServerCadViewerComponent) serverViewer?: ServerCadViewerComponent;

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

  currentFileName = signal<string>('architectural_-_annotation_scaling_and_multileaders.dwg');
  currentFileType = signal<'DWG' | 'DXF'>('DWG');
  currentFileSize = signal<string>('');
  currentTheme = signal<'dark' | 'light'>('dark');
  isDragging = signal<boolean>(false);

  // Online URL Modal
  urlModalOpen = signal<boolean>(false);
  customUrlInput = signal<string>('');
  urlLoadingError = signal<string | null>(null);
  isLoadingUrl = signal<boolean>(false);

  onServerDrawingChanged(meta: ActiveDrawingMeta): void {
    this.currentFileName.set(meta.name);
    this.currentFileType.set(meta.type);
    this.currentFileSize.set(meta.sizeFormatted);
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
    if (!this.serverViewer) return;

    this.urlLoadingError.set(null);
    this.isLoadingUrl.set(true);
    try {
      await this.serverViewer.loadFromUrl(url);
      this.closeUrlModal();
    } catch (err: any) {
      this.urlLoadingError.set(
        err?.error?.error || err?.message || 'Backend server could not download or parse this URL'
      );
    } finally {
      this.isLoadingUrl.set(false);
    }
  }

  onFileInputChange(event: Event): void {
    const input = event.target as HTMLInputElement;
    if (input.files && input.files.length > 0) {
      this.serverViewer?.uploadFile(input.files[0]);
    }
    input.value = '';
  }

  toggleTheme(): void {
    this.currentTheme.update((t) => (t === 'dark' ? 'light' : 'dark'));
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

  onDrop(event: DragEvent): void {
    event.preventDefault();
    event.stopPropagation();
    this.isDragging.set(false);

    if (event.dataTransfer && event.dataTransfer.files.length > 0) {
      const file = event.dataTransfer.files[0];
      const lower = file.name.toLowerCase();
      if (lower.endsWith('.dwg') || lower.endsWith('.dxf')) {
        this.serverViewer?.uploadFile(file);
      } else {
        alert('Please drop an AutoCAD file (.dwg or .dxf)');
      }
    }
  }
}
