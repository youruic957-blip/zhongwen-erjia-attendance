/**
 * 中文二甲點名系統 — Google Apps Script 後端
 *
 * 部署步驟見 README.md。密鑰放在 Script Properties，不要寫進程式碼：
 *   ADMIN_KEY   幹部密鑰（完整功能）
 *   CHECKIN_KEY 同學簽到密鑰（只能簽到，看不到名單與紀錄）
 * setup() 執行後會自動把試算表 ID 存進 Script Properties 的 SPREADSHEET_ID。
 *
 * API：POST JSON { key, action, ... }，回傳 JSON。
 * 前端以 text/plain 送出避免 CORS preflight。
 */

var SHEETS = {
  students: ['seq', 'studentNo', 'name', 'active', 'updatedAt'],
  sessions: ['id', 'title', 'date', 'semester', 'note', 'openForCheckin', 'checkinStart', 'checkinEnd', 'checkinOpenedAt', 'checkinClosedAt', 'createdAt', 'updatedAt'],
  records: ['sessionId', 'studentNo', 'status', 'updatedAt']
};
var STATUSES = ['present', 'absent', 'late', 'leave'];

/** 建立試算表與三張表，ID 存入 Script Properties。只需執行一次。 */
function setup() {
  var props = PropertiesService.getScriptProperties();
  var ss = null;
  var id = props.getProperty('SPREADSHEET_ID');
  if (id) { try { ss = SpreadsheetApp.openById(id); } catch (e) { ss = null; } }
  if (!ss) {
    ss = SpreadsheetApp.create('中文二甲點名系統資料');
    props.setProperty('SPREADSHEET_ID', ss.getId());
  }
  Object.keys(SHEETS).forEach(function (name) {
    var sh = ss.getSheetByName(name) || ss.insertSheet(name);
    if (sh.getLastRow() === 0) {
      sh.getRange(1, 1, 1, SHEETS[name].length).setValues([SHEETS[name]]);
    }
  });
  var def = ss.getSheetByName('Sheet1') || ss.getSheetByName('工作表1');
  if (def && ss.getSheets().length > 1) ss.deleteSheet(def);
  Logger.log('試算表建立完成：' + ss.getUrl());
  return ss.getUrl();
}

function getSpreadsheet_() {
  var id = PropertiesService.getScriptProperties().getProperty('SPREADSHEET_ID');
  if (!id) throw new Error('尚未執行 setup()');
  return SpreadsheetApp.openById(id);
}

function readTable_(ss, name) {
  var sh = ss.getSheetByName(name);
  var values = sh.getDataRange().getValues();
  if (values.length < 2) return [];
  var headers = values[0];
  var rows = [];
  for (var i = 1; i < values.length; i++) {
    var obj = {};
    for (var j = 0; j < headers.length; j++) obj[headers[j]] = values[i][j];
    rows.push(obj);
  }
  return rows;
}

function writeTable_(ss, name, rows) {
  var sh = ss.getSheetByName(name);
  var headers = SHEETS[name];
  sh.clearContents();
  var data = [headers];
  rows.forEach(function (r) {
    data.push(headers.map(function (h) {
      var v = r[h];
      return v === undefined || v === null ? '' : v;
    }));
  });
  sh.getRange(1, 1, data.length, headers.length).setValues(data);
}

function normalizeStudent_(r) {
  return {
    seq: Number(r.seq) || 0,
    studentNo: String(r.studentNo),
    name: String(r.name),
    active: r.active === true || String(r.active).toLowerCase() === 'true',
    updatedAt: formatDateTime_(r.updatedAt)
  };
}

function normalizeSession_(r) {
  return {
    id: String(r.id),
    title: String(r.title),
    date: formatDate_(r.date),
    semester: String(r.semester || ''),
    note: String(r.note || ''),
    openForCheckin: r.openForCheckin === true || String(r.openForCheckin).toLowerCase() === 'true',
    checkinStart: formatDateTime_(r.checkinStart),
    checkinEnd: formatDateTime_(r.checkinEnd),
    checkinOpenedAt: formatDateTime_(r.checkinOpenedAt),
    checkinClosedAt: formatDateTime_(r.checkinClosedAt),
    createdAt: String(r.createdAt || ''),
    updatedAt: formatDateTime_(r.updatedAt)
  };
}

function formatDate_(v) {
  if (v instanceof Date) {
    return Utilities.formatDate(v, Session.getScriptTimeZone(), 'yyyy-MM-dd');
  }
  return String(v || '').slice(0, 10);
}

/** 簽到排程時間：ISO 字串，空字串代表未設定（試算表可能把 ISO 轉成 Date）。 */
function formatDateTime_(v) {
  if (v instanceof Date) return v.toISOString();
  return String(v || '');
}

/**
 * 有效開放判斷：手動開放，或現在落在排程區間 [checkinStart, checkinEnd] 內。
 * 只填 start = 之後都開放直到手動關閉；只填 end = 現在到 end 開放；
 * 都空 = 只看手動。解析失敗視為未設定。
 */
function isOpen_(s, now) {
  var t = (now || new Date()).getTime();
  var start = s.checkinStart ? Date.parse(s.checkinStart) : NaN;
  var end = s.checkinEnd ? Date.parse(s.checkinEnd) : NaN;
  if (!isNaN(end) && t > end) return false; // 停止時間到，強制停止（手動開放也不例外）
  if (s.openForCheckin) return true;
  if (isNaN(start) && isNaN(end)) return false;
  if (!isNaN(start) && t < start) return false;
  return true;
}

function getState_(ss) {
  return {
    students: readTable_(ss, 'students').map(normalizeStudent_)
      .sort(function (a, b) { return a.seq - b.seq; }),
    sessions: readTable_(ss, 'sessions').map(normalizeSession_)
      .sort(function (a, b) { return a.date < b.date ? 1 : -1; }),
    records: readTable_(ss, 'records').map(function (r) {
      return { sessionId: String(r.sessionId), studentNo: String(r.studentNo), status: String(r.status), updatedAt: formatDateTime_(r.updatedAt) };
    })
  };
}

function jsonOut_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function doPost(e) {
  var lock = LockService.getScriptLock();
  try {
    var body = JSON.parse(e.postData.contents);
    var props = PropertiesService.getScriptProperties();
    var adminKey = props.getProperty('ADMIN_KEY');
    var checkinKey = props.getProperty('CHECKIN_KEY');
    var role = null;
    if (adminKey && body.key === adminKey) role = 'admin';
    else if (checkinKey && body.key === checkinKey) role = 'checkin';
    if (!role) return jsonOut_({ ok: false, error: 'unauthorized' });

    var action = body.action;
    var ss = getSpreadsheet_();

    // 簽到角色只能用這兩個 action
    if (role === 'checkin') {
      if (action === 'init' || action === 'checkinInfo') {
        var open = openSession_(ss);
        return jsonOut_({
          ok: true, role: role, openSession: open,
          upcomingSession: open ? null : upcomingSession_(ss),
          lastSession: open ? null : lastSession_(ss)
        });
      }
      if (action === 'checkin') {
        lock.waitLock(10000);
        try { return jsonOut_(doCheckin_(ss, body)); }
        finally { lock.releaseLock(); }
      }
      return jsonOut_({ ok: false, error: 'forbidden' });
    }

    // 幹部
    if (action === 'init' || action === 'getState') {
      return jsonOut_({ ok: true, role: role, state: getState_(ss) });
    }
    lock.waitLock(10000);
    try {
      var result = adminAction_(ss, action, body);
      result.ok = true;
      result.role = role;
      if (body.returnState) result.state = getState_(ss);
      return jsonOut_(result);
    } finally { lock.releaseLock(); }
  } catch (err) {
    return jsonOut_({ ok: false, error: String(err && err.message || err) });
  }
}

function openSession_(ss) {
  var sessions = readTable_(ss, 'sessions').map(normalizeSession_);
  var now = new Date();
  for (var i = 0; i < sessions.length; i++) {
    if (isOpen_(sessions[i], now)) {
      var s = sessions[i];
      return {
        id: s.id, title: s.title, date: s.date, semester: s.semester,
        checkinStart: s.checkinStart, checkinEnd: s.checkinEnd,
        checkinOpenedAt: s.checkinOpenedAt, checkinClosedAt: s.checkinClosedAt
      };
    }
  }
  return null;
}

/** 沒有開放中場次時，找 checkinStart 在未來的最近一場。 */
function upcomingSession_(ss) {
  var sessions = readTable_(ss, 'sessions').map(normalizeSession_);
  var now = Date.now();
  var best = null;
  sessions.forEach(function (s) {
    var start = s.checkinStart ? Date.parse(s.checkinStart) : NaN;
    if (isNaN(start) || start <= now) return;
    if (!best || start < Date.parse(best.checkinStart)) {
      best = { title: s.title, date: s.date, checkinStart: s.checkinStart, checkinEnd: s.checkinEnd };
    }
  });
  return best;
}

/** 沒有開放中場次時，找上次已結束的簽到場次（手動關閉或排程停止時間已過）。 */
function lastSession_(ss) {
  var sessions = readTable_(ss, 'sessions').map(normalizeSession_);
  var now = Date.now();
  var best = null, bestT = -1;
  sessions.forEach(function (s) {
    if (isOpen_(s, new Date(now))) return;
    var closed = s.checkinClosedAt ? Date.parse(s.checkinClosedAt) : NaN;
    var end = s.checkinEnd ? Date.parse(s.checkinEnd) : NaN;
    var t = !isNaN(closed) && closed <= now ? closed
      : (!isNaN(end) && end <= now ? end : NaN);
    if (isNaN(t) || t <= bestT) return;
    bestT = t;
    best = {
      title: s.title, date: s.date, semester: s.semester,
      checkinStart: s.checkinStart, checkinEnd: s.checkinEnd,
      checkinOpenedAt: s.checkinOpenedAt, checkinClosedAt: s.checkinClosedAt
    };
  });
  return best;
}

function doCheckin_(ss, body) {
  var open = openSession_(ss);
  if (!open) return { ok: false, error: 'no_open_session' };
  var name = String(body.name || '').trim();
  var studentNo = String(body.studentNo || '').trim().toUpperCase();
  var students = readTable_(ss, 'students').map(normalizeStudent_);
  var found = null;
  students.forEach(function (s) {
    if (s.active && s.studentNo.toUpperCase() === studentNo && s.name === name) found = s;
  });
  if (!found) return { ok: false, error: 'mismatch' };
  upsertRecord_(ss, open.id, found.studentNo, 'present');
  return { ok: true, role: 'checkin', name: found.name, session: open };
}

function upsertRecord_(ss, sessionId, studentNo, status, updatedAt) {
  var records = readTable_(ss, 'records');
  var now = updatedAt ? String(updatedAt) : new Date().toISOString();
  var hit = false;
  records.forEach(function (r) {
    if (String(r.sessionId) === String(sessionId) && String(r.studentNo) === String(studentNo)) {
      r.status = status; r.updatedAt = now; hit = true;
    }
  });
  if (!hit && status) {
    records.push({ sessionId: String(sessionId), studentNo: String(studentNo), status: status, updatedAt: now });
  }
  if (!status) {
    records = records.filter(function (r) {
      return !(String(r.sessionId) === String(sessionId) && String(r.studentNo) === String(studentNo));
    });
  }
  writeTable_(ss, 'records', records);
}

function adminAction_(ss, action, body) {
  var sessions, students, records, i;
  switch (action) {
    case 'createSession': {
      sessions = readTable_(ss, 'sessions').map(normalizeSession_);
      var s = {
        id: body.id ? String(body.id) : 's' + Date.now().toString(36) + Math.floor(Math.random() * 1e6).toString(36),
        title: String(body.title || '未命名場次'),
        date: formatDate_(body.date),
        semester: String(body.semester || ''),
        note: String(body.note || ''),
        openForCheckin: false,
        checkinStart: '',
        checkinEnd: '',
        checkinOpenedAt: '',
        checkinClosedAt: '',
        createdAt: new Date().toISOString(),
        updatedAt: body.updatedAt ? String(body.updatedAt) : new Date().toISOString()
      };
      sessions.push(s);
      writeTable_(ss, 'sessions', sessions);
      return { session: s };
    }
    case 'updateSession': {
      sessions = readTable_(ss, 'sessions').map(normalizeSession_);
      sessions.forEach(function (x) {
        if (x.id === String(body.id)) {
          if (body.title !== undefined) x.title = String(body.title);
          if (body.date !== undefined) x.date = formatDate_(body.date);
          if (body.semester !== undefined) x.semester = String(body.semester);
          if (body.note !== undefined) x.note = String(body.note);
          if (body.checkinStart !== undefined) x.checkinStart = formatDateTime_(body.checkinStart);
          if (body.checkinEnd !== undefined) x.checkinEnd = formatDateTime_(body.checkinEnd);
          if (body.checkinOpenedAt !== undefined) x.checkinOpenedAt = formatDateTime_(body.checkinOpenedAt);
          if (body.checkinClosedAt !== undefined) x.checkinClosedAt = formatDateTime_(body.checkinClosedAt);
          if (body.openForCheckin !== undefined) x.openForCheckin = !!body.openForCheckin;
          x.updatedAt = body.updatedAt ? String(body.updatedAt) : new Date().toISOString();
        }
      });
      writeTable_(ss, 'sessions', sessions);
      return {};
    }
    case 'deleteSession': {
      sessions = readTable_(ss, 'sessions').map(normalizeSession_)
        .filter(function (x) { return x.id !== String(body.id); });
      writeTable_(ss, 'sessions', sessions);
      records = readTable_(ss, 'records')
        .filter(function (r) { return String(r.sessionId) !== String(body.id); });
      writeTable_(ss, 'records', records);
      return {};
    }
    case 'setOpenSession': {
      // 手動開/關。關閉時同時清除該場排程，避免排程又自動開；
      // 開啟時若停止時間已過，清除停止時間，否則會被強制停止擋下。
      sessions = readTable_(ss, 'sessions').map(normalizeSession_);
      var nowIso = new Date().toISOString();
      sessions.forEach(function (x) {
        var target = x.id === String(body.sessionId);
        var wasOpen = isOpen_(x, new Date());
        x.openForCheckin = !!body.open && target;
        if (target && body.open) {
          x.checkinOpenedAt = nowIso;
          x.checkinClosedAt = '';
          if (x.checkinEnd && Date.parse(x.checkinEnd) <= Date.now()) {
            x.checkinStart = ''; x.checkinEnd = '';
          }
        }
        if (target && !body.open) {
          if (wasOpen) {
            if (!x.checkinOpenedAt && x.checkinStart) x.checkinOpenedAt = x.checkinStart;
            x.checkinClosedAt = nowIso;
          }
          x.checkinStart = ''; x.checkinEnd = '';
        }
      });
      writeTable_(ss, 'sessions', sessions);
      return {};
    }
    case 'setRecord': {
      var status = body.status ? String(body.status) : null;
      if (status && STATUSES.indexOf(status) < 0) throw new Error('invalid status');
      upsertRecord_(ss, body.sessionId, body.studentNo, status, body.updatedAt);
      return {};
    }
    case 'setAllPresent': {
      students = readTable_(ss, 'students').map(normalizeStudent_);
      records = readTable_(ss, 'records')
        .filter(function (r) { return String(r.sessionId) !== String(body.sessionId); });
      var now = new Date().toISOString();
      students.forEach(function (st) {
        if (st.active) records.push({
          sessionId: String(body.sessionId), studentNo: st.studentNo,
          status: 'present', updatedAt: now
        });
      });
      writeTable_(ss, 'records', records);
      return {};
    }
    case 'clearSession': {
      records = readTable_(ss, 'records')
        .filter(function (r) { return String(r.sessionId) !== String(body.sessionId); });
      writeTable_(ss, 'records', records);
      return {};
    }
    case 'upsertStudent': {
      students = readTable_(ss, 'students').map(normalizeStudent_);
      var prevNo = String(body.prevStudentNo || body.studentNo);
      var hit = false;
      students.forEach(function (st) {
        if (st.studentNo === prevNo) {
          st.seq = Number(body.seq) || st.seq;
          st.studentNo = String(body.studentNo);
          st.name = String(body.name);
          if (body.active !== undefined) st.active = !!body.active;
          st.updatedAt = body.updatedAt ? String(body.updatedAt) : new Date().toISOString();
          hit = true;
        }
      });
      if (!hit) students.push({
        seq: Number(body.seq) || (students.length + 1),
        studentNo: String(body.studentNo),
        name: String(body.name),
        active: body.active !== undefined ? !!body.active : true,
        updatedAt: body.updatedAt ? String(body.updatedAt) : new Date().toISOString()
      });
      writeTable_(ss, 'students', students);
      return {};
    }
    case 'setStudentActive': {
      students = readTable_(ss, 'students').map(normalizeStudent_);
      students.forEach(function (st) {
        if (st.studentNo === String(body.studentNo)) { st.active = !!body.active; st.updatedAt = body.updatedAt ? String(body.updatedAt) : new Date().toISOString(); }
      });
      writeTable_(ss, 'students', students);
      return {};
    }
    case 'importData': {
      // 整批匯入（種子資料 / 備份還原），取代現有全部資料
      writeTable_(ss, 'students', (body.students || []).map(normalizeStudent_));
      writeTable_(ss, 'sessions', (body.sessions || []).map(normalizeSession_));
      var now2 = new Date().toISOString();
      writeTable_(ss, 'records', (body.records || []).map(function (r) {
        return {
          sessionId: String(r.sessionId), studentNo: String(r.studentNo),
          status: String(r.status), updatedAt: r.updatedAt || now2
        };
      }));
      return {
        imported: {
          students: (body.students || []).length,
          sessions: (body.sessions || []).length,
          records: (body.records || []).length
        }
      };
    }
    default:
      throw new Error('unknown action: ' + action);
  }
}

/**
 * GAS 排程觸發器：每 5 分鐘檢查排程場次，
 * 到 checkinStart 自動記錄實際開放時間、到 checkinEnd 硬性關閉並記錄關閉時間。
 * 首次使用需在 Apps Script 編輯器手動執行一次 installScheduleTrigger()。
 */
function installScheduleTrigger() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'scheduleTick') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('scheduleTick').timeBased().everyMinutes(5).create();
  Logger.log('排程觸發器已安裝：每 5 分鐘檢查一次');
}

function scheduleTick() {
  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    var ss = getSpreadsheet_();
    var sessions = readTable_(ss, 'sessions').map(normalizeSession_);
    var now = Date.now();
    var changed = false;
    sessions.forEach(function (s) {
      var start = s.checkinStart ? Date.parse(s.checkinStart) : NaN;
      var end = s.checkinEnd ? Date.parse(s.checkinEnd) : NaN;
      // 排程開放時間到：記錄實際開放（以排程時間為準，避免觸發器延遲誤差）
      if (!isNaN(start) && start <= now && (isNaN(end) || now <= end)
          && !s.checkinOpenedAt) {
        s.checkinOpenedAt = s.checkinStart;
        s.checkinClosedAt = '';
        changed = true;
      }
      // 停止時間到：硬性關閉，記錄關閉時間（以排程停止時間為準）
      if (!isNaN(end) && end < now && !s.checkinClosedAt
          && (s.openForCheckin || s.checkinOpenedAt || !isNaN(start))) {
        if (!s.checkinOpenedAt && !isNaN(start)) s.checkinOpenedAt = s.checkinStart;
        s.checkinClosedAt = s.checkinEnd;
        s.openForCheckin = false;
        changed = true;
      }
    });
    if (changed) writeTable_(ss, 'sessions', sessions);
  } finally { lock.releaseLock(); }
}
