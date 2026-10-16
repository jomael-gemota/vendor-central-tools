import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

await import('../src/lib/zip.js');
const { createZip, crc32 } = globalThis.VcaeZip;

const hasUnzip = (() => {
  try {
    execFileSync('unzip', ['-v'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

test('crc32 matches the standard check value', () => {
  assert.equal(crc32(new TextEncoder().encode('123456789')), 0xcbf43926);
});

test('creates an archive with a folder of files and the right directory record', () => {
  const files = [
    { name: 'Agreements/AGR-1 - Co-op.pdf', data: new TextEncoder().encode('%PDF-1.4 one') },
    { name: 'Agreements/AGR-2 – Fracht (ü).pdf', data: new TextEncoder().encode('%PDF-1.4 two two') },
  ];
  const zip = createZip(files, new Date(2026, 9, 16, 12, 30, 10));
  const view = new DataView(zip.buffer);
  const eocd = zip.length - 22;
  assert.equal(view.getUint32(0, true), 0x04034b50);
  assert.equal(view.getUint32(eocd, true), 0x06054b50);
  assert.equal(view.getUint16(eocd + 10, true), 2);
  assert.equal(view.getUint16(6, true) & 0x0800, 0x0800, 'UTF-8 name flag set');
  const secondName = new TextEncoder().encode(files[1].name);
  const secondHeader = 30 + new TextEncoder().encode(files[0].name).length + files[0].data.length;
  assert.deepEqual(zip.subarray(secondHeader + 30, secondHeader + 30 + secondName.length), secondName);
});

test('archive is readable by unzip with intact contents', { skip: !hasUnzip && 'unzip CLI not installed' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'vcae-zip-'));
  try {
    const one = new TextEncoder().encode('%PDF-1.4 first agreement');
    const two = new Uint8Array(200000).map((_, i) => (i * 31) & 0xff);
    const zipPath = join(dir, 'out.zip');
    writeFileSync(zipPath, createZip([
      { name: 'VendorCentral Agreements/AGR-1.pdf', data: one },
      { name: 'VendorCentral Agreements/AGR-2 (2).pdf', data: two },
    ]));
    execFileSync('unzip', ['-tq', zipPath]);
    execFileSync('unzip', ['-q', zipPath, '-d', join(dir, 'x')]);
    assert.deepEqual(readFileSync(join(dir, 'x/VendorCentral Agreements/AGR-1.pdf')), Buffer.from(one));
    assert.deepEqual(readFileSync(join(dir, 'x/VendorCentral Agreements/AGR-2 (2).pdf')), Buffer.from(two));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
