(() => {
  const DAY_MS = 86400000;
  const EXCEL_EPOCH_OFFSET = 25569;
  const MAX_CELL_TEXT = 32767;
  const ROWS_PER_CHUNK = 2000;

  // Style ids in styles.xml's cellXfs.
  const STYLE = { text: 0, header: 1, date: 2, datetime: 3, money: 4, number: 0, int: 0 };

  const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
  const NS_MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const NS_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const NS_PKG_REL = 'http://schemas.openxmlformats.org/package/2006/relationships';

  function escapeXml(value) {
    return String(value)
      // eslint-disable-next-line no-control-regex -- XML 1.0 forbids these characters
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function columnName(index) {
    let name = '';
    for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) {
      name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
    }
    return name;
  }

  // Excel stores dates as days since 1899-12-30; values here are epoch ms (UTC).
  function excelSerial(ms) {
    return ms / DAY_MS + EXCEL_EPOCH_OFFSET;
  }

  function sheetName(name, used) {
    const base = String(name || 'Sheet').replace(/[[\]:*?/\\]/g, ' ').trim().slice(0, 31) || 'Sheet';
    let candidate = base;
    for (let n = 2; used.has(candidate.toLowerCase()); n++) candidate = `${base.slice(0, 27)} (${n})`;
    used.add(candidate.toLowerCase());
    return candidate;
  }

  function cellXml(ref, value, type) {
    if (value === null || value === undefined || value === '') return '';
    if (type === 'date' || type === 'datetime') {
      const ms = value instanceof Date ? value.getTime() : Number(value);
      if (!Number.isFinite(ms)) return textCell(ref, value, STYLE.text);
      return `<c r="${ref}" s="${STYLE[type]}"><v>${excelSerial(ms)}</v></c>`;
    }
    if (type === 'money' || type === 'number' || type === 'int') {
      const n = Number(value);
      if (typeof value === 'boolean' || !Number.isFinite(n)) return textCell(ref, value, STYLE.text);
      return `<c r="${ref}" s="${STYLE[type]}"><v>${n}</v></c>`;
    }
    return textCell(ref, value, STYLE.text);
  }

  function textCell(ref, value, style) {
    const text = String(value).slice(0, MAX_CELL_TEXT);
    const space = /^\s|\s$/.test(text) ? ' xml:space="preserve"' : '';
    return `<c r="${ref}"${style ? ` s="${style}"` : ''} t="inlineStr"><is><t${space}>${escapeXml(text)}</t></is></c>`;
  }

  function columnWidths(sheet) {
    return sheet.columns.map((col, i) => {
      if (col.width) return col.width;
      let longest = String(col.header).length;
      for (const row of sheet.rows.slice(0, 200)) {
        const v = row[i];
        const len = col.type === 'date' ? 10 : col.type === 'datetime' ? 16 : v == null ? 0 : String(v).length;
        if (len > longest) longest = len;
      }
      return Math.min(60, Math.max(8, longest + 2));
    });
  }

  // Returns the sheet XML as a list of strings so a large sheet never has to
  // exist as one string (or one extension message).
  function sheetChunks(sheet) {
    const cols = sheet.columns;
    const lastCol = columnName(Math.max(0, cols.length - 1));
    const lastRow = sheet.rows.length + 1;
    const widths = columnWidths(sheet)
      .map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`)
      .join('');
    const header = cols.map((col, i) => textCell(`${columnName(i)}1`, col.header, STYLE.header)).join('');
    const freeze = sheet.freezeHeader === false
      ? ''
      : '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>';
    const chunks = [
      `${XML_HEAD}<worksheet xmlns="${NS_MAIN}" xmlns:r="${NS_REL}">` +
        `<dimension ref="A1:${lastCol}${lastRow}"/>${freeze}<sheetFormatPr defaultRowHeight="15"/>` +
        (cols.length ? `<cols>${widths}</cols>` : '') +
        `<sheetData><row r="1">${header}</row>`,
    ];
    const letters = cols.map((_, i) => columnName(i));
    let buffer = '';
    sheet.rows.forEach((row, r) => {
      const n = r + 2;
      let cells = '';
      for (let i = 0; i < cols.length; i++) cells += cellXml(`${letters[i]}${n}`, row[i], cols[i].type);
      buffer += `<row r="${n}">${cells}</row>`;
      if ((r + 1) % ROWS_PER_CHUNK === 0) {
        chunks.push(buffer);
        buffer = '';
      }
    });
    const filter = sheet.autoFilter === false || !cols.length ? '' : `<autoFilter ref="A1:${lastCol}${lastRow}"/>`;
    chunks.push(`${buffer}</sheetData>${filter}</worksheet>`);
    return chunks;
  }

  const STYLES_XML =
    `${XML_HEAD}<styleSheet xmlns="${NS_MAIN}">` +
    '<numFmts count="2"><numFmt numFmtId="164" formatCode="yyyy-mm-dd"/><numFmt numFmtId="165" formatCode="yyyy-mm-dd hh:mm"/></numFmts>' +
    '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>' +
    '<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>' +
    '<fill><patternFill patternType="solid"><fgColor rgb="FFE8EEF4"/><bgColor indexed="64"/></patternFill></fill></fills>' +
    '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
    '<cellXfs count="5">' +
    '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
    '<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>' +
    '<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>' +
    '<xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>' +
    '<xf numFmtId="4" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>' +
    '</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';

  // sheets: [{ name, columns: [{ header, type?, width? }], rows: [[value, …]] }]
  // Column types: text (default), number, int, money, date, datetime (epoch ms, UTC).
  // Returns the workbook's parts: [{ name, chunks: [string, …] }].
  function workbookParts(sheets) {
    if (!sheets.length) throw new Error('A workbook needs at least one sheet');
    const used = new Set();
    const names = sheets.map((s) => sheetName(s.name, used));
    const sheetEntries = names
      .map((name, i) => `<sheet name="${escapeXml(name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`)
      .join('');
    const filterNames = sheets
      .map((s, i) =>
        s.autoFilter === false || !s.columns.length
          ? ''
          : `<definedName name="_xlnm._FilterDatabase" localSheetId="${i}" hidden="1">'${escapeXml(names[i].replace(/'/g, "''"))}'!$A$1:$${columnName(s.columns.length - 1)}$${s.rows.length + 1}</definedName>`,
      )
      .join('');
    const sheetRels = sheets
      .map(
        (_, i) =>
          `<Relationship Id="rId${i + 1}" Type="${NS_REL}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`,
      )
      .join('');
    const n = sheets.length;
    return [
      {
        name: '[Content_Types].xml',
        chunks: [
          `${XML_HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
            '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
            '<Default Extension="xml" ContentType="application/xml"/>' +
            '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
            '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
            sheets
              .map(
                (_, i) =>
                  `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`,
              )
              .join('') +
            '</Types>',
        ],
      },
      {
        name: '_rels/.rels',
        chunks: [
          `${XML_HEAD}<Relationships xmlns="${NS_PKG_REL}">` +
            `<Relationship Id="rId1" Type="${NS_REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
        ],
      },
      {
        name: 'xl/workbook.xml',
        chunks: [
          `${XML_HEAD}<workbook xmlns="${NS_MAIN}" xmlns:r="${NS_REL}"><bookViews><workbookView/></bookViews>` +
            `<sheets>${sheetEntries}</sheets>${filterNames ? `<definedNames>${filterNames}</definedNames>` : ''}</workbook>`,
        ],
      },
      {
        name: 'xl/_rels/workbook.xml.rels',
        chunks: [
          `${XML_HEAD}<Relationships xmlns="${NS_PKG_REL}">${sheetRels}` +
            `<Relationship Id="rId${n + 1}" Type="${NS_REL}/styles" Target="styles.xml"/></Relationships>`,
        ],
      },
      { name: 'xl/styles.xml', chunks: [STYLES_XML] },
      ...sheets.map((sheet, i) => ({ name: `xl/worksheets/sheet${i + 1}.xml`, chunks: sheetChunks(sheet) })),
    ];
  }

  // Whole file in one go, where VcaeZip is loaded (tests, small workbooks).
  function createXlsx(sheets, now) {
    const encoder = new TextEncoder();
    const files = workbookParts(sheets).map((part) => ({ name: part.name, data: encoder.encode(part.chunks.join('')) }));
    return globalThis.VcaeZip.createZip(files, now);
  }

  globalThis.VcaeXlsx = Object.freeze({ workbookParts, createXlsx, columnName, excelSerial, escapeXml });
})();
