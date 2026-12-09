// Offline tests for both Apps Scripts: run them in a sandbox with fake Google
// services and fake HTTP. Usage: node apps-script/test.js
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

function sandbox(file, routes, props = {}) {
  const store = { ...props };
  const tabs = {}; // name -> rows
  const gidTabs = {}; // gid -> rows
  const calls = [];
  const files = [];
  const mkTab = (rows) => ({
    appendRow: (r) => rows.push(r), getLastRow: () => rows.length, deleteRows: (s, n) => rows.splice(s - 1, n),
  });
  const ctx = {
    console: { log: () => {} },
    PropertiesService: { getScriptProperties: () => ({
      getProperty: (k) => (k in store ? store[k] : null),
      setProperty: (k, v) => { store[k] = String(v); },
      deleteProperty: (k) => { delete store[k]; },
    }) },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock: () => {} }) },
    Utilities: { sleep: () => {} },
    SpreadsheetApp: { getActive: () => ({
      getUrl: () => 'https://docs.google.com/spreadsheets/d/SHEET/edit',
      getSheetByName: (n) => (tabs[n] ? mkTab(tabs[n]) : null),
      insertSheet: (n) => mkTab((tabs[n] = [])),
      getSheets: () => Object.keys(gidTabs).map((g) => ({ getSheetId: () => Number(g), ...mkTab(gidTabs[g]) })),
    }) },
    DriveApp: { getFolderById: (id) => ({ createFile: (b) => { files.push({ folder: id, name: b.name }); return { getId: () => 'drive1' }; } }) },
    UrlFetchApp: { fetch: (url, opt = {}) => {
      calls.push({ url, opt });
      const route = routes.find(([re]) => re.test(url));
      if (!route) throw new Error('No route for ' + url);
      const out = route[1](url, opt);
      if (out instanceof Error) throw out;
      const body = typeof out === 'string' ? out : JSON.stringify(out);
      return {
        getResponseCode: () => 200, getContentText: () => body,
        getBlob: () => { const b = { name: null, type: 'image/jpeg', setName(n) { b.name = n; return b; },
          setContentType(t) { b.type = t; return b; }, getContentType: () => b.type, getBytes: () => [1, 2] }; return b; },
      };
    } },
    ScriptApp: { getProjectTriggers: () => [], deleteTrigger() {}, newTrigger: () => ({ timeBased: () => ({ everyMinutes: () => ({ create() {} }) }) }) },
  };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, file), 'utf8'), ctx);
  return { ctx, store, tabs, gidTabs, calls, files };
}

const eq = (a, b, m) => assert.strictEqual(JSON.stringify(a), JSON.stringify(b), m);
let n = 0;
const test = (name, fn) => { fn(); n++; console.log('ok  ' + name); };

// ── testimonial ─────────────────────────────────────────────────────────────
const vid = (id, iso, extra) => ({
  id, type: 'video', createdAt: iso, spaceId: 'submit-a-speaker-broadcast-question',
  testimonial: { video_url: `https://stream.mux.com/${id}/high.mp4`,
    sent_by: { name: 'Coen Ross', email: 'c@x.org', userInfoExtraFields: extra } },
});

test('testimonial: file name matches the zap', () => {
  const { ctx } = sandbox('testimonial/Code.gs', []);
  assert.strictEqual(ctx.fileName_({ name: 'Coen Ross', userInfoExtraFields: [{ value: 'UCF' }, { value: 'M. Night' }] }),
    'Coen Ross- UCF,M. Night.mp4');
  assert.strictEqual(ctx.fileName_({ name: 'A/B: C' }), 'A B C.mp4');
});

test('testimonial: dry run logs once and writes nothing', () => {
  const items = [vid('new', '2026-12-10T12:00:00.000Z', [{ value: 'UCF' }]), vid('old', '2026-12-01T00:00:00.000Z')];
  const s = sandbox('testimonial/Code.gs', [[/api\.testimonial\.to/, () => items]],
    { TESTIMONIAL_API_KEYS: 'k', SINCE: '2026-12-05T00:00:00Z' });
  s.gidTabs[0] = [];
  assert.strictEqual(s.ctx.runTestimonials_(), 1);
  assert.strictEqual(s.files.length, 0);
  assert.strictEqual(s.gidTabs[0].length, 0);
  assert.ok(s.tabs['Sync log'].some((r) => /would save "Coen Ross- UCF.mp4"/.test(r[1])));
  assert.strictEqual(s.ctx.runTestimonials_(), 0, 'second dry run repeats nothing');
});

test('testimonial: live run saves video and row, falls back to medium', () => {
  const items = [vid('v1', '2026-12-10T12:00:00.000Z')];
  const s = sandbox('testimonial/Code.gs', [
    [/api\.testimonial\.to/, () => items],
    [/high\.mp4/, () => new Error('Exceeded maximum file size')],
    [/medium\.mp4/, () => 'bytes'],
  ], { TESTIMONIAL_API_KEYS: 'k', DRY_RUN: 'false', SINCE: '2026-12-09T00:00:00Z' });
  s.gidTabs[0] = [];
  assert.strictEqual(s.ctx.runTestimonials_(), 1);
  eq(s.files, [{ folder: '1LfP07m5Xz79r_Y3MUq1mmPMLd-nfwI35', name: 'Coen Ross.mp4' }]);
  eq(s.gidTabs[0][0], ['Coen Ross', 'c@x.org', 'submit-a-speaker-broadcast-question',
    'https://stream.mux.com/v1/high.mp4', '']);
  assert.strictEqual(s.ctx.runTestimonials_(), 0);
});

test('testimonial: live without SINCE does nothing', () => {
  const s = sandbox('testimonial/Code.gs', [[/api\.testimonial\.to/, () => [vid('v', '2026-12-10T12:00:00Z')]]],
    { TESTIMONIAL_API_KEYS: 'k', DRY_RUN: 'false' });
  assert.strictEqual(s.ctx.runTestimonials_(), 0);
  assert.strictEqual(s.files.length, 0);
});

// ── typeform ────────────────────────────────────────────────────────────────
const gradResp = (id) => ({
  response_id: id, token: id, submitted_at: '2026-12-10T12:00:00Z', answers: [
    { field: { id: 'pnfHJ2UvVY30' }, type: 'text', text: 'UCLA' },
    { field: { id: 'Rgoq9aPCwJIC' }, type: 'text', text: 'Ana M. Ruiz' },
    { field: { id: '2qLSiurW1fg9' }, type: 'choice', choice: { label: 'Fall' } },
    { field: { id: '6FhSATCPnAgn' }, type: 'file_url', file_url: 'https://api.typeform.com/responses/files/abc/photo.jpg' },
  ],
});
const tfRoutes = (byForm) => [
  [/api\.typeform\.com\/forms\/\w+\/responses/, (u) => ({ items: byForm[u.match(/forms\/(\w+)\//)[1]] || [] })],
  [/api\.typeform\.com\/forms\/\w+$/, () => ({ fields: [{ id: 'Rgoq9aPCwJIC', title: 'Your name' }] })],
  [/api\.typeform\.com\/responses\/files/, () => 'img'],
  [/slack\.com/, () => ({ ok: true })],
  [/upload_requests/, () => ({ upload_url: 'https://gcs/put', object_url: 'https://gcs/obj' })],
  [/gcs\/put/, () => ''],
  [/brandfolders\/.*\/assets/, () => ({ data: [{ id: 'asset1' }] })],
  [/assets\/asset1\/tags/, () => ({})],
];

test('typeform: answer formatting', () => {
  const { ctx } = sandbox('typeform/Code.gs', []);
  assert.strictEqual(ctx.answerText_({ type: 'choices', choices: { labels: ['A', 'B'], other: 'C' } }), 'A,B,C');
  assert.strictEqual(ctx.answerText_({ type: 'boolean', boolean: false }), 'FALSE');
  assert.strictEqual(ctx.answerText_({ type: 'number', number: 4 }), '4');
  assert.strictEqual(ctx.answerText_({ type: 'email', email: 'a@b.c' }), 'a@b.c');
});

test('typeform: live run adds row, DMs, uploads and tags; no repeats', () => {
  const s = sandbox('typeform/Code.gs', tfRoutes({ rTmZ8Q0A: [gradResp('r1')] }),
    { TYPEFORM_TOKEN: 't', SLACK_BOT_TOKEN: 's', BRANDFOLDER_API_KEY: 'b', DRY_RUN: 'false', SINCE: '2026-12-09T00:00:00Z' });
  s.gidTabs[1718334011] = [];
  s.gidTabs[1306954470] = [];
  s.ctx.sync();
  const row = s.gidTabs[1718334011][0];
  assert.strictEqual(row.length, 13);
  eq([row[0], row[1], row[2], row[12]],
    ['Ana M. Ruiz', 'UCLA', 'Fall', 'https://api.typeform.com/responses/files/abc/photo.jpg']);
  assert.strictEqual(s.gidTabs[1306954470].length, 0);
  const slack = s.calls.filter((c) => /slack/.test(c.url)).map((c) => JSON.parse(c.opt.payload));
  eq(slack.map((m) => m.channel), ['U054EF5JEDV']);
  assert.ok(/edit#gid=1718334011$/.test(slack[0].text));
  const asset = JSON.parse(s.calls.find((c) => /brandfolders\/.*\/assets/.test(c.url)).opt.payload);
  assert.strictEqual(asset.section_key, '74fwc8kfcz8v6gph43qmr7');
  assert.strictEqual(asset.data.attributes[0].name, 'Ana M. Ruiz - UCLA');
  assert.strictEqual(asset.data.attributes[0].attachments[0].filename, 'Ana M Ruiz.jpg');
  assert.ok(asset.data.attributes[0].description.includes('Your name: Ana M. Ruiz'));
  const tags = JSON.parse(s.calls.find((c) => /tags/.test(c.url)).opt.payload);
  eq(tags.data.attributes.map((t) => t.name), ['UCLA', 'TypeForm']);
  const dl = s.calls.find((c) => /responses\/files/.test(c.url));
  assert.strictEqual(dl.opt.headers.Authorization, 'Bearer t');
  s.ctx.sync();
  assert.strictEqual(s.gidTabs[1718334011].length, 1, 'second run adds nothing');
});

test('typeform: dry run writes only the log', () => {
  const s = sandbox('typeform/Code.gs', tfRoutes({ eV3jqENW: [gradResp('m1')] }), { TYPEFORM_TOKEN: 't' });
  s.gidTabs[1718334011] = [];
  s.gidTabs[1306954470] = [];
  s.ctx.sync();
  assert.strictEqual(s.gidTabs[1306954470].length, 0);
  assert.ok(!s.calls.some((c) => /slack|brandfolder/.test(c.url)));
  assert.ok(s.tabs['Sync log'].some((r) => /\[dry run\] member_spotlight/.test(r[1])));
});

console.log(n + ' passed');
