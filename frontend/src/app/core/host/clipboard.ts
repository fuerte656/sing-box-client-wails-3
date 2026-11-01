import { Clipboard } from '@wailsio/runtime';

/** The system clipboard (text only). */
export const clipboard: { writeText(text: string): Promise<void>; readText(): Promise<string> } = {
  writeText: (text: string) => Clipboard.SetText(text),
  readText: () => Clipboard.Text(),
};
