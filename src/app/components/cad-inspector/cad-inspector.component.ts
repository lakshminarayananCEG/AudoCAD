import { Component, Input, ChangeDetectionStrategy, computed } from '@angular/core';
import { CommonModule } from '@angular/common';
import { DwgInspectionResult } from '../../services/cad-engine.service';
import { DomSanitizer, SafeHtml } from '@angular/platform-browser';

@Component({
  selector: 'app-cad-inspector',
  standalone: true,
  imports: [CommonModule],
  template: `
    <div class="cad-inspector-container">
      @if (!inspectionData) {
        <div class="empty-state">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
            <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path>
            <polyline points="14 2 14 8 20 8"></polyline>
            <line x1="16" y1="13" x2="8" y2="13"></line>
            <line x1="16" y1="17" x2="8" y2="17"></line>
            <polyline points="10 9 9 9 8 9"></polyline>
          </svg>
          <h4>No Drawing Inspected</h4>
          <p>Select or upload a DWG drawing to analyze its database tables, layers, and entities via LibreDWG WebAssembly.</p>
        </div>
      } @else {
        <div class="inspector-content">
          <!-- Overview Stats -->
          <div class="stats-grid">
            <div class="stat-card">
              <span class="stat-label">Format / Version</span>
              <span class="stat-value highlight">{{ inspectionData.version || 'AutoCAD DWG' }}</span>
            </div>
            <div class="stat-card">
              <span class="stat-label">Total Entities</span>
              <span class="stat-value">{{ inspectionData.totalEntities | number }}</span>
            </div>
            <div class="stat-card">
              <span class="stat-label">Layers Defined</span>
              <span class="stat-value">{{ inspectionData.layers.length }}</span>
            </div>
            <div class="stat-card">
              <span class="stat-label">Block Definitions</span>
              <span class="stat-value">{{ inspectionData.blocks.length }}</span>
            </div>
          </div>

          <!-- Entity Breakdown -->
          <div class="section-card">
            <h3 class="section-title">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <rect x="3" y="3" width="7" height="7"></rect>
                <rect x="14" y="3" width="7" height="7"></rect>
                <rect x="14" y="14" width="7" height="7"></rect>
                <rect x="3" y="14" width="7" height="7"></rect>
              </svg>
              Entity Type Breakdown
            </h3>
            <div class="entity-chips">
              @for (item of entityList(); track item.type) {
                <div class="entity-chip">
                  <span class="chip-name">{{ item.type }}</span>
                  <span class="chip-count">{{ item.count }}</span>
                  <div class="chip-bar" [style.width.%]="item.percentage"></div>
                </div>
              } @empty {
                <p class="empty-hint">No entities found in model space.</p>
              }
            </div>
          </div>

          <!-- Layers Table -->
          <div class="section-card">
            <h3 class="section-title">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <polygon points="12 2 2 7 12 12 22 7 12 2"></polygon>
                <polyline points="2 17 12 22 22 17"></polyline>
                <polyline points="2 12 12 17 22 12"></polyline>
              </svg>
              AutoCAD Layers Table ({{ inspectionData.layers.length }})
            </h3>
            <div class="table-responsive">
              <table class="cad-table">
                <thead>
                  <tr>
                    <th>Color</th>
                    <th>Layer Name</th>
                    <th>Linetype</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  @for (layer of inspectionData.layers; track layer.name) {
                    <tr>
                      <td>
                        <span class="color-indicator" [style.background-color]="getAciHex(layer.colorIndex || layer.color)"></span>
                        <span class="color-index">ACI {{ layer.colorIndex || layer.color }}</span>
                      </td>
                      <td class="layer-name-cell">{{ layer.name }}</td>
                      <td>{{ layer.lineType }}</td>
                      <td>
                        @if (layer.isFrozen) {
                          <span class="badge badge-frozen">Frozen</span>
                        }
                        @if (layer.isLocked) {
                          <span class="badge badge-locked">Locked</span>
                        }
                        @if (!layer.isFrozen && !layer.isLocked) {
                          <span class="badge badge-active">Active</span>
                        }
                      </td>
                    </tr>
                  }
                </tbody>
              </table>
            </div>
          </div>

          <!-- Blocks Table -->
          @if (inspectionData.blocks.length > 0) {
            <div class="section-card">
              <h3 class="section-title">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                  <path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"></path>
                </svg>
                Block Table Records ({{ inspectionData.blocks.length }})
              </h3>
              <div class="blocks-grid">
                @for (block of inspectionData.blocks; track block.name) {
                  <div class="block-card">
                    <span class="block-name">{{ block.name }}</span>
                    @if (block.handle) {
                      <span class="block-handle">H:{{ block.handle }}</span>
                    }
                  </div>
                }
              </div>
            </div>
          }
        </div>
      }
    </div>
  `,
  styleUrls: ['./cad-inspector.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class CadInspectorComponent {
  @Input() inspectionData: DwgInspectionResult | null = null;

  constructor(private sanitizer: DomSanitizer) {}

  entityList = computed(() => {
    if (!this.inspectionData || !this.inspectionData.entityCounts) return [];
    const counts = this.inspectionData.entityCounts;
    const total = this.inspectionData.totalEntities || 1;
    return Object.entries(counts)
      .map(([type, count]) => ({
        type,
        count,
        percentage: Math.min(100, Math.round((count / total) * 100))
      }))
      .sort((a, b) => b.count - a.count);
  });

  getAciHex(colorIndex: number): string {
    const aciPalette: Record<number, string> = {
      1: '#ff0000',
      2: '#ffff00',
      3: '#00ff00',
      4: '#00ffff',
      5: '#0000ff',
      6: '#ff00ff',
      7: '#ffffff',
      8: '#808080',
      9: '#c0c0c0'
    };
    return aciPalette[colorIndex] || '#38bdf8';
  }
}

