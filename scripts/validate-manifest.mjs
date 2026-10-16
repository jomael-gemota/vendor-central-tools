import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const manifest = JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8'));
const errors = [];

if (manifest.manifest_version !== 3) errors.push('manifest_version must be 3');
for (const key of ['name', 'version', 'description']) {
  if (!manifest[key]) errors.push(`missing "${key}"`);
}

const referenced = [
  manifest.background?.service_worker,
  manifest.action?.default_popup,
  'src/content/scanner.js',
].filter(Boolean);

for (const file of referenced) {
  if (!existsSync(join(root, file))) errors.push(`referenced file not found: ${file}`);
}

const popupHtml = readFileSync(join(root, manifest.action.default_popup), 'utf8');
for (const [, ref] of popupHtml.matchAll(/(?:src|href)="([^"#:]+)"/g)) {
  if (!existsSync(join(root, dirname(manifest.action.default_popup), ref))) {
    errors.push(`popup references missing file: ${ref}`);
  }
}

const background = readFileSync(join(root, manifest.background.service_worker), 'utf8');
const scannerRef = background.match(/SCANNER_FILE = '([^']+)'/);
if (!scannerRef || !existsSync(join(root, scannerRef[1]))) errors.push('background SCANNER_FILE path is invalid');

if (errors.length) {
  console.error(`manifest check failed:\n- ${errors.join('\n- ')}`);
  process.exit(1);
}
console.log(`manifest ok: ${manifest.name} v${manifest.version}`);
