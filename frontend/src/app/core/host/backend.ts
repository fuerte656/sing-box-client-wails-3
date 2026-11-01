/**
 * The Go services (internal/services), through the Wails bindings that `wails3 generate bindings`
 * writes to frontend/bindings. Renamed here, as several share their name with Angular services.
 */
export {
  CoreBinaryService as CoreBinaryBackend,
  CoreService as CoreBackend,
  FilesService as FilesBackend,
  SystemService as SystemBackend,
  TrayService as TrayBackend,
} from '@bindings/services';
export type { DirEntry, FileStat, HostInfo, TrayItem } from '@bindings/services';
// Registers the typed payloads of the backend's events with the runtime.
import '@bindings/events';
