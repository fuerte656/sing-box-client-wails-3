// Binary data crosses to the Go backend as base64 (FilesService.ReadBinary/WriteBinary/AppendBinary).

export function toBase64(data: Uint8Array): string {
  let binary: string = '';
  for (let i: number = 0; i < data.length; i += 0x8000) {
    binary += String.fromCharCode(...data.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

export function fromBase64(data: string): Uint8Array {
  return Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
}
