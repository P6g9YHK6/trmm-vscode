import * as fs from 'fs';

// Decodes a script file the way an editor would: UTF-8 with or without BOM, or UTF-16
// (LE/BE, with BOM), which Windows PowerShell tools still write. The BOM is dropped so
// it never ends up in hashes or in the body sent to the API.
export function decodeText(buf: Buffer): string {
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    return buf.subarray(3).toString('utf8');
  }
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    return buf.subarray(2).toString('utf16le');
  }
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    const le = Buffer.from(buf.subarray(2));
    le.swap16();
    return le.toString('utf16le');
  }
  return buf.toString('utf8');
}

export function readText(p: string): string | null {
  try {
    return decodeText(fs.readFileSync(p));
  } catch {
    return null;
  }
}
