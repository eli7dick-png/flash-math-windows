'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { virtualReason, isVirtualPrinter, filterPrinters, mergeWindowsDetails, isAllowedDevice } = require('../src/main/printers');

const P = (name, extra = {}) => ({ name, displayName: name, description: '', status: 0, isDefault: false, options: {}, ...extra });

test('hides every virtual printer named in the spec', () => {
  const virtual = [
    'Microsoft Print to PDF',
    'Microsoft XPS Document Writer',
    'OneNote (Desktop)',
    'OneNote for Windows 10',
    'Send To OneNote 2016',
    'Fax',
    'Adobe PDF',
    'CutePDF Writer',
    'PDF24',
    'PDF24 Fax',
    'doPDF 11',
    'Foxit PDF Editor Printer',
    'Foxit Reader PDF Printer',
    'Nitro PDF Creator',
    'Bullzip PDF Printer',
    'PDFCreator',
    'novaPDF 11',
    'Snagit 2024',
    'My PDF thing',
    'Some XPS Writer',
    'CUPS-PDF',
  ];
  for (const name of virtual) assert.ok(isVirtualPrinter(P(name)), `${name} should be hidden`);
});

test('keeps ordinary physical printers', () => {
  const physical = [
    'HP LaserJet Pro M404n',
    'Brother HL-L2350DW series',
    'Canon TS6300 series',
    'EPSON ET-2850 Series',
    'Xerox VersaLink C405',
    'Room 214 Copier (Ricoh MP C3004)',
    '\\\\print01\\Library-BW',
    'Faxon Hall Printer', // "fax" only as part of a word
  ];
  for (const name of physical) assert.equal(virtualReason(P(name)), null, `${name} should be allowed`);
});

test('a renamed virtual printer is caught by its driver name', () => {
  const p = P('Front Office Laser', { options: { 'printer-make-and-model': 'Microsoft Print To PDF' } });
  assert.equal(virtualReason(p).reason, 'virtual-driver');
  const q = P('Teacher printer', { options: { system_driverinfo: 'Microsoft XPS Document Writer v4;10.0.19041.1;' } });
  assert.ok(isVirtualPrinter(q));
});

test('file / prompt / nul ports are hidden', () => {
  for (const portName of ['FILE:', 'PORTPROMPT:', 'nul:', 'NUL', 'C:\\out\\print.prn', 'SHRFAX:', 'file:///tmp/out.pdf']) {
    assert.equal(virtualReason(P('Office Printer', { portName })).reason, 'file-port', portName);
  }
  assert.ok(isVirtualPrinter(P('Lab', { options: { 'device-uri': 'cups-pdf:/' } })));
  assert.equal(virtualReason(P('Lab', { options: { 'printer-location': 'FILE:' } })).reason, 'file-port');
});

test('network and USB ports are fine', () => {
  for (const portName of ['USB001', 'IP_192.168.1.20', 'WSD-1f2e3d4c', '\\\\print01\\Library-BW', 'LPT1:', 'socket://10.0.0.5:9100', 'ipp://printer.local/ipp/print']) {
    assert.equal(virtualReason(P('HP LaserJet', { portName })), null, portName);
  }
});

test('mergeWindowsDetails attaches Get-Printer driver and port by name', () => {
  const merged = mergeWindowsDetails(
    [P('HP LaserJet'), P('Front Office Laser')],
    [
      { Name: 'hp laserjet', DriverName: 'HP Universal Printing PCL 6', PortName: 'IP_10.0.0.9', Type: 0 },
      { Name: 'Front Office Laser', DriverName: 'Microsoft Print To PDF', PortName: 'PORTPROMPT:', Type: 0 },
    ]
  );
  assert.equal(merged[0].portName, 'IP_10.0.0.9');
  assert.equal(merged[1].driverName, 'Microsoft Print To PDF');
  const { allowed, hidden } = filterPrinters(merged);
  assert.deepEqual(allowed.map((p) => p.name), ['HP LaserJet']);
  assert.deepEqual(hidden.map((p) => p.name), ['Front Office Laser']);
  // a single object (ConvertTo-Json with one printer) works too
  assert.equal(mergeWindowsDetails([P('A')], { Name: 'A', PortName: 'FILE:' })[0].portName, 'FILE:');
});

test('filterPrinters sorts default first and trims fields', () => {
  const { allowed, hidden } = filterPrinters([
    P('Zebra Office'),
    P('Microsoft Print to PDF', { isDefault: true }),
    P('Brother HL', { isDefault: true }),
    P('Adobe PDF'),
    { name: '' },
  ]);
  assert.deepEqual(allowed.map((p) => p.name), ['Brother HL', 'Zebra Office']);
  assert.equal(allowed[0].isDefault, true);
  assert.equal(hidden.length, 3);
  assert.ok(!('options' in allowed[0]));
});

test('isAllowedDevice refuses virtual and unknown names', () => {
  const list = [P('HP LaserJet'), P('Microsoft Print to PDF')];
  assert.equal(isAllowedDevice('HP LaserJet', list), true);
  assert.equal(isAllowedDevice('Microsoft Print to PDF', list), false);
  assert.equal(isAllowedDevice('Not There', list), false);
  assert.equal(isAllowedDevice('', list), false);
  assert.equal(isAllowedDevice(undefined, list), false);
});
