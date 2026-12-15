/**
 * ============================================================================
 *  달빛 노트 · Google Apps Script 백엔드 (복붙용 단일 파일)  ·  v1.4
 *  ---------------------------------------------------------------------------
 *  두 사람의 폰에서 생리 주기 기록을 무료로 동기화합니다.
 *  저장소: PropertiesService (같은 스크립트에 딸린 키-값 저장소, 무료)
 *  통신  : GET  [?token=...][&callback=cb]  → 전체 상태 JSON (PIN 은 쿼리로 받지 않음)
 *          POST (Content-Type: text/plain) → 본문 {action, pin|token, ...} 처리 후 전체 상태 JSON
 *          * PIN 확인·잠금 해제·첫 조회는 반드시 POST 본문(action:'auth' / 'get_state')으로만.
 *          * text/plain 으로 보내면 브라우저가 CORS preflight(OPTIONS)를
 *            보내지 않아 Apps Script 에서 흔한 CORS 오류를 피할 수 있습니다.
 *
 *  v1.4 (5차 · 최종 검수 반영 · 2건)
 *   - import_state(기기 기록 올리기)도 주기 날짜를 검사한다. 올리는 cycles 의 start·end 중
 *     하나라도 서버 오늘(KST) 이후면 future_date_not_allowed 로 통째로 거부한다.
 *     (logs 는 '미래 일정 메모'용이라 예전처럼 허용. 클라이언트 Core.apply 도 같은 규칙)
 *   - 편집기 실행용 restoreStateFromBackup() 도 ScriptLock(10초)을 잡고 복원한다(락 실패 시 예외).
 *     복원되는 rev 는 Math.max(지금 저장된 rev, 백업 rev) + 1 → 버전이 과거로 되돌아가지 않는다.
 *     세대 청크가 깨져 상태를 읽지 못해도 마지막 rev 를 알 수 있도록 dalbit_rev_v1 키를 함께 남긴다.
 *
 *  v1.3 (4차 · 비서단 교차 검수 반영)
 *   - LockService fail-closed: 락을 못 잡으면 저장을 그대로 진행하지 않고 busy(503)로 돌려준다.
 *   - PIN 확인·실패 횟수·잠금 판정·성공 초기화를 모두 ScriptLock 안에서 직렬화한다(경합 차단).
 *   - 실제 PIN 을 맞혔을 때만 실패 횟수를 초기화한다. 유효한 기기 토큰으로 성공한 요청은
 *     초기화하지 않고, 무효/만료 토큰만 실린 요청은 pin_required 로 돌려주되 횟수에 넣지 않는다.
 *   - import_state 도 일반 저장과 같은 baseRev(버전) 검사를 받는다 → 오래된 기기가 최신 기록을 덮지 않는다.
 *   - 생리 시작/종료(add_cycle·end_cycle)는 서버 오늘(KST) 이후 날짜를 future_date_not_allowed 로 거부한다.
 *     (save_log 는 '미래 일정 메모'용으로 계속 허용)
 *   - 평균 주기 계산·설정 유효 범위를 21~45일로 통일(클라이언트 Core 와 같은 값).
 *   - 청크 크기를 2,500자로 줄여 한글(3바이트/자)도 9KB 한도 안에 들어오게 한다.
 *   - 포인터가 있는데 현재·이전 세대 청크를 모두 읽지 못하면 빈 상태로 덮어쓰지 않고
 *     state_corrupted 오류를 낸다(기록 손실 방지).
 *
 *  v1.2 (3차 보안 패치 · 실명 제거 · PIN URL 노출 차단)
 *   - PIN 을 GET 쿼리로 받지 않는다. 주소창·브라우저 방문 기록·리퍼러·서버 로그에
 *     PIN 이 남지 않도록 PIN 검증과 상태 조회는 POST 본문(action:'auth'/'get_state')만 사용한다.
 *   - GET 은 '이 기기 세션 토큰' 또는 PIN 이 없는 상태의 조회에만 쓴다.
 *   - 기본 이름을 중립값(파트너 A/B)으로 두어 공개 코드에 실명이 남지 않는다.
 *   - 관리자용 resetPinLock() 유틸 추가 (setupCheck 아래 참고).
 *
 *  v1.1 (2차 보안·UX 패치)
 *   - state.rev (단조 증가 버전) + baseRev 충돌 감지 → error:'conflict' + 최신 상태 반환
 *     (클라이언트는 최신 상태를 받아 같은 작업을 다시 시도한다)
 *   - 청크 저장을 '세대(generation) + 포인터' 방식으로 바꿔 중간 실패에도 기존 데이터가
 *     깨지지 않는다. 포인터 한 개만 교체하는 순간이 원자적 전환점이다.
 *   - PIN 5회 연속 실패 → 5분 잠금(pin_locked · status 429), 성공 시 자동 초기화
 *   - '이 기기에서 기억' = 서버가 발급한 랜덤 세션 토큰. PIN 변경/해제 시 전부 무효화
 *   - 각 항목(cycles·notes·logs)에 updated_at 기록
 *
 *  배포: 배포 → 새 배포 → 유형 '웹 앱'
 *        실행 계정 '나', 액세스 권한 '모든 사용자'
 *        → 나온 /exec 주소를 앱 설정 화면에 붙여넣기.
 * ============================================================================
 */

var STATE_KEY = 'dalbit_state_v1'; // 상태 JSON (2,500자 청크로 나눠 저장 — 한글도 9KB 한도 안)
var STATE_PTR_KEY = 'dalbit_state_v1_ptr'; // {"gen":n,"n":청크수,"len":길이,"sum":체크섬}
var PIN_KEY = 'dalbit_pin_v1'; // PIN 은 상태 JSON 과 분리 저장 (응답에 노출 안 됨)
var TOKENS_KEY = 'dalbit_tokens_v1'; // 이 기기 기억용 세션 토큰 목록
var PIN_FAIL_KEY = 'dalbit_pin_fail_v1'; // 연속 실패 횟수
var PIN_LOCK_KEY = 'dalbit_pin_lock_v1'; // 잠금 만료 시각 (epoch ms)
var REV_KEY = 'dalbit_rev_v1'; // 마지막으로 저장된 상태 버전 (v1.4 · 청크가 깨져도 rev 역행을 막는다)
/* PropertiesService 값 1개 한도는 약 9KB(바이트)다. 한글은 UTF-8 에서 3바이트/자이므로
   7,000자면 21KB 가 되어 한도를 넘는다. 2,500자(한글 7.5KB)면 어떤 내용이어도 한도 안에 든다. */
var CHUNK_SIZE = 2500;
/* 평균 주기 계산·설정의 유효 범위 (클라이언트 Core.CYCLE_MIN/MAX 와 같아야 한다) */
var CYCLE_MIN_DAYS = 21;
var CYCLE_MAX_DAYS = 45;
var PIN_MAX_FAILS = 5;
var PIN_LOCK_MS = 5 * 60 * 1000;
var MAX_TOKENS = 10;
var MAX_CYCLES = 500;
var MAX_LOGS = 4000;
var MAX_NOTES = 300;
var DEF_NAME_A = '파트너 A'; // 공개 코드 기본값(중립). 실제 이름은 설정에서 바꾼다
var DEF_NAME_B = '파트너 B';

/* ==========================================================================
 *  1. HTTP 진입점
 * ========================================================================== */

function doGet(e) {
  var p = (e && e.parameter) || {};
  var callback = sanCall_(p.callback);
  var stored = getPin_();

  var locked = pinLockState_();
  if (locked.locked) return out_(lockedBody_(locked), callback);

  /* PIN 은 GET 쿼리로 절대 받지 않는다 (v1.2).
     주소창·브라우저 방문 기록·리퍼러·프록시 로그에 PIN 이 남는 것을 막기 위해서다.
     GET 은 '이 기기 세션 토큰' 또는 PIN 이 없는 서버의 조회에만 쓴다.
     PIN 확인·세션 토큰 발급은 doPost 본문(action:'auth')에서만 한다. */
  if (stored && !authOk_('', p.token, stored)) {
    // 조회 프로브도 실패 횟수로 치지 않는다 (PIN 추측은 POST 에서만 센다)
    return out_({ ok: false, error: 'pin_required', pin_set: true, remaining: remainingTries_() }, callback);
  }

  var st;
  try {
    st = loadState_();
  } catch (err) {
    // 저장소가 손상돼 읽지 못한 경우 — 빈 상태로 대신하지 않고 그대로 알린다 (v1.3)
    return out_(errorBody_(err), callback);
  }
  return out_({ ok: true, pin_set: !!stored, rev: Number(st.rev) || 0, state: publicState_(st) }, callback);
}

function doPost(e) {
  var result;
  try {
    var raw = '';
    if (e && e.postData && e.postData.contents) raw = e.postData.contents;
    else if (e && e.parameter && e.parameter.data) raw = e.parameter.data;

    var payload = raw ? JSON.parse(raw) : {};
    if (!payload || typeof payload !== 'object') throw new Error('payload must be an object');

    /* ---- 락 확보 (v1.3 · fail-closed) ------------------------------------
       PIN 확인·실패 횟수 증가·잠금 판정·성공 초기화와 상태 저장은 모두 이 락 안에서만 한다.
       락을 잡지 못하면 예전처럼 그냥 진행하지 않는다(fail-open). 횟수가 꼬이거나
       두 요청이 겹쳐 기록이 유실될 수 있기 때문이다. 곧바로 busy(503)를 돌려주고 중단한다. */
    var lock = null;
    try {
      lock = LockService.getScriptLock();
      lock.waitLock(10000); // 두 사람이 동시에 눌러도 순서대로 처리
    } catch (lockErr) {
      lock = null;
    }
    if (!lock) return out_(busyBody_(), '');

    try {
      result = handlePost_(payload);
    } finally {
      try {
        lock.releaseLock();
      } catch (ignore) {}
    }
  } catch (err) {
    result = errorBody_(err);
  }
  return out_(result, '');
}

/**
 * POST 본문 처리 (ScriptLock 을 이미 잡은 상태에서만 불린다).
 * 인증 → 읽기 전용 → 저장 순으로 진행하고, 응답 본문 객체를 돌려준다.
 */
function handlePost_(payload) {
  var stored = getPin_();
  var locked = pinLockState_(); // 만료된 잠금 정리도 락 안에서
  if (locked.locked) return lockedBody_(locked);

  if (stored) {
    var gate = authGate_(payload, stored);
    if (gate) return gate;
  }

  /* ---- 읽기 전용: PIN 확인(auth) · 상태 조회(get_state) ----
     PIN 이 URL 에 남지 않도록, 잠금 해제와 첫 상태 조회는 이 POST 본문으로만 한다.
     저장(쓰기)이 아니므로 rev 를 올리지 않는다. */
  var readAction = str_(payload.action);
  if (readAction === 'auth' || readAction === 'get_state') {
    var ro = loadState_();
    var roRes = { ok: true, pin_set: !!stored, rev: Number(ro.rev) || 0, state: publicState_(ro) };
    // '이 기기에서 기억' → PIN 을 맞힌 그 자리에서만 세션 토큰을 발급한다
    if (readAction === 'auth' && stored && isFlag_(payload.issue_token)) roRes.sessionToken = issueToken_();
    return roRes;
  }

  var st = loadState_();

  /* ---- 충돌 감지: 다른 기기가 먼저 저장했다면 최신 상태를 돌려준다 ----
     v1.3 부터 import_state 도 같은 검사를 받는다(예전에는 예외라 덮어쓸 수 있었다).
     서버가 비어 있는데(rev 0) 오래된 기기가 baseRev 를 들고 왔을 때는 그대로 받아들인다. */
  if (hasBaseRev_(payload)) {
    var curRev = Number(st.rev) || 0;
    if (curRev > 0 && Number(payload.baseRev) !== curRev) {
      return { ok: false, error: 'conflict', rev: curRev, state: publicState_(st) };
    }
  }

  var result = applyAction_(st, payload);

  if (result.ok) {
    // import_state 처럼 새 상태 객체를 돌려주는 action 도 있으므로 result.state 를 기준으로 저장
    var next = result.state || st;
    if (payload.action === 'set_pin') {
      setPin_(sanPin_(payload.new_pin));
      revokeTokens_(); // PIN 변경/해제 → 기존 토큰 전부 무효화
      wipePinGuards_();
    }
    next.rev = (Number(st.rev) || 0) + 1; // 단조 증가
    next.updated_at = new Date().toISOString();
    saveState_(next);
    result.pin_set = !!getPin_();
    result.rev = Number(next.rev) || 0;
    result.state = publicState_(next);
    if (payload.action === 'set_pin' && getPin_() && isFlag_(payload.issue_token)) {
      result.sessionToken = issueToken_(); // 새 PIN 으로 이 기기 기억 갱신
    }
  }
  return result;
}

/**
 * PIN · 기기 토큰 인증 (ScriptLock 안에서 실행).
 *  - 실제 PIN 을 맞혔을 때만 실패 횟수를 초기화한다.
 *    (v1.2 까지는 토큰만 유효하면 통과하며 횟수를 지워, 틀린 PIN 을 번갈아 보내는 우회가 가능했다)
 *  - 무효/만료된 토큰만 실려 온 요청은 pin_required 로 돌려주되 실패 횟수에 넣지 않는다.
 *    (예전 기기의 낡은 토큰이 두 사람 전체를 잠그지 않도록)
 *  - PIN 도 토큰도 없는 요청은 '상태 확인 프로브'로 보고 횟수를 건드리지 않는다.
 *  - 틀린 PIN 을 실제로 보낸 경우에만 1회 실패로 기록한다.
 */
function authGate_(payload, stored) {
  var pin = str_(payload.pin);
  var token = str_(payload.token);

  if (pin !== '' && pin === stored) {
    notePinSuccess_(); // 실제 PIN 성공 → 실패 횟수·잠금 초기화
    return null;
  }
  if (tokenValid_(token)) return null; // 이 기기 기억(세션 토큰)은 실패 횟수를 건드리지 않는다

  if (pin === '' && token !== '') {
    // 낡은(무효·만료) 토큰만 온 요청 → PIN 재입력 안내, 횟수는 그대로
    return { ok: false, error: 'pin_required', pin_set: true, stale_token: true, remaining: remainingTries_() };
  }
  if (pin === '' && token === '') {
    // 인증 정보가 아예 없는 프로브
    return { ok: false, error: 'pin_required', pin_set: true, remaining: remainingTries_() };
  }

  var miss = notePinFail_();
  return failBody_(miss);
}

/** 락을 잡지 못했을 때 (fail-closed) — 클라이언트는 큐에 남기고 다시 보낸다. */
function busyBody_() {
  return {
    ok: false,
    status: 503,
    error: 'busy',
    message: '다른 기기가 저장 중입니다. 잠시 후 다시 시도해 주세요.'
  };
}

/** 예외를 응답 본문으로 — 저장소 손상은 따로 알린다. */
function errorBody_(err) {
  var msg = String((err && err.message) || err);
  if (msg.indexOf('state_corrupted') === 0) return { ok: false, error: 'state_corrupted', message: msg };
  return { ok: false, error: 'server_error', message: msg };
}

function lockedBody_(locked) {
  return {
    ok: false,
    status: 429,
    error: 'pin_locked',
    pin_set: true,
    retry_after: locked.retry_after
  };
}

function failBody_(miss) {
  if (miss && miss.locked) return lockedBody_(miss);
  return {
    ok: false,
    error: 'pin_required',
    pin_set: true,
    remaining: miss && miss.remaining !== undefined ? miss.remaining : PIN_MAX_FAILS
  };
}

function hasBaseRev_(payload) {
  var v = payload ? payload.baseRev : undefined;
  return v !== undefined && v !== null && v !== '';
}

/** JSON 또는 JSONP(script 태그) 응답을 만든다. */
function out_(obj, callback) {
  var text = JSON.stringify(obj);
  if (callback) {
    return ContentService.createTextOutput(callback + '(' + text + ');').setMimeType(
      ContentService.MimeType.JAVASCRIPT
    );
  }
  return ContentService.createTextOutput(text).setMimeType(ContentService.MimeType.JSON);
}

/**
 * 배포 후 에디터에서 이 함수를 한 번 실행하면 저장소·PIN·상태를 점검합니다.
 * (실행 로그 보기에서 결과 확인)
 */
function setupCheck() {
  var locked = pinLockState_();
  var st = null;
  var readErr = '';
  try {
    st = loadState_();
  } catch (err) {
    readErr = String((err && err.message) || err);
  }
  var lines = ['달빛 노트 백엔드 점검 (v1.4)'];
  if (st) {
    lines.push('기록된 주기: ' + st.cycles.length + '건');
    lines.push('기록된 메모(일별): ' + Object.keys(st.logs).length + '건');
    lines.push('한 줄 메모: ' + st.notes.length + '건');
    lines.push('상태 버전(rev): ' + (Number(st.rev) || 0));
    lines.push('저장 크기: ' + JSON.stringify(st).length + '자');
    lines.push('마지막 수정: ' + st.updated_at);
  } else {
    // 저장소가 손상된 경우에도 점검 도구는 결과를 돌려준다 (복구 안내 재료)
    lines.push('상태 읽기: 실패 — ' + readErr);
    lines.push('포인터: ' + String(props_().getProperty(STATE_PTR_KEY) || '없음'));
  }
  lines.push('PIN 설정됨: ' + (getPin_() ? '예' : '아니오'));
  lines.push('PIN 잠금: ' + (locked.locked ? '잠김 · ' + locked.retry_after + '초 남음' : '아니오'));
  lines.push('기억된 기기(토큰): ' + readTokens_().length + '개');
  var msg = lines.join('\n');
  Logger.log(msg);
  return msg;
}

/**
 * 관리자용 · PIN 잠금 해제 (Apps Script 편집기에서 직접 실행)
 * ---------------------------------------------------------------------------
 *  PIN 을 5회 연속 틀리면 5분간 잠기고(pin_locked · status 429), 남은 실패 횟수도
 *  그대로 남아 다시 잠기기 쉬운 상태가 됩니다. 화면이 계속 잠겨 있거나
 *  급히 다시 입력해야 할 때 아래처럼 실행하세요.
 *
 *   사용법
 *    1) script.google.com 에서 이 프로젝트를 엽니다.
 *    2) 편집기 위쪽 함수 선택 상자에서 resetPinLock 을 고릅니다.
 *    3) ▶ 실행 → 실행 로그 보기 에서 결과 메시지를 확인합니다.
 *
 *   지우는 것 : 연속 실패 횟수(dalbit_pin_fail_v1), 잠금 만료 시각(dalbit_pin_lock_v1)
 *   건드리지 않는 것 : PIN 값(dalbit_pin_v1), 기록, 기기 세션 토큰
 *   ※ PIN 을 잊었다면 이 함수가 아니라 위 README 의 'PIN 을 잊음'처럼
 *     달빛 노트 속성에서 dalbit_pin_v1 을 지우면 됩니다.
 */
function resetPinLock() {
  wipePinGuards_();
  var msg = [
    '달빛 노트 PIN 잠금을 해제했습니다.',
    '연속 실패 횟수·남은 잠금 시간을 지웠습니다 (PIN 값은 그대로입니다).',
    'PIN 설정됨: ' + (getPin_() ? '예' : '아니오'),
    '기억된 기기(토큰): ' + readTokens_().length + '개'
  ].join('\n');
  Logger.log(msg);
  return msg;
}

/**
 * 관리자용 · 백업 JSON 으로 기록 복원 (Apps Script 편집기에서 직접 실행)
 * ---------------------------------------------------------------------------
 *  서버 저장소가 손상돼 화면이 `state_corrupted` 를 호출할 때, 앱의 [JSON 내보내기]로
 *  받아 둔 파일로 기록을 되살리는 마지막 수단입니다. (복구할 수 있도록 저장은 막혀 있습니다)
 *
 *   사용법
 *    1) 앱 설정 → 데이터 → [JSON 내보내기] 로 받아 둔 `dalbit-YYYY-MM-DD.json` 을 연다.
 *    2) 아래 BACKUP_JSON 줄의 빈 문자열 자리에 파일 내용 전체를 붙여넣는다 (따옴표 안).
 *    3) script.google.com 에서 이 프로젝트를 열고 함수 선택 상자에서 restoreStateFromBackup 을 고르고 ▶ 실행.
 *    4) 실행 로그에서 복원 결과를 확인하고, 두 폰에서 앱을 새로고침한다.
 *
 *  ※ 기존 조각이 손상된 상태여도 새 세대를 하나 더 써서 정상 상태로 바꿉니다(남은 조각은 정리).
 *  ※ v1.4: 복원도 저장과 같은 ScriptLock(10초) 안에서 하고, 복원되는 rev 는
 *     지금 저장된 버전·백업 버전 중 큰 값 + 1 이 됩니다(버전이 과거로 돌아가지 않게).
 */
var BACKUP_JSON = ''; // ← 여기에 백업 JSON 전문을 붙여넣으세요 (예: '{"rev":37,"cycles":[...],...}')

function restoreStateFromBackup() {
  if (!String(BACKUP_JSON || '').trim()) {
    throw new Error('BACKUP_JSON 이 비어 있습니다. 내보낸 JSON 전문을 이 변수에 붙여넣은 뒤 다시 실행해 주세요.');
  }

  /* ---- v1.4 · 복원도 저장과 같은 락 안에서 ---------------------------------
     복원하는 동안 두 폰이 저장하면 늦게 쓴 쪽이 이겨 복원 결과나 그 저장이 사라질 수 있다.
     웹 앱 저장과 똑같이 ScriptLock 을 잡고, 10초 안에 못 잡으면 복원하지 않고 알린다(fail-closed). */
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(10000);
  } catch (lockErr) {
    throw new Error(
      '다른 기기가 저장 중이라 복원을 시작하지 못했습니다(10초 대기 후 중단). 기록은 그대로이니 잠시 뒤 다시 실행해 주세요.'
    );
  }

  try {
    var parsed = JSON.parse(BACKUP_JSON);
    var st = normalizeState_(parsed);
    /* ---- v1.4 · rev 가 과거로 돌아가지 않게 ---------------------------------
       백업은 예전 버전일 수 있다. 복원본의 rev 를 그대로 쓰면 서버 버전이 뒤로 가서
       다른 기기의 baseRev 검사(conflict)가 헷갈린다. 지금 저장된 rev 와 백업 rev 중
       큰 값 + 1 로 올린다. */
    var curRev = currentRev_();
    var backupRev = Math.max(0, Math.floor(Number(parsed && parsed.rev) || 0));
    st.rev = Math.max(curRev, backupRev) + 1;
    st.updated_at = new Date().toISOString();
    var len = saveState_(st);
    var msg = [
      '백업 JSON 으로 기록을 복원했습니다.',
      '기록된 주기: ' + st.cycles.length + '건',
      '기록된 메모(일별): ' + Object.keys(st.logs).length + '건',
      '한 줄 메모: ' + st.notes.length + '건',
      '상태 버전(rev): ' + st.rev + ' (복원 전 ' + curRev + ' · 백업 ' + backupRev + ')',
      '저장 크기: ' + len + '자'
    ].join('\n');
    Logger.log(msg);
    return msg;
  } finally {
    try {
      lock.releaseLock();
    } catch (ignore) {}
  }
}

/**
 * 지금까지 저장된 가장 높은 상태 버전(rev).
 * 세대 청크가 깨져 상태를 읽지 못해도 dalbit_rev_v1 키에 마지막 rev 가 남아 있다 (v1.4).
 */
function currentRev_() {
  var fromKey = 0;
  try {
    fromKey = Math.max(0, Math.floor(Number(props_().getProperty(REV_KEY)) || 0));
  } catch (e) {
    fromKey = 0;
  }
  var fromState = 0;
  try {
    fromState = Math.max(0, Number(loadState_().rev) || 0);
  } catch (e2) {
    fromState = 0; // 손상된 상태는 rev 를 알려 주지 못한다 → 키 값으로 판단
  }
  return Math.max(fromKey, fromState);
}

/* ==========================================================================
 *  2. 저장소 (PropertiesService · 세대 포인터 + 청크 분할)
 *  ---------------------------------------------------------------------------
 *  쓰기 순서: ① 새 세대 청크 기록 → ② 포인터 1개 교체(원자적) → ③ 이전 세대 정리
 *  ①·② 사이에서 실패해도 포인터는 이전 세대를 가리키므로 기존 데이터가 그대로 살아 있다.
 * ========================================================================== */

function props_() {
  return PropertiesService.getScriptProperties();
}

function genKey_(gen, i) {
  return STATE_KEY + '_v' + gen + '_' + i;
}

function readPtr_() {
  var raw = props_().getProperty(STATE_PTR_KEY);
  if (!raw) return null;
  try {
    var o = JSON.parse(raw);
    if (o && typeof o === 'object' && Number(o.gen)) return o;
  } catch (e) {}
  return null;
}

function listGenerations_(props) {
  var gens = [];
  var all = null;
  try {
    all = props.getProperties ? props.getProperties() : null;
  } catch (e) {
    all = null;
  }
  if (!all) return gens;
  var re = new RegExp('^' + STATE_KEY + '_v(\\d+)_\\d+$');
  Object.keys(all).forEach(function (k) {
    var m = re.exec(k);
    if (!m) return;
    var g = Number(m[1]);
    if (gens.indexOf(g) === -1) gens.push(g);
  });
  return gens;
}

function loadState_() {
  var props = props_();
  var ptr = readPtr_();

  if (ptr) {
    var st = readGeneration_(props, ptr);
    if (st) return normalizeState_(st);

    // 현재 세대가 깨졌다면 이전 세대 중 가장 최근 것으로 복구한다
    var gens = listGenerations_(props)
      .filter(function (g) {
        return g < Number(ptr.gen);
      })
      .sort(function (a, b) {
        return b - a;
      });
    for (var i = 0; i < gens.length; i++) {
      var alt = readGeneration_(props, { gen: gens[i] });
      if (alt) return normalizeState_(alt);
    }

    /* ---- 현재 세대도, 이전 세대도 모두 손상·누락 (v1.3) ----
       예전에는 여기서 빈 상태를 돌려줬는데, 그러면 바로 다음 저장이 멀쩡했던 기록을
       빈 상태로 덮어써 버린다(데이터 유실). 그래서 빈 상태로 대신하지 않고 오류를 낸다.
       앱은 이 오류를 받으면 저장하지 않고 '이 기기 기록 사용·오프라인' 상태로 물러선다. */
    throw new Error(
      'state_corrupted: 저장된 기록을 읽지 못했습니다. (포인터 세대 ' +
        Number(ptr.gen) +
        ') 앱의 JSON 백업이 있다면 편집기에서 restoreStateFromBackup() 으로 복원해 주세요.'
    );
  }

  /* ---- 예전 형식(단일 키 · _n + _0..) 호환 ---- */
  var n = Number(props.getProperty(STATE_KEY + '_n') || 0);
  var json = '';
  if (n > 0) {
    for (var k = 0; k < n; k++) {
      var part = props.getProperty(STATE_KEY + '_' + k);
      if (part === null) {
        json = '';
        break;
      }
      json += part;
    }
  } else {
    json = props.getProperty(STATE_KEY) || '';
  }
  var parsed = null;
  try {
    parsed = json ? JSON.parse(json) : null;
  } catch (e) {
    parsed = null;
  }
  return normalizeState_(parsed);
}

function readGeneration_(props, ref) {
  var gen = Number(ref && ref.gen);
  if (!gen) return null;
  var n = Number(ref && ref.n) || 0;
  if (n <= 0) {
    n = 0;
    while (n < 5000 && props.getProperty(genKey_(gen, n)) !== null) n++;
  }
  if (n <= 0) return null;

  var json = '';
  for (var i = 0; i < n; i++) {
    var part = props.getProperty(genKey_(gen, i));
    if (part === null) return null; // 한 조각이라도 없으면 깨진 세대
    json += part;
  }
  if (ref.len !== undefined && ref.len !== null && ref.len !== '' && Number(ref.len) !== json.length) return null;
  if (ref.sum !== undefined && ref.sum !== null && ref.sum !== '' && Number(ref.sum) !== sum_(json)) return null;
  try {
    return JSON.parse(json);
  } catch (e) {
    return null;
  }
}

function saveState_(st) {
  var props = props_();
  var norm = normalizeState_(st);
  var json = JSON.stringify(norm);
  var chunks = [];
  for (var i = 0; i < json.length; i += CHUNK_SIZE) chunks.push(json.slice(i, i + CHUNK_SIZE));
  if (!chunks.length) chunks.push('');

  var prev = readPtr_();
  var gen = (prev && Number(prev.gen) ? Number(prev.gen) : 0) + 1;

  // ① 새 세대 청크를 먼저 전부 기록한다 (포인터는 아직 이전 세대 → 읽는 쪽은 이전 데이터를 본다)
  var obj = {};
  for (var j = 0; j < chunks.length; j++) obj[genKey_(gen, j)] = chunks[j];
  props.setProperties(obj, false);

  // ② 포인터 한 개만 교체 — 이 순간이 원자적 전환점이다
  props.setProperty(
    STATE_PTR_KEY,
    JSON.stringify({
      gen: gen,
      n: chunks.length,
      len: json.length,
      sum: sum_(json),
      at: new Date().toISOString()
    })
  );

  // ②-1 마지막 상태 버전을 따로 남긴다 (v1.4) — 청크가 깨져도 복원이 rev 를 알 수 있게
  try {
    props.setProperty(REV_KEY, String(Math.max(0, Number(norm.rev) || 0)));
  } catch (revErr) {
    // 버전 키를 못 써도 이번 저장(청크+포인터)은 이미 끝났다 → 저장 자체를 실패로 만들지 않는다
  }

  // ③ 이전 세대·예전 형식 청크 정리 (여기서 실패해도 읽기에는 영향 없음)
  cleanupOldChunks_(props, gen, prev);
  return json.length;
}

function cleanupOldChunks_(props, keepGen, prevPtr) {
  var keys = null;
  try {
    var all = props.getProperties ? props.getProperties() : null;
    if (all) keys = Object.keys(all);
  } catch (e) {
    keys = null;
  }

  if (keys) {
    var genRe = new RegExp('^' + STATE_KEY + '_v(\\d+)_\\d+$');
    var legacyRe = new RegExp('^' + STATE_KEY + '(_n|_\\d+)?$');
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i];
      var m = genRe.exec(k);
      if (m) {
        // 직전 세대 하나는 '만약을 대비한 스패어'로 남긴다 (현재 세대가 깨지면 복구)
        var g = Number(m[1]);
        if (g !== keepGen && g !== keepGen - 1) props.deleteProperty(k);
        continue;
      }
      if (legacyRe.test(k)) props.deleteProperty(k);
    }
    return;
  }

  // 열거를 못 하는 환경: 바로 이전 세대 + 예전 형식 키만 지운다
  if (prevPtr && Number(prevPtr.gen)) {
    var pn = Number(prevPtr.n) || 0;
    for (var p = 0; p < pn; p++) props.deleteProperty(genKey_(Number(prevPtr.gen), p));
  }
  props.deleteProperty(STATE_KEY + '_n');
  props.deleteProperty(STATE_KEY);
  for (var q = 0; q < 64; q++) props.deleteProperty(STATE_KEY + '_' + q);
}

function sum_(s) {
  var h = 0x811c9dc5;
  for (var i = 0; i < s.length; i++) {
    h = (h ^ s.charCodeAt(i)) >>> 0;
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

/* ==========================================================================
 *  2-1. PIN · 세션 토큰 · 시도 제한
 * ========================================================================== */

function getPin_() {
  return String(props_().getProperty(PIN_KEY) || '');
}

function setPin_(pin) {
  var props = props_();
  if (pin) props.setProperty(PIN_KEY, pin);
  else props.deleteProperty(PIN_KEY);
}

function sanPin_(v) {
  var s = String(v || '').replace(/[^0-9]/g, '');
  if (!s) return ''; // 빈 값 = PIN 해제
  if (s.length !== 4) throw new Error('PIN 은 숫자 4자리여야 합니다.');
  return s;
}

/** PIN 또는 이 기기 세션 토큰 중 하나라도 맞으면 통과. */
function authOk_(pin, token, stored) {
  if (!stored) return true;
  if (String(pin || '') === stored) return true;
  return tokenValid_(token);
}

/** 남은 시도 횟수 */
function remainingTries_() {
  return Math.max(0, PIN_MAX_FAILS - Number(props_().getProperty(PIN_FAIL_KEY) || 0));
}

function readTokens_() {
  var raw = '';
  try {
    raw = props_().getProperty(TOKENS_KEY) || '';
  } catch (e) {
    raw = '';
  }
  var arr = [];
  try {
    arr = raw ? JSON.parse(raw) : [];
  } catch (e) {
    arr = [];
  }
  return Array.isArray(arr) ? arr : [];
}

function issueToken_() {
  var t = uid_() + uid_().slice(0, 8) + Math.floor(Math.random() * 1e9).toString(36);
  var arr = readTokens_();
  arr.push({ t: t, at: new Date().toISOString() });
  if (arr.length > MAX_TOKENS) arr = arr.slice(arr.length - MAX_TOKENS);
  props_().setProperty(TOKENS_KEY, JSON.stringify(arr));
  return t;
}

function tokenValid_(token) {
  var s = String(token || '');
  if (!s) return false;
  var arr = readTokens_();
  for (var i = 0; i < arr.length; i++) {
    if (arr[i] && String(arr[i].t) === s) return true;
  }
  return false;
}

function revokeTokens_() {
  props_().deleteProperty(TOKENS_KEY);
}

function wipePinGuards_() {
  var props = props_();
  props.deleteProperty(PIN_FAIL_KEY);
  props.deleteProperty(PIN_LOCK_KEY);
}

function pinLockState_() {
  var props = props_();
  var until = Number(props.getProperty(PIN_LOCK_KEY) || 0);
  if (!until) return { locked: false, retry_after: 0 };
  var now = Date.now();
  if (until > now) return { locked: true, retry_after: Math.ceil((until - now) / 1000) };
  // 잠금 시간이 지났으면 조용히 초기화
  props.deleteProperty(PIN_LOCK_KEY);
  props.deleteProperty(PIN_FAIL_KEY);
  return { locked: false, retry_after: 0 };
}

/** 실패 1회 기록. 5회째에 5분 잠금을 건다. */
function notePinFail_() {
  var props = props_();
  var n = Number(props.getProperty(PIN_FAIL_KEY) || 0) + 1;
  props.setProperty(PIN_FAIL_KEY, String(n));
  if (n >= PIN_MAX_FAILS) {
    props.setProperty(PIN_LOCK_KEY, String(Date.now() + PIN_LOCK_MS));
    return { locked: true, retry_after: Math.ceil(PIN_LOCK_MS / 1000) };
  }
  return { locked: false, retry_after: 0, remaining: PIN_MAX_FAILS - n };
}

function notePinSuccess_() {
  wipePinGuards_();
}

function isFlag_(v) {
  return v === true || v === 1 || String(v) === '1' || String(v) === 'true';
}

function sanCall_(v) {
  var s = String(v || '');
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(s) ? s : '';
}

/** 응답에 PIN 은 절대 담지 않는다. */
function publicState_(st) {
  var copy = normalizeState_(st);
  if (copy.settings) delete copy.settings.pin;
  return copy;
}

/* ==========================================================================
 *  3. 상태 정규화
 * ========================================================================== */

function normalizeState_(raw) {
  var src = raw && typeof raw === 'object' ? raw : {};
  var s = src.settings && typeof src.settings === 'object' ? src.settings : {};
  var names = s.names && typeof s.names === 'object' ? s.names : {};

  var out = {
    rev: Math.max(0, Math.floor(Number(src.rev) || 0)), // 단조 증가 버전 (서버가 올린다)
    cycles: [],
    logs: {},
    notes: [],
    settings: {
      avgCycle: clampInt_(s.avgCycle, CYCLE_MIN_DAYS, CYCLE_MAX_DAYS, 28),
      periodLength: clampInt_(s.periodLength, 1, 14, 5),
      appName: str_(s.appName).trim().slice(0, 20) || '달빛 노트',
      // 기본 이름은 중립값 — 실제 이름은 각자 설정에서 바꾸면 서버 저장소에만 남는다
      names: {
        a: str_(names.a).slice(0, 12) || DEF_NAME_A,
        b: str_(names.b).slice(0, 12) || DEF_NAME_B
      }
    },
    updated_at: str_(src.updated_at) || new Date().toISOString()
  };

  // 주기 (시작일 기준 중복 제거, 오름차순)
  var seen = {};
  var cycles = Array.isArray(src.cycles) ? src.cycles.slice(0, MAX_CYCLES) : [];
  for (var i = 0; i < cycles.length; i++) {
    var c = cycles[i];
    if (!c || !isYmd_(c.start) || seen[c.start]) continue;
    seen[c.start] = 1;
    var end = c.end && isYmd_(c.end) && c.end >= c.start ? c.end : null;
    out.cycles.push({
      id: str_(c.id) || uid_(),
      start: c.start,
      end: end,
      created_at: str_(c.created_at) || new Date().toISOString(),
      updated_at: str_(c.updated_at) || str_(c.created_at) || ''
    });
  }
  out.cycles.sort(function (a, b) {
    return a.start < b.start ? -1 : a.start > b.start ? 1 : 0;
  });

  // 일별 컨디션 로그
  var logs = src.logs && typeof src.logs === 'object' ? src.logs : {};
  var logKeys = Object.keys(logs).slice(0, MAX_LOGS);
  for (var j = 0; j < logKeys.length; j++) {
    var d = logKeys[j];
    if (!isYmd_(d)) continue;
    var v = logs[d] || {};
    var syms = [];
    var raw_syms = Array.isArray(v.symptoms) ? v.symptoms : [];
    for (var k = 0; k < raw_syms.length && syms.length < 10; k++) {
      var sym = str_(raw_syms[k]).slice(0, 16);
      if (sym && syms.indexOf(sym) === -1) syms.push(sym);
    }
    var memo = str_(v.memo).slice(0, 500);
    if (syms.length || memo) out.logs[d] = { symptoms: syms, memo: memo, updated_at: str_(v.updated_at) || '' };
  }

  // 한 줄 메모
  var notes = Array.isArray(src.notes) ? src.notes.slice(0, MAX_NOTES) : [];
  for (var n = 0; n < notes.length; n++) {
    var note = notes[n];
    if (!note) continue;
    var text = str_(note.text).slice(0, 140).trim();
    if (!text) continue;
    out.notes.push({
      id: str_(note.id) || uid_(),
      author: str_(note.author).slice(0, 20) || out.settings.names.a,
      text: text,
      created_at: str_(note.created_at) || new Date().toISOString(),
      updated_at: str_(note.updated_at) || str_(note.created_at) || ''
    });
  }
  out.notes.sort(function (a, b) {
    return a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : 0;
  });

  return out;
}

/* ==========================================================================
 *  4. action 처리 (프론트엔드의 Core.apply 와 같은 규칙)
 * ========================================================================== */

function applyAction_(st, p) {
  var action = str_(p.action);
  var now = new Date().toISOString();

  switch (action) {
    /* ---- 생리 시작 ---- */
    case 'add_cycle': {
      var start = str_(p.start);
      if (!isYmd_(start)) return { ok: false, error: 'bad_date' };
      // 서버 오늘(KST) 이후 날짜는 받지 않는다 (v1.3) — 오타·실수로 미래 기록이 쌓이지 않게
      if (isFutureYmd_(start)) return { ok: false, error: 'future_date_not_allowed' };
      var end = p.end && isYmd_(str_(p.end)) && str_(p.end) >= start ? str_(p.end) : null;
      if (end && isFutureYmd_(end)) return { ok: false, error: 'future_date_not_allowed' };
      var found = null;
      for (var i = 0; i < st.cycles.length; i++) {
        if (st.cycles[i].start === start) {
          found = st.cycles[i];
          break;
        }
      }
      if (found) {
        if (end) found.end = end;
        found.updated_at = now;
      } else {
        st.cycles.push({
          id: str_(p.id) || uid_(),
          start: start,
          end: end,
          created_at: now,
          updated_at: now
        });
      }
      st.cycles.sort(function (a, b) {
        return a.start < b.start ? -1 : a.start > b.start ? 1 : 0;
      });
      break;
    }

    /* ---- 생리 종료 ---- */
    case 'end_cycle': {
      var date = str_(p.date);
      if (!isYmd_(date)) return { ok: false, error: 'bad_date' };
      if (isFutureYmd_(date)) return { ok: false, error: 'future_date_not_allowed' };
      var target = null;
      if (p.id) {
        for (var t = 0; t < st.cycles.length; t++) {
          if (st.cycles[t].id === str_(p.id)) {
            target = st.cycles[t];
            break;
          }
        }
      }
      if (!target) {
        var cands = st.cycles
          .filter(function (c) {
            return c.start <= date;
          })
          .sort(function (a, b) {
            return a.start < b.start ? 1 : -1;
          });
        for (var c2 = 0; c2 < cands.length; c2++) {
          if (!cands[c2].end || cands[c2].end >= date) {
            target = cands[c2];
            break;
          }
        }
      }
      if (!target) return { ok: false, error: 'no_cycle' };
      target.end = date < target.start ? target.start : date;
      target.updated_at = now;
      break;
    }

    /* ---- 주기 삭제 ---- */
    case 'delete_cycle': {
      var id = str_(p.id);
      if (!id) return { ok: false, error: 'bad_request' };
      st.cycles = st.cycles.filter(function (c) {
        return c.id !== id;
      });
      break;
    }

    /* ---- 하루 기록(컨디션 + 메모) ----
       v1.3: save_log 는 '미래 일정·컨디션 메모'용으로 오늘 이후 날짜도 계속 허용한다.
       (생리 시작/종료만 future_date_not_allowed 로 막는다. 클라이언트 화면과 같은 기준) */
    case 'save_log': {
      var day = str_(p.date);
      if (!isYmd_(day)) return { ok: false, error: 'bad_date' };
      var list = [];
      var input = Array.isArray(p.symptoms) ? p.symptoms : [];
      for (var s1 = 0; s1 < input.length && list.length < 10; s1++) {
        var one = str_(input[s1]).slice(0, 16);
        if (one && list.indexOf(one) === -1) list.push(one);
      }
      var m = str_(p.memo).slice(0, 500).trim();
      if (!list.length && !m) delete st.logs[day];
      else st.logs[day] = { symptoms: list, memo: m, updated_at: now };
      break;
    }

    /* ---- 한 줄 배려 메모 ---- */
    case 'add_note': {
      var text = str_(p.text).slice(0, 140).trim();
      if (!text) return { ok: false, error: 'empty' };
      st.notes.unshift({
        id: str_(p.id) || uid_(),
        author: str_(p.author).slice(0, 20) || st.settings.names.a,
        text: text,
        created_at: now,
        updated_at: now
      });
      if (st.notes.length > MAX_NOTES) st.notes.length = MAX_NOTES;
      break;
    }

    case 'delete_note': {
      var nid = str_(p.id);
      if (!nid) return { ok: false, error: 'bad_request' };
      st.notes = st.notes.filter(function (n) {
        return n.id !== nid;
      });
      break;
    }

    /* ---- 설정 ---- */
    case 'save_settings': {
      if (p.avgCycle !== undefined)
        st.settings.avgCycle = clampInt_(p.avgCycle, CYCLE_MIN_DAYS, CYCLE_MAX_DAYS, st.settings.avgCycle);
      if (p.periodLength !== undefined)
        st.settings.periodLength = clampInt_(p.periodLength, 1, 14, st.settings.periodLength);
      if (p.appName !== undefined) {
        var an = str_(p.appName).trim().slice(0, 20);
        if (an) st.settings.appName = an;
      }
      if (p.names && typeof p.names === 'object') {
        if (str_(p.names.a)) st.settings.names.a = str_(p.names.a).slice(0, 12);
        if (str_(p.names.b)) st.settings.names.b = str_(p.names.b).slice(0, 12);
      }
      break;
    }

    /* ---- PIN (PIN 값 자체는 PIN_KEY 에 저장되므로 상태는 그대로) ---- */
    case 'set_pin': {
      var np = str_(p.new_pin);
      if (np && !/^\d{4}$/.test(np)) return { ok: false, error: 'bad_pin' };
      break;
    }

    /* ---- 기기 로컬 기록을 클라우드로 올리기 ----
       v1.4: 올리는 주기(cycles)에 오늘(KST) 이후 날짜가 하나라도 있으면 통째로 거부한다.
       예전 버전 기기에 남아 있던 미래 기록이 서버에 그대로 쌓이지 않게 하기 위해서다.
       (logs 는 '미래 일정 메모'용이므로 예전처럼 허용) */
    case 'import_state': {
      var incoming = normalizeState_(p.state);
      if (hasFutureCycle_(incoming.cycles)) return { ok: false, error: 'future_date_not_allowed' };
      return { ok: true, state: incoming };
    }

    default:
      return { ok: false, error: 'unknown_action' };
  }

  st.updated_at = now;
  return { ok: true, state: st };
}

/* ==========================================================================
 *  5. 유틸
 * ========================================================================== */

/* 서버의 '오늘' (KST). 기기가 보낸 날짜는 믿지 않고 서버 시계로만 판단한다. */
function todayKst_() {
  try {
    var s = Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd');
    if (isYmd_(s)) return s;
  } catch (e) {}
  // formatDate 를 못 쓰는 환경: UTC+9 로 계산
  var n = new Date(Date.now() + 9 * 60 * 60 * 1000);
  return n.getUTCFullYear() + '-' + pad2_(n.getUTCMonth() + 1) + '-' + pad2_(n.getUTCDate());
}

function pad2_(n) {
  return n < 10 ? '0' + n : '' + n;
}

/** 주기 목록에 오늘(KST) 이후 날짜가 하나라도 있는가 (v1.4 · import_state 검사) */
function hasFutureCycle_(cycles) {
  var today = todayKst_(); // 서버 시계 기준은 한 번만 읽는다
  var list = Array.isArray(cycles) ? cycles : [];
  for (var i = 0; i < list.length; i++) {
    var c = list[i];
    if (!c) continue;
    if (isYmd_(c.start) && c.start > today) return true;
    if (isYmd_(c.end) && c.end > today) return true;
  }
  return false;
}

/** 서버 오늘보다 뒤 날짜인가 (yyyy-mm-dd 문자열은 사전순 비교로 충분하다) */
function isFutureYmd_(s) {
  return isYmd_(s) && s > todayKst_();
}

function isYmd_(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  var p = s.split('-');
  var y = Number(p[0]);
  var mo = Number(p[1]);
  var d = Number(p[2]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return false;
  var dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
}

function clampInt_(v, lo, hi, dflt) {
  var n = Number(v);
  if (!isFinite(n)) return dflt;
  n = Math.round(n);
  if (n < lo) return lo;
  if (n > hi) return hi;
  return n;
}

function str_(v) {
  if (v === null || v === undefined) return '';
  return String(v);
}

function uid_() {
  try {
    return Utilities.getUuid().replace(/-/g, '').slice(0, 12);
  } catch (e) {
    return 'x' + Date.now().toString(36) + Math.floor(Math.random() * 1e6).toString(36);
  }
}
