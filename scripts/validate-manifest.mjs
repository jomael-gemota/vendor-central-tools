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
  ...(manifest.content_scripts || []).flatMap((c) => c.js || []),
  'src/offscreen/offscreen.html',
  'src/offscreen/offscreen.js',
  'src/lib/zip.js',
  'src/lib/inventory-report.js',
  'src/lib/payment-reports.js',
  'src/lib/xlsx.js',
].filter(Boolean);

if (!manifest.permissions?.includes('debugger')) errors.push('"debugger" permission is required to print agreements to PDF');
if (!manifest.permissions?.includes('offscreen')) errors.push('"offscreen" permission is required for ZIP output');

for (const file of referenced) {
  if (!existsSync(join(root, file))) errors.push(`referenced file not found: ${file}`);
}

for (const page of [manifest.action.default_popup, 'src/offscreen/offscreen.html', 'src/export/export.html']) {
  const html = readFileSync(join(root, page), 'utf8');
  for (const [, ref] of html.matchAll(/(?:src|href)="([^"#:]+)"/g)) {
    if (!existsSync(join(root, dirname(page), ref))) errors.push(`${page} references missing file: ${ref}`);
  }
}

const background = readFileSync(join(root, manifest.background.service_worker), 'utf8');
for (const constant of [
  'SCANNER_FILE',
  'PRINT_HOOK_FILE',
  'API_HOOK_FILE',
  'INVENTORY_LIB_FILE',
  'REPORTS_LIB_FILE',
  'XLSX_LIB_FILE',
  'OFFSCREEN_URL',
]) {
  const ref = background.match(new RegExp(`${constant} = '([^']+)'`));
  if (!ref || !existsSync(join(root, ref[1]))) errors.push(`background ${constant} path is invalid`);
}

if (errors.length) {
  console.error(`manifest check failed:\n- ${errors.join('\n- ')}`);
  process.exit(1);
}
console.log(`manifest ok: ${manifest.name} v${manifest.version}`);
