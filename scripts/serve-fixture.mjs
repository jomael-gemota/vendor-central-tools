import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const port = Number(process.env.PORT) || 47321;
const fixture = fileURLToPath(new URL('../fixtures/agreements.html', import.meta.url));

function pdfFor(id) {
  const text = `Mock agreement ${id}`.replace(/[()\\]/g, '');
  const stream = `BT /F1 18 Tf 72 720 Td (${text}) Tj ET`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let body = '%PDF-1.4\n';
  const offsets = [];
  objects.forEach((obj, i) => {
    offsets.push(body.length);
    body += `${i + 1} 0 obj\n${obj}\nendobj\n`;
  });
  const xref = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  body += offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('');
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(body, 'latin1');
}

createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const file = url.pathname.match(/^\/files\/([\w-]+)\.pdf$/);
  const api = url.pathname.match(/^\/api\/agreements\/([\w-]+)\/document$/);
  const id = (file && file[1]) || (api && url.searchParams.get('format') === 'pdf' && api[1]);
  if (id) {
    res.writeHead(200, {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename="${id}.pdf"`,
    });
    res.end(pdfFor(id));
    return;
  }
  if (url.pathname === '/vcnext/notifications') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(
      '<!doctype html><body style="margin:0;font:13px sans-serif"><div role="button" tabindex="0" ' +
        'style="padding:8px;border:1px solid #c40000;border-radius:4px;cursor:pointer">' +
        '<b>Review Co-op agreements</b> <span>CRITICAL</span> <span>2 agreements await acceptance</span></div></body>',
    );
    return;
  }
  // Canada-style accounts: VC Next shell with the legacy contracts page in a sandboxed frame.
  if (url.pathname === '/vcnext/finance-ca') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(
      '<!doctype html><title>Agreements (Canada mock)</title><body style="margin:0">' +
        '<div style="padding:12px;font:14px sans-serif;background:#232f3e;color:#fff">Vendor Central (Canada mock)</div>' +
        '<iframe src="/gp/vendor/members/contracts/start" name="vendor-central-content" title="Vendor Central Content" ' +
        'sandbox="allow-scripts allow-forms allow-downloads allow-same-origin allow-popups allow-modals allow-popups-to-escape-sandbox" ' +
        'style="border:0;width:100%;height:calc(100vh - 60px)"></iframe></body>',
    );
    return;
  }
  if (url.pathname === '/gp/vendor/members/contracts/start') {
    const html = (await readFile(fixture, 'utf8'))
      .replace('<th>Agreement ID</th><th>Related Agreement ID</th><th>Effective date</th>',
        '<th>Agreement-ID</th><th>Related Agreement-ID</th><th>Effective-date</th>');
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(html);
    return;
  }
  if (url.pathname === '/' || url.pathname.startsWith('/vcnext/finance')) {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(await readFile(fixture));
    return;
  }
  res.writeHead(404, { 'Content-Type': 'text/plain' });
  res.end('Not found');
}).listen(port, '127.0.0.1', () => {
  console.log(`Mock Vendor Central agreements page: http://127.0.0.1:${port}/vcnext/finance`);
});
