import * as crypto from 'crypto';

export function sha256(content: string): string {
  return crypto.createHash('sha256').update(content, 'utf8').digest('hex');
}

// Hash used for script and snippet code: line endings don't count as a change, so a
// checkout with CRLF (git autocrlf, editor settings) doesn't look edited
export function codeHash(code: string): string {
  return sha256(code.replace(/\r\n/g, '\n'));
}

export function hashUrl(url: string): string {
  // Trailing slashes don't make it a different server
  return sha256(url.replace(/\/+$/, '')).slice(0, 8);
}
