import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { crc32 } from 'node:zlib';
import { appsScriptServices } from './appsScriptServices.ts';
import { type Grid, loadAppsScript, plain } from './fakeSpreadsheet.ts';

const FILES = ['Code.gs', 'Data.gs', 'Metrics.gs', 'Roster.gs', 'Ledger.gs', 'Import.gs', 'KpiImport.gs', 'EvalImport.gs', 'Evaluations.gs', 'Upload.gs', 'MonthEnd.gs', 'History.gs'];
const manager = { role: 'manager' };
const SNAPSHOT_17 = 'DATA_ANALYSIS_KPI_17_WRITTEN_2026-10-02_2026-11-01.xlsx';
const LEDGER_HEADER = ['view', 'grain', 'report_date', 'period_start', 'period_end', 'verified_through', 'store', 'employee_code', 'employee_name', 'side', 'sales_dollars', 'unit_count', 'eligible', 'attachments', 'kpi_percent', 'source_report', 'imported_at', 'record_key'];

function zip(files: Record<string, string>): Buffer {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const data = Buffer.from(text);
    const nameBytes = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(crc32(data), 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    const entry = Buffer.concat([local, nameBytes, data]);
    const header = Buffer.alloc(46);
    header.writeUInt32LE(0x02014b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(20, 6);
    header.writeUInt32LE(crc32(data), 16);
    header.writeUInt32LE(data.length, 20);
    header.writeUInt32LE(data.length, 24);
    header.writeUInt16LE(nameBytes.length, 28);
    header.writeUInt32LE(offset, 42);
    locals.push(entry);
    central.push(Buffer.concat([header, nameBytes]));
    offset += entry.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(central.length, 8);
  end.writeUInt16LE(central.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

/** A one-sheet .xlsx with inline strings. A trailing comment in the sheet changes the bytes but not the cells. */
function xlsx(rows: (string | number | null)[][], salt = ''): Buffer {
  const col = (i: number) => String.fromCharCode(65 + i);
  const xml = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const body = rows.map((row, r) => `<row r="${r + 1}">${row.map((cell, c) => {
    if (cell === null || cell === '') return '';
    const ref = `${col(c)}${r + 1}`;
    return typeof cell === 'number' ? `<c r="${ref}"><v>${cell}</v></c>` : `<c r="${ref}" t="inlineStr"><is><t>${xml(cell)}</t></is></c>`;
  }).join('')}</row>`).join('');
  return zip({
    'xl/workbook.xml': '<workbook xmlns:r="r"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
    'xl/worksheets/sheet1.xml': `<worksheet><sheetData>${body}</sheetData>${salt ? `<!--${salt}-->` : ''}</worksheet>`,
  });
}

const pdf = (text: string, salt = '') => Buffer.from(`%PDF-1.4\n${text}\n%%EOF${salt}`);
const day = (iso: string) => {
  const [y, m, d] = iso.split('-');
  return `${d}-${['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'][Number(m) - 1]}-${y}`;
};
const snapPdf = (date: string, total: number, lines: [string, number][], salt = '') =>
  pdf(`SNAP - WRITTEN\nFROM ${day(date)} TO ${day(date)}\n${lines.map(([name, amount]) => `${name}    ${amount}`).join('\n')}\n17 - ORLANDO Totals: 54.0 ${total.toLocaleString('en-US')} 500`, salt);
const nwdsrPdf = (kind: 'written' | 'delivered', start: string, end: string, total: number, customers = 2, salt = '') =>
  pdf(`${kind === 'written' ? 'NET WRITTEN STORE SALES' : 'DELIVERED STORE SALES'}\nFROM ${day(start)} TO ${day(end)}\nKANE FURNITURE #17 Totals: ${total.toLocaleString('en-US')} -79.7 ${customers} -71.4`, salt);

function group17(side: 'WRITTEN' | 'DELIVERED', people: [string, number][], salt = '', banner = 'GROUP 17') {
  const header = [banner, `${side} ORDERS`, '', '', 'FABRIC', '', '', '', `${side} BEDDING`, '', 'TOTAL ATTACHMENTS', '', '', ''];
  const sub = ['Sales Person', 'Sales', 'Avg Sales', 'Fin %', 'Qual Qty', 'Sold Qty', 'Sold $', 'Attach %', 'Sales', '%', 'Qual Qty', 'Sold Qty', 'Sold $', 'Attach %'];
  const line = (name: string, sales: number) => [name, sales, sales / 2, 50, 2, 1, 49.99, 50, sales / 5, 20, 4, 2, 99.98, 50];
  const total = people.reduce((sum, [, sales]) => sum + sales, 0);
  const rows = [header, sub, ...people.map(([name, sales]) => line(name, sales))];
  if (people.length) rows.push(['TOTAL', total, total / (2 * people.length), 50, 2 * people.length, people.length, 49.99 * people.length, 50, total / 5, 20, 4 * people.length, 2 * people.length, 99.98 * people.length, 50]);
  return xlsx(rows, salt);
}
const asl = (side: 'WRITTEN' | 'DELIVERED', salt = '', sales = 1000) => xlsx([
  ['GROUP ASL', `${side} ORDERS`, '', '', 'PILLOWS', '', '', '', 'ADJ', '', '', '', 'FURNITURE PROTECTION', '', '', '', 'RUGS', ''],
  ['Store', 'Sales', 'Avg Sales', 'Fin %', 'Qual Qty', 'Sold Qty', 'Sold $', 'Attach %', 'Qual Qty', 'Sold Qty', 'Sold $', 'Attach %', 'Qual Qty', 'Sold Qty', 'Sold $', 'Attach %', 'Sold Qty', 'Sold $'],
  ['12', 5000, 1000, 0, 9, 9, 90, 100, 9, 9, 900, 100, 9, 9, 900, 100, 9, 900],
  ['17', sales, 500, 0, 2, 1, 20, 50, 4, 1, 800, 25, 5, 2, 99.98, 40, 1, 150],
], salt);
/** Store KPI workbook: All Stores Listed, with the same printed figures the old individual TOTAL used. */
function storeKpi(side: 'WRITTEN' | 'DELIVERED', sales: number, salt = '') {
  const header = ['GROUP ASL', `${side} ORDERS`, '', '', 'FABRIC', '', '', '', `${side} BEDDING`, '', 'TOTAL ATTACHMENTS', '', '', ''];
  const sub = ['Store', 'Sales', 'Avg Sales', 'Fin %', 'Qual Qty', 'Sold Qty', 'Sold $', 'Attach %', 'Sales', '%', 'Qual Qty', 'Sold Qty', 'Sold $', 'Attach %'];
  const line = (name: string, amount: number) => [name, amount, amount / 2, 50, 2, 1, 49.99, 50, amount / 5, 20, 4, 2, 99.98, 50];
  return xlsx([header, sub, line('12', 99999), line('17', sales)], salt);
}
const perqLocation = (count: number, salt = '') => xlsx([['Performance Stats by Location'], ['Location', 'Ups + Be Backs'], ['Store 12 - Tampa', 9], ['Store 17 - Orlando', count]], salt);
const perqSalesperson = (people: [string, string, string, number][], stamp = '10/15/26 08:15pm', salt = '') => xlsx([
  ['Performance Stats by Salesperson'],
  ['EmployeeCode', 'FirstName', 'LastName', 'Ups + Be Backs', `Active Deals${stamp}`],
  ...people.map(([code, first, last, count]) => [code, first, last, count, 0]),
], salt);

function store(): Record<string, Grid> {
  const snap = (view: string, sales: number | string, units: number | string, eligible: number | string, attachments: number | string, percent: number | string) =>
    [view, 'cumulative', '', '2026-10-02', '2026-11-01', '2026-10-13', '17', '', '', 'written', sales, units, eligible, attachments, percent, SNAPSHOT_17, '2026-10-14T00:00:00Z', `${view}|cumulative|2026-10-02|2026-11-01||written|STORE`];
  return {
    CC_People: [
      ['name', 'role', 'SNAP Written'],
      ['Renzo Del Solar', 'associate', 0],
      ['Eric Montes Rodriguez', 'associate', 0],
      ['Ricky Nassif', 'associate', 0],
    ],
    CC_Config: [['key', 'value'], ['store_period_start', '2026-10-02'], ['store_period_end', '2026-11-01']],
    CC_Daily: [['date', 'snap_written', 'nwdsr_written', 'nwdsr_delivered'], ['2026-10-13', 900, 900, 400]],
    CC_AssociateDays: [['date', 'source_name', 'display_name', 'role', 'amount', 'sha256', 'note']],
    CC_Imports: [['sha256', 'file_name', 'report_type', 'status', 'imported_at', 'note']],
    CC_Exceptions: [['at', 'severity', 'message']],
    CC_Health: [['key', 'value']],
    CC_History: [['archived_at', 'tab', 'record_key', 'reason', 'replaced_by', 'previous_row']],
    CC_Kpi: [['metric', 'written', 'delivered', 'note', 'period_start', 'period_end', 'verified_through']],
    CC_Closing: [['date', 'scope', 'employee_code', 'display_name', 'customers', 'opportunities', 'period_start', 'period_end', 'source', 'final', 'note', 'verified_through', 'store']],
    CC_Ledger: [
      LEDGER_HEADER,
      snap('DA_SALES_STORE', 10000, 10, '', '', ''),
      snap('BEDDING_STORE', 2000, '', '', '', 0.2),
      snap('FABW_STORE', 400, 8, 10, 8, 0.8),
      snap('PWAR_STORE', 300, 4, 5, 4, 0.8),
      snap('LTHW_STORE', 100, 1, 2, 1, 0.5),
      snap('MPPA_STORE', 200, 2, 4, 2, 0.5),
      snap('ATTACH_STORE', 1000, 15, 21, 15, 0.714),
      snap('FINANCE_STORE', '', '', '', '', 0.5),
    ],
  };
}

function boot(tabs = store(), today = '2026-10-17') {
  const services = appsScriptServices();
  const mail: string[] = [];
  const gs = loadAppsScript(FILES, tabs, today, { ...services.services, MailApp: { sendEmail: (_to: string, _subject: string, body: string) => { mail.push(body); } } }) as any;
  gs.ensureRosterColumns_();
  gs.pdfText_ = (blob: { getBytes: () => number[] }) => Buffer.from(blob.getBytes().map((b) => (b < 0 ? b + 256 : b))).toString('utf8').replace(/^%PDF-1\.4\n/, '').replace(/\n%%EOF[\s\S]*$/, '');
  const exceptions: string[] = [];
  gs.appendException_ = (severity: string, message: string) => { exceptions.push(`${severity}: ${message}`); };
  const send = (date: string, fileName: string, bytes: Buffer, confirm = false) =>
    plain(gs.uploadReport_({ date, fileName, base64: bytes.toString('base64'), confirmDate: confirm ? date : '', session: manager }));
  return { gs, tabs, send, mail, exceptions, drive: services };
}

const ledger = (tabs: Record<string, Grid>, view: string, reportDate = '') => tabs.CC_Ledger!.filter((row) => row[0] === view && (!reportDate || row[2] === reportDate));
const kpi = (tabs: Record<string, Grid>, metric: string) => tabs.CC_Kpi!.find((row) => row[0] === metric);
const snapshotOf = (tabs: Record<string, Grid>) => JSON.stringify(Object.fromEntries(Object.entries(tabs).filter(([name]) => !['CC_Imports', 'CC_UploadValidation'].includes(name))));

test('each of the nine reports is identified from its contents, whatever the file is called', () => {
  const { send, tabs } = boot();
  tabs.CC_Daily!.push(['2026-10-14', '', '', '']);
  const results = [
    send('2026-10-14', 'output.pdf', snapPdf('2026-10-14', 1000, [['NASSIF, TARIK', 1000]])),
    send('2026-10-14', 'output (1).pdf', nwdsrPdf('written', '2026-10-14', '2026-10-14', 1000)),
    send('2026-10-14', 'output (2).pdf', nwdsrPdf('delivered', '2026-10-14', '2026-10-14', 3000)),
    send('2026-10-14', 'report.xlsx', group17('WRITTEN', [['TARIK NASSIF', 1000]]), true),
    send('2026-10-14', 'report (1).xlsx', group17('DELIVERED', [['TARIK NASSIF', 3000]]), true),
    send('2026-10-14', 'Performance_Stats_by_Salesperson.xlsx', asl('WRITTEN'), true),
    send('2026-10-14', 'report (3).xlsx', asl('DELIVERED'), true),
    send('2026-10-14', 'Performance Stats by Location (4).xlsx', perqLocation(7), true),
    send('2026-10-14', 'Performance Stats by Salesperson (9).xlsx', perqSalesperson([['TNASSI', 'Tarik', 'Nassif', 4]], '10/14/26 08:00pm'), true),
  ];
  assert.deepEqual(results.map((r: any) => r.report), [
    'SNAP Written', 'NWDSR Written', 'NWDSR Delivered', 'Data KPI Individual — Written', 'Data KPI Individual — Delivered', 'Data KPI Store — Written', 'Data KPI Store — Delivered',
    'PERQ Performance Stats by Location', 'PERQ Performance Stats by Salesperson',
  ], 'a file named like a PERQ export but holding ASL Written is read as ASL Written');
  assert.deepEqual(results.map((r: any) => r.status), Array(9).fill('Imported'));
  assert.deepEqual(tabs.CC_Daily!.find((row) => row[0] === '2026-10-14')!.slice(1), [1000, 1000, 3000]);
  assert.equal(ledger(tabs, 'DA_SALES_STORE', '2026-10-14')[0]![15], 'DATA_ANALYSIS_KPI_ASL_WRITTEN_2026-10-14_2026-10-14.xlsx', 'store KPI sales come from the ASL Store 17 row');
  assert.equal(ledger(tabs, 'DA_SALES_PERSON', '2026-10-14').every((row) => String(row[15]).includes('_17_')), true, 'salesperson KPI rows come from the individual workbook');
  assert.equal(ledger(tabs, 'DA_SALES_PERSON', '2026-10-14')[0]![7], 'TNASSI', 'the salesperson is matched to the employee ID');
  assert.deepEqual(ledger(tabs, 'FP_STORE', '2026-10-14')[0]!.slice(10, 15), [99.98, 2, 5, 2, 0.4], 'only the Store 17 line of ASL is used');
  assert.deepEqual(tabs.CC_Closing!.filter((row) => row[8] === 'PERQ Ups + Be Backs').map((row) => [row[1], row[2], row[5]]), [['store', '', 7], ['person', 'TNASSI', 4]]);
  assert.deepEqual(tabs.CC_AssociateDays!.slice(1).map((row) => [row[0], row[2], row[4]]), [['2026-10-14', 'Ricky Nassif', 1000]]);
  assert.deepEqual(ledger(tabs, 'SNAP_PERSON', '2026-10-14').map((row) => [row[8], row[10]]), [['Ricky Nassif', 1000]], 'SNAP_PERSON mirrors CC_AssociateDays');
});

test('a sales-team workbook headed STORE 17 is the individual written and delivered report', () => {
  const { send, tabs } = boot(store(), '2026-10-25');
  tabs.CC_Daily!.push(['2026-10-24', 12159, 12158, 8363]);
  const written = send('2026-10-24', 'DATA_ANALYSIS_KPI_17_WRITTEN_2026-10-24_2026-10-24.xlsx', group17('WRITTEN', [
    ['PRAKASH GANDHI', 2399.96],
    ['ERIC MONTES', 6014.69],
    ['RENZO DELSOLAR', 3735.61],
    ['TARIK NASSIF', 8.22],
  ], '', 'STORE 17'), true);
  const delivered = send('2026-10-24', 'DATA_ANALYSIS_KPI_17_DELIVERED_2026-10-24_2026-10-24.xlsx', group17('DELIVERED', [
    ['RENZO DELSOLAR', 2714.55],
    ['PRAKASH GANDHI', 1133.36],
    ['TARIK NASSIF', 3341.57],
    ['ERIC MONTES', 1173.66],
  ], '', 'STORE 17'), true);
  assert.equal(written.report, 'Data KPI Individual — Written');
  assert.equal(delivered.report, 'Data KPI Individual — Delivered');
  assert.deepEqual([written.status, delivered.status], ['Imported', 'Imported']);
  const people = (side: string) => ledger(tabs, 'DA_SALES_PERSON', '2026-10-24')
    .filter((row) => row[9] === side)
    .map((row) => [row[8], row[10]])
    .sort((a, b) => String(a[0]).localeCompare(String(b[0])));
  assert.deepEqual(people('written'), [
    ['Eric Montes Rodriguez', 6014.69],
    ['Prakash Gandhi', 2399.96],
    ['Renzo Del Solar', 3735.61],
    ['Ricky Nassif', 8.22],
  ]);
  assert.deepEqual(people('delivered'), [
    ['Eric Montes Rodriguez', 1173.66],
    ['Prakash Gandhi', 1133.36],
    ['Renzo Del Solar', 2714.55],
    ['Ricky Nassif', 3341.57],
  ]);
  assert.equal(ledger(tabs, 'DA_SALES_STORE', '2026-10-24').length, 0, 'the individual workbook does not write store KPI sales');
  const aslWritten = send('2026-10-24', 'DATA_ANALYSIS_KPI_ASL_WRITTEN_2026-10-24_2026-10-24.xlsx', asl('WRITTEN', '', 12158.48), true);
  assert.equal(aslWritten.report, 'Data KPI Store — Written');
  assert.equal(ledger(tabs, 'DA_SALES_STORE', '2026-10-24').find((row) => row[9] === 'written')![10], 12158.48);
  assert.equal(aslWritten.status, 'Imported');
  assert.equal(ledger(tabs, 'FP_STORE', '2026-10-24').filter((row) => row[15].includes('ASL')).length, 1, 'ASL still contributes only the Store 17 line');
});

test('the October 24 sales-team workbooks import the printed people and the TOTAL line', { skip: existsSync('/home/ubuntu/.cursor/projects/workspace/uploads/DATA_ANALYSIS_KPI_17_WRITTEN_2026-10-24_2026-10-24_9c33.xlsx') ? false : 'the October 24 workbook is not in this workspace' }, () => {
  const writtenPath = '/home/ubuntu/.cursor/projects/workspace/uploads/DATA_ANALYSIS_KPI_17_WRITTEN_2026-10-24_2026-10-24_9c33.xlsx';
  const deliveredPath = '/home/ubuntu/.cursor/projects/workspace/uploads/DATA_ANALYSIS_KPI_17_DELIVERED_2026-10-24_2026-10-24_a128.xlsx';
  const { send, tabs } = boot(store(), '2026-10-25');
  tabs.CC_Daily!.push(['2026-10-24', 12159, 12158, 8363]);
  const written = send('2026-10-24', 'DATA_ANALYSIS_KPI_17_WRITTEN_2026-10-24_2026-10-24.xlsx', readFileSync(writtenPath), true);
  const delivered = send('2026-10-24', 'DATA_ANALYSIS_KPI_17_DELIVERED_2026-10-24_2026-10-24.xlsx', readFileSync(deliveredPath), true);
  assert.equal(written.status, 'Imported', written.message);
  assert.equal(delivered.status, 'Imported', delivered.message);
  assert.equal(written.report, 'Data KPI Individual — Written');
  assert.equal(delivered.report, 'Data KPI Individual — Delivered');
  const people = (side: string) => ledger(tabs, 'DA_SALES_PERSON', '2026-10-24')
    .filter((row) => row[9] === side)
    .map((row) => [row[8], row[10]])
    .sort((a, b) => String(a[0]).localeCompare(String(b[0])));
  assert.deepEqual(people('written'), [
    ['Eric Montes Rodriguez', 6014.69],
    ['Prakash Gandhi', 2399.96],
    ['Renzo Del Solar', 3735.61],
    ['Ricky Nassif', 8.22],
  ]);
  assert.deepEqual(people('delivered'), [
    ['Eric Montes Rodriguez', 1173.66],
    ['Prakash Gandhi', 1133.36],
    ['Renzo Del Solar', 2714.55],
    ['Ricky Nassif', 3341.57],
  ]);
  assert.equal(ledger(tabs, 'DA_SALES_STORE', '2026-10-24').length, 0, 'the individual workbook total is not stored as store KPI sales');
});

test('SNAP salesperson lines are read when the PDF conversion joins rows onto one line', () => {
  const { gs } = boot();
  const lines = (text: string) => plain(gs.snapAssociates_(text)).map((line: any) => [line.sourceName, line.amount]);
  assert.deepEqual(lines('MONTES, ERIC 500 500 0.0 0.0 0.0 NASSIF, TARIK 910 910 0.0 12.1 0.0 \n17 - ORLANDO Totals: -75.1 1,410 705 0.0'), [['MONTES, ERIC', 500], ['NASSIF, TARIK', 910]]);
  assert.deepEqual(lines('DELSOLAR, RENZO 2,476 1,238 0.0 6.0 41.8 0.0 17 - ORLANDO Totals: 54.0 2,476 1,238 0.0'), [['DELSOLAR, RENZO', 2476]]);
  assert.deepEqual(lines('KANES FURNITURE, INC. \nMONTES, ERIC    -320\n17 - ORLANDO Totals: 54.0 -320'), [['MONTES, ERIC', -320]]);
});

test('the same file twice, or the same report with different bytes, adds nothing', () => {
  const { send, tabs } = boot();
  const first = send('2026-10-14', 'nw.pdf', nwdsrPdf('written', '2026-10-14', '2026-10-14', 1000));
  assert.equal(first.status, 'Imported');
  send('2026-10-14', 'g17.xlsx', group17('WRITTEN', [['TARIK NASSIF', 1000]]), true);
  send('2026-10-14', 'loc.xlsx', perqLocation(7), true);
  const before = snapshotOf(tabs);

  const exact = send('2026-10-14', 'nw copy.pdf', nwdsrPdf('written', '2026-10-14', '2026-10-14', 1000));
  assert.equal(exact.status, 'Already on file');
  assert.match(exact.message, /exact file was already imported/);
  const resaved = [
    send('2026-10-14', 'nw resaved.pdf', nwdsrPdf('written', '2026-10-14', '2026-10-14', 1000, 2, '\n%resaved')),
    send('2026-10-14', 'g17 resaved.xlsx', group17('WRITTEN', [['TARIK NASSIF', 1000]], 'resaved'), true),
    send('2026-10-14', 'loc resaved.xlsx', perqLocation(7, 'resaved'), true),
  ];
  assert.deepEqual(resaved.map((r: any) => r.status), ['Already on file', 'Already on file', 'Already on file']);
  const after = JSON.parse(snapshotOf(tabs));
  delete after.CC_Uploads;
  delete after.CC_SourceArchive;
  const was = JSON.parse(before);
  delete was.CC_Uploads;
  delete was.CC_SourceArchive;
  assert.deepEqual(after, was, 'no figure, ledger row or closing count changed');
  assert.equal(tabs.CC_SourceArchive!.filter((row) => /resaved/.test(String(row[2]))).length, 3, 'a resaved original is kept even when the figures are already on file');
  assert.equal(tabs.CC_Uploads!.length, 1 + 7, 'every attempt is still logged');
});

test('a different figure for a recorded day is held back for review and never applied', () => {
  const { send, tabs, mail, exceptions } = boot();
  send('2026-10-14', 'nw.pdf', nwdsrPdf('delivered', '2026-10-14', '2026-10-14', 5639));
  const later = send('2026-10-14', 'nw later.pdf', nwdsrPdf('delivered', '2026-10-14', '2026-10-14', 5959));
  assert.equal(later.status, 'Needs Review');
  assert.match(later.message, /shows \$5,959, but \$5,639 is already on file\. The recorded figure was kept/);
  assert.equal(tabs.CC_Daily!.find((row) => row[0] === '2026-10-14')![3], 5639);
  assert.ok(exceptions.some((line) => /conflicts with the figure already on file/.test(line)));
  assert.equal(mail.length, 0, 'a manual upload shows its result on screen and does not email');

  send('2026-10-14', 'loc.xlsx', perqLocation(7), true);
  const recount = send('2026-10-14', 'loc 2.xlsx', perqLocation(8), true);
  assert.equal(recount.status, 'Needs Review');
  assert.deepEqual(tabs.CC_Closing!.filter((row) => row[1] === 'store').map((row) => row[5]), [7]);
  assert.ok(tabs.CC_History!.some((row) => String(row[2]).startsWith('PERQ store||2026-10-14')));
});

test('a report is filed on the date it prints, and a run stamp does not change that date', () => {
  const { send, tabs } = boot();
  const wrongDay = send('2026-10-15', 'nw.pdf', pdf('DATE: 10/18/2026\nTIME: 08:00 PM\nNET WRITTEN STORE SALES\nFROM 14-OCT-2026 TO 14-OCT-2026\nKANE FURNITURE #17 Totals: 1,000 -79.7 4 -71.4'));
  assert.equal(wrongDay.status, 'Imported');
  assert.equal(wrongDay.start, '2026-10-14');
  assert.match(wrongDay.message, /Filed on 2026-10-14, the date printed in the report/);
  assert.match(wrongDay.message, /Ran 10\/18\/2026 08:00 PM/);
  assert.equal(tabs.CC_Daily!.find((row) => row[0] === '2026-10-14')![2], 1000);
  const monthToDate = send('2026-10-14', 'mtd.pdf', nwdsrPdf('written', '2026-10-02', '2026-10-14', 90000));
  assert.equal(monthToDate.status, 'Needs Review');
  assert.match(monthToDate.message, /Month-to-date reports are not added/);
  assert.equal(send('2026-10-14', 'snapd.pdf', pdf('SNAP - DELIVERED\nFROM 14-OCT-2026 TO 14-OCT-2026\n17 - ORLANDO Totals: 1 2')).status, 'Ignored');
  assert.equal(send('2026-10-14', 'notes.txt', Buffer.from('hello')).status, 'Ignored');
  assert.equal(send('2026-10-14', 'budget.xlsx', xlsx([['Store Budget'], ['x', 1]])).status, 'Ignored');
  const wrongKpiDay = send('2026-10-14', 'DATA_ANALYSIS_KPI_17_WRITTEN_2026-10-15_2026-10-15.xlsx', group17('WRITTEN', [['TARIK NASSIF', 1000]], 'day15'));
  assert.equal(wrongKpiDay.status, 'Imported');
  assert.equal(wrongKpiDay.start, '2026-10-15');
  assert.match(wrongKpiDay.message, /Filed on 2026-10-15, the date printed in the report/);
  const mtdKpi = send('2026-10-14', 'DATA_ANALYSIS_KPI_ASL_WRITTEN_2026-10-02_2026-10-14.xlsx', storeKpi('WRITTEN', 1000, 'mtd'));
  assert.equal(mtdKpi.status, 'Imported', mtdKpi.message);
  assert.match(mtdKpi.message, /store month-to-date snapshot/);
  assert.equal(tabs.CC_Daily!.find((row) => row[0] === '2026-10-14')![2], 1000, 'the month-to-date snapshot is not added to the daily figure');
  const mislabeled = send('2026-10-14', 'DATA_ANALYSIS_KPI_ASL_WRITTEN_2026-10-14_2026-10-14.xlsx', group17('WRITTEN', [['TARIK NASSIF', 1000]], 'mislabeled'));
  assert.equal(mislabeled.status, 'Needs Review');
  assert.match(mislabeled.message, /file name says Data KPI Store written, but the contents are Data KPI Individual — Written/);
  const renamed = send('2026-10-14', 'report.xlsx', group17('WRITTEN', [['TARIK NASSIF', 1000]]));
  assert.equal(renamed.status, 'Imported');
  assert.match(renamed.message, /2026-10-14/);
  const perq = send('2026-10-14', 'loc.xlsx', perqLocation(7));
  assert.equal(perq.status, 'Imported');
  assert.match(perq.message, /October 14, 2026, the date selected on Upload reports/);
  assert.deepEqual(tabs.CC_Closing!.filter((row) => row[1] === 'store' && row[8] === 'PERQ Ups + Be Backs').map((row) => [row[0], row[5]]), [['2026-10-14', 7]]);
  const stale = send('2026-10-16', 'people.xlsx', perqSalesperson([['TNASSI', 'Tarik', 'Nassif', 4]], '10/18/26 08:00pm'), true);
  assert.equal(stale.status, 'Imported');
  assert.equal(stale.start, '2026-10-16');
  assert.match(stale.message, /Active Deals 10\/18\/26 08:00pm is when the file was run, not the business date/);
  assert.equal(tabs.CC_Closing!.find((row) => row[1] === 'person' && row[2] === 'TNASSI')![0], '2026-10-16');
  assert.throws(() => send('2026-10-18', 'x.pdf', nwdsrPdf('written', '2026-10-18', '2026-10-18', 1)), /cannot be after today/);
});

test('importing the same PERQ salesperson file twice does not duplicate traffic', () => {
  const { send, tabs } = boot();
  const file = perqSalesperson([['TNASSI', 'Tarik', 'Nassif', 3], ['EMON0904', 'Eric', 'Montes', 2]], '10/15/26 08:15pm');
  const first = send('2026-10-15', 'Performance Stats by Salesperson.xlsx', file, true);
  assert.equal(first.status, 'Imported');
  const second = send('2026-10-15', 'Performance Stats by Salesperson.xlsx', file, true);
  assert.equal(second.status, 'Already on file');
  const resaved = send('2026-10-15', 'people resaved.xlsx', perqSalesperson([['TNASSI', 'Tarik', 'Nassif', 3], ['EMON0904', 'Eric', 'Montes', 2]], '10/15/26 08:15pm', 'resaved'), true);
  assert.equal(resaved.status, 'Already on file');
  assert.match(resaved.message, /Nothing was added/);
  const people = tabs.CC_Closing!.filter((row) => row[1] === 'person' && row[8] === 'PERQ Ups + Be Backs' && row[0] === '2026-10-15');
  assert.deepEqual(people.map((row) => [row[2], row[5]]), [['TNASSI', 3], ['EMON0904', 2]]);
  const ledgerPeople = tabs.CC_Ledger!.filter((row) => row[0] === 'PERQ_PERSON' && row[2] === '2026-10-15');
  assert.equal(ledgerPeople.length, 2);
  assert.equal(ledgerPeople.reduce((sum, row) => sum + Number(row[12] || 0), 0), 5);
});

test('a file is saved on its printed date the first time, and a file the mailbox held can be confirmed here', () => {
  const { send, tabs } = boot();
  const report = nwdsrPdf('written', '2026-10-14', '2026-10-14', 1000);
  assert.equal(send('2026-10-15', 'nw.pdf', report).status, 'Imported');
  assert.equal(tabs.CC_Daily!.find((row) => row[0] === '2026-10-14')![2], 1000);
  const location = perqLocation(7);
  assert.equal(send('2026-10-14', 'loc.xlsx', location).status, 'Imported');
  assert.equal(send('2026-10-14', 'nw.pdf', report).status, 'Already on file');
  assert.equal(send('2026-10-14', 'loc.xlsx', location, true).status, 'Already on file');

  const held = perqLocation(9, 'mailbox');
  const sha = createHash('sha256').update(held).digest('hex');
  tabs.CC_Imports!.push([sha, 'Performance Stats by Location (10).xlsx', 'PERQ Performance Stats by Location', 'held: date unconfirmed', '2026-10-16T18:52:00Z', 'Store 17 9.']);
  const confirmed = send('2026-10-13', 'Performance Stats by Location (10).xlsx', held, true);
  assert.equal(confirmed.status, 'Imported');
  assert.equal(tabs.CC_Imports!.find((row) => row[0] === sha)![3], 'imported');
  assert.deepEqual(tabs.CC_Closing!.filter((row) => row[1] === 'store' && row[8] === 'PERQ Ups + Be Backs').map((row) => [row[0], row[5]]), [['2026-10-14', 7], ['2026-10-13', 9]]);
});

test('Group 17 Written can differ from NWDSR Written; PERQ salespeople may not exceed the store count', () => {
  const { send, tabs } = boot();
  send('2026-10-14', 'nw.pdf', nwdsrPdf('written', '2026-10-14', '2026-10-14', 1500));
  const individual = send('2026-10-14', 'g17.xlsx', group17('WRITTEN', [['TARIK NASSIF', 1000]]), true);
  assert.equal(individual.status, 'Imported');
  assert.doesNotMatch(individual.message, /NWDSR Written stays the written standard/);
  const mismatch = send('2026-10-14', 'asl.xlsx', storeKpi('WRITTEN', 1000), true);
  assert.equal(mismatch.status, 'Imported');
  assert.match(mismatch.message, /NWDSR Written stays the written standard/);
  assert.equal(tabs.CC_Daily!.find((row) => row[0] === '2026-10-14')![2], 1500, 'NWDSR Written is not replaced by a KPI total');
  assert.equal(ledger(tabs, 'DA_SALES_STORE', '2026-10-14').filter((row) => row[15].includes('ASL')).length > 0, true);
  assert.equal(ledger(tabs, 'DA_SALES_STORE', '2026-10-14').some((row) => String(row[15]).includes('_17_')), false, 'the individual workbook does not write store KPI sales');
  send('2026-10-14', 'nwd.pdf', nwdsrPdf('delivered', '2026-10-14', '2026-10-14', 800));
  const deliveredOff = send('2026-10-14', 'asld.xlsx', storeKpi('DELIVERED', 100), true);
  assert.equal(deliveredOff.status, 'Imported');
  assert.match(deliveredOff.message, /Both figures are kept/);
  assert.equal(tabs.CC_Daily!.find((row) => row[0] === '2026-10-14')![3], 800, 'NWDSR Delivered is not replaced by a KPI total');
  assert.equal(ledger(tabs, 'DA_SALES_STORE', '2026-10-14').some((row) => row[9] === 'delivered'), true);
  assert.equal(kpi(tabs, 'Bedding')![6], '2026-10-14', 'a Group 17 difference does not stop the store-month KPI chain');

  send('2026-10-14', 'loc.xlsx', perqLocation(5), true);
  const tooMany = send('2026-10-14', 'people.xlsx', perqSalesperson([['TNASSI', 'Tarik', 'Nassif', 4], ['EMON0904', 'Eric', 'Montes', 3]], '10/14/26 08:00pm'), true);
  assert.equal(tooMany.status, 'Needs Review');
  assert.equal(tabs.CC_Closing!.filter((row) => row[1] === 'person').length, 0);

  const unknown = send('2026-10-14', 'people 2.xlsx', perqSalesperson([['TNASSI', 'Tarik', 'Nassif', 3], ['ZZTOP', 'New', 'Hire', 1]], '10/14/26 08:00pm'), true);
  assert.equal(unknown.status, 'Needs Review');
  assert.match(unknown.message, /not on the roster: ZZTOP \(New Hire\) 1/);
  assert.deepEqual(tabs.CC_Closing!.filter((row) => row[1] === 'person').map((row) => [row[2], row[5]]), [['TNASSI', 3]], 'the matched salesperson is saved, the unknown code is not guessed');
});

test('store month KPIs: snapshot plus each verified day, recalculated once, never across a gap', () => {
  const { send, tabs, gs } = boot();
  send('2026-10-14', 'nw.pdf', nwdsrPdf('written', '2026-10-14', '2026-10-14', 1000));
  assert.equal(send('2026-10-14', 'asl.xlsx', storeKpi('WRITTEN', 1000), true).status, 'Imported');
  const through = '2026-10-02 through 2026-10-13 snapshot plus the 2026-10-14 daily file';
  assert.deepEqual(kpi(tabs, 'Bedding')!.slice(1, 4), [0.2, '', `Bedding dollars ÷ sales, ${through}. Written 2200 of 11000, delivered 0 of 0.`]);
  assert.deepEqual(kpi(tabs, 'Fabric Maintenance')!.slice(1, 3), [0.75, '']);
  assert.deepEqual(kpi(tabs, 'Total Attachment')!.slice(1, 3), [0.68, '']);
  assert.deepEqual(kpi(tabs, 'Mattress Protectors')!.slice(1, 3), [0.5, ''], 'a day without the category adds 0 of 0');
  assert.deepEqual(kpi(tabs, 'Average Ticket')!.slice(1, 3), [916.67, '']);
  assert.deepEqual(kpi(tabs, 'Finance')!.slice(1, 3), [0.5, '']);
  assert.equal(kpi(tabs, 'Bedding')![6], '2026-10-14');
  assert.deepEqual(ledger(tabs, 'DA_SALES_STORE').filter((row) => row[1] === 'cumulative' && row[5] === '2026-10-14').map((row) => [row[10], row[11]]), [[11000, 12]]);

  const again = plain(gs.refreshStoreKpi_('2026-10-14'));
  assert.deepEqual([again.kpiUpdated, again.kpiAppended, again.ledger.added, again.ledger.replaced], [[], [], 0, 0], 'a second recalculation writes nothing');

  tabs.CC_Daily!.push(['2026-10-16', '', 800, '']);
  assert.equal(send('2026-10-16', 'asl 16.xlsx', storeKpi('WRITTEN', 800), true).status, 'Imported');
  assert.equal(kpi(tabs, 'Bedding')![6], '2026-10-14', 'October 15 is missing, so October 16 waits');
  assert.equal(kpi(tabs, 'Bedding')![1], 0.2);
});

test('a KPI whose snapshot line is missing is left as recorded, not rebuilt from the daily files alone', () => {
  const tabs = store();
  tabs.CC_Ledger = tabs.CC_Ledger!.filter((row) => row[0] !== 'FABW_STORE');
  tabs.CC_Kpi!.push(['Fabric Maintenance', 0.8, '', 'recorded', '2026-10-02', '2026-11-01', '2026-10-13']);
  const { send } = boot(tabs);
  send('2026-10-14', 'nw.pdf', nwdsrPdf('written', '2026-10-14', '2026-10-14', 1000));
  send('2026-10-14', 'asl.xlsx', storeKpi('WRITTEN', 1000), true);
  assert.deepEqual(kpi(tabs, 'Fabric Maintenance'), ['Fabric Maintenance', 0.8, '', 'recorded', '2026-10-02', '2026-11-01', '2026-10-13']);
  assert.equal(kpi(tabs, 'Bedding')![1], 0.2, 'the other KPIs still update');
  assert.equal(ledger(tabs, 'FABW_STORE').filter((row) => row[1] === 'cumulative').length, 0);
});

test('the checklist shows Imported, Missing, Failed and Needs Review for the chosen day', () => {
  const { send, gs, tabs } = boot();
  send('2026-10-14', 'nw.pdf', nwdsrPdf('written', '2026-10-14', '2026-10-14', 1500));
  send('2026-10-14', 'g17.xlsx', group17('WRITTEN', [['TARIK NASSIF', 1000]]), true);
  send('2026-10-14', 'nwd.pdf', nwdsrPdf('delivered', '2026-10-15', '2026-10-15', 10));
  send('2026-10-14', 'aslw.xlsx', asl('WRITTEN'), true);
  assert.equal(send('2026-10-14', 'aslw unconfirmed.xlsx', asl('WRITTEN', 'again')).status, 'Already on file');
  const view = plain(gs.uploads_({ date: '2026-10-14', session: manager }));
  const status = Object.fromEntries(view.checklist.map((item: any) => [item.label, item.status]));
  assert.deepEqual(status, {
    'SNAP Written': 'Missing', 'NWDSR Written': 'Imported', 'NWDSR Delivered': 'Missing', 'Data KPI Individual — Written': 'Imported', 'Data KPI Individual — Delivered': 'Missing',
    'Data KPI Store — Written': 'Imported', 'Data KPI Store — Delivered': 'Missing', 'PERQ Performance Stats by Location': 'Missing', 'PERQ Performance Stats by Salesperson': 'Missing',
  });
  assert.equal(view.imported, 3);
  assert.match(view.checklist.find((item: any) => item.label === 'Data KPI Store — Written').message, /stays the written standard/);
  assert.equal(view.total, 9);
  assert.match(view.checklist.find((item: any) => item.label === 'NWDSR Delivered').message, /Never received for October 14, 2026/);
  assert.equal(tabs.CC_Daily!.find((row) => row[0] === '2026-10-15')![3], 10, 'the delivered PDF is stored on the date it prints');
  assert.match(view.checklist.find((item: any) => item.label === 'PERQ Performance Stats by Location').message, /Never received for October 14, 2026/);
  assert.ok(view.recent.some((day: any) => day.date === '2026-10-14' && day.missing.includes('PERQ Performance Stats by Location')));
  assert.equal(view.history.length, 5);
  assert.equal(view.lastSuccess.report, 'Data KPI Store — Written');
  assert.equal(view.lastSuccess.via, 'upload');
  assert.equal(plain(gs.uploads_({ session: manager })).date, '2026-10-16', 'the page opens on yesterday');

  tabs.CC_Imports!.push(
    ['m1', 'DATA_ANALYSIS_KPI_17_DELIVERED_2026-10-15_2026-10-15.xlsx', 'Data Analysis KPI 17 Delivered', 'imported', '2099-01-01T07:00:00Z', ''],
    ['m2', 'FABW.pdf', 'FABW Written', 'imported', '2099-01-02T07:00:00Z', ''],
    ['m3', 'Performance Stats by Location (10).xlsx', 'PERQ Performance Stats by Location', 'held: date unconfirmed', '2099-01-03T07:00:00Z', ''],
  );
  const mailbox = plain(gs.uploads_({ date: '2026-10-14', session: manager })).lastSuccess;
  assert.deepEqual([mailbox.report, mailbox.via, mailbox.at], ['Data KPI Individual — Delivered', 'mailbox', '2099-01-01T07:00:00Z'], 'a newer mailbox import of one of the nine reports counts; other reports and held files do not');
});

test('a salesperson month-to-date file records pillows, bases, rugs and pet, and does not include today', () => {
  const { send, tabs } = boot(store(), '2026-10-24');
  const file = xlsx([
    ['GROUP 17', 'WRITTEN ORDERS', '', '', 'PILLOWS', '', '', '', 'ADJ', '', '', '', '', 'RUGS', '', 'PET PROTECTIONS', '', '', ''],
    ['Sales Person', 'Sales', 'Avg Sales', 'Fin %', 'Qual Qty', 'Sold Qty', 'Sold $', 'Attach %', 'Qual Qty', 'Sold Qty', 'Sold $', 'Attach %', 'PWR %', 'Sold Qty', 'Sold $', 'Qual Qty', 'Sold Qty', 'Sold $', 'Attach %'],
    ['TARIK NASSIF', 1000, 500, 0, 2, 1, 20, 50, 4, 1, 800, 25, 40, 2, 150, 3, 1, 30, 33.3],
    ['TOTAL', 1000, 500, 0, 2, 1, 20, 50, 4, 1, 800, 25, 40, 2, 150, 3, 1, 30, 33.3],
  ]);
  const result = send('2026-10-23', 'DATA_ANALYSIS_KPI_17_WRITTEN_2026-10-01_2026-10-23.xlsx', file);
  assert.equal(result.status, 'Imported');
  assert.match(result.message, /salesperson month-to-date snapshot/);
  const pillows = tabs.CC_Ledger!.filter((row) => row[0] === 'PILLOWS_PERSON' && row[8] === 'Ricky Nassif');
  assert.deepEqual(pillows.map((row) => [row[1], row[3], row[4], row[11], row[12]]), [['cumulative', '2026-10-01', '2026-10-23', 1, 2]]);
  const bases = tabs.CC_Ledger!.find((row) => row[0] === 'BASES_PERSON' && row[8] === 'Ricky Nassif');
  assert.equal(bases && bases[14], 0.25);
  const pwr = tabs.CC_Ledger!.find((row) => row[0] === 'PWRBASE_PERSON' && row[8] === 'Ricky Nassif');
  assert.equal(pwr && pwr[14], 0.4);
  const rugs = tabs.CC_Ledger!.find((row) => row[0] === 'RUGS_PERSON' && row[8] === 'Ricky Nassif');
  assert.deepEqual(rugs && [rugs[10], rugs[11]], [150, 2]);
  const pet = tabs.CC_Ledger!.find((row) => row[0] === 'PET_PERSON' && row[8] === 'Ricky Nassif');
  assert.deepEqual(pet && [pet[11], pet[12]], [1, 3]);
  assert.equal(tabs.CC_Ledger!.some((row) => row[0] === 'PILLOWS_STORE' && row[3] === '2026-10-01'), false, 'October 1 is the salesperson month, not the store month');
  const open = send('2026-10-24', 'DATA_ANALYSIS_KPI_17_WRITTEN_2026-10-01_2026-10-24.xlsx', xlsx([
    ['GROUP 17', 'WRITTEN ORDERS', '', '', 'PILLOWS', '', '', '', 'ADJ', '', '', '', '', 'RUGS', '', 'PET PROTECTIONS', '', '', ''],
    ['Sales Person', 'Sales', 'Avg Sales', 'Fin %', 'Qual Qty', 'Sold Qty', 'Sold $', 'Attach %', 'Qual Qty', 'Sold Qty', 'Sold $', 'Attach %', 'PWR %', 'Sold Qty', 'Sold $', 'Qual Qty', 'Sold Qty', 'Sold $', 'Attach %'],
    ['TARIK NASSIF', 1100, 550, 0, 2, 1, 20, 50, 4, 1, 800, 25, 40, 2, 150, 3, 1, 30, 33.3],
    ['TOTAL', 1100, 550, 0, 2, 1, 20, 50, 4, 1, 800, 25, 40, 2, 150, 3, 1, 30, 33.3],
  ], 'open'));
  assert.equal(open.status, 'Needs Review');
  assert.match(open.message, /includes today/);
});

test('a column missing from the snapshot is taken from the same through-date, and blank pet qualified quantity is pets sold', () => {
  const tabs = store();
  const raw = (view: string, side: string, through: string, sales: number | string, units: number | string, eligible: number | string, attachments: number | string, percent: number | string) =>
    [view, 'cumulative', '', '2026-10-02', through, through, '17', '', '', side, sales, units, eligible, attachments, percent, 'DATA_ANALYSIS_KPI_ASL_' + side.toUpperCase() + '_2026-10-02_' + through + '.xlsx', '2026-10-15T00:00:00Z', `${view}|cumulative|2026-10-02|${through}||${side}|STORE`];
  const day = (view: string, sales: number, units: number) =>
    [view, 'daily', '2026-10-14', '2026-10-14', '2026-10-14', '2026-10-14', '17', '', '', 'written', sales, units, '', units, '', 'DATA_ANALYSIS_KPI_ASL_WRITTEN_2026-10-14_2026-10-14.xlsx', '2026-10-15T00:00:00Z', `${view}|daily|2026-10-14`];
  tabs.CC_Ledger!.push(
    raw('RUGS_STORE', 'written', '2026-10-13', 2000, 9, '', 9, ''),
    raw('RUGS_STORE', 'delivered', '2026-10-14', 500, 4, '', 4, ''),
    raw('PILLOWS_STORE', 'written', '2026-10-13', 100, 1, 10, 1, 0.1),
    raw('PILLOWS_STORE', 'delivered', '2026-10-14', 0, 0, 8, 0, 0),
    raw('BASES_STORE', 'written', '2026-10-13', 800, 1, 4, 1, 0.25),
    raw('BASES_STORE', 'delivered', '2026-10-14', 0, 0, 4, 0, 0),
    day('RUGS_STORE', 150, 2),
    day('PET_STORE', 30, 1),
    ['PET_STORE', 'cumulative', '', '2026-10-02', '2026-10-14', '2026-10-14', '17', '', '', 'written', 199.98, 2, '', 2, '', 'DATA_ANALYSIS_KPI_17_WRITTEN_2026-10-02_2026-10-14.xlsx', '2026-10-15T00:00:00Z', 'pet-w'],
    ['PET_STORE', 'cumulative', '', '2026-10-02', '2026-10-14', '2026-10-14', '17', '', '', 'delivered', 299.97, 3, '', 3, '', 'DATA_ANALYSIS_KPI_17_DELIVERED_2026-10-02_2026-10-14.xlsx', '2026-10-15T00:00:00Z', 'pet-d'],
    ['PWRBASE_STORE', 'cumulative', '', '2026-10-02', '2026-10-14', '2026-10-14', '17', '', '', 'written', '', '', '', '', 0.25, 'DATA_ANALYSIS_KPI_17_WRITTEN_2026-10-02_2026-10-14.xlsx', '2026-10-15T00:00:00Z', 'pwr-w'],
    ['PWRBASE_STORE', 'cumulative', '', '2026-10-02', '2026-10-14', '2026-10-14', '17', '', '', 'delivered', '', '', '', '', 0.5, 'DATA_ANALYSIS_KPI_17_DELIVERED_2026-10-02_2026-10-14.xlsx', '2026-10-15T00:00:00Z', 'pwr-d'],
    ['DA_SALES_STORE', 'cumulative', '', '2026-10-02', '2026-10-23', '2026-10-23', '17', '', '', 'written', 172724.85, 98, '', '', '', 'DATA_ANALYSIS_KPI_17_WRITTEN_2026-10-02_2026-10-16.xlsx + DATA_ANALYSIS_KPI_17_WRITTEN_2026-10-23_2026-10-23.xlsx', '2026-10-24T00:00:00Z', 'rebuilt'],
    ['DA_SALES_STORE', 'daily', '2026-10-23', '2026-10-23', '2026-10-23', '2026-10-23', '17', '', '', 'written', 11232.74, 10, '', '', '', 'DATA_ANALYSIS_KPI_17_WRITTEN_2026-10-23_2026-10-23.xlsx', '2026-10-24T00:00:00Z', 'day-23'],
  );
  const { gs } = boot(tabs, '2026-10-24');
  plain(gs.refreshStoreKpi_('2026-10-14'));
  assert.equal(kpi(tabs, 'Average Ticket')![1], 1000, 'a rebuilt total is not a new snapshot and October 23 is not added across the gap');
  assert.equal(kpi(tabs, 'Rugs')![1], 11, 'the October 14 rug file is added to the snapshot');
  assert.deepEqual(kpi(tabs, 'Pet Protections')!.slice(1, 3), [2, 3], 'the daily pet line inside that total is not added again');
  assert.match(String(kpi(tabs, 'Pet Protections')![3]), /Qualified quantity was blank/);
  assert.match(String(kpi(tabs, 'Pet Protections')![3]), /not an attachment percent/);
  assert.deepEqual(kpi(tabs, 'Power Adjustable Base')!.slice(1, 3), [0.25, 0.5]);
  const goals = plain(gs.approvedGoals_({}));
  const actuals = plain(gs.readKpiActuals_());
  const strip = plain(gs.homeKpiStrip_(goals, actuals, { ratio: null }, null)) as { name: string; unit: string; written: number; delivered: number }[];
  const pet = strip.find((row) => row.name === 'Pet Protections');
  assert.deepEqual(pet && [pet.unit, pet.written, pet.delivered], ['count', 2, 3]);
});

test('a $0 delivered day does not expect an individual Data Analysis report', () => {
  const { send, gs } = boot();
  const before = plain(gs.uploads_({ date: '2026-10-14', session: manager }));
  assert.equal(before.checklist.find((item: any) => item.key === 'g17Delivered').status, 'Missing');
  assert.equal(send('2026-10-14', 'nwd.pdf', nwdsrPdf('delivered', '2026-10-14', '2026-10-14', 0)).status, 'Imported');
  const zero = plain(gs.uploads_({ date: '2026-10-14', session: manager }));
  const item = zero.checklist.find((row: any) => row.key === 'g17Delivered');
  assert.equal(item.status, 'Not expected');
  assert.equal(item.message, 'October 14, 2026. Delivered $0.');
  const asl = zero.checklist.find((row: any) => row.key === 'aslDelivered');
  assert.equal(asl.status, 'Not expected');
  assert.equal(asl.message, 'October 14, 2026. Delivered $0.');
  assert.equal(zero.recent.find((day: any) => day.date === '2026-10-14').missing.includes('Data KPI Individual — Delivered'), false);
  assert.equal(zero.recent.find((day: any) => day.date === '2026-10-14').missing.includes('Data KPI Store — Delivered'), false);
  assert.equal(send('2026-10-15', 'nwd15.pdf', nwdsrPdf('delivered', '2026-10-15', '2026-10-15', 10)).status, 'Imported');
  const sold = plain(gs.uploads_({ date: '2026-10-15', session: manager }));
  assert.equal(sold.checklist.find((row: any) => row.key === 'g17Delivered').status, 'Missing');
});

test('a day inside an imported month-to-date report is not listed as missing', () => {
  const tabs = store();
  const row = (side: string) => ['DA_SALES_PERSON', 'cumulative', '', '2026-10-01', '2026-10-13', '2026-10-13', '17', 'TNASSI', 'Ricky Nassif', side, 1000, '', '', '', '', 'DATA_ANALYSIS_KPI_17_WRITTEN_2026-10-01_2026-10-13.xlsx', '2026-10-14T00:00:00Z', 'cover-' + side];
  const storeRow = (side: string) => ['DA_SALES_STORE', 'cumulative', '', '2026-10-02', '2026-10-13', '2026-10-13', '17', '', '', side, 1000, '', '', '', '', 'DATA_ANALYSIS_KPI_ASL_WRITTEN_2026-10-02_2026-10-13.xlsx', '2026-10-14T00:00:00Z', 'store-cover-' + side];
  tabs.CC_Ledger!.push(row('written'), row('delivered'), storeRow('written'), storeRow('delivered'));
  const { gs } = boot(tabs);
  const view = plain(gs.uploads_({ date: '2026-10-12', session: manager }));
  assert.equal(view.checklist.find((item: any) => item.key === 'g17Written').status, 'Covered');
  assert.equal(view.checklist.find((item: any) => item.key === 'aslWritten').status, 'Covered');
  assert.equal(view.checklist.find((item: any) => item.key === 'g17Delivered').status, 'Covered');
  assert.match(view.checklist.find((item: any) => item.key === 'g17Written').message, /verified through October 13, 2026/);
  assert.equal(view.recent.find((day: any) => day.date === '2026-10-12').missing.includes('Data KPI Individual — Written'), false);
  const later = plain(gs.uploads_({ date: '2026-10-16', session: manager }));
  assert.equal(later.checklist.find((item: any) => item.key === 'g17Written').status, 'Missing');
});

test('only a manager or admin can open the page or import', () => {
  const { gs } = boot();
  assert.deepEqual(plain([gs.ROUTES_.uploads, gs.ROUTES_.uploadReport]), [['manager', 'admin'], ['manager', 'admin']]);
  gs.requireSession_ = (token: string) => ({ role: token });
  assert.throws(() => gs.dispatch('uploadReport', { token: 'sales', date: '2026-10-14', fileName: 'x.pdf', base64: '' }), /not available for this login/);
  assert.throws(() => gs.dispatch('uploads', { token: 'sales' }), /not available for this login/);
  assert.equal(plain(gs.dispatch('uploads', { token: 'manager', date: '2026-10-14' })).role, 'manager');
});

const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const archived = (drive: ReturnType<typeof appsScriptServices>) =>
  Object.values(drive.files).filter((file) => drive.pathOf(file.folder).startsWith('Store 17 Command Center Report Archive')).map((file) => `${drive.pathOf(file.folder)}/${file.name}`);

test('a report printed for exactly a finished month is its official final, recorded beside the daily record and never added to it', () => {
  const { send, tabs, drive } = boot(store(), '2026-11-03');
  const daily = JSON.stringify(tabs.CC_Daily);
  const storeMonth = send('2026-11-01', 'DATA_ANALYSIS_KPI_ASL_WRITTEN_2026-10-02_2026-11-01.xlsx', storeKpi('WRITTEN', 8000));
  assert.equal(storeMonth.status, 'Imported');
  assert.match(storeMonth.message, /official month-end final for the store month/);
  const finals = tabs.CC_Ledger!.filter((row) => row[1] === 'cumulative' && row[3] === '2026-10-02' && row[4] === '2026-11-01');
  assert.equal(finals.find((row) => row[0] === 'DA_SALES_STORE')![10], 8000);
  assert.equal(finals.some((row) => String(row[0]).endsWith('_PERSON')), false, 'a store-month file keeps only its Store 17 lines');

  const nwdsr = send('2026-11-01', 'output (7).pdf', nwdsrPdf('written', '2026-10-02', '2026-11-01', 402500, 160));
  assert.equal(nwdsr.status, 'Imported');
  assert.deepEqual(tabs.CC_Ledger!.filter((row) => row[0] === 'NWDSR_WRITTEN_STORE' && row[1] === 'cumulative').map((row) => [row[3], row[4], row[10], row[15]]), [['2026-10-02', '2026-11-01', 402500, 'output (7).pdf']]);
  assert.deepEqual(tabs.CC_Closing!.filter((row) => row[6] === '2026-10-02' && row[7] === '2026-11-01').map((row) => [row[4], row[9]]), [[160, 'yes']]);

  const personMonth = send('2026-10-31', 'snap-october.pdf', pdf('SNAP - WRITTEN\nFROM 01-OCT-2026 TO 31-OCT-2026\nNASSIF, TARIK    5000\nMONTES, ERIC    -250\n17 - ORLANDO Totals: 54.0 4,750 500'));
  assert.equal(personMonth.status, 'Imported');
  assert.match(personMonth.message, /official month-end final for the salesperson month/);
  assert.deepEqual(tabs.CC_Ledger!.filter((row) => row[0] === 'SNAP_PERSON' && row[1] === 'cumulative').map((row) => [row[3], row[4], row[8], row[10]]), [['2026-10-01', '2026-10-31', 'Ricky Nassif', 5000], ['2026-10-01', '2026-10-31', 'Eric Montes Rodriguez', -250]]);
  assert.equal(tabs.CC_Ledger!.some((row) => row[0] === 'SNAP_STORE' && row[1] === 'cumulative'), false, 'a salesperson-month SNAP is not a store-month figure');
  assert.equal(JSON.stringify(tabs.CC_Daily), daily, 'no daily figure changed');
  assert.deepEqual(tabs.CC_Imports!.slice(1).map((row) => row[3]), ['official-final', 'official-final', 'official-final']);

  const partial = send('2026-11-01', 'DATA_ANALYSIS_KPI_ASL_WRITTEN_2026-10-02_2026-10-31.xlsx', storeKpi('WRITTEN', 4000, 'partial'));
  assert.equal(partial.status, 'Imported', 'October 2-31 is not the official final, and it is the store month-to-date snapshot');
  assert.match(partial.message, /store month-to-date snapshot/);
  assert.match(partial.message, /Days inside 2026-10-02 through 2026-10-31 are not added again/);
  const caughtUp = tabs.CC_Ledger!.filter((row) => row[1] === 'cumulative' && row[3] === '2026-10-02' && row[4] === '2026-10-31' && row[0] === 'DA_SALES_STORE');
  assert.deepEqual(caughtUp.map((row) => [row[10], row[8]]), [[4000, '']]);
  assert.equal(tabs.CC_Ledger!.some((row) => row[15] === 'DATA_ANALYSIS_KPI_ASL_WRITTEN_2026-10-02_2026-10-31.xlsx' && String(row[0]).endsWith('_PERSON')), false, 'a store-month file does not become salesperson figures');
  assert.deepEqual(archived(drive).sort(), [
    'Store 17 Command Center Report Archive/2026/2026-10/Period reports/DATA_ANALYSIS_KPI_ASL_WRITTEN_2026-10-02_2026-10-31.xlsx',
    'Store 17 Command Center Report Archive/2026/2026-10/Period reports/DATA_ANALYSIS_KPI_ASL_WRITTEN_2026-10-02_2026-11-01.xlsx',
    'Store 17 Command Center Report Archive/2026/2026-10/Period reports/output (7).pdf',
    'Store 17 Command Center Report Archive/2026/2026-10/Period reports/snap-october.pdf',
  ], 'each recorded original is archived once');
});

test('reprocessing the October 16 manual backfill does not add a second store figure', () => {
  const tabs = store();
  // Prior days plus the verified October 16 written line. Delivered and PERQ were never entered.
  tabs.CC_Daily = [
    ['date', 'snap_written', 'nwdsr_written', 'nwdsr_delivered'],
    ['2026-10-15', 1410, 109993, 104220],
    ['2026-10-16', 7432, 10495, ''],
  ];
  const { send, gs } = boot(tabs, '2026-10-18');
  const before = JSON.stringify(tabs.CC_Daily);
  const snap = send('2026-10-16', 'output (1).pdf', snapPdf('2026-10-16', 7432, [['NASSIF, TARIK', 3000], ['MONTES, ERIC', 4336], ['DELSOLAR, RENZO', 96]]));
  const written = send('2026-10-16', 'output.pdf', nwdsrPdf('written', '2026-10-16', '2026-10-16', 10495, 5));
  assert.equal(snap.status, 'Already on file');
  assert.equal(written.status, 'Already on file');
  assert.match(written.message, /Original file output\.pdf; source date 2026-10-16/);
  assert.match(written.message, /manual backfill or earlier import was not overwritten/);
  assert.equal(JSON.stringify(tabs.CC_Daily), before);
  assert.equal(tabs.CC_Daily!.filter((row) => row[0] === '2026-10-16').length, 1);
  const writtenMtd = tabs.CC_Daily!.slice(1).reduce((sum, row) => sum + Number(row[2] || 0), 0);
  assert.equal(writtenMtd, 120488);
  const again = send('2026-10-16', 'output-resaved.pdf', nwdsrPdf('written', '2026-10-16', '2026-10-16', 10495, 5, '\n%again'));
  assert.equal(again.status, 'Already on file');
  assert.equal(JSON.stringify(tabs.CC_Daily), before);
  const view = plain(gs.uploads_({ date: '2026-10-16', session: manager }));
  const status = Object.fromEntries(view.checklist.map((item: any) => [item.key, item.status]));
  assert.equal(status.nwdsrWritten, 'Imported');
  assert.equal(status.nwdsrDelivered, 'Missing');
  assert.equal(status.perqLocation, 'Missing');
  assert.equal(status.perqSalesperson, 'Missing');
  const delivered = send('2026-10-16', 'delivered.pdf', nwdsrPdf('delivered', '2026-10-16', '2026-10-16', 2502));
  assert.equal(delivered.status, 'Imported');
  assert.equal(tabs.CC_Daily!.find((row) => row[0] === '2026-10-16')![3], 2502);
  const repeat = send('2026-10-16', 'delivered-again.pdf', nwdsrPdf('delivered', '2026-10-16', '2026-10-16', 2502, 2, '\n%copy'));
  assert.equal(repeat.status, 'Already on file');
  assert.equal(tabs.CC_Daily!.filter((row) => row[0] === '2026-10-16').length, 1);
  const after = plain(gs.uploads_({ date: '2026-10-16', session: manager }));
  assert.equal(after.checklist.find((item: any) => item.key === 'nwdsrDelivered').status, 'Imported');
  assert.equal(after.checklist.find((item: any) => item.key === 'perqLocation').status, 'Missing');
});

test('the report still running is not a final: the month must have ended before the report was imported', () => {
  const { send, tabs } = boot(store(), '2026-11-01');
  const early = send('2026-11-01', 'mtd.pdf', nwdsrPdf('written', '2026-10-02', '2026-11-01', 400000));
  assert.equal(early.status, 'Needs Review');
  assert.equal(tabs.CC_Ledger!.some((row) => row[0] === 'NWDSR_WRITTEN_STORE' && row[1] === 'cumulative'), false);
  assert.equal(tabs.CC_SourceArchive!.some((row) => row[2] === 'mtd.pdf'), true, 'a workbook or PDF that fails validation is still kept');
  assert.match(String(tabs.CC_SourceArchive!.find((row) => row[2] === 'mtd.pdf')![9]), /Retained after Needs Review/);
});

test('originals are archived once, privately, by business date; a file no record came from is refused', () => {
  const { send, gs, tabs, drive } = boot();
  const report = nwdsrPdf('written', '2026-10-14', '2026-10-14', 1000);
  assert.equal(send('2026-10-15', 'wrong day.pdf', report).status, 'Imported');
  assert.equal(send('2026-10-14', 'nw copy.pdf', report).status, 'Already on file');
  assert.deepEqual(archived(drive), ['Store 17 Command Center Report Archive/2026/2026-10/2026-10-14/wrong day.pdf']);
  assert.deepEqual(tabs.CC_SourceArchive!.slice(1).map((row) => [row[1], row[2], row[3], row[4], row[6], row[8]]), [[sha256(report), 'wrong day.pdf', 'NWDSR Written', '2026-10-14', '2026/2026-10/2026-10-14', 'upload']]);
  assert.match(String(Object.values(drive.files)[0]!.description), /do not edit/);

  const admin = (fileName: string, bytes: Buffer) => plain(gs.archiveOriginal_({ fileName, base64: bytes.toString('base64'), session: { role: 'admin' } }));
  const mailbox = snapPdf('2026-10-13', 900, [['NASSIF, TARIK', 900]], 'mailbox');
  tabs.CC_Imports!.push([sha256(mailbox), 'SNAP_WRITTEN__40.pdf', 'SNAP Written', 'imported', '2026-10-14T13:00:00Z', '2026-10-13 through 2026-10-13. Seeded from the verified archive.']);
  assert.deepEqual([admin('SNAP_WRITTEN__40.pdf', mailbox).status, admin('again.pdf', mailbox).status], ['Archived', 'Already archived']);
  const g17 = group17('WRITTEN', [['TARIK NASSIF', 900]], 'old');
  assert.equal(admin('DATA_ANALYSIS_KPI_17_WRITTEN_2026-10-02_2026-11-01.xlsx', g17).status, 'Archived', 'a file the ledger names is kept with the period it covers');
  const otherVersion = admin('DATA_ANALYSIS_KPI_17_WRITTEN_2026-10-02_2026-11-01.xlsx', group17('WRITTEN', [['TARIK NASSIF', 950]], 'later run'));
  assert.equal(otherVersion.status, 'Not archived', 'a second version under the same name cannot be told apart by name alone');
  assert.match(otherVersion.message, /A different file named .* is already archived/);
  const unknown = admin('notes.pdf', pdf('nothing on record'));
  assert.equal(unknown.status, 'Not archived');
  assert.match(unknown.message, /No record on file came from this file/);
  assert.deepEqual(archived(drive).sort(), [
    'Store 17 Command Center Report Archive/2026/2026-10/2026-10-13/SNAP_WRITTEN__40.pdf',
    'Store 17 Command Center Report Archive/2026/2026-10/2026-10-14/wrong day.pdf',
    'Store 17 Command Center Report Archive/2026/2026-10/Period reports/DATA_ANALYSIS_KPI_17_WRITTEN_2026-10-02_2026-11-01.xlsx',
  ]);
  assert.deepEqual(plain(gs.ROUTES_.archiveOriginal), ['admin']);
});

test('a ZIP is not imported as one workbook, and a batch can file an older day without a second copy', () => {
  const { gs, send, tabs } = boot();
  const archive = zip({ 'Performance Stats by Salesperson/note.txt': 'not a workbook' });
  const rejected = send('2026-10-16', 'Performance Stats by Salesperson.zip', archive);
  assert.equal(rejected.status, 'Failed');
  assert.match(rejected.message, /ZIP archive, not an Excel/);
  assert.equal(tabs.CC_Daily!.some((row) => row[0] === '2026-10-15' || row[0] === '2026-10-16'), false);

  const sendAdopt = (date: string, fileName: string, bytes: Buffer, confirm = false) =>
    plain(gs.uploadReport_({ date, fileName, base64: bytes.toString('base64'), confirmDate: confirm ? date : '', adoptReportDate: true, session: manager }));
  const first = sendAdopt('2026-10-16', 'output.pdf', nwdsrPdf('written', '2026-10-15', '2026-10-15', 2500));
  assert.equal(first.status, 'Imported');
  assert.equal(first.start, '2026-10-15');
  const again = sendAdopt('2026-10-16', 'output again.pdf', nwdsrPdf('written', '2026-10-15', '2026-10-15', 2500, 2, '\n%copy'));
  assert.equal(again.status, 'Already on file');
  assert.equal(tabs.CC_Daily!.filter((row) => row[0] === '2026-10-15').length, 1);
  assert.equal(tabs.CC_Daily!.find((row) => row[0] === '2026-10-15')![2], 2500);
  const conflict = sendAdopt('2026-10-16', 'output changed.pdf', nwdsrPdf('written', '2026-10-15', '2026-10-15', 9999));
  assert.equal(conflict.status, 'Needs Review');
  assert.equal(tabs.CC_Daily!.find((row) => row[0] === '2026-10-15')![2], 2500);

  const delivered = sendAdopt('2026-10-16', 'DATA_ANALYSIS_KPI_ASL_DELIVERED_2026-10-16_2026-10-16.xlsx', storeKpi('DELIVERED', 800));
  assert.equal(delivered.status, 'Imported');
  assert.match(delivered.message, /NWDSR Delivered for 2026-10-16 is not on file/);
  assert.equal(tabs.CC_Daily!.some((row) => row[0] === '2026-10-16'), false, 'Data KPI Store does not invent the official store delivered total');

  const perq = sendAdopt('2026-10-16', 'Performance Stats by Location 2026-10-15.xlsx', perqLocation(4));
  assert.equal(perq.status, 'Imported');
  assert.equal(perq.start, '2026-10-16', 'a date in a PERQ file name is not the business date');
  assert.match(perq.message, /PERQ does not print the day it covers/);
  const perqAgain = sendAdopt('2026-10-16', 'Performance Stats by Location 2026-10-15 copy.xlsx', perqLocation(4, 'copy'));
  assert.equal(perqAgain.status, 'Already on file');
  assert.equal(tabs.CC_Closing!.filter((row) => row[8] === 'PERQ Ups + Be Backs' && row[1] === 'store').length, 1);
});

test('a confirmed store opportunity count replaces 13 with 11 and does not assign it to a person', () => {
  const { gs, send, tabs } = boot(store(), '2026-10-19');
  tabs.CC_Daily!.push(['2026-10-18', 8099, 8099, 0]);
  assert.equal(send('2026-10-18', 'loc.xlsx', perqLocation(13), true).status, 'Imported');
  const held = send('2026-10-18', 'loc-9.xlsx', perqLocation(9, 'nine'), true);
  assert.equal(held.status, 'Needs Review');
  tabs.CC_Closing!.push(['2026-10-18', 'store', '', '', 3, '', '2026-10-18', '2026-10-18', 'NWDSR Net Written # OF CUST', 'yes', 'Verified purchasing customers; PERQ report missing, closing Pending.', '2026-10-18', '17']);
  const written = tabs.CC_Daily!.find((row) => row[0] === '2026-10-18')![2];
  const result = plain(gs.applyConfirmedStoreOpportunities_('2026-10-18', 11, 'General Manager confirmed the original Store 17 location export of 11. A later export of 9 was not applied. A manual correction of 13 is retained in history. The sales manager reported the store result and is not given these opportunities.'));
  assert.equal(result.previousClosing, 13);
  assert.equal(result.previousLedger, 13);
  assert.equal(result.notesCleared, 1);
  const storeRow = tabs.CC_Closing!.find((row) => row[1] === 'store' && row[8] === 'PERQ Ups + Be Backs' && row[6] === '2026-10-18')!;
  assert.equal(storeRow[5], 11);
  assert.match(String(storeRow[10]), /Previous store count 13/);
  assert.match(String(storeRow[10]), /not a salesperson/);
  const ledger = tabs.CC_Ledger!.find((row) => row[0] === 'PERQ_STORE' && row[1] === 'daily' && row[2] === '2026-10-18')!;
  assert.equal(ledger[12], 11);
  assert.equal(ledger[10], '');
  assert.equal(tabs.CC_Daily!.find((row) => row[0] === '2026-10-18')![2], written);
  assert.equal(tabs.CC_Closing!.some((row) => /Cordell|CPRI0909/.test(String(row[2]) + String(row[3]))), false);
  const customer = tabs.CC_Closing!.find((row) => String(row[8]).includes('OF CUST'))!;
  assert.equal(customer[4], 3);
  assert.match(String(customer[10]), /on file \(11\)/);
  assert.doesNotMatch(String(customer[10]), /PERQ report missing/);
  assert.ok(tabs.CC_History!.some((row) => String(row[1]) === 'CC_Closing' && String(row[3]).includes('original Store 17')));
  assert.ok(tabs.CC_History!.some((row) => String(row[1]) === 'CC_Ledger' && String(row[5]).includes('13')));
  const page = plain(gs.uploads_({ date: '2026-10-18', session: manager }));
  assert.equal(page.checklist.find((item: { key: string }) => item.key === 'perqLocation').status, 'Imported');
});

test('October 29 NWDSR and Group 17 stay separate, and a preview writes nothing', () => {
  const { gs, send, tabs } = boot(store(), '2026-11-03');
  const original = pdf('DATE: 10/29/2026\nTIME: 08:23 PM\nNET WRITTEN STORE SALES\nFROM 29-OCT-2026 TO 29-OCT-2026\nKANE FURNITURE #17 Totals: 29,799 -79.7 7 -71.4');
  assert.equal(send('2026-10-29', 'output (70).pdf', original).status, 'Imported');
  assert.equal(tabs.CC_Daily!.find((row) => row[0] === '2026-10-29')![2], 29799);

  const later = pdf('DATE: 11/03/2026\nTIME: 08:19 PM\nNET WRITTEN STORE SALES\nFROM 29-OCT-2026 TO 29-OCT-2026\nKANE FURNITURE #17 Totals: 29,889 -79.7 7 -71.4', '\n%later');
  const before = JSON.stringify(tabs.CC_Daily);
  const preview = plain(gs.previewUpload_({ date: '2026-10-29', fileName: 'output (4).pdf', base64: later.toString('base64'), session: manager }));
  assert.equal(preview.fileName, 'output (4).pdf');
  assert.equal(preview.extension, 'pdf');
  assert.equal(preview.reportType, 'NWDSR Written');
  assert.equal(preview.businessDate, '2026-10-29');
  assert.equal(preview.periodStart, '2026-10-29');
  assert.equal(preview.periodEnd, '2026-10-29');
  assert.match(preview.destination, /nwdsr_written/);
  assert.match(preview.existing, /\$29,799/);
  assert.equal(preview.disposition, 'hold');
  assert.match(preview.reason, /\$29,889/);
  assert.match(preview.reason, /11\/03\/2026 08:19 PM/);
  assert.match(preview.action, /DATA_ANALYSIS_KPI_17_WRITTEN_2026-10-29_2026-10-29\.xlsx/);
  assert.equal(JSON.stringify(tabs.CC_Daily), before, 'previewing a file does not change Store Written');

  const held = send('2026-10-29', 'output (4).pdf', later);
  assert.equal(held.status, 'Needs Review');
  assert.match(held.message, /shows \$29,889, but \$29,799 is already on file/);
  assert.match(held.message, /does not fill Data KPI Individual — Written/);
  assert.match(held.message, /DATA_ANALYSIS_KPI_17_WRITTEN_2026-10-29_2026-10-29\.xlsx/);
  assert.match(held.message, /DATA_ANALYSIS_KPI_ASL_WRITTEN_2026-10-29_2026-10-29\.xlsx/);
  assert.equal(tabs.CC_Daily!.find((row) => row[0] === '2026-10-29')![2], 29799);
  const beforeKpi = plain(gs.uploads_({ date: '2026-10-29', session: manager }));
  const missingIndividual = beforeKpi.checklist.find((item: { key: string }) => item.key === 'g17Written');
  assert.equal(missingIndividual.status, 'Missing');
  assert.equal(missingIndividual.display, 'October 29, 2026 — Data KPI Individual — Written — Excel (.xlsx)');
  assert.equal(missingIndividual.label, 'Data KPI Individual — Written');
  assert.doesNotMatch(missingIndividual.display, /NWDSR|SNAP|Data KPI Store/);

  const book = group17('WRITTEN', [['TARIK NASSIF', 29888.92]]);
  const kpiPreview = plain(gs.previewUpload_({
    date: '2026-10-29',
    fileName: 'DATA_ANALYSIS_KPI_17_WRITTEN_2026-10-29_2026-10-29.xlsx',
    base64: book.toString('base64'),
    session: manager,
  }));
  assert.equal(kpiPreview.extension, 'xlsx');
  assert.equal(kpiPreview.reportType, 'Data KPI Individual — Written');
  assert.equal(kpiPreview.businessDate, '2026-10-29');
  assert.equal(kpiPreview.disposition, 'import');
  assert.match(kpiPreview.destination, /salesperson KPI/);
  assert.match(kpiPreview.reason, /does not block this file/);
  const imported = send('2026-10-29', 'DATA_ANALYSIS_KPI_17_WRITTEN_2026-10-29_2026-10-29.xlsx', book, true);
  assert.equal(imported.status, 'Imported');
  assert.equal(tabs.CC_Daily!.find((row) => row[0] === '2026-10-29')![2], 29799, 'Data KPI Individual does not replace NWDSR Written');
  assert.equal(tabs.CC_Daily!.find((row) => row[0] === '2026-10-29')![1], '', 'Data KPI Individual does not write SNAP');
  assert.equal(ledger(tabs, 'DA_SALES_STORE', '2026-10-29').length, 0, 'the individual workbook does not write store KPI sales');
  assert.equal(ledger(tabs, 'DA_SALES_PERSON', '2026-10-29')[0]![10], 29888.92);
  const storeBook = asl('WRITTEN', 'store', 29888.92);
  const storeImported = send('2026-10-29', 'DATA_ANALYSIS_KPI_ASL_WRITTEN_2026-10-29_2026-10-29.xlsx', storeBook, true);
  assert.equal(storeImported.status, 'Imported', storeImported.message);
  assert.equal(tabs.CC_Daily!.find((row) => row[0] === '2026-10-29')![2], 29799, 'Data KPI Store does not replace NWDSR Written');
  assert.equal(ledger(tabs, 'DA_SALES_STORE', '2026-10-29')[0]![10], 29888.92);
  assert.match(String(ledger(tabs, 'DA_SALES_STORE', '2026-10-29')[0]![15]), /DATA_ANALYSIS_KPI_ASL_WRITTEN/);

  const snap = send('2026-10-29', 'output.pdf', snapPdf('2026-10-29', 26413, [['MONTES, ERIC', 26413]]));
  assert.equal(snap.status, 'Imported');
  assert.equal(tabs.CC_Daily!.find((row) => row[0] === '2026-10-29')![1], 26413);
  assert.equal(tabs.CC_Daily!.find((row) => row[0] === '2026-10-29')![2], 29799, 'a SNAP total different from NWDSR does not change Store Written');
  const snapAgain = send('2026-10-29', 'output again.pdf', snapPdf('2026-10-29', 25000, [['MONTES, ERIC', 25000]], 'again'));
  assert.equal(snapAgain.status, 'Needs Review');
  assert.match(snapAgain.message, /same report type/);
  assert.equal(tabs.CC_Daily!.find((row) => row[0] === '2026-10-29')![1], 26413);
  assert.equal(tabs.CC_Daily!.find((row) => row[0] === '2026-10-29')![2], 29799);

  const duplicate = plain(gs.previewUpload_({ date: '2026-10-29', fileName: 'output (70) copy.pdf', base64: original.toString('base64'), session: manager }));
  assert.equal(duplicate.disposition, 'skip');
  assert.match(duplicate.reason, /Duplicate file/);
  tabs.CC_Uploads!.push(['2026-10-30T12:00:00Z', '2026-10-28', 'manager', 'DATA_ANALYSIS_KPI_17_WRITTEN_2026-10-28_2026-10-28.xlsx', 'old', 'Data KPI Individual — Written', '2026-10-28', '2026-10-28', 'Noted', 'Data KPI Individual — Written TOTAL $1 differs from NWDSR Written $2. The workbook was not saved, so upload it again.']);
  const page = plain(gs.uploads_({ date: '2026-10-29', session: manager }));
  const missing = page.checklist.find((item: { key: string }) => item.key === 'g17Written');
  assert.equal(missing.status, 'Imported', 'the October 29 individual workbook in this test was imported above');
  const absent = plain(gs.uploads_({ date: '2026-10-28', session: manager })).checklist.find((item: { key: string }) => item.key === 'g17Written');
  assert.equal(absent.status, 'Not retained');
  assert.equal(absent.receipt, 'Previously received but not retained');
  assert.equal(absent.display, 'October 28, 2026 — Data KPI Individual — Written — Excel (.xlsx)');
  assert.match(absent.message, /PREVIOUSLY RECEIVED — ORIGINAL NOT RETAINED/);
  assert.match(absent.message, /DATA_ANALYSIS_KPI_17_WRITTEN_2026-10-28_2026-10-28\.xlsx/);
  assert.match(absent.message, /not reconstructed/);
  assert.match(absent.message, /A SNAP PDF, an NWDSR PDF, and the other Data KPI workbook do not fill this row/);
  assert.equal(ledger(tabs, 'DA_SALES_PERSON', '2026-10-28').length, 0, 'a logged total is not turned into salesperson KPI rows');
});

test('October 16 PERQ stays on file when a later attempt failed', () => {
  const { gs, send, tabs } = boot(store(), '2026-10-19');
  assert.equal(send('2026-10-16', 'loc16.xlsx', perqLocation(9), true).status, 'Imported');
  tabs.CC_Uploads!.push(['2026-10-20T01:00:00Z', '2026-10-16', 'manager', 'wrong.xlsx', 'sha', 'PERQ Performance Stats by Location', '', '', 'Failed', 'Tick "These Excel files are for this business date" before the business date can be used.']);
  tabs.CC_Closing!.push(['2026-10-16', 'store', '', '', 5, '', '2026-10-16', '2026-10-16', 'NWDSR Net Written # OF CUST', 'yes', 'Verified purchasing customers; PERQ report missing, closing Pending.', '2026-10-16', '17']);
  assert.equal(plain(gs.syncPerqPresenceNotes_()), 1);
  const note = String(tabs.CC_Closing!.find((row) => String(row[8]).includes('OF CUST') && row[6] === '2026-10-16')![10]);
  assert.match(note, /on file \(9\)/);
  assert.doesNotMatch(note, /PERQ report missing/);
  const page = plain(gs.uploads_({ date: '2026-10-16', session: manager }));
  const location = page.checklist.find((item: { key: string }) => item.key === 'perqLocation');
  assert.equal(location.status, 'Imported');
  assert.match(location.message, /Store 17 opportunities 9/);
  assert.equal(page.recent.find((day: { date: string }) => day.date === '2026-10-16').missing.includes('PERQ Performance Stats by Location'), false);
});

test('a cross-source difference is kept, and a discarded original is not called never received', () => {
  const { gs, send, tabs } = boot(store(), '2026-11-03');
  assert.equal(send('2026-10-29', 'output (70).pdf', nwdsrPdf('written', '2026-10-29', '2026-10-29', 29799, 7)).status, 'Imported');
  const snapPeople = snapPdf('2026-10-29', 29799, [['MONTES, ERIC', 19507], ['GANDHI, PRAKASH', 8010], ['DELSOLAR, RENZO', 2282]]);
  assert.equal(send('2026-10-29', 'output.pdf', snapPeople).status, 'Imported');
  const snapLines = JSON.stringify(tabs.CC_AssociateDays);
  const book = group17('WRITTEN', [['TARIK NASSIF', 29888.92]]);
  const imported = send('2026-10-29', 'DATA_ANALYSIS_KPI_17_WRITTEN_2026-10-29_2026-10-29.xlsx', book, true);
  assert.equal(imported.status, 'Imported', imported.message);
  assert.match(imported.message, /Original archived/);
  assert.doesNotMatch(imported.message, /not saved|rejected/i);
  assert.equal(tabs.CC_Daily!.find((row) => row[0] === '2026-10-29')![2], 29799, 'Data KPI Individual does not change NWDSR Written');
  assert.equal(tabs.CC_Daily!.find((row) => row[0] === '2026-10-29')![1], 29799, 'Data KPI Individual does not change SNAP Written');
  assert.equal(JSON.stringify(tabs.CC_AssociateDays), snapLines, 'verified SNAP salesperson lines stay as they were');
  assert.equal(ledger(tabs, 'DA_SALES_STORE', '2026-10-29').length, 0);
  assert.equal(ledger(tabs, 'DA_SALES_PERSON', '2026-10-29')[0]![10], 29888.92);
  const archivedIndividual = tabs.CC_SourceArchive!.filter((row) => row[2] === 'DATA_ANALYSIS_KPI_17_WRITTEN_2026-10-29_2026-10-29.xlsx');
  assert.equal(archivedIndividual.length, 1);
  assert.match(String(archivedIndividual[0]![9]), /ARCHIVED before business-rule comparison/);
  assert.match(String(archivedIndividual[0]![9]), /METRIC COVERAGE VERIFIED/);

  const negative = xlsx([
    ['GROUP 17', 'WRITTEN ORDERS', '', '', 'MATTRESS PADS', '', '', ''],
    ['Sales Person', 'Sales', 'Avg Sales', 'Fin %', 'Qual Qty', 'Sold Qty', 'Sold $', 'Attach %'],
    ['ERIC MONTES', -250, -125, 0, 1, -1, -40, -100],
    ['TOTAL', -250, -125, 0, 1, -1, -40, -100],
  ], 'negative');
  const neg = send('2026-10-27', 'DATA_ANALYSIS_KPI_17_WRITTEN_2026-10-27_2026-10-27.xlsx', negative, true);
  assert.equal(neg.status, 'Imported', neg.message);
  assert.equal(ledger(tabs, 'DA_SALES_PERSON', '2026-10-27')[0]![10], -250, 'a negative sale is kept');
  assert.equal(ledger(tabs, 'MPPA_PERSON', '2026-10-27')[0]![11], -1, 'a mattress reselection stays negative');
  assert.equal(tabs.CC_Daily!.some((row) => row[0] === '2026-10-27'), false, 'the individual workbook does not create a store written row');

  const duplicate = send('2026-10-29', 'DATA_ANALYSIS_KPI_17_WRITTEN_2026-10-29_2026-10-29 copy.xlsx', book, true);
  assert.equal(duplicate.status, 'Already on file');
  assert.equal(tabs.CC_SourceArchive!.filter((row) => String(row[2]).includes('DATA_ANALYSIS_KPI_17_WRITTEN_2026-10-29')).length, 1, 'the same bytes are archived once');
  assert.equal(ledger(tabs, 'DA_SALES_PERSON', '2026-10-29').filter((row) => row[10] === 29888.92).length, 1);

  const conflict = send('2026-10-29', 'DATA_ANALYSIS_KPI_17_WRITTEN_2026-10-29_2026-10-29.xlsx', group17('WRITTEN', [['TARIK NASSIF', 31000]], 'later'), true);
  assert.equal(conflict.status, 'Needs Review', conflict.message);
  assert.match(String(tabs.CC_SourceArchive!.find((row) => String(row[1]) === conflict.sha256)![9]), /Retained after Needs Review/);
  assert.equal(ledger(tabs, 'DA_SALES_PERSON', '2026-10-29').some((row) => row[10] === 31000), false, 'a conflicting version does not replace the verified individual figure');
  assert.equal(tabs.CC_Daily!.find((row) => row[0] === '2026-10-29')![1], 29799);
  assert.equal(tabs.CC_Daily!.find((row) => row[0] === '2026-10-29')![2], 29799);

  const structural = send('2026-10-26', 'DATA_ANALYSIS_KPI_17_WRITTEN_2026-10-26_2026-10-26.xlsx', group17('WRITTEN', []), true);
  assert.equal(structural.status, 'Needs Review', structural.message);
  assert.match(structural.message, /no salesperson lines/);
  assert.equal(tabs.CC_SourceArchive!.some((row) => row[2] === 'DATA_ANALYSIS_KPI_17_WRITTEN_2026-10-26_2026-10-26.xlsx'), true, 'a structural failure still keeps the original');
  assert.equal(ledger(tabs, 'DA_SALES_PERSON', '2026-10-26').length, 0);
  const heldItem = plain(gs.uploads_({ date: '2026-10-26', session: manager })).checklist.find((item: { key: string }) => item.key === 'g17Written');
  assert.equal(heldItem.receipt, 'Received and archived but not imported');

  const repaired = send('2026-10-26', 'DATA_ANALYSIS_KPI_17_WRITTEN_2026-10-26_2026-10-26.xlsx', group17('WRITTEN', [['TARIK NASSIF', 100]], 'repair'), true);
  assert.equal(repaired.status, 'Imported', repaired.message);
  assert.equal(ledger(tabs, 'DA_SALES_PERSON', '2026-10-26').map((row) => row[10]).join(','), '100');

  tabs.CC_Uploads!.push(['2026-10-30T16:43:00.000Z', '2026-10-25', 'manager', 'DATA_ANALYSIS_KPI_17_WRITTEN_2026-10-25_2026-10-25.xlsx', '907c27c28372', 'Data KPI Individual — Written', '2026-10-25', '2026-10-25', 'Noted', 'Data KPI Individual — Written TOTAL $29,888.92 differs from NWDSR Written $29,799 for 2026-10-25. The workbook was not saved, so upload it again.']);
  const discarded = plain(gs.uploads_({ date: '2026-10-25', session: manager })).checklist.find((item: { key: string }) => item.key === 'g17Written');
  assert.equal(discarded.status, 'Not retained');
  assert.equal(discarded.receipt, 'Previously received but not retained');
  assert.match(discarded.message, /PREVIOUSLY RECEIVED — ORIGINAL NOT RETAINED/);
  assert.match(discarded.message, /not reconstructed/);
  assert.doesNotMatch(discarded.message, /Never received/);
  assert.equal(ledger(tabs, 'DA_SALES_PERSON', '2026-10-25').length, 0, 'the logged $29,888.92 is not reconstructed into KPI rows');
  const line = { period: { start: '2026-10-02', end: '2026-11-01' }, through: '2026-10-24', missing: '2026-10-25', basis: '' };
  gs.annotateMissingSource_(line, '2026-10-25', 'g17Written', 'Data KPI Individual — Written');
  assert.match(String(line.basis), /PREVIOUSLY RECEIVED — ORIGINAL NOT RETAINED/);
  assert.doesNotMatch(String(line.basis), /was not received/);
  const never = { period: { start: '2026-10-02', end: '2026-11-01' }, through: '2026-10-22', missing: '2026-10-23', basis: '' };
  gs.annotateMissingSource_(never, '2026-10-23', 'g17Written', 'Data KPI Individual — Written');
  assert.match(String(never.basis), /Source genuinely missing/);
  assert.match(String(never.basis), /was not received/);

  const originalArchive = gs.archiveReceivedOriginal_;
  gs.archiveReceivedOriginal_ = () => { throw new Error('Drive unavailable'); };
  const failed = send('2026-10-22', 'DATA_ANALYSIS_KPI_17_WRITTEN_2026-10-22_2026-10-22.xlsx', group17('WRITTEN', [['TARIK NASSIF', 10]], 'storage'), true);
  assert.equal(failed.status, 'Storage Failure');
  assert.match(failed.message, /Storage failure/);
  assert.match(failed.message, /not safely on file/);
  assert.equal(tabs.CC_Daily!.find((row) => row[0] === '2026-10-29')![2], 29799);
  assert.equal(tabs.CC_Daily!.find((row) => row[0] === '2026-10-29')![1], 29799);
  assert.equal(ledger(tabs, 'DA_SALES_PERSON', '2026-10-22').length, 0);
  const storage = plain(gs.uploads_({ date: '2026-10-22', session: manager })).checklist.find((item: { key: string }) => item.key === 'g17Written');
  assert.equal(storage.receipt, 'Previously received but not retained');
  gs.archiveReceivedOriginal_ = originalArchive;

  const storeImported = send('2026-10-29', 'DATA_ANALYSIS_KPI_ASL_WRITTEN_2026-10-29_2026-10-29.xlsx', storeKpi('WRITTEN', 29000, 'cross'), true);
  assert.equal(storeImported.status, 'Imported', storeImported.message);
  assert.match(storeImported.message, /reconciliation note, not an error/);
  assert.equal(tabs.CC_Daily!.find((row) => row[0] === '2026-10-29')![2], 29799, 'Data KPI Store does not replace NWDSR');
  assert.equal(tabs.CC_Daily!.find((row) => row[0] === '2026-10-29')![1], 29799, 'Data KPI Store does not replace SNAP');
  assert.equal(ledger(tabs, 'DA_SALES_STORE', '2026-10-29')[0]![10], 29000);
  assert.equal(ledger(tabs, 'DA_SALES_PERSON', '2026-10-29').some((row) => row[10] === 29888.92), true, 'the verified individual figure is still the first workbook');
});

test('a closed day is not listed as missing reports', () => {
  const tabs = store();
  tabs.CC_SellingDays = [['date', 'selling'], ['2026-11-26', 'closed']];
  tabs.CC_Daily!.push(['2026-11-26', -46324, -53859, '']);
  const { gs } = boot(tabs, '2026-11-28');
  const page = plain(gs.uploads_({ date: '2026-11-26', session: manager }));
  assert.equal(page.checklist.length, 9);
  assert.ok(page.checklist.every((item: { status: string; message: string }) => item.status === 'Closed' && /was closed/.test(item.message)));
  assert.equal(page.imported, 0);
  const day = page.recent.find((item: { date: string }) => item.date === '2026-11-26');
  assert.equal(day.closed, true);
  assert.deepEqual(day.missing, []);
  const open = plain(gs.uploads_({ date: '2026-10-14', session: manager }));
  assert.equal(open.checklist.find((item: { key: string }) => item.key === 'snapWritten').status, 'Missing');
});

test('a store KPI dollar saved from the individual TOTAL keeps its amount and takes the ASL source when the figures match', () => {
  const { gs, send, tabs } = boot(store(), '2026-11-03');
  const key = 'DA_SALES_STORE|daily|2026-10-29|2026-10-29|2026-10-29|written|STORE';
  tabs.CC_Ledger!.push(['DA_SALES_STORE', 'daily', '2026-10-29', '2026-10-29', '2026-10-29', '2026-10-29', '17', '', '', 'written', 29888.92, 2, '', '', '', 'DATA_ANALYSIS_KPI_17_WRITTEN_2026-10-29_2026-10-29.xlsx', '2026-11-04T01:35:09.681Z', key]);
  tabs.CC_Daily!.push(['2026-10-29', 29799, 29799, 9641]);
  const beforeDaily = tabs.CC_Daily!.find((row) => row[0] === '2026-10-29')!.slice();
  const imported = send('2026-10-29', 'DATA_ANALYSIS_KPI_ASL_WRITTEN_2026-10-29_2026-10-29.xlsx', storeKpi('WRITTEN', 29888.92, 'retitle'), true);
  assert.equal(imported.status, 'Imported', imported.message);
  const row = ledger(tabs, 'DA_SALES_STORE', '2026-10-29').find((line) => line[17] === key)!;
  assert.equal(row[10], 29888.92, 'the stored store KPI dollar is not rewritten');
  assert.match(String(row[15]), /DATA_ANALYSIS_KPI_ASL_WRITTEN_2026-10-29_2026-10-29\.xlsx/);
  assert.doesNotMatch(String(row[15]), /DATA_ANALYSIS_KPI_17_/);
  assert.deepEqual(tabs.CC_Daily!.find((line) => line[0] === '2026-10-29'), beforeDaily, 'NWDSR and SNAP for October 29 stay as they were');
  const conflict = send('2026-10-29', 'DATA_ANALYSIS_KPI_ASL_WRITTEN_2026-10-29_2026-10-29.xlsx', storeKpi('WRITTEN', 31000, 'different'), true);
  assert.equal(conflict.status, 'Needs Review', conflict.message);
  assert.equal(ledger(tabs, 'DA_SALES_STORE', '2026-10-29').find((line) => line[17] === key)![10], 29888.92, 'a different ASL dollar does not replace the recorded figure');
});
