/**
 * testimonial.to videos -> shared Drive folder + this sheet.
 * Replaces Zapier zap 274029472 "(SB Question) Testimonial to GDrive and BF".
 * Lives in the testimonial sheet (Extensions > Apps Script) and runs as its owner.
 *
 * For each new video testimonial it saves the video to the Drive folder as
 * "<name>- <extra answers>.mp4" and adds a row: name | email | space ID | video URL.
 *
 * Script properties (Project Settings > Script properties):
 *   TESTIMONIAL_API_KEYS  Space API key(s), comma-separated
 *   DRY_RUN               "false" to go live; anything else only writes to the "Sync log" tab
 *   SINCE                 ISO time to start from on the first live run (when the zap was turned off)
 *
 * Run setup() once to install the 15-minute trigger.
 */

var TESTIMONIAL = {
  folderId: '1LfP07m5Xz79r_Y3MUq1mmPMLd-nfwI35',
  sheetGid: 0,
  fetchLimit: 50,
  api: 'https://api.testimonial.to/v1',
};
var LOG_TAB = 'Sync log';

function setup() {
  ScriptApp.getProjectTriggers()
    .filter(function (t) { return t.getHandlerFunction() === 'sync'; })
    .forEach(function (t) { ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('sync').timeBased().everyMinutes(15).create();
  var p = PropertiesService.getScriptProperties();
  if (!p.getProperty('DRY_RUN')) p.setProperty('DRY_RUN', 'true');
  log_('Installed: sync runs every 15 minutes. DRY_RUN=' + p.getProperty('DRY_RUN'));
}

/** Clears what this mode has handled, so the next run starts again from SINCE. */
function resetState() {
  var p = PropertiesService.getScriptProperties();
  ['DRY', 'LIVE'].forEach(function (m) { p.deleteProperty(m + '_DONE'); p.deleteProperty(m + '_LAST_RUN'); });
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

function sync() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return;
  try {
    runTestimonials_();
  } catch (e) {
    log_('ERROR ' + (e && e.stack ? e.stack : e));
    throw e;
  } finally {
    lock.releaseLock();
  }
}

function runTestimonials_() {
  var p = PropertiesService.getScriptProperties();
  var keys = (p.getProperty('TESTIMONIAL_API_KEYS') || '').split(',')
    .map(function (s) { return s.trim(); }).filter(String);
  if (!keys.length) { log_('TESTIMONIAL_API_KEYS not set; skipping'); return 0; }
  var dry = p.getProperty('DRY_RUN') !== 'false';
  var mode = dry ? 'DRY' : 'LIVE';
  var started = new Date();

  var since = p.getProperty(mode + '_LAST_RUN') || p.getProperty('SINCE');
  if (!since) {
    if (!dry) { log_('Live mode needs SINCE (the time the zap was turned off); skipping'); return 0; }
    since = new Date(started.getTime() - 864e5).toISOString();
  }
  var sinceMs = Date.parse(since) - 10 * 60 * 1000; // 10-minute overlap; the done list stops repeats
  var done = loadDone_(mode);

  var items = [];
  keys.forEach(function (key) {
    var got = fetchVideos_(key);
    if (got.length >= TESTIMONIAL.fetchLimit &&
        Math.min.apply(null, got.map(createdMs_)) > sinceMs) {
      log_('WARNING: hit the fetch limit; some new videos could be missed');
    }
    items = items.concat(got);
  });
  var fresh = items
    .filter(function (i) { return createdMs_(i) > sinceMs && done.indexOf(itemId_(i)) < 0; })
    .sort(function (a, b) { return createdMs_(a) - createdMs_(b); });

  var sheet = null;
  fresh.forEach(function (item) {
    var t = item.testimonial || {};
    var name = fileName_(t.sent_by || {});
    var row = buildRow_(item);
    if (dry) {
      log_('[dry run] would save "' + name + '" and add a row for ' + row[0]);
    } else {
      var fileId = saveVideo_(t.video_url, name);
      sheet = sheet || sheetByGid_(TESTIMONIAL.sheetGid);
      sheet.appendRow(row);
      log_('Saved "' + name + '" (Drive file ' + fileId + ') and added a row for ' + row[0]);
    }
    done.push(itemId_(item));
    saveDone_(mode, done); // per item, so a later failure never repeats this one
  });

  p.setProperty(mode + '_LAST_RUN', started.toISOString());
  return fresh.length;
}

function fetchVideos_(key) {
  var r = UrlFetchApp.fetch(TESTIMONIAL.api + '/testimonials?type=video&limit=' + TESTIMONIAL.fetchLimit, {
    headers: { Authorization: 'Bearer ' + key }, muteHttpExceptions: true,
  });
  if (r.getResponseCode() !== 200) {
    throw new Error('testimonial.to returned HTTP ' + r.getResponseCode() + ': ' + r.getContentText().slice(0, 200));
  }
  return JSON.parse(r.getContentText());
}

function createdMs_(item) {
  var v = item.createdAt;
  return typeof v === 'number' ? v : Date.parse(v);
}

function itemId_(item) {
  return String(item.id || [item.spaceId, item.createdAt, (item.testimonial || {}).video_url].join('|'));
}

/** Zapier's name: "<name>- <extra answers joined by commas>.mp4". */
function fileName_(sentBy) {
  var extras = (sentBy.userInfoExtraFields || [])
    .map(function (f) { return f && f.value != null ? String(f.value).trim() : ''; })
    .filter(String);
  var name = extras.length ? (sentBy.name || 'Unknown') + '- ' + extras.join(',') : (sentBy.name || 'Unknown');
  return name.replace(/[\\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim() + '.mp4';
}

function buildRow_(item) {
  var t = item.testimonial || {};
  var sb = t.sent_by || {};
  return [sb.name || '', sb.email || '', item.spaceId || '', t.video_url || '', ''];
}

/**
 * Apps Script can fetch at most 50 MB. Try the high-quality file, then the
 * medium one (what the zap saved), then both again once after a pause.
 */
function saveVideo_(url, name) {
  var urls = [url];
  var medium = url.replace(/\/high\.mp4$/, '/medium.mp4');
  if (medium !== url) urls.push(medium);
  var lastErr;
  for (var attempt = 0; attempt < 2; attempt++) {
    for (var i = 0; i < urls.length; i++) {
      try {
        var blob = UrlFetchApp.fetch(urls[i]).getBlob().setName(name).setContentType('video/mp4');
        return DriveApp.getFolderById(TESTIMONIAL.folderId).createFile(blob).getId();
      } catch (e) {
        lastErr = e;
      }
    }
    Utilities.sleep(6000);
  }
  throw lastErr;
}

// ── Shared helpers ──────────────────────────────────────────────────────────

function sheetByGid_(gid) {
  var sheets = SpreadsheetApp.getActive().getSheets();
  for (var i = 0; i < sheets.length; i++) if (sheets[i].getSheetId() === gid) return sheets[i];
  throw new Error('No tab with gid ' + gid);
}

function loadDone_(mode) {
  return JSON.parse(PropertiesService.getScriptProperties().getProperty(mode + '_DONE') || '[]');
}

function saveDone_(mode, done) {
  PropertiesService.getScriptProperties().setProperty(mode + '_DONE', JSON.stringify(done.slice(-200)));
}

function log_(msg) {
  console.log(msg);
  var ss = SpreadsheetApp.getActive();
  var tab = ss.getSheetByName(LOG_TAB) || ss.insertSheet(LOG_TAB);
  tab.appendRow([new Date(), msg]);
  if (tab.getLastRow() > 2000) tab.deleteRows(1, tab.getLastRow() - 2000);
}
