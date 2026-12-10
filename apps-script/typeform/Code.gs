/**
 * Typeform -> this sheet + Slack DM + Brandfolder.
 * Replaces Zapier zaps "Member Spotlight Form-Sheet" (264754357) and
 * "Graduation Form - Sheet" (264742743). Lives in the Member Spotlight /
 * Graduation sheet (Extensions > Apps Script) and runs as its owner.
 *
 * For each new Typeform entry it adds a row (columns A to M) to the form's
 * tab, DMs the same Slack people the zap did, and uploads the attached file to
 * Brandfolder, tagged with the second answer and "TypeForm".
 *
 * Script properties (Project Settings > Script properties):
 *   TYPEFORM_TOKEN       personal token with responses:read and forms:read
 *   SLACK_BOT_TOKEN      bot with chat:write and im:write
 *   BRANDFOLDER_API_KEY
 *   DRY_RUN              "false" to go live; anything else only writes to the "Sync log" tab
 *   SINCE                ISO time to start from on the first live run (when the zaps were turned off)
 *
 * Run setup() once to install the 15-minute trigger.
 */

var BRANDFOLDER = {
  key: 'g73gf4wg47c997btgp7wft2h',
  section: '74fwc8kfcz8v6gph43qmr7',
  api: 'https://brandfolder.com/api/v4',
};
var LOG_TAB = 'Sync log';

// Copied from the two zaps on Dec 9, 2026. columns = Typeform field IDs for A to L.
var FORMS = {
  member_spotlight: {
    formId: 'eV3jqENW',
    sheetGid: 1306954470,
    columns: ['e07jy3O1QKWy', '7iqxCPKtbhMl', 'zasAKKY1el6T', 'DPOS9pW63VZN', 'DUGkN54T6bN3', 'XnoJE68vtNXT',
              'M5QQV4WMEPyr', '7odg9Cl9HNhe', 'pZMSRB56sai6', 'jetJ9nels7FM', 'kIrRKJT0a62n', 'TbUMvTIp8fF3'],
    fileField: 'wUmtbQqQDTJ7',  // column M and the Brandfolder attachment
    nameField: 'e07jy3O1QKWy',  // asset name is "<name> - <tag>"
    tagField: '7iqxCPKtbhMl',
    slackUsers: ['U05PM53KJ3T', 'U054EF5JEDV'],
  },
  graduation: {
    formId: 'rTmZ8Q0A',
    sheetGid: 1718334011,
    columns: ['Rgoq9aPCwJIC', 'pnfHJ2UvVY30', '2qLSiurW1fg9', 'PzKRFdZaQZwL', 'VjtTYF6WKhVW', 'UpT1sHDBrTde',
              'GnjXAP1T73fv', 'Pz6GTVqwmPVE', 'ZF6nGK4rGaOR', 'Hc0eW0cptm5C', 'PNluecobFb4d', 'tl9APpQfMpzu'],
    fileField: '6FhSATCPnAgn',
    nameField: 'Rgoq9aPCwJIC',
    tagField: 'pnfHJ2UvVY30',
    slackUsers: ['U054EF5JEDV'],
  },
};

function setup() {
  ScriptApp.getProjectTriggers()
    .filter(function (t) { return t.getHandlerFunction() === 'sync'; })
    .forEach(function (t) { ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('sync').timeBased().everyMinutes(15).create();
  var p = PropertiesService.getScriptProperties();
  if (!p.getProperty('DRY_RUN')) p.setProperty('DRY_RUN', 'true');
  log_('Installed: sync runs every 15 minutes. DRY_RUN=' + p.getProperty('DRY_RUN'));
}

/** Clears what has been handled, so the next run starts again from SINCE. */
function resetState() {
  var p = PropertiesService.getScriptProperties();
  Object.keys(FORMS).forEach(function (k) {
    ['DRY', 'LIVE'].forEach(function (m) { p.deleteProperty(m + '_DONE_' + k); p.deleteProperty(m + '_LAST_RUN_' + k); });
  });
  log_('State cleared');
}

/** Run right after turning the zap off: starts live mode from this moment. */
function goLive() {
  var p = PropertiesService.getScriptProperties();
  var now = new Date().toISOString();
  p.setProperty('SINCE', now);
  p.setProperty('DRY_RUN', 'false');
  log_('Live from ' + now);
}

/** Read-only check that the Slack and Brandfolder keys work. Posts and uploads nothing. */
function checkKeys() {
  var p = PropertiesService.getScriptProperties();
  var s = UrlFetchApp.fetch('https://slack.com/api/auth.test', {
    method: 'post', headers: { Authorization: 'Bearer ' + p.getProperty('SLACK_BOT_TOKEN') }, muteHttpExceptions: true,
  });
  var sb = JSON.parse(s.getContentText() || '{}');
  var scopes = String(s.getHeaders()['x-oauth-scopes'] || s.getHeaders()['X-OAuth-Scopes'] || '');
  var missing = ['chat:write', 'im:write'].filter(function (x) { return scopes.split(',').indexOf(x) < 0; });
  log_(sb.ok ? 'Slack OK: ' + sb.user + ' in ' + sb.team + (missing.length ? '; missing scopes ' + missing.join(', ') : '; scopes OK')
             : 'Slack FAILED: ' + sb.error);
  var b = UrlFetchApp.fetch(BRANDFOLDER.api + '/brandfolders/' + BRANDFOLDER.key, {
    headers: { Authorization: 'Bearer ' + p.getProperty('BRANDFOLDER_API_KEY'), Accept: 'application/json' },
    muteHttpExceptions: true,
  });
  log_(b.getResponseCode() === 200 ? 'Brandfolder OK: ' + JSON.parse(b.getContentText()).data.attributes.name
                                   : 'Brandfolder FAILED: HTTP ' + b.getResponseCode());
}

/** Sends one test DM to the first Member Spotlight recipient (Michael). */
function testDm() {
  slackDm_([FORMS.member_spotlight.slackUsers[0]], 'Test from the Typeform to Sheet Apps Script. No action needed.');
  log_('Test DM sent to ' + FORMS.member_spotlight.slackUsers[0] + ' (a failure would be logged above)');
}

function sync() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return;
  try {
    if (!PropertiesService.getScriptProperties().getProperty('TYPEFORM_TOKEN')) {
      log_('TYPEFORM_TOKEN not set; skipping');
      return;
    }
    Object.keys(FORMS).forEach(function (k) {
      try {
        runForm_(k);
      } catch (e) {
        log_('ERROR in ' + k + ': ' + (e && e.stack ? e.stack : e));
      }
    });
  } finally {
    lock.releaseLock();
  }
}

function runForm_(key) {
  var cfg = FORMS[key];
  var p = PropertiesService.getScriptProperties();
  var dry = p.getProperty('DRY_RUN') !== 'false';
  var mode = dry ? 'DRY' : 'LIVE';
  var started = new Date();

  var since = p.getProperty(mode + '_LAST_RUN_' + key) || p.getProperty('SINCE');
  if (!since) {
    if (!dry) { log_(key + ': live mode needs SINCE (the time the zaps were turned off); skipping'); return 0; }
    since = new Date(started.getTime() - 864e5).toISOString();
  }
  var sinceIso = new Date(Date.parse(since) - 10 * 60 * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
  var doneKey = mode + '_DONE_' + key;
  var done = JSON.parse(p.getProperty(doneKey) || '[]');

  var fresh = fetchResponses_(cfg.formId, sinceIso)
    .filter(function (r) { return done.indexOf(r.response_id) < 0; });
  if (!fresh.length) { p.setProperty(mode + '_LAST_RUN_' + key, started.toISOString()); return 0; }

  var titles = fetchTitles_(cfg.formId);
  var sheet = null;
  var link = SpreadsheetApp.getActive().getUrl().replace(/\/edit.*$/, '') + '/edit#gid=' + cfg.sheetGid;

  fresh.forEach(function (resp) {
    var ans = answersByField_(resp);
    var row = buildRow_(cfg, ans);
    var first = ans[cfg.nameField] || '';
    var second = ans[cfg.tagField] || '';
    var fileUrl = ans[cfg.fileField] || '';
    if (dry) {
      log_('[dry run] ' + key + ': would add a row for ' + first + ' - ' + second + ', DM ' +
           cfg.slackUsers.join(', ') + (fileUrl ? ', and upload the file to Brandfolder' : ' (no file)'));
    } else {
      sheet = sheet || sheetByGid_(cfg.sheetGid);
      sheet.appendRow(row);
      slackDm_(cfg.slackUsers, 'New line added to sheet: ' + link);
      if (fileUrl) {
        try {
          var asset = brandfolderUpload_(fileUrl, first + ' - ' + second, first.replace(/\./g, ''),
                                         describe_(titles, ans), [second, 'TypeForm']);
          log_(key + ': added a row for ' + first + ' and Brandfolder asset ' + asset);
        } catch (e) {
          log_(key + ': added a row for ' + first + ' but the Brandfolder upload failed: ' + e);
          slackDm_(cfg.slackUsers.slice(0, 1), 'Brandfolder upload failed for ' + first + ' - ' + second +
                   ' (' + key + '); the sheet row is in. File: ' + fileUrl);
        }
      } else {
        log_(key + ': added a row for ' + first + ' (no file)');
      }
    }
    done.push(resp.response_id);
    p.setProperty(doneKey, JSON.stringify(done.slice(-300))); // per row, so a later failure never repeats it
  });

  p.setProperty(mode + '_LAST_RUN_' + key, started.toISOString());
  return fresh.length;
}

// ── Typeform ────────────────────────────────────────────────────────────────

function typeformGet_(path) {
  var r = UrlFetchApp.fetch('https://api.typeform.com' + path, {
    headers: { Authorization: 'Bearer ' + PropertiesService.getScriptProperties().getProperty('TYPEFORM_TOKEN') },
    muteHttpExceptions: true,
  });
  if (r.getResponseCode() !== 200) {
    throw new Error('Typeform returned HTTP ' + r.getResponseCode() + ': ' + r.getContentText().slice(0, 200));
  }
  return JSON.parse(r.getContentText());
}

function fetchResponses_(formId, sinceIso) {
  var out = [];
  var before = null;
  while (true) {
    var q = '?since=' + encodeURIComponent(sinceIso) + '&page_size=1000&completed=true' +
            (before ? '&before=' + encodeURIComponent(before) : '');
    var items = typeformGet_('/forms/' + formId + '/responses' + q).items || [];
    out = out.concat(items);
    if (items.length < 1000) break;
    before = items[items.length - 1].token;
  }
  return out.sort(function (a, b) { return String(a.submitted_at).localeCompare(String(b.submitted_at)); });
}

function fetchTitles_(formId) {
  var titles = {};
  (function walk(fields) {
    (fields || []).forEach(function (f) {
      titles[f.id] = String(f.title || '').replace(/\s+/g, ' ').trim();
      walk((f.properties || {}).fields);
    });
  })(typeformGet_('/forms/' + formId).fields);
  return titles;
}

/** One Typeform answer as the plain text Zapier wrote to the sheet. */
function answerText_(a) {
  var t = a.type;
  if (t === 'choice') { var c = a.choice || {}; return c.label || c.other || ''; }
  if (t === 'choices') {
    var cs = a.choices || {};
    return (cs.labels || []).concat(cs.other ? [cs.other] : []).join(',');
  }
  if (t === 'boolean') return a.boolean ? 'TRUE' : 'FALSE';
  if (a[t] != null) return String(a[t]);
  for (var k in a) if (k !== 'field' && k !== 'type') return typeof a[k] === 'string' ? a[k] : JSON.stringify(a[k]);
  return '';
}

function answersByField_(resp) {
  var out = {};
  (resp.answers || []).forEach(function (a) { out[a.field.id] = answerText_(a); });
  return out;
}

function buildRow_(cfg, ans) {
  return cfg.columns.map(function (f) { return ans[f] || ''; }).concat([ans[cfg.fileField] || '']);
}

/** Stand-in for Zapier's "all responses" field. */
function describe_(titles, ans) {
  return Object.keys(ans).filter(function (f) { return ans[f]; })
    .map(function (f) { return (titles[f] || f) + ': ' + ans[f]; }).join('\n');
}

// ── Slack ───────────────────────────────────────────────────────────────────

function slackDm_(users, text) {
  var token = PropertiesService.getScriptProperties().getProperty('SLACK_BOT_TOKEN');
  if (!token) { log_('SLACK_BOT_TOKEN not set; no DM sent'); return; }
  users.forEach(function (u) {
    var r = UrlFetchApp.fetch('https://slack.com/api/chat.postMessage', {
      method: 'post', contentType: 'application/json',
      headers: { Authorization: 'Bearer ' + token },
      payload: JSON.stringify({ channel: u, text: text, unfurl_links: false }),
      muteHttpExceptions: true,
    });
    var body = JSON.parse(r.getContentText() || '{}');
    if (!body.ok) log_('Slack DM to ' + u + ' failed: ' + body.error);
  });
}

// ── Brandfolder (v4: object-shaped data, three-step upload) ─────────────────

function brandfolderUpload_(fileUrl, name, stem, description, tags) {
  var props = PropertiesService.getScriptProperties();
  var auth = { Authorization: 'Bearer ' + props.getProperty('BRANDFOLDER_API_KEY'), Accept: 'application/json' };

  // Typeform file links need the Typeform token. Apps Script can fetch up to 50 MB.
  var blob = UrlFetchApp.fetch(fileUrl, {
    headers: { Authorization: 'Bearer ' + props.getProperty('TYPEFORM_TOKEN') },
  }).getBlob();
  var ext = (fileUrl.split('?')[0].match(/\.[A-Za-z0-9]+$/) || [''])[0];

  var up = JSON.parse(UrlFetchApp.fetch(BRANDFOLDER.api + '/upload_requests?brandfolder_key=' + BRANDFOLDER.key,
                                        { headers: auth }).getContentText());
  UrlFetchApp.fetch(up.upload_url, {
    method: 'put', contentType: blob.getContentType() || 'application/octet-stream', payload: blob.getBytes(),
  });

  var created = UrlFetchApp.fetch(BRANDFOLDER.api + '/brandfolders/' + BRANDFOLDER.key + '/assets', {
    method: 'post', contentType: 'application/json', headers: auth,
    payload: JSON.stringify({
      data: { attributes: [{
        name: name, description: description,
        attachments: [{ url: up.object_url, filename: stem + ext }],
      }] },
      section_key: BRANDFOLDER.section,
    }),
  });
  var assetId = JSON.parse(created.getContentText()).data[0].id;

  var tagged = UrlFetchApp.fetch(BRANDFOLDER.api + '/assets/' + assetId + '/tags', {
    method: 'post', contentType: 'application/json', headers: auth, muteHttpExceptions: true,
    payload: JSON.stringify({ data: { attributes: tags.filter(String).map(function (t) { return { name: t }; }) } }),
  });
  if (tagged.getResponseCode() >= 300) log_('Tagging asset ' + assetId + ' failed: HTTP ' + tagged.getResponseCode());
  return assetId;
}

// ── Shared helpers ──────────────────────────────────────────────────────────

function sheetByGid_(gid) {
  var sheets = SpreadsheetApp.getActive().getSheets();
  for (var i = 0; i < sheets.length; i++) if (sheets[i].getSheetId() === gid) return sheets[i];
  throw new Error('No tab with gid ' + gid);
}

function log_(msg) {
  console.log(msg);
  var ss = SpreadsheetApp.getActive();
  var tab = ss.getSheetByName(LOG_TAB) || ss.insertSheet(LOG_TAB);
  tab.appendRow([new Date(), msg]);
  if (tab.getLastRow() > 2000) tab.deleteRows(1, tab.getLastRow() - 2000);
}
