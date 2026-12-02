import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

await import('../src/lib/zip.js');
await import('../src/lib/xlsx.js');
const { createXlsx, workbookParts, columnName, excelSerial } = globalThis.VcaeXlsx;

// Reads a store-only ZIP like the one VcaeZip writes.
function unzip(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const files = {};
  let pos = 0;
  while (view.getUint32(pos, true) === 0x04034b50) {
    const size = view.getUint32(pos + 18, true);
    const nameLength = view.getUint16(pos + 26, true);
    const name = new TextDecoder().decode(bytes.subarray(pos + 30, pos + 30 + nameLength));
    const start = pos + 30 + nameLength;
    files[name] = new TextDecoder().decode(bytes.subarray(start, start + size));
    pos = start + size;
  }
  return files;
}

function parseXml(xml) {
  const doc = new JSDOM(xml, { contentType: 'application/xml' }).window.document;
  assert.equal(doc.getElementsByTagName('parsererror').length, 0, 'well-formed XML');
  return doc;
}

const sheets = [
  {
    name: 'Invoices: 2026/11 [test]',
    columns: [
      { header: 'Invoice number', type: 'text' },
      { header: 'Invoice date', type: 'date' },
      { header: 'Created', type: 'datetime' },
      { header: 'Amount', type: 'money' },
      { header: 'Units', type: 'int' },
    ],
    rows: [
      ['A&B <1>', Date.UTC(2026, 10, 30), Date.UTC(2026, 11, 1, 12, 0), 41, 3],
      [' padded ', null, 'not a date', 'n/a', ''],
    ],
  },
  { name: 'About', columns: [{ header: 'Field' }, { header: 'Value' }], rows: [['Rows', 2]], autoFilter: false },
];

test('column names follow A…Z, AA…', () => {
  assert.equal(columnName(0), 'A');
  assert.equal(columnName(25), 'Z');
  assert.equal(columnName(26), 'AA');
  assert.equal(columnName(701), 'ZZ');
  assert.equal(columnName(702), 'AAA');
});

test('Excel serial dates count from 1899-12-30', () => {
  assert.equal(excelSerial(Date.UTC(1970, 0, 1)), 25569);
  assert.equal(excelSerial(Date.UTC(2026, 11, 2, 12)), 46358.5);
});

test('a workbook has every part Excel needs, all well-formed', () => {
  const files = unzip(createXlsx(sheets));
  assert.deepEqual(Object.keys(files).sort(), [
    '[Content_Types].xml',
    '_rels/.rels',
    'xl/_rels/workbook.xml.rels',
    'xl/styles.xml',
    'xl/workbook.xml',
    'xl/worksheets/sheet1.xml',
    'xl/worksheets/sheet2.xml',
  ]);
  for (const xml of Object.values(files)) parseXml(xml);
  const workbook = parseXml(files['xl/workbook.xml']);
  const names = [...workbook.getElementsByTagName('sheet')].map((s) => s.getAttribute('name'));
  assert.deepEqual(names, ['Invoices  2026 11  test', 'About']);
  assert.match(files['xl/workbook.xml'], /_xlnm\._FilterDatabase" localSheetId="0"/);
});

test('cells are typed: text inline, dates as serials, numbers as numbers', () => {
  const doc = parseXml(unzip(createXlsx(sheets))['xl/worksheets/sheet1.xml']);
  const cell = (ref) => [...doc.getElementsByTagName('c')].find((c) => c.getAttribute('r') === ref);
  assert.equal(cell('A1').getAttribute('s'), '1', 'header style');
  assert.equal(cell('A2').textContent, 'A&B <1>');
  assert.equal(cell('A2').getAttribute('t'), 'inlineStr');
  assert.equal(cell('B2').getAttribute('s'), '2');
  assert.equal(cell('B2').textContent, String(excelSerial(Date.UTC(2026, 10, 30))));
  assert.equal(cell('C2').getAttribute('s'), '3');
  assert.equal(cell('D2').textContent, '41');
  assert.equal(cell('D2').getAttribute('s'), '4');
  assert.equal(cell('E2').textContent, '3');
  assert.equal(cell('A3').getElementsByTagName('t')[0].getAttribute('xml:space'), 'preserve');
  assert.equal(cell('B3'), undefined, 'empty cells are left out');
  assert.equal(cell('C3').getAttribute('t'), 'inlineStr', 'unparseable date kept as text');
  assert.equal(cell('D3').textContent, 'n/a', 'unparseable number kept as text');
  assert.ok(doc.getElementsByTagName('pane')[0], 'header row frozen');
  assert.equal(doc.getElementsByTagName('autoFilter')[0].getAttribute('ref'), 'A1:E3');
});

test('large sheets are split into chunks that join into one valid sheet', () => {
  const rows = Array.from({ length: 4500 }, (_, i) => [`INV-${i}`, Date.UTC(2026, 0, 1) + i * 86400000, null, i, i]);
  const parts = workbookParts([{ ...sheets[0], rows }]);
  const sheet = parts.find((p) => p.name === 'xl/worksheets/sheet1.xml');
  assert.ok(sheet.chunks.length >= 3);
  const doc = parseXml(sheet.chunks.join(''));
  assert.equal(doc.getElementsByTagName('row').length, 4501);
});

test('control characters that XML forbids are dropped', () => {
  const doc = parseXml(
    unzip(createXlsx([{ name: 'S', columns: [{ header: 'T' }], rows: [['bad\u0001text\u000bhere']] }]))[
      'xl/worksheets/sheet1.xml'
    ],
  );
  assert.equal([...doc.getElementsByTagName('t')][1].textContent, 'badtexthere');
});
