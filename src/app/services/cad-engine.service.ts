import { Injectable } from '@angular/core';
import {
  AcApDocManager,
  LIBREDWG_PARSER_WORKER_FILE,
  MTEXT_RENDERER_WORKER_FILE
} from '@mlightcad/cad-simple-viewer';
import {
  AcDbDatabaseConverterManager,
  AcDbFileType
} from '@mlightcad/data-model';
import { AcDbLibreDwgConverter } from '@mlightcad/libredwg-converter';
import {
  LibreDwg,
  Dwg_File_Type,
  createModule,
  DwgLayerTableEntry,
  DwgBlockRecordTableEntry
} from '@mlightcad/libredwg-web';

export interface DwgInspectionResult {
  version?: string;
  codePage?: number;
  layers: Array<{
    name: string;
    color: number;
    colorIndex: number;
    lineType: string;
    isFrozen?: boolean;
    isLocked?: boolean;
  }>;
  blocks: Array<{ name: string; handle?: string }>;
  entityCounts: Record<string, number>;
  totalEntities: number;
  svgPreview?: string;
}

@Injectable({
  providedIn: 'root'
})
export class CadEngineService {
  private converterRegistered = false;
  private libredwgInstance: LibreDwg | null = null;

  initConverters(): void {
    if (this.converterRegistered || typeof window === 'undefined') {
      return;
    }

    try {
      const dwgParserWorkerUrl = '/workers/libredwg-parser-worker.js';
      const mtextRenderWorkerUrl = '/workers/mtext-renderer-worker.js';

      AcDbDatabaseConverterManager.instance.register(
        AcDbFileType.DWG,
        new AcDbLibreDwgConverter({
          convertByEntityType: false,
          useWorker: true,
          parserWorkerUrl: dwgParserWorkerUrl
        })
      );

      // Pre-initialize AcApDocManager singleton with worker asset locations
      AcApDocManager.createInstance({
        webworkerFileUrls: {
          dwgParser: dwgParserWorkerUrl,
          mtextRender: mtextRenderWorkerUrl
        }
      });

      this.converterRegistered = true;
      console.log('[CadEngine] AcDbLibreDwgConverter and AcApDocManager initialized with WebWorker assets');
    } catch (err) {
      console.warn('[CadEngine] Error registering worker converter:', err);
    }
  }

  async getLibreDwg(): Promise<LibreDwg> {
    if (this.libredwgInstance) {
      return this.libredwgInstance;
    }
    const wasmInstance = await createModule({
      locateFile: (filename: string) => `/wasm/${filename}`
    });
    this.libredwgInstance = (LibreDwg as any).createByWasmInstance(wasmInstance);
    return this.libredwgInstance!;
  }

  async parseDwgMetadata(arrayBuffer: ArrayBuffer): Promise<DwgInspectionResult> {
    try {
      const libredwg = await this.getLibreDwg();
      const dwg = libredwg.dwg_read_data(arrayBuffer, Dwg_File_Type.DWG);
      if (!dwg) {
        throw new Error('LibreDWG failed to parse DWG data pointer');
      }

      let versionString = 'AutoCAD DWG';
      try {
        const ver = libredwg.dwg_get_version_type(dwg);
        versionString = `AutoCAD DWG (v${ver})`;
      } catch (e) {}

      let codePageVal: number | undefined;
      try {
        codePageVal = libredwg.dwg_get_codepage(dwg);
      } catch (e) {}

      const db = libredwg.convert(dwg);

      // Collect layer details
      const layers: DwgInspectionResult['layers'] = [];
      const layerEntries = db?.tables?.LAYER?.entries || [];
      for (const l of layerEntries) {
        layers.push({
          name: l.name || 'Unnamed',
          color: l.color ?? 7,
          colorIndex: l.colorIndex ?? 7,
          lineType: l.lineType || 'Continuous',
          isFrozen: !!l.frozen,
          isLocked: !!l.locked
        });
      }

      // Collect block details
      const blocks: DwgInspectionResult['blocks'] = [];
      const blockEntries = db?.tables?.BLOCK_RECORD?.entries || [];
      for (const b of blockEntries) {
        blocks.push({
          name: b.name || 'Anonymous',
          handle: b.handle
        });
      }

      // Count entities by type
      const entityCounts: Record<string, number> = {};
      const entities = db?.entities || [];
      for (const ent of entities) {
        const type = ent.type || 'UNKNOWN';
        entityCounts[type] = (entityCounts[type] || 0) + 1;
      }

      let svgPreview: string | undefined;
      try {
        svgPreview = libredwg.dwg_to_svg(db);
      } catch (e) {}

      // Free dwg memory
      libredwg.dwg_free(dwg);

      return {
        version: versionString,
        codePage: codePageVal,
        layers,
        blocks,
        entityCounts,
        totalEntities: entities.length,
        svgPreview
      };
    } catch (err: any) {
      console.warn('[CadEngine] DWG metadata parse fallback:', err);
      return {
        version: 'AutoCAD Binary Drawing',
        layers: [],
        blocks: [],
        entityCounts: {},
        totalEntities: 0
      };
    }
  }
}
