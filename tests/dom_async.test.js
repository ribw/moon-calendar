/* 달빛 노트 · DOM 비동기(클라우드) 테스트
 * ---------------------------------------------------------------------------
 * dom_smoke.test.js 의 최소 DOM 스텁을 그대로 쓰고, fetch 만 서버 응답을 흉내 내는
 * 가짜로 바꿔 끼웁니다. 러너(tests/run_tests.py)는 나눔 표식을 기준으로 블록을 하나씩 실행하면서
 * 그 사이에 마이크로태스크(Promise)와 타이머를 비워 주므로, 실제 앱의 비동기 흐름
 * (연결 → 저장 → 충돌 재시도 → 잠금 안내)을 브라우저 없이 그대로 검증할 수 있습니다.
 *
 * 확인하는 것
 *  - 연결 응답의 rev/상태 반영
 *  - baseRev 가 서버 rev 와 다를 때(conflict) 최신 상태를 반영하고 같은 작업을 재시도하는지
 *  - 재시도 성공 시 결과 반영 · 대기 큐 비움
 *  - 재시도 3회를 넘기면 그 작업을 포기하고 알리는지
 *  - pin_locked 응답에 잠금 화면·남은 시간을 보여 주고 큐는 유지하는지
 */

var results = [];
function t(name, fn) {
  try { fn(); results.push({ name: name, ok: true }); }
  catch (e) { results.push({ name: name, ok: false, err: String((e && e.message) || e) }); }
}
function eq(a, b, msg) {
  if (a !== b) throw new Error((msg ? msg + ' · ' : '') + '기대 ' + JSON.stringify(b) + ' / 실제 ' + JSON.stringify(a));
}
function yes(c, msg) { if (!c) throw new Error(msg || '참이어야 함'); }
function fire(el, type, evt) {
  (el._ev[type] || []).forEach(function (f) { f(evt || { target: { closest: function () { return null; } } }); });
}
function $id(id) { return document.getElementById(id); }
function stored() { return JSON.parse(localStorage.getItem('dalbit.state.v1') || '{}'); }
function pending() { return localStorage.getItem('dalbit.pending.v1') || ''; }

var CYCLE = [{
  id: 'c9', start: '2026-12-01', end: null,
  created_at: '2026-12-01T00:00:00.000Z', updated_at: '2026-12-01T00:00:00.000Z'
}];
function cloudState(rev, notes) {
  return {
    rev: rev,
    cycles: JSON.parse(JSON.stringify(CYCLE)),
    logs: {},
    notes: notes || [],
    settings: { avgCycle: 28, periodLength: 5, appName: '달빛 노트', names: { a: 'A', b: 'B' } },
    updated_at: '2026-12-10T00:00:00.000Z'
  };
}
var NOTE = [{
  id: 'n1', author: 'A', text: '충돌 테스트',
  created_at: '2026-12-15T01:00:00.000Z', updated_at: '2026-12-15T01:00:00.000Z'
}];

var posted = [];
var postPlan = []; // 앞에서부터 꺼내 쓰는 응답 (없으면 성공)
var serverRev = 5;
var getCalls = 0;

fetch = function (url, opts) {
  var body = opts && opts.body ? JSON.parse(opts.body) : null;
  if (!body) {
    // 연결 확인용 GET
    getCalls++;
    return Promise.resolve({
      ok: true,
      text: function () {
        return Promise.resolve(JSON.stringify({ ok: true, pin_set: false, rev: serverRev, state: cloudState(serverRev) }));
      }
    });
  }
  posted.push(body);
  var payload = postPlan.length
    ? postPlan.shift()
    : { ok: true, pin_set: false, rev: serverRev + 1, state: cloudState(serverRev + 1, NOTE) };
  return Promise.resolve({
    ok: true,
    text: function () { return Promise.resolve(JSON.stringify(payload)); }
  });
};

$id('setUrl').value = 'https://script.google.com/macros/s/AKfycbTEST/exec';
fire($id('setConnect'), 'click');
//@@
t('연결 확인 응답으로 상태와 rev 를 받아온다', function () {
  eq($id('syncLine').textContent.indexOf('동기화됨'), 0, $id('syncLine').textContent);
  eq(stored().rev, 5, 'rev 반영');
  eq($id('statCount').textContent, '1회', '서버 상태로 렌더');
  eq(posted.length, 0, 'GET 은 POST 로 기록되지 않음');
});

/* ---------------------------------------------------------------------------
 *  ↻ 수동 새로고침 (v1.6)
 *  — 클라우드 모드에서만 보이고, 누르면 25초 자동 조회를 기다리지 않고 바로 apiPull 한다.
 *  — 사용자가 직접 누른 조회만 토스트로 결과를 알린다(자동 조회는 조용히).
 * ------------------------------------------------------------------------- */
//@@
t('클라우드에 연결되면 상단 새로고침(↻) 버튼이 보인다 (v1.6)', function () {
  eq($id('btnRefresh').hidden, false, '버튼 표시 (S.cloud)');
});

getCalls = 0;
$id('toast').textContent = '';
fire($id('btnRefresh'), 'click');
//@@
t('↻ 를 누르면 바로 조회(GET)해서 최신 기록 토스트로 알린다 (v1.6)', function () {
  eq(getCalls, 1, 'GET ' + getCalls + '회 (25초를 기다리지 않음)');
  eq($id('toast').textContent, '최신 기록을 불러왔어요', '토스트: ' + $id('toast').textContent);
  eq($id('syncLine').textContent.indexOf('동기화됨'), 0, '상태 표시: ' + $id('syncLine').textContent);
  eq($id('btnRefresh').hidden, false, '조회 뒤에도 버튼은 그대로');
});

/* 화면으로 돌아오면 자동 조회 — 이때는 토스트가 뜨면 안 된다 */
$id('toast').textContent = '자동 조회 전 토스트';
var getCallsBeforeAuto = getCalls;
document.hidden = false;
(docEv['visibilitychange'] || []).forEach(function (f) { f({}); });
//@@
t('자동 조회는 조용히 동작한다 — 토스트 없음 (v1.6)', function () {
  eq(getCalls, getCallsBeforeAuto + 1, '자동 GET 1회: ' + getCalls);
  eq($id('toast').textContent, '자동 조회 전 토스트', '토스트 그대로: ' + $id('toast').textContent);
});

/* 오프라인이 됐을 때 ↻ */
var onlineFetch = fetch;
var pendingBeforeOffline = pending();
$id('toast').textContent = '';
fetch = function () { return Promise.reject(new Error('네트워크 없음')); };
fire($id('btnRefresh'), 'click');
fetch = onlineFetch;
//@@
t('오프라인이면 ↻ 는 오프라인 상태를 알리고 이 기기 기록을 그대로 보여 준다 (v1.6)', function () {
  yes($id('toast').textContent.indexOf('오프라인 상태예요') >= 0, '안내: ' + $id('toast').textContent);
  eq($id('syncLine').textContent.indexOf('오프라인'), 0, '상태 표시: ' + $id('syncLine').textContent);
  eq(pending(), pendingBeforeOffline, '대기 큐는 건드리지 않는다');
});

// 충돌을 한 번 겪고 재시도에서 성공하는 상황
postPlan = [{ ok: false, error: 'conflict', rev: 5, state: cloudState(5) }];
$id('noteInput').value = '충돌 테스트';
fire($id('noteAdd'), 'click');
//@@
t('conflict 를 받으면 baseRev 를 실어 같은 작업을 다시 보낸다', function () {
  eq(posted.length, 2, 'POST ' + posted.length + '회 (첫 시도 + 재시도)');
  eq(posted[0].action, 'add_note', '첫 요청 action');
  eq(posted[0].baseRev, 5, '내가 본 서버 버전');
  eq(posted[1].action, 'add_note', '같은 작업 재시도');
  eq(posted[1].text, '충돌 테스트', '재시도에도 내용 유지');
  eq(posted[1].baseRev, 5, '최신 상태(rev 5)를 반영한 뒤 다시 보냄');
});

t('재시도가 성공하면 결과가 반영되고 대기 큐가 비워진다', function () {
  eq(stored().rev, 6, '최신 rev 반영');
  eq(pending(), '[]', '대기 큐 비움');
  yes($id('noteList').innerHTML.indexOf('충돌 테스트') > 0, '메모가 목록에 보인다');
  eq($id('syncLine').textContent.indexOf('동기화됨'), 0, $id('syncLine').textContent);
});

// 서버가 락을 잡지 못해 busy(503) 로 답한 상황 (v1.3 fail-closed)
postPlan = [{ ok: false, status: 503, error: 'busy', message: '다른 기기가 저장 중입니다. 잠시 후 다시 시도해 주세요.' }];
posted = [];
$id('noteInput').value = '락 대기 메모';
fire($id('noteAdd'), 'click');
//@@
t('busy(503) 를 받으면 작업을 버리지 않고 잠시 뒤 같은 작업을 다시 보낸다', function () {
  eq(posted.length, 2, '첫 시도 + 자동 재시도 = ' + posted.length + '회');
  eq(posted[0].action, 'add_note', '첫 요청');
  eq(posted[1].action, 'add_note', '같은 작업 재시도');
  eq(posted[1].text, '락 대기 메모', '내용 유지 (버리지 않음)');
  eq($id('toast').textContent.indexOf('저장 실패') >= 0, false, '실패로 버리지 않는다: ' + $id('toast').textContent);
  eq(pending(), '[]', '재시도 성공 후 큐 비움');
  eq($id('syncLine').textContent.indexOf('동기화됨'), 0, '상태 표시: ' + $id('syncLine').textContent);
});

// 서버가 미래 날짜를 거부하는 상황 (v1.3)
postPlan = [{ ok: false, error: 'future_date_not_allowed' }];
posted = [];
$id('noteInput').value = '미래 날짜';
fire($id('noteAdd'), 'click');
//@@
t('future_date_not_allowed 면 그 작업을 버리고 날짜를 안내한다', function () {
  eq(pending(), '[]', '큐에서 제거');
  eq($id('toast').textContent.indexOf('오늘 이후') >= 0, true, '안내: ' + $id('toast').textContent);
});

// 계속 충돌하는 상황 (재시도 한도)
postPlan = [
  { ok: false, error: 'conflict', rev: 6, state: cloudState(6) },
  { ok: false, error: 'conflict', rev: 6, state: cloudState(6) },
  { ok: false, error: 'conflict', rev: 6, state: cloudState(6) },
  { ok: false, error: 'conflict', rev: 6, state: cloudState(6) }
];
posted = [];
$id('noteInput').value = '계속 충돌';
fire($id('noteAdd'), 'click');
//@@
t('충돌이 3번을 넘기면 그 작업은 포기하고 알린다', function () {
  eq(posted.length, 4, '시도 ' + posted.length + '회 (처음 1 + 재시도 3)');
  eq(pending(), '[]', '큐에서 제거');
  yes($id('toast').textContent.indexOf('저장 실패') >= 0, '안내: ' + $id('toast').textContent);
});

// PIN 이 잠긴 상태로 응답하는 상황
postPlan = [{ ok: false, status: 429, error: 'pin_locked', pin_set: true, retry_after: 120 }];
posted = [];
$id('noteInput').value = '잠금 중 저장';
fire($id('noteAdd'), 'click');
//@@
t('pin_locked 응답이면 잠금 화면과 남은 시간을 보여 주고 큐는 유지한다', function () {
  eq($id('lockScreen').hidden, false, '잠금 화면 표시');
  yes($id('lockMsg').textContent.indexOf('2분') >= 0, '남은 시간 안내: ' + $id('lockMsg').textContent);
  yes(pending().indexOf('잠금 중 저장') > 0, '대기 큐는 그대로: ' + pending());
  eq($id('syncLine').textContent, 'PIN 잠금', '상태 표시: ' + $id('syncLine').textContent);
  eq($id('btnLock').hidden, false, '잠금 버튼 표시');
});

function fireDoc(type) {
  (docEv[type] || []).forEach(function (f) { f({}); });
}

// 잠금 상태에서 자동 조회가 PIN 실패 횟수를 축내지 않는지
var getCallsBeforeLockPoll = getCalls;
(document.hidden = false), fireDoc('visibilitychange');
//@@
t('잠금 중 자동 조회는 서버에 아무것도 보내지 않는다', function () {
  eq(getCalls, getCallsBeforeLockPoll, 'GET 은 그대로 ' + getCalls + '회 (늘지 않음)');
  eq(posted.length, 1, 'POST 도 늘지 않음: ' + posted.length);
  yes(pending().length > 2, '대기 중인 기록은 그대로 남아 있다');
});

/* ---------------------------------------------------------------------------
 *  PIN 이 걸린 서버에 연결하는 흐름 (v1.2)
 *  — PIN 은 GET 주소에 절대 실리지 않고 POST 본문(action:'auth')으로만 나가야 한다.
 * ------------------------------------------------------------------------- */
var seenUrls = [];
var postBodies = [];
var realNow = Date.now;
// 위 테스트의 pin_locked 응답이 연 120초 잠금 창을 지난 것으로 보고 실제 입력 흐름을 검사한다
Date.now = function () { return realNow() + 200000; };

fetch = function (url, opts) {
  seenUrls.push(String(url));
  var body = opts && opts.body ? JSON.parse(opts.body) : null;
  if (!body) {
    // PIN 이 걸린 서버는 GET 프로브에 pin_required 만 돌려준다
    return Promise.resolve({ ok: true, text: function () {
      return Promise.resolve(JSON.stringify({ ok: false, error: 'pin_required', pin_set: true, remaining: 5 }));
    } });
  }
  postBodies.push(body);
  var out;
  if (body.action === 'auth' && body.pin === '1234') {
    out = { ok: true, pin_set: true, rev: 9, state: cloudState(9),
      sessionToken: body.issue_token ? 'tok-test-secret-0001' : undefined };
  } else if (body.action === 'auth') {
    out = { ok: false, error: 'pin_required', pin_set: true, remaining: 4 };
  } else {
    out = { ok: true, pin_set: true, rev: 10, state: cloudState(10) };
  }
  return Promise.resolve({ ok: true, text: function () { return Promise.resolve(JSON.stringify(out)); } });
};

$id('setUrl').value = 'https://script.google.com/macros/s/AKfycbNEW/exec';
fire($id('setConnect'), 'click');
//@@
t('PIN 이 걸린 서버는 GET 프로브 뒤 잠금 화면을 띄우고, 주소에 pin 이 없다', function () {
  eq($id('lockScreen').hidden, false, '잠금 화면 표시');
  eq(seenUrls.length, 1, 'GET ' + seenUrls.length + '회');
  eq(seenUrls[0].indexOf('pin='), -1, 'GET 주소: ' + seenUrls[0]);
  eq(postBodies.length, 0, '아직 POST 없음');
});
//@@
function keyTarget(k) {
  return { target: { closest: function () {
    return { getAttribute: function () { return k; }, dataset: {}, textContent: k,
      classList: { add: function () {}, remove: function () {} } };
  } } };
}
'1234'.split('').forEach(function (k) { fire($id('keypad'), 'click', keyTarget(k)); });
//@@
t('잠금 해제 PIN 은 POST 본문(action:auth)으로만 나간다', function () {
  var auths = postBodies.filter(function (b) { return b.action === 'auth'; });
  eq(auths.length, 1, 'auth POST ' + auths.length + '회 · ' + JSON.stringify(auths));
  eq(auths[0].pin, '1234');
  eq(auths[0].issue_token, undefined, '기억이 꺼져 있으면 토큰 요청 없음');
  eq($id('lockScreen').hidden, true, '올바른 PIN 으로 해제');
  yes(stored().rev >= 9, '해제와 동시에 최신 상태 반영: rev ' + stored().rev);
  var leaked = seenUrls.filter(function (u) { return u.indexOf('pin=') >= 0 || u.indexOf('1234') >= 0; });
  eq(leaked.length, 0, '주소에 PIN 흔적: ' + leaked.join(' | '));
});
//@@
Date.now = realNow;

/* ---------------------------------------------------------------------------
 *  오프라인 잠금 (v1.5 · 인스 검수 반영)
 *  클라우드 모드에서 '이 기기에서 기억'을 켜지 않은 기기는 로컬에 token/pinHash 가 없다.
 *  이때 오프라인이면 서버가 PIN 을 확인해 줄 수 없으므로, 어떤 4자리를 넣어도
 *  잠금이 풀리면 안 된다(예전에는 .catch() 의 !hasLocalPin() 분기에서 잠금이 풀렸다).
 * ------------------------------------------------------------------------- */
function cfgStore() { return JSON.parse(localStorage.getItem('dalbit.cfg.v1') || '{}'); }
function lockShown() { return $id('lockScreen').hidden === false; }
var NL = '네트워크 없음';
function goOffline() { fetch = function () { return Promise.reject(new Error(NL)); }; }

// 이 기기에서 기억 켜기 (온라인) → 기기에 세션 토큰 + PIN 해시가 남는다
$id('rememberPin').checked = true;
fire($id('rememberPin'), 'change');
//@@
t('이 기기에서 기억을 켜면 세션 토큰과 PIN 해시만 로컬에 남는다', function () {
  var c = cfgStore();
  eq(c.remember, true, 'remember');
  yes(c.pinHash && String(c.pinHash).length > 10, 'pinHash: ' + c.pinHash);
  eq(c.token, 'tok-test-secret-0001', '세션 토큰 저장: ' + c.token);
  eq(c.pin, undefined, 'PIN 평문은 저장하지 않는다');
});

// 오프라인으로 바뀌고 사용자가 '잠그기'를 누른 뒤 틀린 PIN 을 넣는 상황
goOffline();
fire($id('btnLock'), 'click');
'9999'.split('').forEach(function (k) { fire($id('keypad'), 'click', keyTarget(k)); });
//@@
t('오프라인 + 기억된 기기: 잠금 화면이 뜨고 틀린 PIN 은 잠금을 유지한다', function () {
  eq(lockShown(), true, '잠금 화면 표시');
  yes($id('lockMsg').textContent.indexOf('기억된 PIN') >= 0, '안내: ' + $id('lockMsg').textContent);
  eq($id('lockMsg').textContent.indexOf('인터넷 연결 후'), -1, '기억된 PIN 기기에는 오프라인 안내를 쓰지 않는다');
});

'1234'.split('').forEach(function (k) { fire($id('keypad'), 'click', keyTarget(k)); });
//@@
t('오프라인 + 기억된 기기: 맞는 PIN 은 이 기기 기록으로 열린다', function () {
  eq(lockShown(), false, '잠금 해제');
  yes($id('syncLine').textContent.indexOf('이 기기 기록') >= 0, '상태 표시: ' + $id('syncLine').textContent);
  yes($id('toast').textContent.indexOf('오프라인') >= 0, '안내: ' + $id('toast').textContent);
});

// '이 기기에서 기억'을 끔 → 로컬 token/pinHash 삭제 (서버가 PIN 을 확인할 수 없는 기기)
$id('rememberPin').checked = false;
fire($id('rememberPin'), 'change');
//@@
t('이 기기에서 기억을 끄면 토큰·PIN 해시가 지워진다', function () {
  var c = cfgStore();
  eq(c.remember, false, 'remember');
  eq(c.token || '', '', '토큰 삭제: ' + c.token);
  eq(c.pinHash || '', '', 'PIN 해시 삭제: ' + c.pinHash);
});

// 오프라인 + 기억 없음 → 어떤 4자리도 통과하지 못한다 (v1.5 핵심)
goOffline();
$id('syncLine').textContent = '';
fire($id('btnLock'), 'click');
'2468'.split('').forEach(function (k) { fire($id('keypad'), 'click', keyTarget(k)); });
//@@
t('오프라인 + 기억 없는 기기는 어떤 4자리로도 잠금이 풀리지 않는다 (v1.5)', function () {
  eq(lockShown(), true, '잠금 유지 (예전에는 아무 PIN 이나 풀렸다)');
  yes($id('lockMsg').textContent.indexOf('인터넷 연결 후') >= 0, '안내: ' + $id('lockMsg').textContent);
  eq($id('syncLine').textContent, '오프라인 · PIN 확인 필요', '상태 표시: ' + $id('syncLine').textContent);
  eq($id('toast').textContent.indexOf('PIN 확인 없이'), -1, 'PIN 확인 없이 열었다는 안내가 없다');
});

// 다른 PIN 을 넣어도 마찬가지 (입력값과 무관하게 잠금 유지)
'1357'.split('').forEach(function (k) { fire($id('keypad'), 'click', keyTarget(k)); });
//@@
t('기억 없는 기기는 두 번째 PIN 도 통과시키지 않는다', function () {
  eq(lockShown(), true, '잠금 유지');
  yes($id('lockMsg').textContent.indexOf('인터넷 연결 후') >= 0, '안내 유지: ' + $id('lockMsg').textContent);
});

JSON.stringify(results);
