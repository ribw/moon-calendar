#!/usr/bin/env python3
"""달빛 노트 · 자동 검증 러너

QuickJS(Python 패키지 `quickjs`)로 브라우저 없이 다음을 검사합니다.
  1) index.html 인라인 스크립트 / apps_script.gs 전체 문법(파싱) 검사
  2) Core(날짜·주기 계산) 단위 테스트      -> tests/core.test.js
  3) Apps Script 서버 로직 테스트(목킹)    -> tests/server.test.js
  4) DOM 스모크 테스트                     -> tests/dom_smoke.test.js
  5) DOM 비동기(클라우드) 테스트           -> tests/dom_async.test.js
  6) 정적 검사(탭 제목·매니페스트 중립성, 면책 문구, 캐시 버전)

사용:  python3 tests/run_tests.py
종료 코드 0 = 모두 통과
"""
import json
import pathlib
import re
import sys

try:
    import quickjs
except ImportError:
    print("quickjs 패키지가 필요합니다:  pip install quickjs")
    sys.exit(2)

ROOT = pathlib.Path(__file__).resolve().parents[1]


def read(path: pathlib.Path) -> str:
    return path.read_text(encoding="utf-8")


def syntax_check(ctx, source: str, label: str) -> bool:
    """new Function(src) 로 파싱만 검사 (실행하지 않음)."""
    js = (
        "(function(){ try { new Function(%s); return 'ok'; } "
        "catch (e) { return 'ERR: ' + e.name + ' · ' + e.message; } })()"
        % json.dumps(source)
    )
    res = ctx.eval(js)
    if res != "ok":
        print(f"✗ {label} 문법 오류\n    {res}")
        return False
    print(f"✓ {label} 문법 OK ({len(source):,}자)")
    return True


def drain(ctx, rounds: int = 500) -> None:
    """Promise 마이크로태스크를 모두 비운다 (quickjs 는 eval 만으로는 돌리지 않음)."""
    for _ in range(rounds):
        try:
            if not ctx.execute_pending_job():
                return
        except Exception:
            return


def report(results, label: str) -> bool:
    failed = [r for r in results if not r["ok"]]
    for r in results:
        if r["ok"]:
            print(f"  ✓ {r['name']}")
        else:
            print(f"  ✗ {r['name']}\n      {r.get('err')}")
    print(f"\n{label}: {len(results) - len(failed)}/{len(results)} 통과\n")
    return not failed


SENSITIVE = ["생리", "생리통", "가임", "배란", "주기"]
# 공개 코드에 남으면 안 되는 실제 이름 (검사 스크립트 자체에 글자가 남지 않도록 유니코드로 둔다)
REAL_NAMES = ["\uac00\ud604", "\uad00\ud6c8", "\uae40\uad00\ud6c8"]
# 화면·문서에서 쓰지 않기로 한 표현 (피임 가능일로 오해될 수 있음) — v1.3
FORBIDDEN_UI = ["\uc548\uc804\uae30"]  # 피임 판단처럼 읽히는 예전 화면 문구 (v1.3)


def name_leak_checks(ok_check) -> None:
    """공개 코드·문서에 실제 이름이 한 글자도 남지 않았는지 (v1.2)."""
    targets = [
        ROOT / "index.html",
        ROOT / "apps_script.gs",
        ROOT / "README_SETUP.md",
        ROOT / "manifest.json",
        ROOT / "sw.js",
    ]
    targets += sorted((ROOT / "tests").glob("*.js"))
    targets.append(ROOT / "tests" / "run_tests.py")
    hits = []
    for f in targets:
        body = read(f)
        for n in REAL_NAMES:
            if n in body:
                hits.append(f"{f.name}({n})")
    ok_check(not hits, "공개 코드·문서·테스트에 실명이 없다", ", ".join(sorted(set(hits))))


def get_pin_leak_checks(ok_check) -> None:
    """PIN 이 GET URL 파라미터로 새 나가지 않는지 (v1.2)."""
    html = read(ROOT / "index.html")
    gs = read(ROOT / "apps_script.gs")

    # 1) 클라이언트: 주소를 만드는 코드에 pin= 이 없어야 한다
    built = re.findall(r"[?&]pin=|[\"']pin=", html)
    ok_check(not built, "index.html 이 PIN 을 URL 파라미터로 만들지 않는다", str(built))
    ok_check("action: 'auth'" in html, "index.html 이 PIN 확인을 POST(auth)로 보낸다")
    ok_check("action: 'get_state'" in html, "index.html 이 첫 조회를 POST(get_state)로 보낸다")
    # 2) GET 주소 조립은 토큰만 싣는 함수 하나를 거친다
    ok_check("tokenQuery" in html and "authQuery" not in html, "GET 주소에는 토큰만 실린다(tokenQuery)")

    # 3) 서버: doGet 이 pin 쿼리를 읽지 않아야 한다
    dg = re.search(r"function doGet\(e\)\s*\{(.*?)\n\}", gs, re.S)
    body = dg.group(1) if dg else ""
    ok_check(dg is not None and ".pin" not in body, "doGet 은 pin 쿼리를 읽지 않는다", body[:200])
    ok_check("readAction === 'auth'" in gs, "서버가 POST action:'auth' 를 처리한다")
    ok_check("readAction === 'get_state'" in gs, "서버가 POST action:'get_state' 를 처리한다")
    ok_check("function resetPinLock" in gs, "관리자용 resetPinLock() 유틸이 있다")

    # 4) 화면: 달력 '오늘' 버튼이 줄바꿈되지 않도록 한 줄 스타일
    ok_check(
        re.search(r"\.cal-nav\s+#calToday\s*\{[^}]*white-space:\s*nowrap[^}]*\}", html) is not None,
        "'오늘' 버튼에 white-space: nowrap 적용",
    )


def v13_checks(ok_check) -> None:
    """v1.3 (비서단 검수 반영) 정적 확인."""
    html = read(ROOT / "index.html")
    gs = read(ROOT / "apps_script.gs")
    sw = read(ROOT / "sw.js")
    readme = read(ROOT / "README_SETUP.md")

    # 1) 금지 문구(FORBIDDEN_UI)가 화면·문서·테스트 어디에도 남지 않는다
    targets = [
        ROOT / "index.html", ROOT / "apps_script.gs", ROOT / "README_SETUP.md",
        ROOT / "manifest.json", ROOT / "sw.js", ROOT / "tests" / "run_tests.py",
    ]
    targets += sorted((ROOT / "tests").glob("*.js"))
    hits = [f.name for f in targets if any(w in read(f) for w in FORBIDDEN_UI)]
    ok_check(not hits, "금지 문구(%s)가 화면·문서·테스트에 없다" % "/".join(FORBIDDEN_UI), ", ".join(hits))
    ok_check("가임기 외" in html, "가임기 밖 날짜를 '가임기 외'로 안내한다")

    # 2) 평균 주기 유효 범위가 21~45일로 통일 (클라이언트 = 서버)
    ok_check(re.search(r"var CYCLE_MIN = 21;", html) is not None and
             re.search(r"var CYCLE_MAX = 45;", html) is not None,
             "index.html 주기 유효 범위 21~45일")
    ok_check(re.search(r"var CYCLE_MIN_DAYS = 21;", gs) is not None and
             re.search(r"var CYCLE_MAX_DAYS = 45;", gs) is not None,
             "apps_script.gs 주기 유효 범위 21~45일")
    ok_check(re.search(r"d >= CYCLE_MIN && d <= CYCLE_MAX", html) is not None,
             "평균 주기 계산이 21~45일만 사용")
    ok_check("d >= 15 && d <= 70" not in html, "예전 15~70일 필터가 남아 있지 않다")
    for label, body in (("index.html", html), ("apps_script.gs", gs)):
        ok_check("18, 60" not in body and "18,60" not in body, f"{label} 에 예전 18~60 범위가 없다")

    # 3) 락 fail-closed · PIN 직렬화
    ok_check("function busyBody_" in gs and "error: 'busy'" in gs, "서버가 busy(503) 응답을 만든다")
    ok_check("if (!lock) return out_(busyBody_(), '')" in gs, "락을 못 잡으면 즉시 busy 로 중단(fail-closed)")
    ok_check("function handlePost_" in gs and "function authGate_" in gs,
             "PIN 확인·실패 횟수가 락 안(authGate_)에서 처리된다")
    ok_check("lock = null; // 락을 못 잡아도 저장은 계속 진행" not in gs, "예전 fail-open 주석이 남아 있지 않다")

    # 4) import_state 도 baseRev 검사 / 미래 날짜 / 손상 보호
    ok_check("!isImportAction_" not in gs, "import_state 만 baseRev 검사를 건너뛰지 않는다")
    ok_check("future_date_not_allowed" in gs and "future_date_not_allowed" in html,
             "미래 날짜 거부 코드가 클라이언트·서버에 있다")
    ok_check("function todayKst_" in gs and "Asia/Seoul" in gs, "서버 오늘은 KST 기준(todayKst_)")
    ok_check("clientToday" not in gs, "클라이언트가 보낸 날짜(clientToday)를 믿지 않는다")
    ok_check("state_corrupted" in gs, "읽기 실패 시 state_corrupted 로 알린다")
    ok_check("function restoreStateFromBackup" in gs and "restoreStateFromBackup" in readme,
             "손상 시 백업 JSON 복원 유틸(restoreStateFromBackup)")
    ok_check(re.search(r"var CHUNK_SIZE = 2500;", gs) is not None, "CHUNK_SIZE 2,500자")

    # 5) 버전 (v1.6에서 올림)
    ok_check("dalbit-v1.6.0" in sw, "서비스워커 캐시 dalbit-v1.6.0")
    ok_check("달빛 노트 v1.6" in html, "앱 하단 버전 v1.6")
    ok_check("v1.6" in readme.split("\n")[5] if len(readme.split("\n")) > 5 else False,
             "README 머리말 v1.6", readme.split("\n")[5] if len(readme.split("\n")) > 5 else "")


def v14_checks(ok_check) -> None:
    """v1.4 (최종 검수 2건) 정적 확인 — import_state 미래일 차단 · 복원 락/rev 보호."""
    html = read(ROOT / "index.html")
    gs = read(ROOT / "apps_script.gs")

    # 1) import_state 미래 생리일 차단 — 서버와 클라이언트가 같은 규칙
    ok_check("function hasFutureCycle_" in gs, "서버에 hasFutureCycle_ 검사기가 있다")
    ok_check("function hasFutureCycle" in html, "클라이언트 Core 에도 같은 검사기가 있다")
    ok_check(
        "if (hasFutureCycle_(incoming.cycles)) return { ok: false, error: 'future_date_not_allowed' };" in gs,
        "서버 import_state 가 미래 생리일을 future_date_not_allowed 로 거부",
    )
    ok_check(
        "if (hasFutureCycle(incoming.cycles, today)) return { ok: false, error: 'future_date_not_allowed' };" in html,
        "클라이언트 import_state 도 같은 코드로 거부",
    )

    # 2) restoreStateFromBackup — 락(10초) + rev 단조 증가
    rest = re.search(r"function restoreStateFromBackup\(\)\s*\{(.*?)\n\}", gs, re.S)
    body = rest.group(1) if rest else ""
    ok_check(rest is not None, "restoreStateFromBackup 함수를 찾았다")
    ok_check("LockService.getScriptLock()" in body, "복원이 ScriptLock 을 잡는다")
    ok_check("lock.waitLock(10000)" in body, "복원 락 대기 10초")
    ok_check("lock.releaseLock()" in body and "finally" in body, "복원 락을 finally 에서 돌려준다")
    ok_check("복원을 시작하지 못했습니다" in body, "락을 못 잡으면 복원하지 않고 예외")
    ok_check("Math.max(curRev, backupRev) + 1" in body, "복원 rev = max(지금, 백업) + 1")
    ok_check("function currentRev_" in gs, "현재 rev 를 읽는 currentRev_ 가 있다")
    ok_check("var REV_KEY = 'dalbit_rev_v1'" in gs and "props.setProperty(REV_KEY" in gs,
             "마지막 rev 를 dalbit_rev_v1 키에 따로 남긴다")

    # 3) 버전 표기
    ok_check("·  v1.4" in gs, "apps_script.gs 헤더 v1.4")
    ok_check("달빛 노트 백엔드 점검 (v1.4)" in gs, "setupCheck 점검 문구 v1.4")


def v15_checks(ok_check) -> None:
    """v1.5 (인스 검수 반영) — 오프라인 + 이 기기 기억 없는 기기는 잠금을 유지한다."""
    html = read(ROOT / "index.html")

    # 1) 예전 우회(오프라인이면 PIN 확인 없이 잠금 해제)가 사라졌다
    ok_check("PIN 확인 없이 열었어요" not in html,
             "오프라인에서 PIN 확인 없이 여는 안내 문구가 없다")
    m = re.search(r"\} else if \(!hasLocalPin\(\)\) \{(.*?)\n        \} else \{", html, re.S)
    body = m.group(1) if m else ""
    ok_check(m is not None, "PIN 검증 .catch() 의 !hasLocalPin() 분기를 찾았다")
    ok_check("hideLock()" not in body, "!hasLocalPin() 분기에서 잠금을 풀지 않는다", body.strip()[:200])
    ok_check("lockFail(" in body, "!hasLocalPin() 분기에서 잠금을 유지(lockFail)한다", body.strip()[:200])
    ok_check("오프라인 상태예요 · 인터넷 연결 후 다시 시도해 주세요" in html,
             "오프라인 잠금 유지 안내 문구가 있다")

    # 2) 정상 경로는 그대로: 기억된 PIN 해시(localPinOk) · 로컬 전용 모드
    ok_check("if (localPinOk(pin)) {" in html, "기억된 PIN 해시로 여는 경로 유지")
    ok_check("if (pin === String(S.state.settings.pin || '')) {" in html, "로컬 전용 PIN 경로 유지")

    # 3) 공개 코드에 실명 0건 (v1.5에서도)
    ok_check(not any(n in html for n in REAL_NAMES), "index.html 에 실명이 없다")


def v16_checks(ok_check) -> None:
    """v1.6 — 상단 수동 새로고침(↻) 버튼."""
    html = read(ROOT / "index.html")
    sw = read(ROOT / "sw.js")
    readme = read(ROOT / "README_SETUP.md")

    # 1) 버튼이 헤더(테마 버튼 옆)에 있고 기본은 숨김
    ok_check(
        re.search(r'<button class="icon-btn" id="btnRefresh" title="새로고침" aria-label="새로고침" hidden>↻</button>', html) is not None,
        "헤더에 ↻ 새로고침 버튼(hidden)이 있다",
    )
    theme_at = html.find('id="btnTheme"')
    refresh_at = html.find('id="btnRefresh"')
    ok_check(0 <= theme_at < refresh_at, "새로고침 버튼이 테마 버튼 바로 뒤에 있다")
    ok_check(".icon-btn[hidden] { display: none; }" in html, "hidden 아이콘 버튼은 숨기는 CSS 가 있다")

    # 2) 클라우드 모드에서만 노출
    ok_check("function updateRefreshBtn()" in html, "updateRefreshBtn() 가 있다")
    ok_check("b.hidden = !S.cloud;" in html, "버튼 노출은 S.cloud 로만 결정된다")
    ok_check(re.search(r"function setSync\(text, kind\) \{\s*updateRefreshBtn\(\);" , html) is not None,
             "클라우드/로컬 전환(setSync)마다 버튼 노출을 갱신한다")

    # 3) 클릭 → 수동 조회(토스트 피드백) / 자동 조회는 조용히
    ok_check("$('btnRefresh').addEventListener('click', manualRefresh);" in html, "버튼 클릭이 manualRefresh 에 연결됨")
    ok_check("function manualRefresh()" in html, "manualRefresh() 가 있다")
    ok_check("refresh({ manual: true });" in html, "수동 조회는 refresh({manual:true}) 로 들어간다")
    ok_check("if (!document.hidden) refresh();" in html, "25초 자동 조회는 인자 없이 refresh() 로 남아 있다")
    ok_check("if (manual) toast('최신 기록을 불러왔어요');" in html, "수동 성공 토스트")
    ok_check("if (manual) toast('오프라인 상태예요 · 이 기기 기록을 보여 드려요');" in html, "수동 오프라인 토스트")
    ok_check("toast('변경분을 먼저 올릴게요 · 잠시 후 다시 눌러 주세요');" in html and "flush();" in html,
             "대기 중인 변경분은 flush() 를 먼저 시도한다")
    ok_check("if (refreshBusy || S.flushing) { toast('지금 동기화 중이에요 · 잠시만 기다려 주세요'); return; }" in html,
             "동기화 중 클릭은 잠시 안내")
    ok_check(re.search(r"function refresh\(opts\) \{[\s\S]*?apiPull\(\)\.then", html) is not None,
             "조회는 refresh() 안의 apiPull() 한 곳을 거친다")

    # 4) 버전 표기
    ok_check("var CACHE = 'dalbit-v1.6.0';" in sw, "서비스워커 캐시 dalbit-v1.6.0")
    ok_check("달빛 노트 v1.6" in html, "앱 하단 버전 v1.6")
    ok_check("v1.6 (7차 · 수동 새로고침)" in readme, "README 머리말 v1.6 안내")


def static_checks() -> bool:
    """문자열·파일 수준 점검 (탭 제목·매니페스트 프라이버시, 면책 문구, 버전)"""
    html = read(ROOT / "index.html")
    manifest_raw = read(ROOT / "manifest.json")
    sw = read(ROOT / "sw.js")
    ok = True

    def check(cond, label, detail=""):
        nonlocal ok
        if cond:
            print(f"  ✓ {label}")
        else:
            print(f"  ✗ {label}\n      {detail}")
            ok = False

    head = html.split("<style>")[0]
    title = re.search(r"<title>(.*?)</title>", head, re.S)
    desc = re.search(r'<meta name="description" content="([^"]*)"', head)
    apple = re.search(r'<meta name="apple-mobile-web-app-title" content="([^"]*)"', head)

    check(title is not None and title.group(1).strip() == "달빛 노트", "탭 제목이 중립 이름", title.group(1) if title else "없음")
    for label, m in (("탭 제목", title), ("메타 설명", desc), ("홈화면 이름", apple)):
        val = m.group(1) if m else ""
        check(not any(w in val for w in SENSITIVE), f"{label}에 민감 단어 없음", val)

    try:
        manifest = json.loads(manifest_raw)
    except json.JSONDecodeError as e:
        check(False, "manifest.json 파싱", str(e))
        return ok
    for key in ("name", "short_name", "description"):
        val = str(manifest.get(key, ""))
        check(not any(w in val for w in SENSITIVE), f"매니페스트 {key} 에 민감 단어 없음", val)
    check(manifest.get("name") == "달빛 노트", "매니페스트 이름 기본값", str(manifest.get("name")))

    disclaimer = (
        "예측일·가임기는 입력된 기록 기반의 참고용 계산이며, "
        "피임·임신 판단 등 의학적 용도로 사용할 수 없습니다."
    )
    check(disclaimer in html, "의학 면책 문구가 그대로 들어 있음", "문구 불일치")
    check('id="statRange"' in html, "주기 변동폭 표시 영역 존재")
    check('id="setUsage"' in html, "저장 용량 표시 영역 존재")
    check('id="setAppName"' in html, "앱 표시 이름 설정 영역 존재")

    # 이 기기 기억이 PIN 평문이 아니라 토큰·해시로 동작하는지
    check("issue_token" in html, "세션 토큰 발급 요청 사용")
    check("pinHash" in html, "기기별 PIN 해시 사용")
    check(re.search(r"S\.cfg\.pin\s*=", html) is None, "PIN 평문을 설정에 저장하는 코드 없음")
    check("dalbit-v1.6" in sw, "서비스워커 캐시 버전 갱신", sw.split("\n")[4] if len(sw.split("\n")) > 4 else "")

    # 실명·PIN URL 노출 정적 검사 (v1.2)
    name_leak_checks(check)
    get_pin_leak_checks(check)
    # v1.3 비서단 검수 반영 정적 검사
    v13_checks(check)
    # v1.4 최종 검수 2건 정적 검사
    v14_checks(check)
    # v1.5 오프라인 잠금(fail-closed) 정적 검사
    v15_checks(check)
    # v1.6 수동 새로고침(↻) 정적 검사
    v16_checks(check)

    print(f"\n정적 검사: {'통과' if ok else '실패'}\n")
    return ok


def main() -> bool:
    html = read(ROOT / "index.html")
    gs = read(ROOT / "apps_script.gs")
    ok = True

    # ---- 1) 문법 검사 -------------------------------------------------------
    ctx = quickjs.Context()
    inline = re.search(r"<script>(.*)</script>", html, re.S)
    if not inline:
        print("✗ index.html 에서 인라인 스크립트를 찾지 못했습니다.")
        return False
    ok &= syntax_check(ctx, inline.group(1), "index.html 인라인 스크립트")
    ok &= syntax_check(ctx, gs, "apps_script.gs")

    # ---- 2) Core 테스트 ----------------------------------------------------
    core_src = re.search(
        r"/\* ==CORE_START== \*/(.*?)/\* ==CORE_END== \*/", inline.group(1), re.S
    )
    if not core_src:
        print("✗ CORE_START/CORE_END 마커를 찾지 못했습니다.")
        return False

    ctx_core = quickjs.Context()
    ctx_core.eval(core_src.group(1))
    core_results = json.loads(ctx_core.eval(read(ROOT / "tests" / "core.test.js")))
    ok &= report(core_results, "Core 테스트")

    # ---- 3) 서버 테스트 ----------------------------------------------------
    server_test = read(ROOT / "tests" / "server.test.js")
    marker = "/* ===SERVER_TESTS=== */"
    mock_block, sep, test_block = server_test.partition(marker)
    if not sep:
        print("✗ server.test.js 구조를 해석할 수 없습니다.")
        return False

    body = test_block.replace("JSON.stringify(results);", "")
    ctx_srv = quickjs.Context()
    ctx_srv.eval(mock_block)  # 구글 런타임 목
    ctx_srv.eval(core_src.group(1))  # 클라이언트 Core (규칙 일치 검증용)
    ctx_srv.eval(gs)  # 서버 코드
    ctx_srv.eval(marker + body)
    srv_results = json.loads(ctx_srv.eval("JSON.stringify(results)"))
    ok &= report(srv_results, "Apps Script 서버 테스트")

    # ---- 4) DOM 스모크 테스트 ----------------------------------------------
    dom_test = read(ROOT / "tests" / "dom_smoke.test.js")
    dom_marker = "/* ===TESTS=== */"
    dom_mock, sep2, dom_body = dom_test.partition(dom_marker)
    if not sep2:
        print("✗ dom_smoke.test.js 구조를 해석할 수 없습니다.")
        return False

    html_ids = sorted(set(re.findall(r'id="([^"]+)"', html.split("<script>")[0])))
    ctx_dom = quickjs.Context()
    ctx_dom.eval(dom_mock)  # 최소 DOM 스텁
    ctx_dom.eval(inline.group(1))  # 앱 스크립트 (부팅까지 실행)
    ctx_dom.eval("var HTML_IDS = %s;" % json.dumps(html_ids))
    ctx_dom.eval(dom_body.replace("JSON.stringify(results);", ""))
    dom_results = json.loads(ctx_dom.eval("JSON.stringify(results)"))
    ok &= report(dom_results, "DOM 스모크 테스트")

    # ---- 4-2) 비동기(클라우드) 흐름 -------------------------------------------
    # fetch 를 서버 응답 흉내로 바꿔 끼우고, 블록마다 Promise·타이머를 비우며 진행
    async_test = read(ROOT / "tests" / "dom_async.test.js")
    blocks = [b for b in async_test.split("//@@") if b.strip()]
    ctx_async = quickjs.Context()
    ctx_async.eval(dom_mock)  # 같은 DOM 스텁
    ctx_async.eval(inline.group(1))  # 앱 스크립트 부팅
    drain(ctx_async)
    for block in blocks:
        ctx_async.eval(block)
        for _ in range(4):
            drain(ctx_async)
            ctx_async.eval("try { runTimers(); } catch (e) {}")
        drain(ctx_async)
    async_results = json.loads(ctx_async.eval("JSON.stringify(results)"))
    ok &= report(async_results, "DOM 비동기(클라우드) 테스트")

    # ---- 5) 정적 검사 (제목·매니페스트 프라이버시 · 면책 문구 · 버전) -------
    ok &= static_checks()

    print("=" * 62)
    print("전체 결과:", "모두 통과 ✅" if ok else "실패 있음 ❌")
    return ok


if __name__ == "__main__":
    sys.exit(0 if main() else 1)
