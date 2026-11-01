import { Service } from '@angular/core';
import { DirEntry, FileStat, FilesBackend } from './host/backend';
import { fromBase64, toBase64 } from './host/binary';
import { hasBackend } from './host/host-info';

/**
 * File access through the Go backend (FilesService) plus the app's data-folder layout.
 * Paths use forward slashes on every OS. OS integration lives in PlatformService.
 */
@Service()
export class NativeService {
  /** False outside Wails (ng serve in a browser), where there is no backend. */
  readonly available: boolean = hasBackend();

  private dataDirPromise?: Promise<string>;

  /** <OS data dir>/sing-box-client-wails, using forward slashes. */
  dataDir(): Promise<string> {
    this.dataDirPromise ??= FilesBackend.DataDir();
    return this.dataDirPromise;
  }

  async path(...parts: string[]): Promise<string> {
    return [await this.dataDir(), ...parts].join('/');
  }

  ensureDir(path: string): Promise<void> {
    return FilesBackend.EnsureDir(path);
  }

  exists(path: string): Promise<boolean> {
    return FilesBackend.Exists(path);
  }

  /** Size, type and modification time of a path; null when it does not exist. */
  stat(path: string): Promise<FileStat | null> {
    return FilesBackend.Stat(path);
  }

  /** A file's text, or null when it cannot be read. */
  readText(path: string): Promise<string | null> {
    return FilesBackend.ReadText(path);
  }

  async readJson<T>(path: string): Promise<T | null> {
    const text: string | null = await this.readText(path);
    if (text == null) return null;
    try {
      return JSON.parse(text) as T;
    } catch {
      return null;
    }
  }

  writeText(path: string, data: string): Promise<void> {
    return FilesBackend.WriteText(path, data);
  }

  appendText(path: string, data: string): Promise<void> {
    return FilesBackend.AppendText(path, data);
  }

  writeJson(path: string, data: unknown): Promise<void> {
    return this.writeText(path, JSON.stringify(data, null, 2));
  }

  /** `length` bytes at `position` (-1: to the end). */
  async readBinary(path: string, position: number = 0, length: number = -1): Promise<Uint8Array> {
    return fromBase64(await FilesBackend.ReadBinary(path, position, length));
  }

  writeBinary(path: string, data: Uint8Array): Promise<void> {
    return FilesBackend.WriteBinary(path, toBase64(data));
  }

  appendBinary(path: string, data: Uint8Array): Promise<void> {
    return FilesBackend.AppendBinary(path, toBase64(data));
  }

  /** Deletes a file or directory tree; a missing path is fine. */
  remove(path: string): Promise<void> {
    return FilesBackend.Remove(path);
  }

  move(source: string, destination: string): Promise<void> {
    return FilesBackend.Move(source, destination);
  }

  copy(source: string, destination: string): Promise<void> {
    return FilesBackend.Copy(source, destination);
  }

  async readDirectory(path: string, recursive: boolean = false): Promise<DirEntry[]> {
    // A nil Go slice arrives as null.
    return (await FilesBackend.ReadDir(path, recursive)) ?? [];
  }

  /** Total size in bytes of a directory tree. */
  size(path: string): Promise<number> {
    return FilesBackend.Size(path);
  }

  /** The user's Downloads folder. */
  downloadsDir(): Promise<string> {
    return FilesBackend.DownloadsDir();
  }

  /** Downloads a URL into a file (remote profiles). */
  download(url: string, target: string, userAgent: string): Promise<void> {
    return FilesBackend.Download(url, target, userAgent);
  }
}
