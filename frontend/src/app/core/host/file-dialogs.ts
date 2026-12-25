import { Dialogs } from '@wailsio/runtime';
import { FilesBackend } from './backend';
import { hasBackend } from './host-info';

/**
 * Registers paths the user chose with the backend, which otherwise only allows its own data
 * folder and Downloads. Fire-and-forget: a failure here shows up as the file operation failing.
 */
async function approve(paths: string[]): Promise<void> {
  if (!hasBackend()) return;
  for (const path of paths) {
    if (path) await FilesBackend.Approve(path).catch(() => undefined);
  }
}

/** A file type of a dialog, e.g. { name: 'JSON', extensions: ['json'] }. */
export interface DialogFilter {
  name: string;
  extensions: string[];
}

export interface SaveDialogOptions {
  /** Suggested file name, or a full path. */
  defaultPath?: string;
  filters?: DialogFilter[];
}

export interface OpenDialogOptions {
  filters?: DialogFilter[];
  multiSelections?: boolean;
}

export interface FolderDialogOptions {
  defaultPath?: string;
}

/** The chosen path; empty when the dialog was cancelled. */
export async function showSaveDialog(title: string, options: SaveDialogOptions = {}): Promise<string> {
  const { directory, name }: { directory: string; name: string } = splitPath(options.defaultPath ?? '');
  const path: string =
    (await Dialogs.SaveFile({
      Title: title,
      Filename: name,
      Directory: directory || undefined,
      Filters: toFilters(options.filters),
      CanCreateDirectories: true,
    })) ?? '';
  await approve([path]);
  return path;
}

/** The chosen files; empty when the dialog was cancelled. */
export async function showOpenDialog(title: string, options: OpenDialogOptions = {}): Promise<string[]> {
  const result: string | string[] = await Dialogs.OpenFile({
    Title: title,
    CanChooseFiles: true,
    AllowsMultipleSelection: options.multiSelections ?? false,
    Filters: toFilters(options.filters),
  });
  const paths: string[] = Array.isArray(result) ? result : [result];
  const chosen: string[] = paths.filter((path) => !!path);
  await approve(chosen);
  return chosen;
}

/** The chosen folder; empty when the dialog was cancelled. */
export async function showFolderDialog(title: string, options: FolderDialogOptions = {}): Promise<string> {
  const result: string | string[] = await Dialogs.OpenFile({
    Title: title,
    CanChooseDirectories: true,
    CanChooseFiles: false,
    CanCreateDirectories: true,
    Directory: options.defaultPath || undefined,
  });
  const folder: string = (Array.isArray(result) ? result[0] : result) ?? '';
  await approve([folder]);
  return folder;
}

function toFilters(filters: DialogFilter[] | undefined): { DisplayName: string; Pattern: string }[] | undefined {
  return filters?.map((f) => ({
    DisplayName: `${f.name} (${f.extensions.map((e) => `*.${e}`).join(', ')})`,
    Pattern: f.extensions.map((e) => `*.${e}`).join(';'),
  }));
}

function splitPath(path: string): { directory: string; name: string } {
  const normalized: string = path.replace(/\\/g, '/');
  const index: number = normalized.lastIndexOf('/');
  return index < 0 ? { directory: '', name: path } : { directory: path.slice(0, index), name: path.slice(index + 1) };
}
