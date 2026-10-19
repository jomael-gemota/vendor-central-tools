import { cpSync, rmSync, mkdirSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const { version } = JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8'));
const name = 'vendor-central-agreement-extractor';
const dist = join(root, 'dist');
const out = join(dist, name);

rmSync(dist, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
for (const entry of ['manifest.json', 'src']) {
  cpSync(join(root, entry), join(out, entry), { recursive: true });
}

const zip = `${name}-v${version}.zip`;
try {
  execFileSync('zip', ['-rq', zip, name], { cwd: dist });
  console.log(`Packaged dist/${name}/ and dist/${zip}`);
} catch {
  console.log(`Packaged dist/${name}/ (install the "zip" CLI to also produce dist/${zip})`);
}
