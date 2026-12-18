import {
  Component,
  ViewChild,
  signal,
  ChangeDetectionStrategy
} from '@angular/core';
import { CommonModule } from '@angular/common';
import {
  ActiveDrawingMeta,
  ServerCadViewerComponent
} from './components/server-cad-viewer/server-cad-viewer.component';

@Component({
  selector: 'app-root',
  standalone: true,
  imports: [CommonModule, ServerCadViewerComponent],
  templateUrl: './app.html',
  styleUrl: './app.scss',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class App {
  @ViewChild(ServerCadViewerComponent) serverViewer?: ServerCadViewerComponent;

  currentFileName = signal<string>('architectural_-_annotation_scaling_and_multileaders.dwg');
  currentFileType = signal<'DWG' | 'DXF'>('DWG');
  currentFileSize = signal<string>('');
  currentTheme = signal<'dark' | 'light'>('dark');
  isDragging = signal<boolean>(false);

  onServerDrawingChanged(meta: ActiveDrawingMeta): void {
    this.currentFileName.set(meta.name);
    this.currentFileType.set(meta.type);
    this.currentFileSize.set(meta.sizeFormatted);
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
