import { describe, it, expect } from 'vitest';
import { decodeText } from '../utils/text';

describe('decodeText', () => {
  it('drops a UTF-8 BOM', () => {
    expect(decodeText(Buffer.from('﻿Write-Host ä', 'utf8'))).toBe('Write-Host ä');
  });

  it('reads UTF-16 LE and BE with BOM', () => {
    const le = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('Write-Host ü', 'utf16le')]);
    expect(decodeText(le)).toBe('Write-Host ü');
    const be = Buffer.from(Buffer.from('Write-Host ü', 'utf16le'));
    be.swap16();
    expect(decodeText(Buffer.concat([Buffer.from([0xfe, 0xff]), be]))).toBe('Write-Host ü');
  });

  it('leaves plain UTF-8 alone', () => {
    expect(decodeText(Buffer.from('plain', 'utf8'))).toBe('plain');
  });
});
