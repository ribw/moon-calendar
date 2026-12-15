/* 달빛 노트 · Core(날짜·주기 계산) 자동 테스트
 * 실행: python3 tests/run_tests.py
 * 마지막 줄이 JSON.stringify(results) 라서 러너가 결과를 받아 갑니다.
 */
var results = [];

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
function no(c, msg) { if (c) throw new Error(msg || '거짓이어야 함'); }

function mkState(cycles, opts) {
  opts = opts || {};
  var settings = { avgCycle: 28, periodLength: 5, names: { a: 'A', b: 'B' } };
  Object.keys(opts.settings || {}).forEach(function (k) { settings[k] = opts.settings[k]; });
  return {
    cycles: (cycles || []).map(function (c, i) {
      return { id: 'c' + (i + 1), start: c[0], end: c[1] || null };
    }),
    logs: opts.logs || {},
    notes: opts.notes || [],
    settings: settings
  };
}

/* ==========================================================================
 *  1. 날짜 유틸
 * ========================================================================== */
t('isYmd: 정상/형식오류/없는 날짜', function () {
  yes(Core.isYmd('2026-12-15'));
  no(Core.isYmd('2026-2-5'));
  no(Core.isYmd('2026-13-01'));
  no(Core.isYmd('2026-00-10'));
  no(Core.isYmd('2026-02-31'));
  no(Core.isYmd(''));
  no(Core.isYmd(null));
  no(Core.isYmd(20261215));
});

t('isYmd: 윤년 2월 29일만 허용', function () {
  yes(Core.isYmd('2024-02-29'), '2024는 윤년');
  no(Core.isYmd('2026-02-29'), '2026은 평년');
  no(Core.isYmd('2100-02-29'), '2100은 윤년 아님');
  yes(Core.isYmd('2000-02-29'), '2000은 윤년');
});

t('addDays: 월 경계', function () {
  eq(Core.addDays('2026-11-30', 1), '2026-12-01');
  eq(Core.addDays('2026-12-01', -1), '2026-11-30');
  eq(Core.addDays('2026-01-31', 1), '2026-02-01');
  eq(Core.addDays('2026-04-30', 1), '2026-05-01');
});

t('addDays: 연 경계', function () {
  eq(Core.addDays('2026-12-31', 1), '2027-01-01');
  eq(Core.addDays('2027-01-01', -1), '2026-12-31');
  eq(Core.addDays('2026-12-31', 31), '2027-01-31');
});

t('addDays: 윤년 2월', function () {
  eq(Core.addDays('2024-02-28', 1), '2024-02-29');
  eq(Core.addDays('2024-02-29', 1), '2024-03-01');
  eq(Core.addDays('2026-02-28', 1), '2026-03-01');
});

t('diffDays: 부호와 크기', function () {
  eq(Core.diffDays('2026-12-01', '2026-12-29'), 28);
  eq(Core.diffDays('2026-12-29', '2026-12-01'), -28);
  eq(Core.diffDays('2026-12-15', '2026-12-15'), 0);
  eq(Core.diffDays('2025-12-20', '2026-01-17'), 28);
  eq(Core.diffDays('2024-02-28', '2024-03-01'), 2);
});

t('weekday: 요일 인덱스(일=0)', function () {
  eq(Core.weekday('2026-12-15'), 2, '2026-12-15는 화요일');
  eq(Core.weekday('2026-12-13'), 0);
  eq(Core.weekday('2026-12-19'), 6);
});

t('daysInMonth: 윤년/평년/31·30일', function () {
  eq(Core.daysInMonth('2026-02'), 28);
  eq(Core.daysInMonth('2024-02'), 29);
  eq(Core.daysInMonth('2100-02'), 28);
  eq(Core.daysInMonth('2026-12'), 31);
  eq(Core.daysInMonth('2026-04'), 30);
});

t('ymAdd: 이전/다음/여러 달', function () {
  eq(Core.ymAdd('2026-01', -1), '2025-12');
  eq(Core.ymAdd('2026-12', 1), '2027-01');
  eq(Core.ymAdd('2026-06', -14), '2025-04');
  eq(Core.ymAdd('2026-06', 18), '2027-12');
  eq(Core.ymAdd('2026-03', -3), '2025-12');
});

/* ==========================================================================
 *  2. 오늘 상태 계산(analyze)
 * ========================================================================== */
t('기록이 없으면 empty 상태', function () {
  var m = Core.analyze(Core.emptyState(), '2026-12-15');
  eq(m.status.kind, 'empty');
  eq(m.cycles.length, 0);
  eq(m.predictions.length, 0);
  eq(m.effCycle, 28, '설정값 사용');
});

t('생리 중: 3일차', function () {
  var m = Core.analyze(mkState([['2026-12-01']]), '2026-12-03');
  eq(m.status.kind, 'period');
  eq(m.status.day, 3);
  eq(m.onPeriod.start, '2026-12-01');
  eq(m.onPeriod.end, '2026-12-05', '종료 기록 없으면 기간만큼 예상');
  eq(m.onPeriod.estimated, true);
});

t('생리 첫날은 1일차', function () {
  var m = Core.analyze(mkState([['2026-12-01']]), '2026-12-01');
  eq(m.status.kind, 'period');
  eq(m.status.day, 1);
});

t('다음 생리 D-14 (28일 주기)', function () {
  var m = Core.analyze(mkState([['2026-12-01']]), '2026-12-15');
  eq(m.status.kind, 'waiting');
  eq(m.status.days, 14);
  eq(m.nextStart, '2026-12-29');
  eq(m.obsCycle, null, '주기 1회면 관측 불가');
  eq(m.effCycle, 28, '설정값');
});

t('배란일은 다음 생리 14일 전', function () {
  var m = Core.analyze(mkState([['2026-12-01']]), '2026-12-15');
  var info = Core.dayInfo(m, '2026-12-15');
  eq(info.ovulation, true, '12-29 - 14일 = 12-15');
  eq(info.fertile, true);
});

t('가임기 12/10~12/16 · 12/17은 가임기 외', function () {
  var m = Core.analyze(mkState([['2026-12-01']]), '2026-12-15');
  eq(Core.dayInfo(m, '2026-12-09').fertile, false);
  eq(Core.dayInfo(m, '2026-12-10').fertile, true);
  eq(Core.dayInfo(m, '2026-12-16').fertile, true);
  eq(Core.dayInfo(m, '2026-12-17').fertile, false);
  eq(Core.dayInfo(m, '2026-12-17').safe, true);
  eq(Core.dayInfo(m, '2026-12-14').ovulation, false);
});

t('예정일 당일은 expected(D+0)', function () {
  var m = Core.analyze(mkState([['2026-12-01']]), '2026-12-29');
  eq(m.status.kind, 'expected');
  eq(m.status.days, 0);
  eq(Core.dayInfo(m, '2026-12-29').period, 'expected');
  eq(Core.dayInfo(m, '2026-12-29').predicted, true);
});

t('예정일이 늦어지면 overdue(D+n)', function () {
  var m = Core.analyze(mkState([['2026-11-01']]), '2026-12-15');
  eq(m.status.kind, 'overdue');
  eq(m.status.days, 16, '11-29 예정 → 12-15는 16일 늦음');
});

t('예정일 이틀째는 expected(D+2)', function () {
  var m = Core.analyze(mkState([['2026-11-01']]), '2026-12-01');
  eq(m.status.kind, 'expected');
  eq(m.status.days, 2);
});

t('관측 주기 평균(28일)을 예측에 사용', function () {
  var m = Core.analyze(mkState([
    ['2026-10-01', '2026-10-05'],
    ['2026-10-29', '2026-11-02'],
    ['2026-11-26', '2026-11-30']
  ]), '2026-12-15');
  eq(m.obsCycle, 28);
  eq(m.effCycle, 28);
  eq(m.nextStart, '2026-12-24');
  eq(m.status.kind, 'waiting');
  eq(m.status.days, 9);
  eq(m.recentCount, 2);
});

t('관측 주기 평균(30일)이 설정값보다 우선', function () {
  var m = Core.analyze(mkState([
    ['2026-10-01'], ['2026-10-31'], ['2026-11-30']
  ], { settings: { avgCycle: 28 } }), '2026-12-02');
  eq(m.obsCycle, 30, '10-01→10-31 = 30, 10-31→11-30 = 30');
  eq(m.effCycle, 30);
  eq(m.nextStart, '2026-12-30');
});

t('이상치 주기(21일 미만·45일 초과)는 평균에서 제외', function () {
  var m = Core.analyze(mkState([
    ['2026-01-01'], ['2026-01-10'], ['2026-02-07'], ['2026-06-01']
  ]), '2026-06-10');
  eq(m.obsCycle, 28, '9일·114일은 무시 → 28일');
});

t('주기 평균은 21일·45일 경계를 포함하고 그 밖은 버린다', function () {
  // 20일 · 28일 · 46일 → 28일만 남는다
  var m = Core.analyze(mkState([
    ['2026-01-01'], ['2026-01-21'], ['2026-02-18'], ['2026-04-05']
  ]), '2026-04-10');
  eq(Core.diffDays('2026-01-01', '2026-01-21'), 20, '첫 간격 20일');
  eq(Core.diffDays('2026-02-18', '2026-04-05'), 46, '셋째 간격 46일');
  eq(m.obsCycle, 28, '20·46일은 제외');
  eq(m.recentCount, 1);

  // 21일 · 45일은 그대로 인정한다
  var m2 = Core.analyze(mkState([
    ['2026-01-01'], ['2026-01-22'], ['2026-03-08']
  ]), '2026-03-10');
  eq(Core.diffDays('2026-01-01', '2026-01-22'), 21, '첫 간격 21일');
  eq(Core.diffDays('2026-01-22', '2026-03-08'), 45, '둘째 간격 45일');
  eq(m2.obsCycle, 33, '(21+45)/2 = 33');
  eq(m2.recentCount, 2);
});

t('평균 생리 기간 계산', function () {
  var m = Core.analyze(mkState([
    ['2026-10-29', '2026-11-01'],
    ['2026-11-26', '2026-11-30']
  ]), '2026-12-15');
  eq(m.obsPeriod, 5, '(4+5)/2 = 4.5 → 반올림 5');
});

t('종료 미기록이 오래되면 unclosed 표시', function () {
  var m = Core.analyze(mkState([['2026-12-01']]), '2026-12-15');
  eq(m.unclosed.start, '2026-12-01');
  eq(m.onPeriod, null, '예상 기간이 지나면 생리 중 아님');
});

t('월 경계를 넘는 생리(1/30~2/3)', function () {
  var m = Core.analyze(mkState([['2026-01-30']]), '2026-02-01');
  eq(m.status.kind, 'period');
  eq(m.status.day, 3);
  eq(m.onPeriod.end, '2026-02-03');
  eq(Core.dayInfo(m, '2026-02-02').period, 'actual');
});

t('윤년 경계 생리(2024-02-26~03-01)', function () {
  var m = Core.analyze(mkState([['2024-02-26']]), '2024-02-29');
  eq(m.status.kind, 'period');
  eq(m.status.day, 4);
  eq(m.onPeriod.end, '2024-03-01');
});

t('예측은 최소 12회 이상 생성', function () {
  var m = Core.analyze(mkState([['2026-12-01']]), '2026-12-02');
  yes(m.predictions.length >= 12, '예측 개수 ' + m.predictions.length);
  eq(m.predictions[0].start, '2026-12-29');
  eq(m.predictions[1].start, '2027-01-26');
});

t('정렬되지 않은 입력도 오름차순으로 정리', function () {
  var m = Core.analyze(mkState([['2026-11-26'], ['2026-10-01'], ['2026-10-29']]), '2026-12-15');
  eq(m.cycles[0].start, '2026-10-01');
  eq(m.cycles[2].start, '2026-11-26');
});

t('오래 미기록(3년 전 마지막 기록)이어도 오늘 기준 예측이 나온다', function () {
  var m = Core.analyze(mkState([['2023-11-01']]), '2026-12-15');
  yes(m.predictions.length > 0, '예측 개수 ' + m.predictions.length);
  yes(m.nextStart && Core.toNum(m.nextStart) > Core.toNum('2026-12-15'), '다음 예정일이 미래: ' + m.nextStart);
  no(m.status.kind === 'empty', '상태가 empty 가 아님');
});

t('미래 날짜를 기록해도 계산이 깨지지 않음', function () {
  var m = Core.analyze(mkState([['2027-06-01']]), '2026-12-15');
  yes(m.status.kind === 'waiting' || m.status.kind === 'empty', '예외 없이 상태 산출: ' + m.status.kind);
});

/* ==========================================================================
 *  3. 상태 변경(apply)
 * ========================================================================== */
t('add_cycle: 같은 시작일은 중복 생성하지 않음', function () {
  var r1 = Core.apply(Core.emptyState(), 'add_cycle', { start: '2026-12-01' });
  var r2 = Core.apply(r1.state, 'add_cycle', { start: '2026-12-01' });
  eq(r2.state.cycles.length, 1);
  eq(r2.state.cycles[0].start, '2026-12-01');
});

t('add_cycle: 없는 날짜는 거부', function () {
  var r = Core.apply(Core.emptyState(), 'add_cycle', { start: '2026-02-31' });
  eq(r.ok, false);
  eq(r.error, 'bad_date');
});

t('add_cycle: 시작+종료를 함께 기록', function () {
  var r = Core.apply(Core.emptyState(), 'add_cycle', { start: '2026-12-01', end: '2026-12-05' });
  eq(r.state.cycles[0].end, '2026-12-05');
});

t('end_cycle: 시작일보다 앞선 종료일은 시작일로 보정', function () {
  var s = Core.apply(Core.emptyState(), 'add_cycle', { start: '2026-12-01' }).state;
  var id = s.cycles[0].id;
  var r = Core.apply(s, 'end_cycle', { id: id, date: '2026-11-20' });
  eq(r.ok, true);
  eq(r.state.cycles[0].end, '2026-12-01');
});

t('end_cycle: 시작 전 날짜만 있으면 no_cycle', function () {
  var s = Core.apply(Core.emptyState(), 'add_cycle', { start: '2026-12-01' }).state;
  var r = Core.apply(s, 'end_cycle', { date: '2026-11-20' });
  eq(r.ok, false);
  eq(r.error, 'no_cycle');
});

t('end_cycle: 해당 날짜가 속한 주기를 종료', function () {
  var s = mkState([['2026-10-01'], ['2026-11-01']]);
  var r = Core.apply(s, 'end_cycle', { date: '2026-11-03' });
  var target = null;
  r.state.cycles.forEach(function (c) { if (c.start === '2026-11-01') target = c; });
  eq(target.end, '2026-11-03');
});

t('end_cycle: 기록이 없으면 오류', function () {
  var r = Core.apply(Core.emptyState(), 'end_cycle', { date: '2026-12-03' });
  eq(r.ok, false);
  eq(r.error, 'no_cycle');
});

t('delete_cycle: 해당 id만 삭제', function () {
  var s = mkState([['2026-10-01'], ['2026-11-01']]);
  var r = Core.apply(s, 'delete_cycle', { id: 'c1' });
  eq(r.state.cycles.length, 1);
  eq(r.state.cycles[0].start, '2026-11-01');
});

t('save_log: 컨디션 중복 제거 · 최대 10개', function () {
  var many = ['복통', '복통', '두통', '피로', '붓기', '요통', '예민', '기분 좋음', '단 거 당김', '식욕 증가', '불면', '메스꺼움'];
  var r = Core.apply(Core.emptyState(), 'save_log', { date: '2026-12-03', symptoms: many, memo: ' 메모 ' });
  var log = r.state.logs['2026-12-03'];
  eq(log.symptoms.length, 10);
  eq(log.symptoms[0], '복통');
  eq(log.symptoms[1], '두통', '중복 제거');
  eq(log.memo, '메모', '앞뒤 공백 제거');
});

t('save_log: 빈 기록은 삭제', function () {
  var s = Core.apply(Core.emptyState(), 'save_log', { date: '2026-12-03', symptoms: ['복통'], memo: '' }).state;
  yes(s.logs['2026-12-03']);
  var r = Core.apply(s, 'save_log', { date: '2026-12-03', symptoms: [], memo: '' });
  eq(r.state.logs['2026-12-03'], undefined);
});

t('save_log: 메모 500자 제한', function () {
  var long = new Array(600).join('가');
  var r = Core.apply(Core.emptyState(), 'save_log', { date: '2026-12-03', symptoms: [], memo: long });
  eq(r.state.logs['2026-12-03'].memo.length, 500);
});

t('add_note: 빈 메모 거부 · 공백 정리', function () {
  var bad = Core.apply(Core.emptyState(), 'add_note', { text: '   ' });
  eq(bad.ok, false);
  var r = Core.apply(Core.emptyState(), 'add_note', { text: '  핫팩 챙겨갈게!  ', author: 'B' });
  eq(r.state.notes[0].text, '핫팩 챙겨갈게!');
  eq(r.state.notes[0].author, 'B');
});

t('add_note: 기본 작성자는 첫 번째 이름', function () {
  var r = Core.apply(Core.emptyState(), 'add_note', { text: '안녕' });
  eq(r.state.notes[0].author, Core.DEF_NAMES.a, '기본 이름(중립값) 사용');
  eq(Core.emptyState().settings.names.a, '파트너 A');
  eq(Core.emptyState().settings.names.b, '파트너 B');
});

t('delete_note: 해당 id만 삭제', function () {
  var s = Core.apply(Core.emptyState(), 'add_note', { text: '하나' }).state;
  s = Core.apply(s, 'add_note', { text: '둘' }).state;
  eq(s.notes.length, 2);
  var r = Core.apply(s, 'delete_note', { id: s.notes[0].id });
  eq(r.state.notes.length, 1);
});

t('save_settings: 범위를 벗어난 값은 보정', function () {
  var r = Core.apply(Core.emptyState(), 'save_settings', { avgCycle: 10, periodLength: 0 });
  eq(r.state.settings.avgCycle, Core.CYCLE_MIN, '21일 미만은 21일로');
  eq(r.state.settings.avgCycle, 21);
  eq(r.state.settings.periodLength, 1);
  var r2 = Core.apply(Core.emptyState(), 'save_settings', { avgCycle: 99, periodLength: 30 });
  eq(r2.state.settings.avgCycle, Core.CYCLE_MAX, '45일 초과는 45일로');
  eq(r2.state.settings.avgCycle, 45);
  eq(r2.state.settings.periodLength, 14);
});

t('save_settings: 이름 변경', function () {
  var r = Core.apply(Core.emptyState(), 'save_settings', { names: { a: 'A', b: 'B' } });
  eq(r.state.settings.names.a, 'A');
  eq(r.state.settings.names.b, 'B');
});

t('set_pin: 4자리만 허용 · 해제', function () {
  var bad = Core.apply(Core.emptyState(), 'set_pin', { new_pin: '12' });
  eq(bad.ok, false);
  eq(bad.error, 'bad_pin');
  var r = Core.apply(Core.emptyState(), 'set_pin', { new_pin: '1234' });
  eq(r.state.settings.pin, '1234');
  var r2 = Core.apply(r.state, 'set_pin', { new_pin: '' });
  eq(r2.state.settings.pin, undefined, '해제됨');
});

t('알 수 없는 action 은 오류', function () {
  var r = Core.apply(Core.emptyState(), 'hack', {});
  eq(r.ok, false);
  eq(r.error, 'unknown_action');
});

t('import_state: 새 상태로 교체', function () {
  var src = mkState([['2026-11-01', '2026-11-05']], { logs: { '2026-11-02': { symptoms: ['복통'], memo: '아팠음' } } });
  var r = Core.apply(Core.emptyState(), 'import_state', { state: src });
  eq(r.state.cycles.length, 1);
  eq(r.state.logs['2026-11-02'].memo, '아팠음');
});

/* v1.4 · 올리는 주기에 미래 날짜가 섮여 있으면 통째로 거부 (서버와 같은 규칙) */
t('import_state: 미래 시작일·종료일은 future_date_not_allowed', function () {
  var fut = Core.addDays(Core.todayYmd(), 2);
  var a = Core.apply(Core.emptyState(), 'import_state', { state: { cycles: [{ start: fut }] } });
  eq(a.ok, false);
  eq(a.error, 'future_date_not_allowed');
  var b = Core.apply(Core.emptyState(), 'import_state', {
    state: { cycles: [{ start: '2026-01-01', end: fut }] }
  });
  eq(b.ok, false);
  eq(b.error, 'future_date_not_allowed', '미래 종료일도 거부');
  var ok = Core.apply(Core.emptyState(), 'import_state', {
    state: { cycles: [{ start: '2026-01-01', end: '2026-01-05' }] }
  });
  eq(ok.ok, true, '지난 주기는 허용');
  eq(ok.state.cycles.length, 1);
});

t('import_state: 미래 일정 메모(logs)는 계속 허용', function () {
  var fut = Core.addDays(Core.todayYmd(), 3);
  var logs = {};
  logs[fut] = { symptoms: ['두통'], memo: '병원 예약' };
  var r = Core.apply(Core.emptyState(), 'import_state', {
    state: { cycles: [{ start: '2026-01-01' }], logs: logs }
  });
  eq(r.ok, true);
  eq(r.state.logs[fut].memo, '병원 예약');
});

t('import_state: 기준일(today)을 넘겨도 같은 규칙으로 거부', function () {
  var r = Core.apply(Core.emptyState(), 'import_state', {
    today: '2026-12-15',
    state: { cycles: [{ start: '2026-12-16' }] }
  });
  eq(r.error, 'future_date_not_allowed');
  var ok = Core.apply(Core.emptyState(), 'import_state', {
    today: '2026-12-15',
    state: { cycles: [{ start: '2026-12-15' }] }
  });
  eq(ok.ok, true, '기준일 당일은 허용');
});

/* ==========================================================================
 *  4. 정규화
 * ========================================================================== */
t('normalize: 잘못된 날짜·중복·역전된 종료일 정리', function () {
  var n = Core.normalize({
    cycles: [
      { start: '2026-12-05' },
      { start: '2026-12-01' },
      { start: 'bad' },
      { start: '2026-12-01', end: '2026-11-20' }
    ]
  });
  eq(n.cycles.length, 2);
  eq(n.cycles[0].start, '2026-12-01');
  eq(n.cycles[0].end, null, '종료일이 시작일보다 앞이면 버림');
  eq(n.cycles[1].start, '2026-12-05');
});

t('normalize: 로그·메모 검증', function () {
  var n = Core.normalize({
    logs: {
      '2026-12-01': { symptoms: ['복통', '복통'], memo: '  ' },
      'xx': { symptoms: ['두통'] },
      '2026-12-02': { symptoms: [], memo: '' }
    },
    notes: [
      { text: '   ' },
      { text: '먼저', created_at: '2026-12-01T00:00:00.000Z' },
      { text: '나중', created_at: '2026-12-02T00:00:00.000Z' }
    ]
  });
  eq(Object.keys(n.logs).length, 1);
  eq(n.logs['2026-12-01'].symptoms.length, 1);
  eq(n.notes.length, 2);
  eq(n.notes[0].text, '나중', '최신 메모가 먼저');
});

t('normalize: 설정 기본값과 PIN 보존', function () {
  var n = Core.normalize({ settings: { pin: '1234' } });
  eq(n.settings.avgCycle, 28);
  eq(n.settings.periodLength, 5);
  eq(n.settings.pin, '1234');
  var n2 = Core.normalize({ settings: { pin: 'abcd' } });
  eq(n2.settings.pin, undefined, '숫자 4자리가 아니면 버림');
});

/* ==========================================================================
 *  5. 연속 시나리오 (여러 달 기록 후 오늘)
 * ========================================================================== */
t('시나리오: 3개월 기록 후 예측·통계 일관성', function () {
  var s = Core.emptyState();
  var adds = [
    ['2026-09-03', '2026-09-07'],
    ['2026-10-01', '2026-10-05'],
    ['2026-10-29', '2026-11-02'],
    ['2026-11-26', '2026-11-30']
  ];
  adds.forEach(function (a) {
    var r = Core.apply(s, 'add_cycle', { start: a[0], end: a[1] });
    yes(r.ok);
    s = r.state;
  });
  var m = Core.analyze(s, '2026-12-15');
  eq(m.cycles.length, 4);
  eq(m.obsCycle, 28, '28·28·28');
  eq(m.obsPeriod, 5);
  eq(m.nextStart, '2026-12-24');
  eq(m.status.days, 9);
  var future = Core.dayInfo(m, '2026-12-25');
  eq(future.period, 'expected', '예정일 표시');
  var ovu = Core.dayInfo(m, '2026-12-10');
  eq(ovu.ovulation, true, '12-24 - 14 = 12-10');
});

t('시나리오: 기록 전부 삭제하면 empty 로 복귀', function () {
  var s = Core.apply(Core.emptyState(), 'add_cycle', { start: '2026-12-01' }).state;
  s = Core.apply(s, 'delete_cycle', { id: s.cycles[0].id }).state;
  var m = Core.analyze(s, '2026-12-15');
  eq(m.status.kind, 'empty');
});

/* ==========================================================================
 *  6. 2차 패치: rev · 항목 시각 · 변동폭 · 도우미
 * ========================================================================== */
t('normalize: rev 와 항목 updated_at 을 보존한다', function () {
  var n = Core.normalize({
    rev: 7,
    cycles: [{ id: 'a', start: '2026-12-01', created_at: '2026-12-01T00:00:00.000Z', updated_at: '2026-12-02T00:00:00.000Z' }],
    notes: [{ text: '안녕', created_at: '2026-12-01T00:00:00.000Z', updated_at: '2026-12-03T00:00:00.000Z' }],
    logs: { '2026-12-01': { symptoms: ['복통'], updated_at: '2026-12-01T10:00:00.000Z' } }
  });
  eq(n.rev, 7);
  eq(n.cycles[0].updated_at, '2026-12-02T00:00:00.000Z');
  eq(n.notes[0].updated_at, '2026-12-03T00:00:00.000Z');
  eq(n.logs['2026-12-01'].updated_at, '2026-12-01T10:00:00.000Z');
});

t('normalize: rev 는 0 이상 정수로 보정', function () {
  eq(Core.normalize({}).rev, 0);
  eq(Core.normalize({ rev: -5 }).rev, 0);
  eq(Core.normalize({ rev: 3.9 }).rev, 3);
  eq(Core.normalize({ rev: 'x' }).rev, 0);
  eq(Core.normalize({ rev: '12' }).rev, 12);
});

t('normalize: 항목 updated_at 이 없으면 created_at 으로 보충', function () {
  var n = Core.normalize({
    cycles: [{ start: '2026-12-01', created_at: '2026-12-01T05:00:00.000Z' }],
    notes: [{ text: '안녕', created_at: '2026-12-02T05:00:00.000Z' }]
  });
  eq(n.cycles[0].updated_at, '2026-12-01T05:00:00.000Z');
  eq(n.notes[0].updated_at, '2026-12-02T05:00:00.000Z');
  eq(Core.normalize({ cycles: [{ start: '2026-12-01' }] }).cycles[0].updated_at, '', '없으면 빈 문자열(값이 흔들리지 않게)');
});

t('normalize: 앱 표시 이름 기본값은 중립 이름', function () {
  eq(Core.normalize({}).settings.appName, '달빛 노트');
  eq(Core.normalize({ settings: { appName: '   ' } }).settings.appName, '달빛 노트');
  eq(Core.normalize({ settings: { appName: '우리 노트' } }).settings.appName, '우리 노트');
  eq(Core.normalize({ settings: { appName: '가나다라마바사아자차카타파하가나다라마바사' } }).settings.appName.length, 20, '20자 제한');
});

t('변동폭: 규칙적인 주기는 불규칙이 아니다', function () {
  var m = Core.analyze(mkState([
    ['2026-09-01'], ['2026-09-29'], ['2026-10-27'], ['2026-11-24']
  ]), '2026-12-15');
  eq(m.minCycle, 28);
  eq(m.maxCycle, 28);
  eq(m.cycleSpread, 0);
  eq(m.irregular, false);
  eq(m.recentCount, 3);
});

t('변동폭: 최단~최장 차이가 7일 이상이면 불규칙', function () {
  var m = Core.analyze(mkState([
    ['2026-09-01'], ['2026-09-25'], ['2026-10-31'], ['2026-11-27']
  ]), '2026-12-15');
  // 간격 24 · 36 · 27
  eq(m.minCycle, 24);
  eq(m.maxCycle, 36);
  eq(m.cycleSpread, 12);
  eq(m.irregular, true);
});

t('변동폭: 표본이 1개면 불규칙 판정하지 않는다', function () {
  var m = Core.analyze(mkState([['2026-11-01'], ['2026-12-01']]), '2026-12-15');
  eq(m.recentCount, 1);
  eq(m.cycleSpread, 0);
  eq(m.irregular, false);
  eq(Core.analyze(Core.emptyState(), '2026-12-15').cycleSpread, null, '기록 없으면 null');
});

t('usage: 저장 용량 계산(100KB 기준)', function () {
  var u = Core.usage({});
  eq(u.limitKb, 100);
  eq(u.kb, 0);
  var big = Core.usage({ notes: new Array(3000).join('가') });
  yes(big.kb > 0 && big.kb < 100, 'kb ' + big.kb);
  yes(big.percent > 0 && big.percent <= 100, 'percent ' + big.percent);
  eq(Core.usage({ notes: new Array(200000).join('가') }).percent, 100, '100% 상한');
});

t('shouldRelock: 3분 경계', function () {
  var base = 1000000000;
  eq(Core.shouldRelock(0), false, '기록 없음');
  eq(Core.shouldRelock(undefined), false);
  eq(Core.shouldRelock(base, base + 60000), false, '1분');
  eq(Core.shouldRelock(base, base + 3 * 60000 - 1), false, '3분 직전');
  eq(Core.shouldRelock(base, base + 3 * 60000), true, '3분');
  eq(Core.shouldRelock(base, base + 30 * 60000), true, '30분');
  eq(Core.RELOCK_MS, 180000);
});

t('hashPin: 평문 없이 같은 입력은 같은 해시', function () {
  var a = Core.hashPin('1234', 'salt1');
  eq(a, Core.hashPin('1234', 'salt1'));
  eq(a.length, 16);
  yes(/^[0-9a-f]{16}$/.test(a), 'hex 16자: ' + a);
  yes(a.indexOf('1234') < 0, 'PIN 문자열이 그대로 들어 있지 않다');
  yes(Core.hashPin('1234', 'salt2') !== a, 'salt 가 다르면 달라진다');
  yes(Core.hashPin('1235', 'salt1') !== a, 'PIN 이 다르면 달라진다');
});

t('apply: 항목에 updated_at 을 남긴다', function () {
  var r = Core.apply(Core.emptyState(), 'add_cycle', { start: '2026-12-01' });
  yes(/^\d{4}-\d{2}-\d{2}T/.test(r.state.cycles[0].updated_at), '주기');
  var r2 = Core.apply(r.state, 'add_note', { text: '안녕' });
  yes(/T/.test(r2.state.notes[0].updated_at), '메모');
  var r3 = Core.apply(r2.state, 'save_log', { date: '2026-12-02', memo: '메모' });
  yes(/T/.test(r3.state.logs['2026-12-02'].updated_at), '로그');
  var r4 = Core.apply(r3.state, 'end_cycle', { date: '2026-12-04' });
  yes(/T/.test(r4.state.cycles[0].updated_at), '종료일 변경 시 갱신');
});

t('apply: rev 는 서버가 정한다 (클라이언트가 올리지 않음)', function () {
  var s = Core.normalize({ rev: 4, cycles: [] });
  eq(Core.apply(s, 'add_cycle', { start: '2026-12-01' }).state.rev, 4);
  eq(Core.apply(s, 'save_settings', { avgCycle: 30 }).state.rev, 4);
});

t('save_settings: 앱 표시 이름 변경', function () {
  eq(Core.apply(Core.emptyState(), 'save_settings', { appName: '우리 노트' }).state.settings.appName, '우리 노트');
  eq(Core.apply(Core.emptyState(), 'save_settings', { appName: '   ' }).state.settings.appName, '달빛 노트', '빈 값은 무시');
});

JSON.stringify(results);
