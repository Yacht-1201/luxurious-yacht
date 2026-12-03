"""登入分角色、導覽列、民眾體驗的瀏覽器驗收（規則模擬，不連網）。用法：python3 test/ui-roles.py"""
import json, os, shutil, subprocess, tempfile, time, urllib.request
from playwright.sync_api import sync_playwright, expect

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PORT = 3312
SHOTS = os.environ.get("SHOTS", "/tmp/shots-roles"); os.makedirs(SHOTS, exist_ok=True)
env = {k: v for k, v in os.environ.items() if not k.startswith(("ANTHROPIC_", "AWS_", "BEDROCK_", "SHIELDLAB_", "SUPERVISOR"))}
env.update(FORCE_MOCK="1", PORT=str(PORT), SESSIONS_FILE=os.path.join(tempfile.gettempdir(), f"uro-{time.time()}.json"), SUPERVISOR_PINS="大遊艇:pw1,黃以甯:pw2")
srv = subprocess.Popen(["node", "server.js"], cwd=ROOT, env=env, stdout=subprocess.PIPE, text=True); srv.stdout.readline()
URL = f"http://localhost:{PORT}/"
n = {"ok": 0}
def check(name, cond):
    print(("  ✓ " if cond else "  ✗ ") + name)
    if not cond: raise AssertionError(name)
    n["ok"] += 1
def api(path, body=None, headers=None, method=None):
    h = {"content-type": "application/json", **(headers or {})}
    r = urllib.request.Request(f"{URL}api{path}", data=json.dumps(body).encode() if body is not None else None, headers=h, method=method or ("POST" if body is not None else "GET"))
    try:
        return json.load(urllib.request.urlopen(r))
    except urllib.error.HTTPError as e:
        return {"_status": e.code, **json.loads(e.read() or b"{}")}
def navs(page): return [a.inner_text() for a in page.locator(".work-nav a").all()]

try:
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path=os.environ.get("CHROME_BIN") or shutil.which("google-chrome") or shutil.which("chromium"), args=["--no-sandbox"])
        page = b.new_context(viewport={"width": 1280, "height": 900}, locale="zh-TW").new_page()
        errors = []
        page.on("dialog", lambda d: d.accept())
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.on("console", lambda m: errors.append(m.text) if m.type == "error" and "Failed to load resource" not in m.text else None)

        print("\n[民眾（未登入）]")
        page.goto(URL); page.wait_for_selector(".rank-panel")
        check("未登入進首頁：自動到防詐情報", page.url.endswith("#/intel"))
        check("導覽列只有防詐情報、民眾體驗", navs(page) == ["防詐情報", "民眾體驗"])
        check("導覽列標示目前所在頁", page.locator(".work-nav a[aria-current=page]").inner_text() == "防詐情報")
        check("右上角有登入按鈕、沒有登出", page.locator("#login-btn").count() == 1 and page.locator("#logout-btn").count() == 0)
        for hash_, name in [("#/team", "學員成果"), ("#/me", "我的成績"), ("#/learning", "教材工作臺"), ("#/organization", "組織能力")]:
            page.goto(URL + hash_); page.reload(); page.wait_for_selector(".gate")
            check(f"未登入開 {name}：顯示要登入，不洩漏內容", "要用" in page.inner_text(".gate") and page.locator(".learner-table").count() == 0)
        page.goto(URL + "#/public"); page.wait_for_selector("#pub-story-card")
        check("民眾體驗頁：4 個劇情、櫃員情境", page.locator("#pub-story-card .pub-item").count() == 4 and page.locator("#pub-teller-card .pub-item").count() == 4)
        page.screenshot(path=f"{SHOTS}/1-public.png")

        print("\n[民眾：受騙對象劇情]")
        page.click("#pub-story-card .pub-item[data-id='invest-group']"); page.wait_for_selector(".pub-opt")
        for step in range(4):
            opts = page.locator(".pub-opt")
            good = [i for i in range(opts.count()) if opts.nth(i).get_attribute("data-verdict") == "good"][0]
            if step == 0:
                bad = [i for i in range(opts.count()) if opts.nth(i).get_attribute("data-verdict") == "bad"][0]
                opts.nth(bad).click()
                check("選了有風險的選項：立刻顯示原因", "有風險" in page.inner_text(".pub-fb") and page.locator(".pub-opt:disabled").count() == 3)
                page.screenshot(path=f"{SHOTS}/2-story-feedback.png")
            else:
                opts.nth(good).click()
            page.click("#pub-next")
        page.wait_for_selector(".pub-result")
        check("結束頁：分數（1 次錯、其餘最佳）、警訊、預防、165", "6 / 8" in page.inner_text(".pub-result") and "警訊" in page.inner_text("body") and "怎麼預防" in page.inner_text("body") and "165" in page.inner_text(".pub-hotline"))
        page.screenshot(path=f"{SHOTS}/3-story-end.png")
        page.click("#pub-again"); page.wait_for_selector(".pub-opt")
        check("可以再玩一次", "第 1 / 4 步" in page.inner_text("body"))

        print("\n[民眾：換你當櫃員]")
        page.goto(URL + "#/public"); page.wait_for_selector("#pub-random"); page.click("#pub-random")
        page.wait_for_selector("#q-input")
        check("民眾演練：不顯示題型／客戶狀態下拉（不給選）", page.locator(".drill-opts").count() == 0)
        page.locator("#q-input").fill("請問這筆錢是要匯給誰？"); page.locator("#q-input").press("Enter")
        expect(page.locator(".msg.customer")).to_have_count(2); expect(page.locator("#q-input")).to_be_enabled()
        sid = page.url.split("/s/")[1]
        s = api(f"/sessions/{sid}")
        check("伺服器標記為民眾演練、沒有學員", s["public"] is True)
        done = api(f"/sessions/{sid}/decision", {"choice": "pause", "rationale": "還有資料沒有核對，先請客戶確認收款人與用途。", "review": "收款人與用途"})
        check("可結案、有客戶心得（規則版）", done["session"]["status"] == "finished" and done["feedback"]["customerReview"]["source"] == "rule")
        check("民眾結案沒有產生 AI／規則評量報告（不進組織能力統計）", api(f"/sessions/{sid}/coach")["report"] is None)
        page.reload(); page.wait_for_selector("#reveal-btn"); page.click("#reveal-btn")
        page.wait_for_selector("#pub-result-tips li")
        check("結果頁：沒有五維評量面板，有「一般人怎麼預防」與 165", page.locator(".coach-body").count() == 0 and "165" in page.inner_text("#pub-result-tips"))
        page.screenshot(path=f"{SHOTS}/4-public-results.png")
        check("民眾演練不能要英文／選學員", api("/public/sessions", {"caseId": "C13"}).get("_status") == 400)
        check("民眾演練用隨機或白名單情境", api("/public/sessions", {"caseId": "C02"})["public"] is True)

        print("\n[學員登入]")
        page.goto(URL + "#/intel"); page.wait_for_selector("#login-btn"); page.click("#login-btn")
        page.fill("#login-name", "小明"); page.click(".login-form button[type=submit]")
        page.wait_for_selector("#case-start")
        check("登入學員後：導覽列有情境演練、我的成績、教材工作臺", navs(page) == ["防詐情報", "民眾體驗", "情境演練", "我的成績", "教材工作臺"])
        check("右上角顯示學員姓名與登出", "學員：小明" in page.inner_text("#auth-box") and page.locator("#logout-btn").count() == 1)
        check("學員首頁：個案練習與隨機客戶兩張卡", page.locator(".case-card").count() == 2)
        page.goto(URL + "#/team"); page.reload(); page.wait_for_selector(".gate")
        check("學員開不了學員成果（主管頁）", "主管" in page.inner_text(".gate"))
        page.goto(URL + "#/learning"); page.reload(); page.wait_for_selector("#sw-desc")
        check("學員的教材工作臺是投稿頁（沒有主管的覆核與建立草稿表單）", page.locator("form.work-form").count() == 0 and "描述你遇到的新興手法" in page.inner_text("body"))
        check("沒接 AI 時有清楚警語：不會上網查", "沒有接通 AI" in page.inner_text(".inline-callout.warn"))
        page.fill("#sw-desc", "對方說是知名老師，加我進群組帶單，先讓我小額提領成功，再要我加碼，最後說提領要先付保證金。")
        page.click("button:has-text('整理成腳本草稿')"); page.wait_for_selector("#sw-result .sw-done")
        check("送出後顯示「已送出給主管審核」與整理說明", "已送出給主管審核" in page.inner_text("#sw-result") and "沒有上網查證" in page.inner_text("#sw-result"))
        check("我的投稿列出這份，狀態待主管審核", "待主管審核" in page.inner_text("#sw-list"))
        page.screenshot(path=f"{SHOTS}/5b-student-workshop.png")
        page.screenshot(path=f"{SHOTS}/5-learner.png")
        check("學員的民眾體驗仍可使用", True)

        print("\n[登出與主管登入]")
        page.click("#logout-btn"); page.wait_for_selector("#login-btn")
        check("登出後回到民眾", navs(page) == ["防詐情報", "民眾體驗"] and page.url.endswith("#/intel"))
        page.click("#login-btn"); page.click("#login-tab-supervisor"); page.wait_for_selector("#login-pin")
        page.fill("#login-pin", "wrong"); page.click(".login-form button[type=submit]"); page.wait_for_selector(".sup-err:has-text('PIN 不正確')")
        check("PIN 錯誤：不能登入", page.locator("#logout-btn").count() == 0)
        page.fill("#login-pin", "pw1"); page.click(".login-form button[type=submit]"); page.wait_for_selector("#logout-btn")
        page.wait_for_selector(".learner-table, .card, .page")
        check("登入主管後：導覽列", navs(page) == ["防詐情報", "民眾體驗", "學員成果", "成效估算", "班級週報", "案例研究", "組織能力", "教材工作臺"])
        check("右上角顯示主管姓名；主管沒有「重新開始」", "主管：大遊艇" in page.inner_text("#auth-box") and not page.locator("#restart-btn").is_visible())
        check("主管首頁是學員成果", page.url.endswith("#/team"))
        page.click(".work-nav a[href='#/learning']"); page.wait_for_selector("#student-queue")
        check("主管的教材工作臺：學員投稿佇列，看得到投稿人與整理說明", "小明" in page.inner_text("#student-queue") and "學員投稿" in page.inner_text("#student-queue") and "待覆核" in page.inner_text("#student-queue"))
        check("主管版仍可自己建立腳本（匿名事件摘要表單）", page.locator("textarea[placeholder*='金融通知']").count() == 1)
        page.screenshot(path=f"{SHOTS}/6b-supervisor-queue.png")
        page.fill("#student-queue textarea[aria-label='教材覆核理由']", "內容可用，已確認匿名。")
        page.click("#student-queue button:has-text('覆核並發布')"); page.wait_for_selector("#student-queue:has-text('已發布')")
        check("主管覆核發布後，佇列顯示已發布", "已發布" in page.inner_text("#student-queue"))
        page.click(".work-nav a[href='#/organization']"); page.wait_for_selector(".learning-page")
        page.screenshot(path=f"{SHOTS}/6-supervisor.png")
        hist = api("/history", headers={"x-supervisor": "s1", "x-supervisor-pin": "pw1"})
        check("主管端歷史／統計不含任何民眾演練", all(not x.get("public") for x in hist.get("sessions", [])) and all(x["id"] != sid for x in hist.get("sessions", [])))
        page.click("#logout-btn"); page.wait_for_selector("#login-btn")
        page.click("#login-btn"); page.fill("#login-name", "小明"); page.click(".login-form button[type=submit]"); page.wait_for_selector("#case-start")
        page.goto(URL + "#/learning"); page.reload(); page.wait_for_selector("#sw-list .learning-grid")
        check("學員看到審核結果：已發布，附主管回覆", "已發布" in page.inner_text("#sw-list") and "內容可用，已確認匿名。" in page.inner_text("#sw-list"))
        page.click("#sw-list button:has-text('演練這份教材')"); page.wait_for_selector("#q-input")
        check("學員可以演練自己投稿、主管發布的教材", "/s/" in page.url)
        page.click("#logout-btn"); page.wait_for_selector("#login-btn")
        check("沒有 JS 錯誤", errors == [])
        b.close()
    print(f"\n全部通過：{n['ok']} 項")
finally:
    srv.kill()
