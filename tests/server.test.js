/* 달빛 노트 · apps_script.gs 서버 로직 테스트 (Google 런타임 목킹)
 * 실행: python3 tests/run_tests.py
 */
var results = [];
var props = {};
var uuidSeq = 0;
var failSetProperties = false; // 청크 쓰기 실패 주입
var failPointer = false; // 포인터 교체 실패 주입
var failLock = false; // 락 획득 실패 주입 (v1.3 fail-closed 검사)
var lockHeld = false; // 지금 락을 쥐고 있는지
var lockAcquires = 0;
var lockReleases = 0;
var enforceLock = false; // true 면 PIN/상태 저장을 락 밖에서 하지 못하게 한다 (직렬화 검사)

var PropertiesService = {
  getScriptProperties: function () {
    return {
      getProperty: function (k) {
        return Object.prototype.hasOwnProperty.call(props, k) ? props[k] : null;
      },
      setProperty: function (k, v) {
        if (enforceLock && !lockHeld && k.indexOf('dalbit_state_v1') === 0) throw new Error('상태를 락 밖에서 바꿈: ' + k);
        if (enforceLock && !lockHeld && k.indexOf('dalbit_pin_') === 0) throw new Error('PIN 상태를 락 밖에서 바꿈: ' + k);
        if (failPointer && k === 'dalbit_state_v1_ptr') throw new Error('quota exceeded');
        props[k] = String(v);
      },
      setProperties: function (o) {
        if (enforceLock && !lockHeld) throw new Error('상태 청크를 락 밖에서 씀');
        if (failSetProperties) throw new Error('quota exceeded');
        Object.keys(o).forEach(function (k) { props[k] = String(o[k]); });
      },
      getProperties: function () {
        var copy = {};
        Object.keys(props).forEach(function (k) { copy[k] = props[k]; });
        return copy;
      },
      deleteProperty: function (k) {
        if (enforceLock && !lockHeld && (k.indexOf('dalbit_pin_') === 0 || k.indexOf('dalbit_state_v1') === 0)) {
          throw new Error('락 밖에서 삭제: ' + k);
        }
        delete props[k];
      }
    };
  }
};
var LockService = {
  getScriptLock: function () {
    return {
      waitLock: function () {
        if (failLock) throw new Error('WaitLock timeout');
        lockAcquires++;
        lockHeld = true;
      },
      releaseLock: function () {
        lockReleases++;
        lockHeld = false;
      }
    };
  }
};
function pad2(n) { return n < 10 ? '0' + n : '' + n; }
var Utilities = {
  getUuid: function () {
    uuidSeq++;
    return 'uuid' + ('000000' + uuidSeq).slice(-6) + '-1111-2222-3333-444444444444';
  },
  formatDate: function (d, tz, fmt) {
    if (tz !== 'Asia/Seoul') throw new Error('unsupported timezone: ' + tz);
    var k = new Date(d.getTime() + 9 * 60 * 60 * 1000);
    var ymd = k.getUTCFullYear() + '-' + pad2(k.getUTCMonth() + 1) + '-' + pad2(k.getUTCDate());
    if (fmt === 'yyyy-MM-dd') return ymd;
    throw new Error('unsupported format: ' + fmt);
  }
};
var ContentService = {
  MimeType: { JSON: 'application/json', JAVASCRIPT: 'application/javascript' },
  createTextOutput: function (text) {
    return {
      text: text,
      mimeType: '',
      setMimeType: function (m) { this.mimeType = m; return this; }
    };
  }
};
var Logger = { log: function () {} };

function reset() {
  props = {};
  failSetProperties = false;
  failPointer = false;
  failLock = false;
  lockHeld = false;
  lockAcquires = 0;
  lockReleases = 0;
  enforceLock = false;
}

/* ===SERVER_TESTS=== */
function t(name, fn) {
  try {
    fn();
    results.push({ name: name, ok: true });
  } catch (e) {
    results.push({ name: name, ok: false, err: String((e && e.message) || e) });
  }
}
function eq(a, b, msg) {
  if (a !== b) throw new Error((msg ? msg + ' · ' : '') + '기대 ' + JSON.stringify(b) + ' / 실제 ' + JSON.stringify(a));
}
function yes(c, msg) { if (!c) throw new Error(msg || '참이어야 함'); }

function get(pin) {
  // v1.2: GET 은 PIN 을 받지 않는다 → PIN 확인은 POST 본문(action:'auth')로 보낸다
  if (pin === undefined || pin === '') return JSON.parse(doGet({ parameter: {} }).text);
  return post({ action: 'auth', pin: pin });
}
function getAuth(params) {
  return JSON.parse(doGet({ parameter: params || {} }).text);
}
function postAuth(params) {
  var body = { action: 'auth' };
  Object.keys(params || {}).forEach(function (k) { body[k] = params[k]; });
  return post(body);
}
function post(obj) {
  return JSON.parse(doPost({ postData: { contents: JSON.stringify(obj) } }).text);
}

/* ---- 1. 초기 상태 ---- */
t('처음 조회하면 빈 상태와 기본 설정을 준다', function () {
  reset();
  var r = get('');
  eq(r.ok, true);
  eq(r.state.cycles.length, 0);
  eq(r.state.settings.avgCycle, 28);
  eq(r.state.settings.periodLength, 5);
  eq(r.state.settings.names.a, '파트너 A', '기본 이름은 중립값');
  eq(r.state.settings.names.b, '파트너 B');
  eq(r.pin_set, false);
});

/* ---- 2. 생리 기록 CRUD ---- */
t('add_cycle 후 조회하면 남아 있다', function () {
  reset();
  var r = post({ action: 'add_cycle', start: '2026-12-01' });
  eq(r.ok, true);
  eq(r.state.cycles.length, 1);
  var g = get('');
  eq(g.state.cycles.length, 1);
  eq(g.state.cycles[0].start, '2026-12-01');
  yes(!!g.state.cycles[0].id, 'id 생성');
});

t('같은 시작일은 중복 저장하지 않는다', function () {
  reset();
  post({ action: 'add_cycle', start: '2026-12-01' });
  var r = post({ action: 'add_cycle', start: '2026-12-01' });
  eq(r.state.cycles.length, 1);
});

t('end_cycle 로 종료일을 기록한다', function () {
  reset();
  post({ action: 'add_cycle', start: '2026-12-01' });
  var r = post({ action: 'end_cycle', date: '2026-12-05' });
  eq(r.ok, true);
  eq(r.state.cycles[0].end, '2026-12-05');
});

t('기록이 없는데 end_cycle 이면 no_cycle', function () {
  reset();
  var r = post({ action: 'end_cycle', date: '2026-12-05' });
  eq(r.ok, false);
  eq(r.error, 'no_cycle');
});

t('delete_cycle 로 기록을 지운다', function () {
  reset();
  var added = post({ action: 'add_cycle', start: '2026-11-01' });
  var id = added.state.cycles[0].id;
  var r = post({ action: 'delete_cycle', id: id });
  eq(r.state.cycles.length, 0);
});

t('잘못된 날짜는 bad_date', function () {
  reset();
  eq(post({ action: 'add_cycle', start: '2026-02-31' }).error, 'bad_date');
  eq(post({ action: 'add_cycle', start: '2026-13-01' }).error, 'bad_date');
  eq(post({ action: 'end_cycle', date: 'hello' }).error, 'bad_date');
});

/* ---- 3. 컨디션 로그 ---- */
t('save_log 저장·삭제', function () {
  reset();
  var r = post({ action: 'save_log', date: '2026-12-03', symptoms: ['복통', '피로'], memo: '아팠어요' });
  eq(r.state.logs['2026-12-03'].memo, '아팠어요');
  eq(r.state.logs['2026-12-03'].symptoms.length, 2);
  var g = get('');
  eq(g.state.logs['2026-12-03'].symptoms[0], '복통', '저장 유지');
  var r2 = post({ action: 'save_log', date: '2026-12-03', symptoms: [], memo: '' });
  eq(r2.state.logs['2026-12-03'], undefined, '빈 기록은 삭제');
});

/* ---- 4. 한 줄 메모 ---- */
t('add_note · delete_note', function () {
  reset();
  var r = post({ action: 'add_note', author: 'B', text: '핫팩 챙겨갈게!' });
  eq(r.state.notes.length, 1);
  eq(r.state.notes[0].author, 'B');
  var id = r.state.notes[0].id;
  var r2 = post({ action: 'delete_note', id: id });
  eq(r2.state.notes.length, 0);
});

t('빈 메모는 저장되지 않는다', function () {
  reset();
  eq(post({ action: 'add_note', text: '   ' }).error, 'empty');
});

/* ---- 5. 설정 ---- */
t('save_settings 범위 보정', function () {
  reset();
  var r = post({ action: 'save_settings', avgCycle: 5, periodLength: 40 });
  eq(r.state.settings.avgCycle, 21, '21일 미만은 21일로');
  eq(r.state.settings.periodLength, 14);
  var r2 = post({ action: 'save_settings', avgCycle: 60 });
  eq(r2.state.settings.avgCycle, 45, '45일 초과는 45일로');
});

/* ---- 6. PIN ---- */
t('PIN 설정 전에는 누구나 조회 가능', function () {
  reset();
  eq(get('').ok, true);
});

t('PIN 설정 후에는 PIN 없이 접근 불가', function () {
  reset();
  var r = post({ action: 'set_pin', new_pin: '1234' });
  eq(r.ok, true);
  eq(r.pin_set, true);

  var g = get('');
  eq(g.ok, false);
  eq(g.error, 'pin_required');
  var wrong = get('0000');
  eq(wrong.ok, false);
  var right = get('1234');
  eq(right.ok, true);
  eq(right.pin_set, true);
});

t('PIN 은 응답 본문에 노출되지 않는다', function () {
  reset();
  post({ action: 'set_pin', new_pin: '1234' });
  var g = get('1234');
  eq(g.state.settings.pin, undefined, 'settings.pin 제거 확인');
  yes(JSON.stringify(g).indexOf('1234') === -1 || JSON.stringify(g.state).indexOf('1234') === -1, '상태에 PIN 문자열 없음');
});

t('PIN 이 걸리면 쓰기도 거부된다', function () {
  reset();
  post({ action: 'set_pin', new_pin: '1234' });
  var blocked = post({ action: 'add_note', text: '몰래' });
  eq(blocked.ok, false);
  eq(blocked.error, 'pin_required');
  var ok = post({ action: 'add_note', text: '정상', pin: '1234' });
  eq(ok.ok, true);
  eq(ok.state.notes.length, 1);
});

t('PIN 변경·해제', function () {
  reset();
  post({ action: 'set_pin', new_pin: '1234' });
  var change = post({ action: 'set_pin', pin: '1234', new_pin: '9876' });
  eq(change.ok, true);
  eq(get('1234').ok, false, '이전 PIN 무효');
  eq(get('9876').ok, true);
  var clear = post({ action: 'set_pin', pin: '9876', new_pin: '' });
  eq(clear.ok, true);
  eq(get('').ok, true, 'PIN 해제 후 자유 접근');
});

t('PIN 형식이 틀리면 저장하지 않는다', function () {
  reset();
  var r = post({ action: 'set_pin', new_pin: '12' });
  eq(r.ok, false);
  eq(r.error, 'bad_pin');
  eq(get('').pin_set, false, 'PIN 여전히 없음');
});

/* ---- 7. 로컬 → 클라우드 업로드 ---- */
t('import_state 로 기존 기록을 통째로 올린다', function () {
  reset();
  var incoming = {
    cycles: [{ id: 'a1', start: '2026-11-01', end: '2026-11-05' }],
    logs: { '2026-11-02': { symptoms: ['복통'], memo: '아팠음' } },
    notes: [{ id: 'n1', author: 'A', text: '오늘 배 아파요', created_at: '2026-11-02T01:00:00.000Z' }],
    settings: { avgCycle: 30, periodLength: 4, names: { a: 'A', b: 'B' } }
  };
  var r = post({ action: 'import_state', state: incoming });
  eq(r.ok, true);
  eq(r.state.cycles.length, 1);
  eq(r.state.settings.avgCycle, 30);
  var g = get('');
  eq(g.state.notes.length, 1);
  eq(g.state.logs['2026-11-02'].memo, '아팠음');
});

/* ---- 8. 저장 용량(청크) ---- */
t('큰 상태도 청크로 나눠 저장·복원된다', function () {
  reset();
  var notes = [];
  for (var i = 0; i < 250; i++) {
    notes.push({
      id: 'n' + i,
      author: i % 2 ? 'B' : 'A',
      text: '한 줄 배려 메모 ' + i + ' · 오늘도 고생 많았어요 길게 길게 적어 봅니다',
      created_at: '2026-12-01T00:00:00.000Z'
    });
  }
  var r = post({ action: 'import_state', state: { notes: notes } });
  eq(r.ok, true);
  eq(r.state.notes.length, 250);

  var chunkKeys = Object.keys(props).filter(function (k) { return k.indexOf('_n') >= 0 || /_\d+$/.test(k); });
  yes(chunkKeys.length >= 3, '청크 개수 ' + chunkKeys.length + ' (7KB 분할 확인)');

  var g = get('');
  eq(g.state.notes.length, 250, '복원 후 개수 유지');
  yes(g.state.notes[0].text.indexOf('메모') > 0, '내용 보존');
});

/* ---- 9. 응답 형식 ---- */
t('JSONP(callback) 응답을 지원한다', function () {
  reset();
  var r = doGet({ parameter: { callback: 'myCb', pin: '' } });
  eq(r.mimeType, 'application/javascript');
  eq(r.text.indexOf('myCb('), 0);
  eq(r.text.slice(-2), ');');
  var inner = JSON.parse(r.text.slice(5, -2));
  eq(inner.ok, true);
});

t('위험한 callback 이름은 무시된다', function () {
  reset();
  var r = doGet({ parameter: { callback: 'alert(1)//', pin: '' } });
  eq(r.mimeType, 'application/json');
  eq(JSON.parse(r.text).ok, true);
});

t('깨진 JSON 본문은 server_error', function () {
  reset();
  var r = JSON.parse(doPost({ postData: { contents: '{bad json' } }).text);
  eq(r.ok, false);
  eq(r.error, 'server_error');
});

t('본문이 없어도 죽지 않는다', function () {
  reset();
  var r = JSON.parse(doPost({}).text);
  eq(r.ok, false, 'action 없음 → unknown_action');
});

t('알 수 없는 action', function () {
  reset();
  eq(post({ action: 'drop_tables' }).error, 'unknown_action');
});

/* ---- 10. 운영 도우미 ---- */
t('setupCheck 는 예외 없이 요약을 돌려준다', function () {
  reset();
  post({ action: 'add_cycle', start: '2026-12-01' });
  var msg = setupCheck();
  yes(msg.indexOf('기록된 주기: 1건') >= 0, msg);
});

/* ---- 11. 실제 사용 흐름 ---- */
t('시나리오: 두 사람이 번갈아 기록', function () {
  reset();
  post({ action: 'add_cycle', start: '2026-11-26' });
  post({ action: 'end_cycle', date: '2026-11-30' });
  post({ action: 'save_log', date: '2026-11-27', symptoms: ['복통', '피로'], memo: '따뜻한 물 마심' });
  post({ action: 'add_note', author: 'B', text: '오늘은 내가 저녁할게' });
  post({ action: 'add_note', author: 'A', text: '고마워 ㅠㅠ' });

  var g = get('').state;
  eq(g.cycles.length, 1);
  eq(g.cycles[0].end, '2026-11-30');
  eq(g.logs['2026-11-27'].symptoms.length, 2);
  eq(g.notes.length, 2);
  eq(g.notes[0].text, '고마워 ㅠㅠ', '최신 메모가 위로');
});

/* ---- 12. 클라/서버 적용 규칙 일치(같은 payload → 같은 상태) ---- */
function baseState() {
  return {
    cycles: [{ id: 'a1', start: '2026-11-26', end: '2026-11-30' }],
    logs: { '2026-11-27': { symptoms: ['복통'], memo: '아팠음' } },
    notes: [{ id: 'n1', author: 'A', text: '힘내', created_at: '2026-11-27T00:00:00.000Z' }],
    settings: { avgCycle: 28, periodLength: 5, names: { a: 'A', b: 'B' } }
  };
}
function shape(state) {
  return {
    cycles: (state.cycles || []).map(function (c) { return [c.start, c.end]; }),
    logs: Object.keys(state.logs || {}).sort().map(function (k) {
      return [k, state.logs[k].symptoms || [], state.logs[k].memo || ''];
    }),
    notes: (state.notes || []).map(function (n) { return [n.author, n.text]; }),
    settings: [state.settings.avgCycle, state.settings.periodLength,
      state.settings.names.a, state.settings.names.b]
  };
}
function parity(name, payload) {
  t('규칙 일치(클라이언트=서버): ' + name, function () {
    if (typeof Core === 'undefined') { results.push({ name: 'Core 미로딩', ok: false, err: 'Core 없음' }); return; }
    var client = Core.apply(JSON.parse(JSON.stringify(baseState())), payload.action, payload);
    var server = applyAction_(normalizeState_(JSON.parse(JSON.stringify(baseState()))), payload);
    eq(client.ok, server.ok, 'ok 값');
    if (!client.ok) { eq(client.error, server.error, 'error 값'); return; }
    eq(JSON.stringify(shape(client.state)), JSON.stringify(shape(server.state)));
  });
}
parity('add_cycle', { action: 'add_cycle', start: '2026-12-05' });
parity('add_cycle(중복 시작일)', { action: 'add_cycle', start: '2026-11-26' });
parity('end_cycle(날짜)', { action: 'end_cycle', date: '2026-11-28' });
parity('delete_cycle', { action: 'delete_cycle', id: 'a1' });
parity('save_log', { action: 'save_log', date: '2026-12-02', symptoms: ['두통', '피로'], memo: ' 메모 ' });
parity('save_log(삭제)', { action: 'save_log', date: '2026-11-27', symptoms: [], memo: '' });
parity('add_note', { action: 'add_note', author: 'B', text: ' 고마워 ' });
parity('delete_note', { action: 'delete_note', id: 'n1' });
parity('save_settings', { action: 'save_settings', avgCycle: 31, periodLength: 6 });
parity('잘못된 날짜', { action: 'add_cycle', start: '2026-02-31' });

/* ==========================================================================
 *  13. 상태 버전(rev) · 동시 수정 충돌
 * ========================================================================== */
t('저장할 때마다 rev 가 1씩 오른다', function () {
  reset();
  eq(get('').state.rev, 0, '처음엔 0');
  var r1 = post({ action: 'add_cycle', start: '2026-12-01' });
  eq(r1.rev, 1);
  eq(r1.state.rev, 1);
  var r2 = post({ action: 'add_note', text: '안녕', baseRev: 1 });
  eq(r2.ok, true);
  eq(r2.rev, 2);
  eq(get('').state.rev, 2, '조회에도 최신 rev');
});

t('오래된 baseRev 로 보내면 conflict + 최신 상태를 돌려준다', function () {
  reset();
  post({ action: 'add_cycle', start: '2026-12-01' }); // rev 1
  post({ action: 'add_note', text: '다른 기기 메모' }); // rev 2
  var r = post({ action: 'add_note', text: '내 메모', baseRev: 1 }); // 내가 본 버전은 1
  eq(r.ok, false);
  eq(r.error, 'conflict');
  eq(r.rev, 2);
  eq(r.state.rev, 2);
  eq(r.state.notes.length, 1, '충돌한 작업은 반영되지 않는다');
  eq(get('').state.notes.length, 1, '서버 상태도 그대로');

  // 최신 상태를 받은 뒤 같은 작업을 다시 보내면 성공 (클라이언트 재시도)
  var r2 = post({ action: 'add_note', text: '내 메모', baseRev: r.rev });
  eq(r2.ok, true);
  eq(r2.state.notes.length, 2, '상대 기록 + 내 기록');
});

t('같은 rev 로 두 번 보내도 두 번째는 conflict', function () {
  reset();
  post({ action: 'add_cycle', start: '2026-12-01' });
  var a = post({ action: 'add_note', text: 'A', baseRev: 1 });
  eq(a.ok, true);
  var b = post({ action: 'add_note', text: 'B', baseRev: 1 });
  eq(b.error, 'conflict');
  eq(get('').state.notes.length, 1);
});

t('baseRev 가 없으면 예전처럼 처리한다', function () {
  reset();
  eq(post({ action: 'add_cycle', start: '2026-12-01' }).ok, true);
  eq(post({ action: 'add_cycle', start: '2026-12-02' }).ok, true);
  eq(get('').state.cycles.length, 2);
});

t('import_state 도 baseRev 가 오래되면 conflict 로 최신 상태를 돌려준다', function () {
  reset();
  post({ action: 'add_cycle', start: '2026-12-01' }); // rev 1
  post({ action: 'add_note', text: '다른 기기 메모' }); // rev 2
  var r = post({ action: 'import_state', baseRev: 1, state: { cycles: [{ start: '2026-11-01' }] } });
  eq(r.ok, false);
  eq(r.error, 'conflict');
  eq(r.rev, 2);
  eq(r.state.cycles[0].start, '2026-12-01', '서버 기록은 덮이지 않는다');
  eq(r.state.notes.length, 1, '상대 메모도 그대로');
  eq(get('').state.cycles[0].start, '2026-12-01', '저장소도 그대로');

  // 최신 상태를 받은 뒤 다시 올리면 성공 (클라이언트 재시도)
  var r2 = post({ action: 'import_state', baseRev: r.rev, state: { cycles: [{ start: '2026-11-01' }] } });
  eq(r2.ok, true);
  eq(r2.state.cycles[0].start, '2026-11-01');
  eq(r2.rev, 3, '업로드도 새 버전으로 기록');
});

t('비어 있는 서버(rev 0)에는 baseRev 가 달라도 처음 기록을 올린다', function () {
  reset();
  var r = post({ action: 'import_state', baseRev: 7, state: { cycles: [{ start: '2026-11-01' }] } });
  eq(r.ok, true);
  eq(r.rev, 1);
  eq(get('').state.cycles.length, 1);
});

/* ==========================================================================
 *  14. 원자적 청크 저장
 * ========================================================================== */
t('새 청크 쓰기가 실패해도 기존 데이터가 살아 있다', function () {
  reset();
  post({ action: 'add_cycle', start: '2026-11-01' });
  var before = get('').state.cycles[0].start;
  var rev0 = get('').state.rev;

  failSetProperties = true; // 새 세대 청크 기록 실패
  var bad = post({ action: 'add_cycle', start: '2026-12-01' });
  eq(bad.ok, false);
  eq(bad.error, 'server_error');
  failSetProperties = false;

  var g = get('');
  eq(g.state.cycles.length, 1, '기존 상태 그대로');
  eq(g.state.cycles[0].start, before);
  eq(g.state.rev, rev0, '버전도 그대로');
});

t('포인터 교체가 실패해도 이전 세대가 그대로 읽힌다', function () {
  reset();
  post({ action: 'add_cycle', start: '2026-11-01' });
  var rev0 = get('').state.rev;

  failPointer = true; // 청크는 썼다지만 포인터 교체 실패
  eq(post({ action: 'add_cycle', start: '2026-12-01' }).ok, false);
  failPointer = false;

  var g = get('');
  eq(g.state.cycles.length, 1, '이전 세대 유지');
  eq(g.state.rev, rev0);

  // 이후 정상 저장은 같은 세대 번호를 다시 써서 고아 청크를 덮어쓴다
  var ok = post({ action: 'add_cycle', start: '2026-12-05' });
  eq(ok.ok, true);
  eq(get('').state.cycles.length, 2);
});

t('저장할 때마다 이전 세대 청크는 정리된다', function () {
  reset();
  for (var i = 0; i < 5; i++) post({ action: 'add_note', text: '메모 ' + i });
  var gens = Object.keys(props)
    .map(function (k) {
      var m = /^dalbit_state_v1_v(\d+)_\d+$/.exec(k);
      return m ? Number(m[1]) : null;
    })
    .filter(function (g) { return g !== null; });
  var uniq = gens.filter(function (g, i) { return gens.indexOf(g) === i; }).sort(function (a, b) { return a - b; });
  var ptr = JSON.parse(props['dalbit_state_v1_ptr']);
  eq(uniq[uniq.length - 1], ptr.gen, '포인터의 세대는 남아 있다');
  eq(uniq.length <= 2, true, '현재 + 직전 세대만 유지: ' + uniq.join(','));
  eq(uniq.indexOf(ptr.gen - 2), -1, '그 이전 세대는 삭제');
  eq(props['dalbit_state_v1_n'], undefined, '예전 형식 키 정리');
  eq(props['dalbit_state_v1_0'], undefined, '예전 청크 키 정리');
  eq(get('').state.notes.length, 5);
});

t('깨진 청크는 이전 세대로 복구된다', function () {
  reset();
  post({ action: 'add_cycle', start: '2026-11-01' }); // gen 1
  post({ action: 'add_cycle', start: '2026-12-01' }); // gen 2
  var ptr = JSON.parse(props['dalbit_state_v1_ptr']);
  props['dalbit_state_v1_v' + ptr.gen + '_0'] = '{"cycles":['; // 현재 세대 손상
  var g = get('');
  eq(g.ok, true);
  eq(g.state.cycles.length, 1, '이전 세대(1건)로 복구: ' + g.state.cycles.length);
  eq(g.state.cycles[0].start, '2026-11-01');
});

/* ==========================================================================
 *  14-1. 예전 버전과의 호환 (기존 기록 살리기)
 * ========================================================================== */
t('예전 형식(_n + _0..)으로 저장된 기록을 읽고 새 형식으로 옻긴다', function () {
  reset();
  var legacy = {
    cycles: [{ id: 'old1', start: '2026-11-01', end: '2026-11-05' }],
    logs: { '2026-11-02': { symptoms: ['복통'], memo: '예전 기록' } },
    notes: [{ id: 'n1', author: 'A', text: '예전 메모', created_at: '2026-11-02T00:00:00.000Z' }],
    settings: { avgCycle: 30, periodLength: 4, names: { a: 'A', b: 'B' } },
    updated_at: '2026-11-02T00:00:00.000Z'
  };
  props['dalbit_state_v1_n'] = '1';
  props['dalbit_state_v1_0'] = JSON.stringify(legacy);

  var g = get('');
  eq(g.ok, true);
  eq(g.state.cycles.length, 1);
  eq(g.state.cycles[0].start, '2026-11-01');
  eq(g.state.logs['2026-11-02'].memo, '예전 기록');
  eq(g.state.notes[0].text, '예전 메모');
  eq(g.state.settings.avgCycle, 30);
  eq(g.state.rev, 0, 'rev 가 없던 상태는 0 에서 시작');

  // 서버에 한 번 저장되면 새 세대 형식으로 옻기고 예전 키는 정리된다
  eq(post({ action: 'add_note', text: '새 형식' }).ok, true);
  eq(props['dalbit_state_v1_n'], undefined, '예전 개수 키 정리');
  eq(props['dalbit_state_v1_0'], undefined, '예전 청크 키 정리');
  yes(Object.keys(props).some(function (k) { return /^dalbit_state_v1_v\d+_\d+$/.test(k); }), '새 세대 키 생성');
  eq(get('').state.notes.length, 2, '기존 기록 + 새 메모');
});

/* ==========================================================================
 *  15. PIN 시도 제한
 * ========================================================================== */
t('PIN 을 5번 틀리면 5분 잠금(pin_locked · 429)', function () {
  reset();
  post({ action: 'set_pin', new_pin: '1234' });
  var r;
  for (var i = 1; i <= 4; i++) {
    r = get('0000');
    eq(r.error, 'pin_required', i + '회째');
    eq(r.remaining, 5 - i, i + '회째 남은 횟수');
  }
  r = get('0000');
  eq(r.ok, false);
  eq(r.error, 'pin_locked');
  eq(r.status, 429, '429 성격 코드');
  yes(r.retry_after > 250 && r.retry_after <= 300, '남은 초 ' + r.retry_after);

  // 잠금 중에는 맞는 PIN 도 막힌다
  eq(get('1234').error, 'pin_locked');
  eq(post({ action: 'add_note', text: 'x', pin: '1234' }).error, 'pin_locked');
});

t('잠금 시간이 지나면 다시 시도할 수 있다', function () {
  reset();
  post({ action: 'set_pin', new_pin: '1234' });
  for (var i = 0; i < 5; i++) get('0000');
  eq(get('1234').error, 'pin_locked');
  props['dalbit_pin_lock_v1'] = String(Date.now() - 1000); // 5분 경과
  eq(get('1234').ok, true);
  eq(props['dalbit_pin_fail_v1'], undefined, '실패 횟수도 초기화');
});

t('성공하면 실패 횟수가 초기화된다', function () {
  reset();
  post({ action: 'set_pin', new_pin: '1234' });
  for (var i = 0; i < 3; i++) get('0000');
  eq(get('1234').ok, true);
  for (var j = 0; j < 4; j++) eq(get('0000').error, 'pin_required', '성공 후 다시 1부터');
  eq(get('0000').error, 'pin_locked');
});

t('POST 로 틀려도 같은 횟수로 잠긴다', function () {
  reset();
  post({ action: 'set_pin', new_pin: '1234' });
  for (var i = 0; i < 4; i++) eq(post({ action: 'add_note', text: 'x', pin: '0000' }).error, 'pin_required');
  eq(post({ action: 'add_note', text: 'x', pin: '0000' }).error, 'pin_locked');
});

t('빈 PIN 조회는 실패 횟수에 포함되지 않는다 (상태 확인 프로브)', function () {
  reset();
  post({ action: 'set_pin', new_pin: '1234' });
  for (var i = 0; i < 10; i++) {
    var r = get('');
    eq(r.error, 'pin_required');
    eq(r.remaining, 5, i + '번째 프로브 후에도 횟수 그대로');
  }
  eq(post({ action: 'add_note', text: 'x' }).error, 'pin_required', '본문 생략도 프로브');
  eq(props['dalbit_pin_fail_v1'], undefined, '실패 기록 없음');
  eq(get('1234').ok, true, '프로브를 아무리 해도 잠기지 않는다');
});

t('시도가 남아 있을 때 프로브는 남은 횟수를 그대로 알려 준다', function () {
  reset();
  post({ action: 'set_pin', new_pin: '1234' });
  get('0000');
  get('0000');
  eq(get('').remaining, 3, '프로브는 차감하지 않음');
  eq(get('0000').remaining, 2);
});

/* ==========================================================================
 *  16. 세션 토큰 (이 기기에서 기억)
 * ========================================================================== */
t('PIN 확인 후 issue_token 으로 세션 토큰을 받는다', function () {
  reset();
  post({ action: 'set_pin', new_pin: '1234' });
  var r = postAuth({ pin: '1234', issue_token: '1' });
  eq(r.ok, true);
  yes(!!r.sessionToken && String(r.sessionToken).length >= 16, '토큰 ' + r.sessionToken);
  yes(JSON.stringify(r.state).indexOf('1234') === -1, 'PIN 은 응답에 없다');

  eq(getAuth({ token: r.sessionToken }).ok, true, '토큰으로 조회');
  var w = post({ action: 'add_note', text: '토큰으로 저장', token: r.sessionToken });
  eq(w.ok, true, '토큰으로 저장');
  eq(getAuth({ token: r.sessionToken }).state.notes.length, 1);
});

t('틀린 토큰은 pin_required 로 거부된다', function () {
  reset();
  post({ action: 'set_pin', new_pin: '1234' });
  eq(getAuth({ token: 'deadbeef' }).error, 'pin_required');
  eq(post({ action: 'add_note', text: 'x', token: 'deadbeef' }).error, 'pin_required');
});

t('PIN 을 바꾸면 기존 토큰이 모두 무효가 된다', function () {
  reset();
  post({ action: 'set_pin', new_pin: '1234' });
  var t1 = postAuth({ pin: '1234', issue_token: '1' }).sessionToken;
  var t2 = postAuth({ pin: '1234', issue_token: '1' }).sessionToken;
  yes(t1 && t2 && t1 !== t2, '기기마다 다른 토큰');
  eq(getAuth({ token: t1 }).ok, true);

  var change = post({ action: 'set_pin', token: t1, new_pin: '9999', issue_token: 1 });
  eq(change.ok, true);
  eq(getAuth({ token: t1 }).error, 'pin_required', '바꾼 기기의 옛 토큰도 무효');
  eq(getAuth({ token: t2 }).error, 'pin_required', '다른 기기 토큰도 무효');
  yes(!!change.sessionToken, '이 기기 몫 새 토큰 발급');
  eq(getAuth({ token: change.sessionToken }).ok, true);
  eq(postAuth({ pin: '9999' }).ok, true);
});

t('PIN 을 해제하면 토큰도 함께 사라진다', function () {
  reset();
  post({ action: 'set_pin', new_pin: '1234' });
  var t1 = postAuth({ pin: '1234', issue_token: '1' }).sessionToken;
  var clear = post({ action: 'set_pin', token: t1, new_pin: '' });
  eq(clear.ok, true);
  eq(clear.sessionToken, undefined, 'PIN 이 없으면 토큰도 발급하지 않는다');
  eq(props['dalbit_tokens_v1'], undefined, '토큰 목록 삭제');
  eq(getAuth({}).ok, true, 'PIN 없이 접근 가능');
});

t('PIN 이 없을 때는 토큰을 발급하지 않는다', function () {
  reset();
  var r = postAuth({ issue_token: '1' });
  eq(r.ok, true);
  eq(r.sessionToken, undefined);
});

t('PIN 변경에 성공하면 잠금·실패 기록도 초기화된다', function () {
  reset();
  post({ action: 'set_pin', new_pin: '1234' });
  for (var i = 0; i < 3; i++) get('0000');
  eq(props['dalbit_pin_fail_v1'], '3');
  post({ action: 'set_pin', pin: '1234', new_pin: '4321' });
  eq(props['dalbit_pin_fail_v1'], undefined);
  eq(props['dalbit_pin_lock_v1'], undefined);
});

/* ==========================================================================
 *  17. 항목 메타데이터 · 앱 이름
 * ========================================================================== */
t('각 항목에 updated_at 이 기록된다', function () {
  reset();
  var r = post({ action: 'add_cycle', start: '2026-12-01' });
  yes(/^\d{4}-\d{2}-\d{2}T/.test(r.state.cycles[0].updated_at), '주기 updated_at');
  var r2 = post({ action: 'add_note', text: '안녕' });
  yes(/T/.test(r2.state.notes[0].updated_at), '메모 updated_at');
  var r3 = post({ action: 'save_log', date: '2026-12-02', memo: '메모' });
  yes(/T/.test(r3.state.logs['2026-12-02'].updated_at), '로그 updated_at');
  var g = get('');
  yes(/T/.test(g.state.cycles[0].updated_at), '저장 후에도 유지');
});

t('앱 표시 이름 기본값은 중립 이름이고 바꿀 수 있다', function () {
  reset();
  eq(get('').state.settings.appName, '달빛 노트');
  var r = post({ action: 'save_settings', appName: '우리 노트' });
  eq(r.state.settings.appName, '우리 노트');
  eq(get('').state.settings.appName, '우리 노트');
  var blank = post({ action: 'save_settings', appName: '   ' });
  eq(blank.state.settings.appName, '우리 노트', '빈 값은 무시');
});

t('설정에는 PIN 도 토큰도 남지 않는다', function () {
  reset();
  post({ action: 'set_pin', new_pin: '1234' });
  var t1 = postAuth({ pin: '1234', issue_token: '1' }).sessionToken;
  var g = getAuth({ token: t1 });
  eq(g.state.settings.pin, undefined);
  yes(JSON.stringify(g).indexOf(t1) === -1, '토큰도 상태에 없다');
});

/* ==========================================================================
 *  18. 두 기기 동시 사용 시나리오 (pull 후 재시도)
 * ========================================================================== */
t('시나리오: 두 기기가 동시에 메모를 남겨도 둘 다 살아남는다', function () {
  reset();
  post({ action: 'add_cycle', start: '2026-12-01' }); // rev 1

  // 두 기기 모두 rev 1 을 보고 있다
  var a = post({ action: 'add_note', author: 'B', text: 'A 메모', baseRev: 1 });
  eq(a.ok, true, 'A 먼저 저장 → rev 2');

  var b = post({ action: 'add_note', author: 'A', text: 'B 메모', baseRev: 1 });
  eq(b.error, 'conflict', 'B 는 충돌을 받고 최신 상태를 받아 간다');
  eq(b.state.notes.length, 1, '최신 상태에 A 메모가 보인다');

  var retry = post({ action: 'add_note', author: 'A', text: 'B 메모', baseRev: b.rev });
  eq(retry.ok, true, '최신 상태 위에서 재시도 → 성공');
  var g = get('').state;
  eq(g.notes.length, 2, '두 사람 메모 모두 남아 있다');
  eq(g.notes[0].text, 'B 메모');
  eq(g.notes[1].text, 'A 메모');
});

t('시나리오: 같은 날짜를 동시에 시작해도 한 건만 남는다', function () {
  reset();
  post({ action: 'add_cycle', start: '2026-11-01' }); // rev 1
  eq(post({ action: 'add_cycle', start: '2026-12-01', baseRev: 1 }).ok, true);

  var b = post({ action: 'add_cycle', start: '2026-12-01', baseRev: 1 });
  eq(b.error, 'conflict');
  var retry = post({ action: 'add_cycle', start: '2026-12-01', baseRev: b.rev });
  eq(retry.ok, true);
  eq(retry.state.cycles.length, 2, '중복 생성 없이 같은 결과');
  eq(retry.state.cycles[1].start, '2026-12-01');
});

t('시나리오: A 가 종료를 기록하고 B 가 같은 날 다시 보내도 결과가 같다', function () {
  reset();
  post({ action: 'add_cycle', start: '2026-12-01' });
  var a = post({ action: 'end_cycle', date: '2026-12-05', baseRev: 1 });
  eq(a.ok, true);
  eq(a.state.cycles[0].end, '2026-12-05');

  var b = post({ action: 'end_cycle', date: '2026-12-05', baseRev: 1 });
  eq(b.error, 'conflict');
  var retry = post({ action: 'end_cycle', date: '2026-12-05', baseRev: b.rev });
  eq(retry.ok, true);
  eq(retry.state.cycles[0].end, '2026-12-05', '같은 종료일');
  yes(!!retry.state.cycles[0].updated_at, '수정 시각 갱신');
});

/* ==========================================================================
 *  19. PIN 이 URL 에 남지 않는지 (v1.2)
 * ========================================================================== */
t('GET ?pin=... 으로는 열리지 않는다 (URL 노출 차단)', function () {
  reset();
  post({ action: 'add_cycle', start: '2026-12-01' });
  post({ action: 'set_pin', new_pin: '1234' });

  var r = getAuth({ pin: '1234' });
  eq(r.ok, false, 'GET 의 pin 은 무시된다');
  eq(r.error, 'pin_required');
  eq(r.state, undefined, '상태를 돌려주지 않는다');
  eq(r.sessionToken, undefined, '토큰도 발급하지 않는다');

  var r2 = getAuth({ pin: '1234', issue_token: '1' });
  eq(r2.sessionToken, undefined, 'GET 으로는 토큰 발급도 없다');
  eq(r2.state, undefined);
});

t('GET 에 섞인 PIN 은 실패 횟수도 축내지 않는다', function () {
  reset();
  post({ action: 'set_pin', new_pin: '1234' });
  for (var i = 0; i < 8; i++) {
    var r = getAuth({ pin: '9999' });
    eq(r.error, 'pin_required');
    eq(r.remaining, 5, i + '번째에도 그대로');
  }
  eq(props['dalbit_pin_fail_v1'], undefined, '실패 기록 없음');
  eq(postAuth({ pin: '1234' }).ok, true, '잘못된 GET 을 반복해도 잠기지 않는다');
});

t('POST auth 로 잠금을 풀고 body 의 pin 으로만 상태를 받는다', function () {
  reset();
  post({ action: 'add_cycle', start: '2026-12-01' });
  post({ action: 'set_pin', new_pin: '1234' });

  var noCred = post({ action: 'get_state' });
  eq(noCred.ok, false, '본문에 PIN/토큰이 없으면 거부');
  eq(noCred.error, 'pin_required');

  var ok = post({ action: 'auth', pin: '1234' });
  eq(ok.ok, true);
  eq(ok.pin_set, true);
  eq(ok.state.cycles.length, 1, 'PIN 을 본문으로 보내면 상태를 받는다');
  yes(JSON.stringify(ok).indexOf('1234') === -1, 'PIN 은 응답에 없다');

  var g = post({ action: 'get_state', pin: '1234' });
  eq(g.ok, true, 'get_state 도 POST 본문 PIN 만');
  eq(g.state.cycles.length, 1);
});

t('get_state 조회는 상태(rev)를 바꾸지 않는다', function () {
  reset();
  post({ action: 'add_cycle', start: '2026-12-01' }); // rev 1
  var before = Object.keys(props).length;
  var g = post({ action: 'get_state' });
  eq(g.ok, true);
  eq(g.rev, 1, 'rev 그대로');
  eq(g.state.rev, 1);
  eq(Object.keys(props).length, before, '저장소에 새 세대를 쓰지 않는다');
});

t('기기 토큰은 GET 쿼리로 조회된다 (PIN 없이)', function () {
  reset();
  post({ action: 'add_cycle', start: '2026-12-01' });
  post({ action: 'set_pin', new_pin: '1234' });
  var tk = postAuth({ pin: '1234', issue_token: '1' }).sessionToken;
  yes(!!tk, '토큰 발급');

  var g = getAuth({ token: tk });
  eq(g.ok, true);
  eq(g.state.cycles.length, 1);
  eq(g.sessionToken, undefined, '조회만으로는 새 토큰을 만들지 않는다');
});

t('PIN 이 없으면 GET 에 pin 이 섮여 있어도 그냥 조회된다', function () {
  reset();
  post({ action: 'add_note', text: '핀 없는 서버' });
  var r = getAuth({ pin: '1234' });
  eq(r.ok, true, 'PIN 이 없으면 쿼리의 pin 은 무시');
  eq(r.pin_set, false);
  eq(r.state.notes.length, 1);
});

/* ==========================================================================
 *  20. resetPinLock (관리자용 유틸)
 * ========================================================================== */
t('resetPinLock 은 잠금·실패 횟수를 지우고 PIN 은 건드리지 않는다', function () {
  reset();
  post({ action: 'set_pin', new_pin: '1234' });
  for (var i = 0; i < 5; i++) postAuth({ pin: '0000' });
  eq(postAuth({ pin: '1234' }).error, 'pin_locked', '먼저 잠금');
  eq(props['dalbit_pin_fail_v1'], '5');
  yes(!!props['dalbit_pin_lock_v1'], '잠금 시각 기록');

  var msg = resetPinLock();
  yes(msg.indexOf('해제') >= 0, msg);
  eq(props['dalbit_pin_fail_v1'], undefined, '실패 횟수 삭제');
  eq(props['dalbit_pin_lock_v1'], undefined, '잠금 시각 삭제');
  eq(props['dalbit_pin_v1'], '1234', 'PIN 값은 그대로');
  eq(postAuth({ pin: '1234' }).ok, true, '바로 다시 입력할 수 있다');
});

/* ==========================================================================
 *  21. v1.3 · LockService fail-closed (비서단 검수 1)
 * ========================================================================== */
t('락을 잡지 못하면 저장하지 않고 busy(503)를 돌려준다', function () {
  reset();
  post({ action: 'add_cycle', start: '2026-12-01' }); // 정상 저장 1건
  var before = JSON.stringify(get('').state);

  failLock = true; // 다른 요청이 락을 쥐고 있어 10초 안에 못 잡은 상황
  var r = post({ action: 'add_note', text: '락 없이 저장되면 안 됨' });
  failLock = false;

  eq(r.ok, false);
  eq(r.error, 'busy');
  eq(r.status, 503);
  yes(String(r.message).indexOf('잠시 후') >= 0, '안내 문구: ' + r.message);
  eq(post({ action: 'add_note', text: '다시 시도' }).ok, true, '락이 풀린 뒤에는 정상 저장');
  eq(JSON.stringify(get('').state.cycles), JSON.stringify(JSON.parse(before).cycles), '락 실패 요청은 반영되지 않았다');
});

t('락을 잡지 못하면 PIN 확인도 하지 않는다 (실패 횟수를 낭비하지 않음)', function () {
  reset();
  post({ action: 'set_pin', new_pin: '1234' });
  failLock = true;
  var wrong = postAuth({ pin: '0000' });
  var right = postAuth({ pin: '1234' });
  failLock = false;
  eq(wrong.error, 'busy');
  eq(right.error, 'busy');
  eq(props['dalbit_pin_fail_v1'], undefined, '실패 횟수도 기록하지 않는다');
  eq(postAuth({ pin: '1234' }).ok, true, '락이 풀리면 정상 인증');
});

/* ==========================================================================
 *  22. v1.3 · PIN 카운터 직렬화 · 토큰 실패 미집계 (비서단 검수 2)
 * ========================================================================== */
t('PIN 실패 횟수·잠금 판정은 락 안에서만 바뀐다', function () {
  reset();
  post({ action: 'set_pin', new_pin: '1234' });
  enforceLock = true; // 저장소 목이 '람 밖 쓰기'를 예외로 만든다
  try {
    var r;
    for (var i = 0; i < 4; i++) r = postAuth({ pin: '0000' });
    eq(r.error, 'pin_required', '4회째까지는 pin_required');
    eq(props['dalbit_pin_fail_v1'], '4', '라운드 안에서 4회 기록');
    var lk = postAuth({ pin: '0000' });
    eq(lk.error, 'pin_locked', '5회째 잠금');
    eq(lockHeld, false, '요청이 끝나면 락을 돌려준다');
    yes(lockReleases >= 6, '락 반납 횟수 ' + lockReleases);
  } finally {
    enforceLock = false;
  }
});

t('상태 저장도 락을 쥐고 할 때만 성공한다', function () {
  reset();
  enforceLock = true;
  try {
    eq(post({ action: 'add_cycle', start: '2026-12-01' }).ok, true);
    eq(get('').state.cycles.length, 1);
    eq(lockHeld, false);
  } finally {
    enforceLock = false;
  }
});

t('유효한 기기 토큰으로 성공한 요청은 PIN 실패 횟수를 초기화하지 않는다', function () {
  reset();
  post({ action: 'set_pin', new_pin: '1234' });
  var tk = postAuth({ pin: '1234', issue_token: '1' }).sessionToken;
  eq(props['dalbit_pin_fail_v1'], undefined, 'PIN 성공은 초기화');

  for (var i = 0; i < 3; i++) postAuth({ pin: '0000' });
  eq(props['dalbit_pin_fail_v1'], '3');

  var ok = post({ action: 'add_note', text: '토큰으로 저장', token: tk });
  eq(ok.ok, true, '토큰 요청은 성공');
  eq(props['dalbit_pin_fail_v1'], '3', '토큰 성공은 실패 횟수를 건드리지 않는다');

  var view = getAuth({ token: tk });
  eq(view.ok, true, '조회도 성공');
  eq(props['dalbit_pin_fail_v1'], '3', '조회로도 초기화되지 않는다');

  eq(postAuth({ pin: '1234' }).ok, true, '실제 PIN 을 맞히면');
  eq(props['dalbit_pin_fail_v1'], undefined, '그때 초기화');
});

t('무효·만료 토큰만 보내는 낡은 기기는 전체 잠금을 만들지 않는다', function () {
  reset();
  post({ action: 'set_pin', new_pin: '1234' });
  var old = postAuth({ pin: '1234', issue_token: '1' }).sessionToken;
  post({ action: 'set_pin', token: old, new_pin: '9876' }); // PIN 변경 → 옛 토큰 무효
  revokeTokens_(); // 모든 기기 토큰 무효 (이중 안전)

  for (var i = 0; i < 12; i++) {
    var r = post({ action: 'add_note', text: '낡은 기기', token: old });
    eq(r.ok, false);
    eq(r.error, 'pin_required', i + '번째');
    eq(r.remaining, 5, i + '번째에도 남은 횟수 그대로');
  }
  for (var j = 0; j < 12; j++) eq(getAuth({ token: old }).error, 'pin_required', '조회도 횟수 미집계');
  eq(props['dalbit_pin_fail_v1'], undefined, '실패 기록 없음');
  eq(props['dalbit_pin_lock_v1'], undefined, '잠금도 없음');
  eq(postAuth({ pin: '9876' }).ok, true, '새 PIN 으로는 바로 풀린다');
});

t('틀린 PIN 을 실제로 보냈으면 토큰이 섮여 있어도 1회 실패로 셀다', function () {
  reset();
  post({ action: 'set_pin', new_pin: '1234' });
  var r = post({ action: 'add_note', text: 'x', pin: '0000', token: 'nope' });
  eq(r.error, 'pin_required');
  eq(props['dalbit_pin_fail_v1'], '1');
});

/* ==========================================================================
 *  23. v1.3 · 서버 오늘(KST) 기준 미래 날짜 차단 (비서단 검수 4)
 * ========================================================================== */
function kstFuture(n) {
  var d = new Date(Date.now() + 9 * 60 * 60 * 1000 + n * 86400000);
  return d.getUTCFullYear() + '-' + pad2(d.getUTCMonth() + 1) + '-' + pad2(d.getUTCDate());
}

t('서버는 미래 날짜의 생리 시작·종료를 future_date_not_allowed 로 거부한다', function () {
  reset();
  var fut = kstFuture(1);
  var r = post({ action: 'add_cycle', start: fut });
  eq(r.ok, false);
  eq(r.error, 'future_date_not_allowed');
  eq(get('').state.cycles.length, 0, '미래 시작일은 저장되지 않는다');

  post({ action: 'add_cycle', start: '2026-12-01' });
  var e = post({ action: 'end_cycle', date: fut });
  eq(e.ok, false);
  eq(e.error, 'future_date_not_allowed');
  eq(get('').state.cycles[0].end, null, '미래 종료일도 그대로');

  var far = post({ action: 'add_cycle', start: kstFuture(40), end: kstFuture(44) });
  eq(far.error, 'future_date_not_allowed');

  var today = todayKst_();
  yes(/^\d{4}-\d{2}-\d{2}$/.test(today), '서버 오늘: ' + today);
  eq(post({ action: 'add_cycle', start: today }).ok, true, '오늘(KST)은 허용');
  eq(post({ action: 'end_cycle', date: today }).ok, true, '오늘 종료도 허용');
});

t('미래 날짜의 메모·컨디션 기록은 계속 허용된다 (일정 메모용)', function () {
  reset();
  var fut = kstFuture(3);
  var r = post({ action: 'save_log', date: fut, symptoms: ['두통'], memo: '병원 예약' });
  eq(r.ok, true);
  eq(r.state.logs[fut].memo, '병원 예약');
});

parity('add_cycle(미래 날짜)', { action: 'add_cycle', start: kstFuture(5) });
parity('end_cycle(미래 날짜)', { action: 'end_cycle', date: kstFuture(5) });

/* ==========================================================================
 *  24. v1.3 · 청크 안전 크기(한글 UTF-8) · 읽기 실패 보호 (비서단 검수 6)
 * ========================================================================== */
function utf8Len(s) {
  var n = 0;
  for (var i = 0; i < s.length; i++) {
    var c = s.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff) { n += 4; i++; } // 서로게이트 쌍
    else n += 3;
  }
  return n;
}

t('청크는 한글로만 채워도 9KB 를 넘지 않는다 (2,500자)', function () {
  reset();
  var notes = [];
  for (var i = 0; i < 250; i++) {
    notes.push({
      id: 'n' + i,
      author: 'B',
      text: '한글 메모 ' + i + ' · 오늘도 고생 많았어요 진짜로 길게 적어 봅니다',
      created_at: '2026-12-01T00:00:00.000Z'
    });
  }
  var r = post({ action: 'import_state', state: { notes: notes } });
  eq(r.ok, true);
  eq(r.state.notes.length, 250);

  var ptr = JSON.parse(props['dalbit_state_v1_ptr']);
  var total = 0;
  for (var j = 0; j < ptr.n; j++) {
    var v = props['dalbit_state_v1_v' + ptr.gen + '_' + j];
    yes(v !== undefined, '청크 ' + j + ' 존재');
    yes(v.length <= 2500, '청크 길이 ' + v.length + '자');
    yes(utf8Len(v) <= 9000, '청크 바이트 ' + utf8Len(v) + ' (9KB 이내)');
    total += v.length;
  }
  eq(total, ptr.len, '청크 전체 길이 = 포인터 len');
  yes(ptr.n >= 3, '조각 수 ' + ptr.n);
  eq(get('').state.notes.length, 250, '복원 후 개수 유지');
  yes(get('').state.notes[0].text.indexOf('한글 메모') === 0, '내용 보존');
});

t('모든 세대가 깨지면 빈 상태로 덮어쓰지 않고 state_corrupted 를 알린다', function () {
  reset();
  post({ action: 'add_cycle', start: '2026-11-01' }); // gen 1
  post({ action: 'add_cycle', start: '2026-11-29' }); // gen 2 (gen 1 은 스패어로 남음)
  var ptr = JSON.parse(props['dalbit_state_v1_ptr']);

  props['dalbit_state_v1_v' + ptr.gen + '_0'] = '{"cycles":[';
  props['dalbit_state_v1_v' + (ptr.gen - 1) + '_0'] = '{"cycles":[';
  var broken = JSON.stringify(props);

  var g = get('');
  eq(g.ok, false, '조회도 오류로 답한다');
  eq(g.error, 'state_corrupted');
  eq(g.state, undefined, '빈 상태를 돌려주지 않는다');

  var w = post({ action: 'add_note', text: '덮어쓰기 시도' });
  eq(w.ok, false);
  eq(w.error, 'state_corrupted');
  eq(JSON.stringify(props), broken, '저장소를 한 글자도 덮어쓰지 않는다');
});

t('저장소가 깨져도 setupCheck 는 상태 얻기 실패를 알려 준다', function () {
  reset();
  post({ action: 'add_cycle', start: '2026-11-01' });
  var ptr = JSON.parse(props['dalbit_state_v1_ptr']);
  props['dalbit_state_v1_v' + ptr.gen + '_0'] = '{broken';
  var msg = setupCheck();
  yes(msg.indexOf('상태 읽기: 실패') >= 0, msg);
  yes(msg.indexOf('v1.4') >= 0, msg);
  yes(msg.indexOf('PIN 설정됨') >= 0, msg);
});

t('손상된 저장소도 편집기의 백업 복원으로 되살릴 수 있다', function () {
  reset();
  post({ action: 'add_cycle', start: '2026-11-01' });
  var backup = JSON.stringify(get('').state);

  var ptr = JSON.parse(props['dalbit_state_v1_ptr']);
  props['dalbit_state_v1_v' + ptr.gen + '_0'] = '{broken';
  eq(get('').error, 'state_corrupted', '먼저 손상 상태 확인');
  eq(post({ action: 'add_note', text: '덮어쓰기' }).error, 'state_corrupted');

  BACKUP_JSON = backup;
  var msg;
  try {
    msg = restoreStateFromBackup();
  } finally {
    BACKUP_JSON = '';
  }
  yes(msg.indexOf('복원') >= 0, msg);

  var g = get('');
  eq(g.ok, true, '복원 뒤 다시 읽힌다');
  eq(g.state.cycles.length, 1);
  eq(g.state.cycles[0].start, '2026-11-01', '기록도 돌아왔다');
  yes(g.state.rev >= 1, 'rev ' + g.state.rev);
  eq(post({ action: 'add_note', text: '복원 뒤 메모' }).ok, true, '저장도 다시 된다');
});

t('백업 문자가 비었으면 복원을 거부한다', function () {
  reset();
  var threw = false;
  BACKUP_JSON = '';
  try {
    restoreStateFromBackup();
  } catch (e) {
    threw = /BACKUP_JSON/.test(String(e.message || e));
  }
  yes(threw, '빈 값은 안내 오류');
});

/* ==========================================================================
 *  25. v1.4 · import_state 미래 생리일 차단 (최종 검수 1)
 * ========================================================================== */
t('import_state 는 미래 시작·종료일이 있으면 통째로 거부한다', function () {
  reset();
  var fut = kstFuture(2);

  var a = post({ action: 'import_state', state: { cycles: [{ start: fut }] } });
  eq(a.ok, false);
  eq(a.error, 'future_date_not_allowed');

  // 이미 지난 주기 + 미래 종료일이 섮여 있어도 통째로 거부한다
  var b = post({ action: 'import_state', state: {
    cycles: [{ start: '2026-11-01', end: fut }],
    notes: [{ id: 'n1', text: '같이 올라가면 안 됨', created_at: '2026-11-01T00:00:00.000Z' }]
  } });
  eq(b.ok, false);
  eq(b.error, 'future_date_not_allowed');

  var g = get('');
  eq(g.ok, true);
  eq(g.state.cycles.length, 0, '미래 주기는 한 건도 올라가지 않는다');
  eq(g.state.notes.length, 0, '거부된 업로드는 통째로 반영되지 않는다');
  eq(g.state.rev, 0, 'rev 도 그대로');
});

t('import_state 는 오늘(KST)·지난 날짜는 그대로 허용한다', function () {
  reset();
  var today = todayKst_();
  var r = post({ action: 'import_state', state: {
    cycles: [{ start: '2026-11-01', end: '2026-11-05' }, { start: today }],
    notes: [{ id: 'n1', text: '오늘 시작', created_at: '2026-11-01T00:00:00.000Z' }]
  } });
  eq(r.ok, true);
  eq(r.state.cycles.length, 2, '오늘 시작은 허용');
  eq(r.state.notes.length, 1);
  eq(get('').state.cycles.length, 2);
});

t('import_state 도 미래 메모(logs)는 계속 올릴 수 있다 (일정 메모용)', function () {
  reset();
  var fut = kstFuture(3);
  var logs = {};
  logs[fut] = { symptoms: ['두통'], memo: '병원 예약' };
  var r = post({ action: 'import_state', state: {
    cycles: [{ start: '2026-11-01' }],
    logs: logs
  } });
  eq(r.ok, true);
  eq(r.state.logs[fut].memo, '병원 예약', '미래 날짜의 일정 메모는 허용');
  eq(r.state.cycles.length, 1);
});

parity('import_state(미래 날짜)', { action: 'import_state', state: { cycles: [{ start: kstFuture(4) }] } });
parity('import_state(지난 기록)', { action: 'import_state', state: {
  cycles: [{ start: '2026-11-01', end: '2026-11-05' }],
  logs: { '2026-11-02': { symptoms: ['복통'], memo: '아팠음' } },
  notes: [{ id: 'n1', author: 'A', text: '힘내', created_at: '2026-11-02T00:00:00.000Z' }],
  settings: { avgCycle: 30, periodLength: 4, names: { a: 'A', b: 'B' } }
} });

/* ==========================================================================
 *  26. v1.4 · restoreStateFromBackup 동시성(락) · rev 단조 증가 (최종 검수 2)
 * ========================================================================== */
t('백업 복원도 ScriptLock 을 잡고, 끝나면 돌려준다', function () {
  reset();
  post({ action: 'add_cycle', start: '2026-11-01' });
  var backup = JSON.stringify(get('').state);
  var acq0 = lockAcquires;
  var rel0 = lockReleases;

  BACKUP_JSON = backup;
  try {
    restoreStateFromBackup();
  } finally {
    BACKUP_JSON = '';
  }

  eq(lockAcquires, acq0 + 1, '복원이 락을 한 번 잡는다');
  eq(lockReleases, rel0 + 1, '복원이 락을 돌려준다');
  eq(lockHeld, false, '끝난 뒤 락은 폴려 있다');
  eq(get('').state.cycles.length, 1);
});

t('복원 중 상태 쓰기도 락 안에서만 일어난다', function () {
  reset();
  post({ action: 'add_cycle', start: '2026-11-01' });
  var backup = JSON.stringify(get('').state);

  enforceLock = true; // 목이 '락 밖 상태 쓰기'를 예외로 만든다
  try {
    BACKUP_JSON = backup;
    try {
      restoreStateFromBackup();
    } finally {
      BACKUP_JSON = '';
    }
  } finally {
    enforceLock = false;
  }
  eq(lockHeld, false);
  eq(get('').state.cycles.length, 1);
});

t('락을 못 잡으면 복원하지 않고 예외를 낸다 (기록은 그대로)', function () {
  reset();
  post({ action: 'add_cycle', start: '2026-11-01' });
  var backup = JSON.stringify(get('').state);
  var before = JSON.stringify(props);

  failLock = true;
  BACKUP_JSON = backup;
  var threw = false;
  try {
    restoreStateFromBackup();
  } catch (e) {
    threw = /복원을 시작하지 못했습니다/.test(String((e && e.message) || e));
  } finally {
    BACKUP_JSON = '';
    failLock = false;
  }
  yes(threw, '락 실패는 안내 예외로 알린다');
  eq(JSON.stringify(props), before, '저장소를 한 글자도 바꾸지 않는다');
  eq(get('').state.cycles.length, 1, '복원되지 않았다');
  eq(get('').state.rev, 1, 'rev 도 그대로');
});

t('복원된 rev 는 지금 저장된 버전보다 커진다 (과거로 돌아가지 않는다)', function () {
  reset();
  post({ action: 'add_cycle', start: '2026-11-01' }); // rev 1
  post({ action: 'add_note', text: '메모 1' }); // rev 2
  post({ action: 'add_note', text: '메모 2' }); // rev 3
  eq(get('').state.rev, 3);

  // 오래된 백업(rev 1)
  BACKUP_JSON = JSON.stringify({ rev: 1, cycles: [{ start: '2026-10-01' }], logs: {}, notes: [] });
  try {
    restoreStateFromBackup();
  } finally {
    BACKUP_JSON = '';
  }

  var g = get('');
  eq(g.ok, true);
  eq(g.state.rev, 4, '지금 rev(3) + 1');
  eq(g.state.cycles[0].start, '2026-10-01', '백업 내용으로 복원');
  yes(g.state.rev > 3, '복원 뒤에도 버전이 뒤로 가지 않는다');

  // 다른 기기는 옛 rev(3) 를 들고 있다 → conflict 로 최신 상태를 받는다
  var stale = post({ action: 'add_note', text: '낡은 기기', baseRev: 3 });
  eq(stale.error, 'conflict');
  eq(stale.rev, 4);
});

t('백업 rev 가 더 높으면 그보다 하나 큰 rev 로 복원한다', function () {
  reset();
  post({ action: 'add_cycle', start: '2026-11-01' }); // rev 1
  BACKUP_JSON = JSON.stringify({ rev: 9, cycles: [{ start: '2026-10-01' }], logs: {}, notes: [] });
  try {
    restoreStateFromBackup();
  } finally {
    BACKUP_JSON = '';
  }
  eq(get('').state.rev, 10, 'max(1, 9) + 1');
});

t('청크가 깨져 상태를 못 읽어도 마지막 rev 를 기억한다 (dalbit_rev_v1)', function () {
  reset();
  post({ action: 'add_cycle', start: '2026-11-01' }); // rev 1
  post({ action: 'add_cycle', start: '2026-11-29' }); // rev 2
  eq(props['dalbit_rev_v1'], '2', '저장할 때마다 마지막 rev 를 따로 남긴다');

  var ptr = JSON.parse(props['dalbit_state_v1_ptr']);
  props['dalbit_state_v1_v' + ptr.gen + '_0'] = '{broken';
  props['dalbit_state_v1_v' + (ptr.gen - 1) + '_0'] = '{broken';
  eq(get('').error, 'state_corrupted', '먼저 손상 상태 확인');
  eq(currentRev_(), 2, '상태를 못 읽어도 rev 키로 안다');

  BACKUP_JSON = JSON.stringify({ rev: 1, cycles: [{ start: '2026-11-01' }], logs: {}, notes: [] });
  try {
    restoreStateFromBackup();
  } finally {
    BACKUP_JSON = '';
  }

  var g = get('');
  eq(g.ok, true, '복원 뒤 다시 읽힌다');
  eq(g.state.rev, 3, 'rev 키(2) + 1');
});

t('복원 뒤 저장은 rev 를 이어서 올린다', function () {
  reset();
  post({ action: 'add_cycle', start: '2026-11-01' }); // rev 1
  BACKUP_JSON = JSON.stringify({ rev: 1, cycles: [{ start: '2026-10-01' }], logs: {}, notes: [] });
  try {
    restoreStateFromBackup();
  } finally {
    BACKUP_JSON = '';
  }
  var after = get('').state.rev; // 2
  eq(after, 2);
  var r = post({ action: 'add_note', text: '복원 뒤 메모', baseRev: after });
  eq(r.ok, true, '복원 뒤 저장도 정상');
  eq(r.rev, after + 1, 'rev 를 이어서 올린다');
  eq(get('').state.notes.length, 1);
});

JSON.stringify(results);
