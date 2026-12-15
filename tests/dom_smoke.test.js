/* 달빛 노트 · DOM 스모크 테스트
 * 실제 브라우저 대신 최소 DOM 스텁을 만들어 index.html 의 인라인 스크립트를 그대로 실행합니다.
 * - 부팅·렌더링이 예외 없이 도는지
 * - 버튼/시트/키패드 등 실제 이벤트 흐름이 상태를 바꾸는지
 * - 코드가 찾는 DOM id 가 index.html 에 실제로 있는지
 * 실행: python3 tests/run_tests.py
 */
var results = [];
var els = {};
var requestedIds = [];
var docEv = {};
var winEv = {};
var __ls = {};
var __timers = [];
var parsedHtml = '';

function El(id, tag) {
  this.id = id || null;
  this.tagName = tag || 'DIV';
  this._html = '';
  this.textContent = '';
  this.value = '';
  this.checked = false;
  this.hidden = false;
  this.disabled = false;
  this.children = [];
  this.dataset = {};
  this.style = {};
  this.attributes = {};
  this._ev = {};
  var self = this;
  this.classList = {
    _s: {},
    add: function (c) { this._s[c] = 1; },
    remove: function (c) { delete this._s[c]; },
    toggle: function (c, v) {
      var on = v === undefined ? !this._s[c] : !!v;
      if (on) this._s[c] = 1; else delete this._s[c];
      return on;
    },
    contains: function (c) { return !!this._s[c]; }
  };
  Object.defineProperty(this, 'innerHTML', {
    get: function () { return self._html; },
    set: function (v) {
      self._html = String(v);
      self.children = [];
      if (self.id === 'calGrid') {
        var re = /class="([^"]*)"[^>]*data-date="([^"]+)"/g, m;
        while ((m = re.exec(self._html))) {
          var b = new El(null, 'BUTTON');
          b.attributes['data-date'] = m[2];
          m[1].split(/\s+/).forEach(function (c) { if (c) b.classList.add(c); });
          self.children.push(b);
        }
      }
    }
  });
}
El.prototype.addEventListener = function (t, f) { (this._ev[t] = this._ev[t] || []).push(f); };
El.prototype.appendChild = function (c) { this.children.push(c); return c; };
El.prototype.removeChild = function (c) { var i = this.children.indexOf(c); if (i >= 0) this.children.splice(i, 1); };
El.prototype.remove = function () {};
El.prototype.setAttribute = function (k, v) { this.attributes[k] = String(v); };
El.prototype.getAttribute = function (k) { return this.attributes[k] === undefined ? null : this.attributes[k]; };
El.prototype.removeAttribute = function (k) { delete this.attributes[k]; };
El.prototype.querySelector = function () { return null; };
El.prototype.closest = function () { return null; };
El.prototype.click = function () { fire(this, 'click', {}); };
El.prototype.focus = function () {};
El.prototype.getBoundingClientRect = function () { return { top: 0, left: 0, width: 0, height: 0 }; };

var documentElement = new El('html');
var document = {
  readyState: 'complete',
  hidden: false,
  documentElement: documentElement,
  body: new El('body'),
  head: { appendChild: function (el) { return el; }, removeChild: function () {} },
  getElementById: function (id) {
    requestedIds.push(id);
    if (!els[id]) els[id] = new El(id);
    return els[id];
  },
  createElement: function (tag) { return new El(null, String(tag).toUpperCase()); },
  addEventListener: function (t, f) { (docEv[t] = docEv[t] || []).push(f); },
  querySelector: function () { return null; }
};
var window = globalThis;
window.addEventListener = function (t, f) { (winEv[t] = winEv[t] || []).push(f); };

var localStorage = {
  getItem: function (k) { return Object.prototype.hasOwnProperty.call(__ls, k) ? __ls[k] : null; },
  setItem: function (k, v) { __ls[k] = String(v); },
  removeItem: function (k) { delete __ls[k]; }
};
var navigator = { onLine: true };
var location = { protocol: 'file:', href: 'file:///dalbit/index.html' };
var fetch = function () { return Promise.reject(new Error('테스트에서는 네트워크를 쓰지 않습니다')); };

function setTimeout(fn) { __timers.push(fn); return __timers.length; }
function clearTimeout() {}
function setInterval() { return 0; }
function clearInterval() {}
function runTimers() {
  var t = __timers;
  __timers = [];
  t.forEach(function (f) { try { f(); } catch (e) {} });
}

/* ===TESTS=== */
function t(name, fn) {
  try { fn(); results.push({ name: name, ok: true }); }
  catch (e) { results.push({ name: name, ok: false, err: String((e && e.message) || e) }); }
}
function eq(a, b, msg) {
  if (a !== b) throw new Error((msg ? msg + ' · ' : '') + '기대 ' + JSON.stringify(b) + ' / 실제 ' + JSON.stringify(a));
}
function yes(c, msg) { if (!c) throw new Error(msg || '참이어야 함'); }
function no(c, msg) { if (c) throw new Error(msg || '거짓이어야 함'); }

function fire(el, type, evt) {
  var hs = (el && el._ev && el._ev[type]) || [];
  hs.forEach(function (f) { f(evt || { target: { closest: function () { return null; } } }); });
}
function fakeTarget(attrValue) {
  return {
    target: {
      closest: function () {
        return { getAttribute: function () { return attrValue; }, dataset: {}, textContent: '삭제',
          classList: { add: function () {}, remove: function () {} } };
      }
    }
  };
}
function stored() { return JSON.parse(localStorage.getItem('dalbit.state.v1') || '{}'); }
function $id(id) { return els[id]; }

/* ---- 1. 부팅 ---- */
t('부팅하면 로컬 모드로 뜨고 렌더링 예외가 없다', function () {
  eq($id('syncLine').textContent.indexOf('로컬 모드'), 0, '동기화 표시: ' + $id('syncLine').textContent);
  eq($id('heroDday').textContent, '—', '기록 없음 표시');
  yes($id('calGrid').innerHTML.length > 0, '달력 렌더');
  yes($id('calGrid').children.length >= 28, '날짜 칸 ' + $id('calGrid').children.length + '개');
  eq($id('statCount').textContent, '0회');
  eq($id('noteEmpty').hidden, false, '메모 없음 안내 표시');
});

t('로컬 모드에서는 새로고침(↻) 버튼이 숨는다 (v1.6)', function () {
  eq($id('btnRefresh').hidden, true, '로컬 모드는 새로 받을 것이 없어 숨긴다');
});

t('로컬 모드에서 ↻ 를 눌러도 서버를 찾지 않고 안내만 한다 (v1.6)', function () {
  var toastEl = document.getElementById('toast');
  toastEl.textContent = '';
  fire($id('btnRefresh'), 'click');
  eq(toastEl.textContent, '로컬 모드에서는 이 기기 기록만 써요', '토스트: ' + toastEl.textContent);
});

t('코드가 찾는 DOM id 가 모두 index.html 에 있다', function () {
  var ids = {};
  (typeof HTML_IDS !== 'undefined' ? HTML_IDS : []).forEach(function (i) { ids[i] = 1; });
  var missing = [];
  requestedIds.forEach(function (id) { if (!ids[id] && missing.indexOf(id) < 0) missing.push(id); });
  eq(missing.join(','), '', '없는 id: ' + missing.join(','));
});

/* ---- 2. 오늘 생리 시작 ---- */
t('"오늘 생리 시작"을 누르면 기록되고 히어로가 바뀐다', function () {
  fire($id('btnStartToday'), 'click');
  eq($id('heroDday').textContent, '생리 1일차');
  yes($id('heroSub').textContent.length > 0, '부가 설명 표시');
  var st = stored();
  eq(st.cycles.length, 1);
  eq($id('statCount').textContent, '1회');
});

t('달력에 생리일이 코랄로 표시된다', function () {
  var marked = $id('calGrid').children.filter(function (c) { return c.classList.contains('is-period'); });
  yes(marked.length >= 1, '생리 표시 칸 ' + marked.length);
  var today = $id('calGrid').children.filter(function (c) { return c.classList.contains('is-today'); });
  eq(today.length, 1, '오늘 표시');
});

/* ---- 3. 날짜 시트 ---- */
t('날짜를 누르면 시트가 열리고 컨디션 칩이 뜬다', function () {
  var day = $id('calGrid').children.filter(function (c) { return c.classList.contains('is-today'); })[0];
  fire($id('calGrid'), 'click', { target: { closest: function () { return day; } } });
  yes($id('daySheet').classList.contains('open'));
  eq($id('sheetChips').children.length, 12, '컨디션 칩 개수');
  yes($id('sheetStatus').textContent.indexOf('생리') >= 0, '상태 문구: ' + $id('sheetStatus').textContent);
  yes($id('sheetActions').children.length >= 1, '동작 버튼 존재');
});

t('컨디션·메모를 저장하면 그 날 기록이 남는다', function () {
  fire($id('sheetChips').children[0], 'click');
  fire($id('sheetChips').children[2], 'click');
  $id('sheetMemo').value = '아침부터 배가 아팠어요';
  fire($id('sheetSave'), 'click');
  var st = stored();
  var keys = Object.keys(st.logs);
  eq(keys.length, 1);
  eq(st.logs[keys[0]].symptoms.length, 2);
  eq(st.logs[keys[0]].memo, '아침부터 배가 아팠어요');
  no($id('daySheet').classList.contains('open'), '저장 후 시트 닫힘');
});

t('시트에서 "이 날 생리 끝"으로 종료를 기록한다', function () {
  var day = $id('calGrid').children.filter(function (c) { return c.classList.contains('is-today'); })[0];
  fire($id('calGrid'), 'click', { target: { closest: function () { return day; } } });
  var endBtn = $id('sheetActions').children.filter(function (b) { return b.textContent === '이 날 생리 끝'; })[0];
  yes(endBtn, '"이 날 생리 끝" 버튼 없음');
  fire(endBtn, 'click');
  var st = stored();
  yes(st.cycles[0].end, '종료일 저장');
  eq($id('heroDday').textContent, '생리 1일차', '종료해도 그날은 생리일');
});

t('생리 중에는 시작 버튼이 잠기고, 시트에 중복 시작 버튼이 없다', function () {
  eq($id('btnStartToday').disabled, true);
  eq($id('btnStartToday').textContent, '생리 중');
  var day = $id('calGrid').children.filter(function (c) { return c.classList.contains('is-today'); })[0];
  fire($id('calGrid'), 'click', { target: { closest: function () { return day; } } });
  var labels = $id('sheetActions').children.map(function (b) { return b.textContent; });
  no(labels.indexOf('이 날 생리 시작') >= 0, '중복 시작 버튼 숨김: ' + labels.join(' / '));
  fire($id('sheetClose'), 'click');
});

/* ---- 4. 한 줄 메모 ---- */
t('한 줄 메모를 남기면 목록에 보인다', function () {
  $id('noteInput').value = '핫팩 챙겨갈게!';
  fire($id('noteAdd'), 'click');
  var st = stored();
  eq(st.notes.length, 1);
  eq(st.notes[0].text, '핫팩 챙겨갈게!');
  yes($id('noteList').innerHTML.indexOf('핫팩 챙겨갈게!') > 0);
  eq($id('noteEmpty').hidden, true);
  eq($id('noteInput').value, '', '입력창 비워짐');
});

t('작성자를 바꾸면 그 이름으로 남는다', function () {
  var seg = $id('noteAuthorSeg');
  eq(seg.children.length, 2, '작성자 선택 버튼 2개');
  fire(seg.children[1], 'click');
  $id('noteInput').value = '오늘은 내가 저녁할게';
  fire($id('noteAdd'), 'click');
  var st = stored();
  eq(st.notes[0].author, st.settings.names.b);
});

t('빈 메모는 저장되지 않는다', function () {
  var before = stored().notes.length;
  $id('noteInput').value = '   ';
  fire($id('noteAdd'), 'click');
  eq(stored().notes.length, before);
});

t('메모 삭제는 두 번 눌러 확인한다', function () {
  var before = stored().notes.length;
  var id = stored().notes[0].id;
  var evt = fakeTarget(id);
  // fakeTarget 은 매번 새 버튼 객체를 주므로 dataset 상태를 공유하도록 고정
  var btn = { getAttribute: function () { return id; }, dataset: {}, textContent: '삭제',
    classList: { add: function () {}, remove: function () {} } };
  var e2 = { target: { closest: function () { return btn; } } };
  fire($id('noteList'), 'click', e2);
  eq(stored().notes.length, before, '첫 클릭은 확인만');
  fire($id('noteList'), 'click', e2);
  eq(stored().notes.length, before - 1, '두 번째 클릭에 삭제');
});

/* ---- 5. 설정 ---- */
t('설정 모달이 현재 값으로 열린다', function () {
  fire($id('btnSettings'), 'click');
  yes($id('settingsModal').classList.contains('open'));
  eq($id('setCycle').value, 28);
  eq($id('setPeriod').value, 5);
});

t('평균 주기를 바꾸면 저장된다', function () {
  $id('setCycle').value = '30';
  $id('setPeriod').value = '4';
  fire($id('setSaveBasic'), 'click');
  var st = stored();
  eq(st.settings.avgCycle, 30);
  eq(st.settings.periodLength, 4);
});

t('PIN 을 설정하면 잠금 버튼이 나타난다', function () {
  eq($id('btnLock').hidden, true, 'PIN 전에는 잠금 버튼 숨김');
  $id('setPin').value = '1234';
  fire($id('setPinSave'), 'click');
  eq(stored().settings.pin, '1234');
  eq($id('btnLock').hidden, false);
});

t('잠그고 키패드로 풀 수 있다', function () {
  fire($id('btnSettings'), 'click'); // 설정 닫기
  fire($id('btnLock'), 'click');
  eq($id('lockScreen').hidden, false, '잠금 화면 표시');
  '1234'.split('').forEach(function (k) { fire($id('keypad'), 'click', fakeTarget(k)); });
  runTimers();
  eq($id('lockScreen').hidden, true, '올바른 PIN 으로 해제');
});

t('틀린 PIN 은 잠금이 유지된다', function () {
  fire($id('btnLock'), 'click');
  '9999'.split('').forEach(function (k) { fire($id('keypad'), 'click', fakeTarget(k)); });
  runTimers();
  eq($id('lockScreen').hidden, false, '틀린 PIN 은 그대로 잠김');
  yes($id('lockMsg').textContent.indexOf('맞지 않') >= 0, '안내 문구: ' + $id('lockMsg').textContent);
  '1234'.split('').forEach(function (k) { fire($id('keypad'), 'click', fakeTarget(k)); });
  runTimers();
  eq($id('lockScreen').hidden, true);
});

/* ---- 6. 테마 / 달 이동 ---- */
t('테마 버튼이 시스템→라이트→다크로 순환한다', function () {
  fire($id('btnTheme'), 'click');
  eq(documentElement.attributes['data-theme'], 'light');
  fire($id('btnTheme'), 'click');
  eq(documentElement.attributes['data-theme'], 'dark');
  fire($id('btnTheme'), 'click');
  eq(documentElement.attributes['data-theme'], undefined, 'auto 로 복귀');
});

t('이전/다음 달로 이동한다', function () {
  var before = $id('calTitle').textContent;
  fire($id('calPrev'), 'click');
  var prev = $id('calTitle').textContent;
  yes(prev !== before, '이전 달: ' + before + ' → ' + prev);
  fire($id('calNext'), 'click');
  eq($id('calTitle').textContent, before, '다시 이번 달');
  fire($id('calToday'), 'click');
  eq($id('calTitle').textContent, before);
});

/* ---- 7. 삭제 / 빈 기록 ---- */
t('생리 기록을 지우면 처음 상태로 돌아간다', function () {
  var id = stored().cycles[0].id;
  var btn = { getAttribute: function () { return id; }, dataset: {}, textContent: '삭제',
    classList: { add: function () {}, remove: function () {} } };
  var e2 = { target: { closest: function () { return btn; } } };
  fire($id('historyList'), 'click', e2);
  eq(stored().cycles.length, 1, '첫 클릭은 확인만');
  fire($id('historyList'), 'click', e2);
  eq(stored().cycles.length, 0);
  eq($id('heroDday').textContent, '—');
  eq($id('statCount').textContent, '0회');
});

t('기록이 없어도 모든 화면이 예외 없이 렌더된다', function () {
  fire($id('btnStartToday'), 'click');
  fire($id('calNext'), 'click');
  fire($id('calNext'), 'click');
  fire($id('calPrev'), 'click');
  yes($id('calGrid').innerHTML.length > 0);
});

/* ==========================================================================
 *  8. 2차 패치: 프라이버시 · 용량 · 변동폭 · 재잠금
 * ========================================================================== */
function fireDoc(type) {
  (docEv[type] || []).forEach(function (f) { f({}); });
}
function ymdOf(d) {
  return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2);
}
function shiftDays(n) {
  var d = new Date();
  d.setDate(d.getDate() + n);
  return ymdOf(d);
}
function dayBtn(ymd) {
  return $id('calGrid').children.filter(function (c) { return c.getAttribute('data-date') === ymd; })[0];
}
function openDay(ymd) {
  fire($id('calToday'), 'click');
  var btn = dayBtn(ymd);
  for (var i = 0; i < 40 && !btn; i++) {
    fire($id('calPrev'), 'click');
    btn = dayBtn(ymd);
  }
  yes(btn, '달력에서 ' + ymd + ' 칸을 찾지 못했습니다');
  fire($id('calGrid'), 'click', { target: { closest: function () { return btn; } } });
  return btn;
}
function actByName(name) {
  return $id('sheetActions').children.filter(function (b) { return b.textContent === name; })[0];
}
function addDaysYmd(ymd, n) {
  var p = ymd.split('-');
  var d = new Date(+p[0], +p[1] - 1, +p[2]);
  d.setDate(d.getDate() + n);
  return ymdOf(d);
}
function addCycle(ymd) {
  openDay(ymd);
  var add = actByName('이 날 생리 시작');
  yes(add, ymd + ' 시작 버튼 없음: ' + $id('sheetActions').children.map(function (b) { return b.textContent; }).join(' / '));
  fire(add, 'click');
}
function closeCycle(ymd) {
  openDay(ymd);
  var end = actByName('이 날 생리 끝');
  yes(end, ymd + ' 종료 버튼 없음: ' + $id('sheetActions').children.map(function (b) { return b.textContent; }).join(' / '));
  fire(end, 'click');
}

t('탭 제목·앱 이름에 민감한 단어가 없다 (중립 이름)', function () {
  eq(document.title, '달빛 노트');
  eq($id('appTitle').textContent, '달빛 노트');
  eq($id('lockTitle').textContent, '달빛 노트');
  eq($id('footName').textContent, '달빛 노트');
  yes(document.title.indexOf('생리') < 0 && document.title.indexOf('주기') < 0, document.title);
});

t('설정에서 앱 표시 이름을 바꾸면 탭 제목이 따라온다', function () {
  fire($id('btnSettings'), 'click');
  eq($id('setAppName').value, '달빛 노트', '기본값');
  $id('setAppName').value = '우리 노트';
  fire($id('setSaveBasic'), 'click');
  eq(document.title, '우리 노트');
  eq($id('appTitle').textContent, '우리 노트');
  eq(stored().settings.appName, '우리 노트');
});

t('설정에 저장 용량이 KB/100KB 로 보인다', function () {
  var txt = $id('setUsage').textContent;
  yes(txt.indexOf('저장 용량') === 0, txt);
  yes(txt.indexOf('KB / 100 KB') > 0, txt);
  yes(txt.indexOf('%') > 0, '사용률 표시: ' + txt);
  yes($id('setUsageBar').style.width !== '0%', '바 표시: ' + $id('setUsageBar').style.width);
  fire($id('setClose'), 'click');
});

t('주기 변동폭이 7일 이상이면 (불규칙)으로 표시된다', function () {
  // 간격이 다른 세 번의 주기를 캘린더에서 직접 기록한다 (각 4일치)
  [shiftDays(-120), shiftDays(-90), shiftDays(-52)].forEach(function (ymd) {
    addCycle(ymd);
    closeCycle(addDaysYmd(ymd, 3));
  });
  var st2 = stored();
  yes(st2.cycles.length >= 4, '기록 ' + st2.cycles.length + '건');
  eq($id('statRange').hidden, false);
  yes($id('statRange').textContent.indexOf('주기 변동폭') === 0, $id('statRange').textContent);
  yes($id('statRange').textContent.indexOf('(불규칙)') > 0, $id('statRange').textContent);
});

t('미래 날짜에는 생리 시작/종료를 남길 수 없다는 안내가 뜬다', function () {
  var future = shiftDays(20);
  fire($id('calToday'), 'click');
  var btn = dayBtn(future);
  for (var i = 0; i < 6 && !btn; i++) {
    fire($id('calNext'), 'click');
    btn = dayBtn(future);
  }
  yes(btn, '미래 날짜 칸 없음: ' + future);
  fire($id('calGrid'), 'click', { target: { closest: function () { return btn; } } });
  var labels = $id('sheetActions').children.map(function (b) { return b.textContent; });
  no(labels.indexOf('이 날 생리 시작') >= 0, labels.join(' / '));
  no(labels.indexOf('이 날 생리 끝') >= 0, labels.join(' / '));
  yes(labels.join(' ').indexOf('미래') >= 0, '안내: ' + labels.join(' / '));
  eq($id('sheetActions').children[0].disabled, true, '안내 버튼은 눌리지 않음');
  fire($id('sheetClose'), 'click');
  fire($id('calToday'), 'click');
});

t('백그라운드 3분 초과 후 돌아오면 자동으로 다시 잠근다', function () {
  var realNow = Date.now;
  var fake = realNow();
  Date.now = function () { return fake; };
  try {
    if ($id('lockScreen').hidden === false) {
      '1234'.split('').forEach(function (k) { fire($id('keypad'), 'click', fakeTarget(k)); });
      runTimers();
    }
    eq($id('lockScreen').hidden, true, '먼저 해제 상태');

    document.hidden = true;
    fireDoc('visibilitychange');
    fake += 60 * 1000;
    document.hidden = false;
    fireDoc('visibilitychange');
    eq($id('lockScreen').hidden, true, '1분은 다시 잠그지 않음');

    document.hidden = true;
    fireDoc('visibilitychange');
    fake += 4 * 60 * 1000;
    document.hidden = false;
    fireDoc('visibilitychange');
    eq($id('lockScreen').hidden, false, '4분 뒤에는 자동 잠금');
    yes($id('lockMsg').textContent.indexOf('잠겼') >= 0, $id('lockMsg').textContent);
  } finally {
    Date.now = realNow;
    document.hidden = false;
  }
  '1234'.split('').forEach(function (k) { fire($id('keypad'), 'click', fakeTarget(k)); });
  runTimers();
  eq($id('lockScreen').hidden, true, '다시 풀린다');
});

t("가임기 밖 날짜는 '가임기 외 (예측 참고)'로 안내한다 (피임 가능일 오해 방지)", function () {
  // 기록과 무관하게 가임기·생리 구간이 아닌 날 (기록보다 훨씬 이전)
  var ymd = shiftDays(-300);
  openDay(ymd);
  var txt = $id('sheetStatus').textContent;
  yes(txt.indexOf('가임기 외') >= 0, '상태 문구: ' + txt);
  no(txt.indexOf('\uc548\uc804\uae30') >= 0, '예전 표현이 남아 있음: ' + txt);
  fire($id('sheetClose'), 'click');
  fire($id('calToday'), 'click');
});

t('미래 날짜에도 컨디션·메모는 남길 수 있다 (일정 메모)', function () {
  var fut = shiftDays(5);
  fire($id('calToday'), 'click');
  var btn = dayBtn(fut);
  for (var i = 0; i < 3 && !btn; i++) {
    fire($id('calNext'), 'click');
    btn = dayBtn(fut);
  }
  yes(btn, '미래 날짜 칸 없음: ' + fut);
  fire($id('calGrid'), 'click', { target: { closest: function () { return btn; } } });
  $id('sheetMemo').value = '병원 예약';
  fire($id('sheetSave'), 'click');
  var st = stored();
  yes(st.logs[fut] && st.logs[fut].memo === '병원 예약', '기록: ' + JSON.stringify(st.logs));
  fire($id('calToday'), 'click');
});

JSON.stringify(results);
