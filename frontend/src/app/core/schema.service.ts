import { Service, inject } from '@angular/core';
import { CoreBinaryService } from './core-binary.service';

/**
 * The JSON Schema of the installed sing-box binary (`sing-box schema`, 1.14+), loaded once
 * per app start and cached. Drives the configuration editor's completion; every method
 * resolves to null when the binary is older than 1.14 or unavailable, so callers stay optional.
 */
@Service()
export class SchemaService {
  private readonly coreBinaryService: CoreBinaryService = inject(CoreBinaryService);

  private cached?: Promise<Record<string, unknown> | null>;

  /** The parsed schema, or null when the installed core cannot generate one. */
  schema(): Promise<Record<string, unknown> | null> {
    this.cached ??= this.load();
    return this.cached;
  }

  private async load(): Promise<Record<string, unknown> | null> {
    try {
      const text: string = await this.coreBinaryService.schema();
      return JSON.parse(text) as Record<string, unknown>;
    } catch {
      // Pre-1.14 cores (no `schema` command) and missing binaries simply have no schema.
      return null;
    }
  }
}