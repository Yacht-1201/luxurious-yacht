"""登入分角色、導覽列、民眾體驗的瀏覽器驗收（規則模擬，不連網）。用法：python3 test/ui-roles.py"""
import json, os, shutil, subprocess, tempfile, time, urllib.request
from playwright.sync_api import sync_playwright, expect

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PORT = 3312
SHOTS = os.environ.get("SHOTS", "/tmp/shots-roles"); os.makedirs(SHOTS, exist_ok=True)
env = {k: v for k, v in os.environ.items() if not k.startswith(("ANTHROPIC_", "AWS_", "BEDROCK_", "SHIELDLAB_", "SUPERVISOR"))}
env.update(FORCE_MOCK="1", PORT=str(PORT), SESSIONS_FILE=os.path.join(tempfile.gettempdir(), f"uro-{time.time()}.json"), SUPERVISOR_PINS="大遊艇:pw1,黃以寗:pw2")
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
        page.goto(URL); page.wait_for_selector("#pub-story-card")
        check("未登入進首頁：就是民眾體驗", page.url.endswith("#/public") and "民眾防詐體驗" in page.inner_text("#app"))
        check("導覽列只有民眾體驗、防詐情報", navs(page) == ["民眾體驗", "防詐情報"])
        check("導覽列標示目前所在頁", page.locator(".work-nav a[aria-current=page]").inner_text() == "民眾體驗")
        page.click(".work-nav a[href='#/intel']"); page.wait_for_selector(".pub-intel .feed-item")
        check("民眾也能看防詐情報", page.locator(".work-nav a[aria-current=page]").inner_text() == "防詐情報")
        check("民眾版防詐情報：只有近期新型手法（沒有官方統計、手法分類、收錄表單、轉草稿）",
              page.locator(".feed-item").count() >= 8 and page.locator(".rank-panel, .stats-panel, .intel-group, .feed-add").count() == 0 and "轉成演練草稿" not in page.inner_text("#app"))
        hc = page.inner_text("#help-channels")
        check("民眾版防詐情報：求助與通報管道（165、110、1925、1950、1957、LINE、郵局、法扶、防騙網）",
              page.locator("#help-channels .help-group").count() == 4 and all(k in hc for k in ["110 報警", "165 全民防騙網", "@tw165", "contact.line.me", "1950", "0800-700-365", "1925", "1957", "412-8518"]))
        check("求助管道：提醒假 165（不要掛電話直接按 165 就是詐騙）", "不要掛電話" in page.inner_text(".help-warn") and "詐騙" in page.inner_text(".help-warn"))
        check("求助管道：電話可點擊撥號、網址另開分頁", page.locator("#help-channels a[href='tel:110']").count() == 1 and page.locator("#help-channels a[href='https://165.npa.gov.tw'][target=_blank]").count() == 1)
        page.locator(".feed-more summary").click()  # 首批只顯示 6 則，較舊的收在「更早的 N 則」裡
        page.locator("[data-detail='F-seed-3']").click(); page.wait_for_selector("#guide-key")
        txt = page.inner_text("#app")
        check("詳情頁：一句話重點、運作方式、警訊、容易上當的對象、預防", all(k in txt for k in ["一句話重點", "這種手法是怎麼運作的", "常見警訊", "哪些人比較容易上當", "怎麼預防"]))
        check("詳情頁：不幸發生怎麼辦（含 165、110、證據與求助管道）", "萬一不幸發生了，怎麼辦？" in txt and "165" in page.inner_text("#guide-urgent") and "保存這些證據" in txt and "1925" in txt)
        check("詳情頁：假檢警用對應的說明與體驗連結", "監管帳戶" in txt and page.locator("#guide-try").get_attribute("href") == "#/public/fake-police")
        check("詳情頁：說明「這則案例」與同類手法通用整理的差別；有單篇來源的不顯示首頁提示", "這則案例：" in page.inner_text("#guide-key") and "通用整理" in page.inner_text("#guide-scope") and "官方網站首頁" not in txt)
        page.click("#guide-back"); page.wait_for_selector(".pub-intel .feed-item")
        check("清單裡連到官方網站首頁的來源不再寫成單篇來源（顯示「官方網站首頁」）", page.locator(".pub-intel a:has-text('官方網站首頁')").count() >= 1)
        page.locator("[data-detail='F-seed-9']").first.click(); page.wait_for_selector("#guide-key")
        check("詳情頁：來源只是官方網站首頁時，連結寫「前往官方網站首頁」並說明不是單篇文章", "前往官方網站首頁" in page.inner_text("#app") and "不是這一則的單篇文章" in page.inner_text("#app"))
        page.click("#guide-back"); page.wait_for_selector(".pub-intel .feed-item")
        check("詳情頁可回到清單", page.url.endswith("#/intel"))
        page.goto(URL + "#/intel/F-nope"); page.wait_for_selector(".card h2:has-text('目前無法載入')")
        check("不存在的條目顯示錯誤而不是空白", "找不到" in page.inner_text("#app"))
        check("右上角有登入按鈕、沒有登出", page.locator("#login-btn").count() == 1 and page.locator("#logout-btn").count() == 0)
        for hash_, name in [("#/team", "學員成果"), ("#/me", "我的成績"), ("#/learning", "教材工作臺"), ("#/organization", "組織能力")]:
            page.goto(URL + hash_); page.reload(); page.wait_for_selector(".gate")
            check(f"未登入開 {name}：顯示要登入，不洩漏內容", "要用" in page.inner_text(".gate") and page.locator(".learner-table").count() == 0)
        page.goto(URL + "#/public"); page.wait_for_selector("#pub-story-card")
        check("民眾體驗頁：4 個劇情、櫃員情境", page.locator("#pub-story-card .pub-item").count() == 4 and page.locator("#pub-teller-card .pub-item").count() == 4)
        page.screenshot(path=f"{SHOTS}/1-public.png")

        print("\n[民眾：受騙對象劇情]")
        page.click("#pub-story-card .pub-item[data-id='invest-group']"); page.wait_for_selector(".pub-opt")
        check("劇情畫面是動畫舞台：LINE 群組場景、老師與助理兩位角色各有圖案與「自稱」說明、兩個對話框",
              page.locator(".pstage.set-line").count() == 1 and page.locator(".ps-row").count() == 2 and page.locator(".ps-fig svg").count() == 2
              and "自稱：知名投資社團老師" in page.inner_text(".pstage") and "我最近找到一個很棒的投資機會" in page.inner_text(".ps-bubble"))
        check("輸入中的「…」小圓點、對話框依序出現（有各自的延遲），題目與選項等台詞演完才淡入",
              page.locator(".ps-typing").count() == 2 and page.evaluate("() => { const r = [...document.querySelectorAll('.ps-row')].map((x) => parseFloat(x.style.getPropertyValue('--say'))); return r[0] > 0 && r[1] > r[0]; }")
              and float(page.evaluate("() => parseFloat(getComputedStyle(document.querySelector('.pub-opts')).animationDelay)")) > 2)
        for step in range(4):
            opts = page.locator(".pub-opt")
            good = [i for i in range(opts.count()) if opts.nth(i).get_attribute("data-verdict") == "good"][0]
            if step == 0:
                bad = [i for i in range(opts.count()) if opts.nth(i).get_attribute("data-verdict") == "bad"][0]
                opts.nth(bad).click()
                check("選了有風險的選項：立刻顯示原因", "有風險" in page.inner_text(".pub-fb") and page.locator(".pub-opt:disabled").count() == 3)
                page.screenshot(path=f"{SHOTS}/2-story-feedback.png")
            else:
                if step == 3:
                    check("只有情境說明的步驟（銀行櫃檯）：用對應的場景、沒有角色", page.locator(".pstage.set-bank").count() == 1 and page.locator(".ps-row").count() == 0 and "銀行櫃檯" in page.inner_text(".ps-bar"))
                opts.nth(good).click()
            page.click("#pub-next")
        page.wait_for_selector(".pub-result")
        check("結束頁：分數（1 次錯、其餘最佳）、警訊、預防、165", "6 / 8" in page.inner_text(".pub-result") and "警訊" in page.inner_text("body") and "怎麼預防" in page.inner_text("body") and "165" in page.inner_text(".pub-hotline"))
        check("結束頁：被騙危險指數 25（錯 1 步、其餘最佳＝2÷8）、中等風險、有長條與文字說明", page.get_attribute("#pub-danger", "data-danger") == "25" and "中等風險" in page.inner_text("#pub-danger") and page.locator("#pub-danger .pd-bar").get_attribute("aria-label").startswith("被騙危險指數 25"))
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
        page.goto(URL + "#/public"); page.wait_for_selector("#login-btn"); page.click("#login-btn")
        page.fill("#login-name", "小明"); page.select_option("#login-group", "其他"); page.click(".login-form button[type=submit]")
        page.wait_for_selector("#case-start")
        check("登入學員後：導覽列有情境演練、我的成績、教材工作臺", navs(page) == ["防詐情報", "情境演練", "我的成績", "教材工作臺"])
        check("右上角只有登出（不顯示學員姓名）", "小明" not in page.inner_text("#auth-box") and page.locator("#logout-btn").count() == 1)
        check("學員首頁：個案練習與隨機客戶兩張卡", page.locator(".case-card").count() == 2)
        order = page.evaluate("""() => { const t = document.querySelector('#how-to-play'), m = document.querySelector('.exercise-head'); return !!t && !!m && !!(t.compareDocumentPosition(m) & Node.DOCUMENT_POSITION_FOLLOWING); }""")
        check("學員首頁：先「怎麼玩」，再「選擇練習模式」", order and page.locator("#how-to-play .step").count() == 4 and page.locator("#how-to-play .actions3 b").count() == 3)
        page.click(".work-nav a[href='#/intel']"); page.wait_for_selector(".stats-panel"); page.wait_for_timeout(1600)
        check("官方統計：總金額跳動後停在今年累計（2026 年 1–10 月）", page.inner_text("#stat-total") == "42,477,135,000" and "1–10 月" in page.inner_text("#stat-range"))
        check("官方統計：受理件數與平均每天", page.inner_text("#stat-cases") == "106,669" and page.inner_text("#stat-perday") == "1.40 億元")
        check("官方統計：類型長條圖有 6 類、假投資最多", page.locator(".stat-bar-row").count() == 6 and page.locator(".stat-bar-row").first.get_attribute("data-type") == "假投資")
        check("官方統計：逐月被騙／攔阻並排，最新月攔阻標示未公布", page.locator(".stat-month").count() == 10 and page.locator(".stat-col.none").count() == 1)
        check("官方統計：攔阻占比（1–9 月）", page.inner_text("#stat-pct") == "18" and "2026 年 1–9 月" in page.inner_text("#stat-ratio"))
        t1 = page.inner_text("#stat-ticker"); page.wait_for_timeout(600); t2 = page.inner_text("#stat-ticker")
        check("推估跳動數字會持續增加，並標示為推估", int(t2.replace(",", "")) > int(t1.replace(",", "")) and "不是即時通報" in page.inner_text(".stats-panel"))
        for pid, total, pct in [("month", "5,492,669,000", "20"), ("half", "25,088,958,000", "18"), ("lastyear", "73,167,902,000", "16")]:
            page.select_option("#stat-period", pid); page.wait_for_timeout(1500)
            check(f"下拉選單切到 {pid}：總金額與攔阻占比跟著變", page.inner_text("#stat-total") == total and page.inner_text("#stat-pct") == pct)
        check("學員的防詐情報：沒有收錄表單、沒有轉草稿按鈕，但有怎麼防範連結", page.locator(".feed-add").count() == 0 and "轉成演練草稿" not in page.inner_text(".feed-panel") and page.locator("[data-detail]").count() >= 8)
        page.goto(URL + "#/")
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
        page.goto(URL + "#/public"); page.wait_for_selector("#case-start")
        check("學員登入後沒有民眾體驗：開 #/public 會回學員首頁", page.url.endswith("#/") and page.locator("#pub-story-card").count() == 0)

        print("\n[登出與主管登入]")
        page.click("#logout-btn"); page.wait_for_selector("#login-btn")
        page.wait_for_selector("#pub-story-card")
        check("登出後回到民眾體驗首頁", navs(page) == ["民眾體驗", "防詐情報"] and page.url.endswith("#/public"))
        page.click("#login-btn"); page.click("#login-tab-supervisor"); page.wait_for_selector("#login-pin")
        page.fill("#login-pin", "wrong"); page.click(".login-form button[type=submit]"); page.wait_for_selector(".sup-err:has-text('PIN 不正確')")
        check("PIN 錯誤：不能登入", page.locator("#logout-btn").count() == 0)
        page.fill("#login-pin", "pw1"); page.click(".login-form button[type=submit]"); page.wait_for_selector("#logout-btn")
        page.wait_for_selector(".learner-table, .card, .page")
        check("登入主管後：導覽列", navs(page) == ["防詐情報", "學員成果", "能力成長", "成效估算", "班級週報", "組織能力", "教材工作臺"])
        page.goto(URL + "#/research"); page.wait_for_selector(".work-nav")
        page.wait_for_timeout(400)
        check("舊的案例研究網址：主管被導向教材工作臺（案例研究已移除）", page.url.endswith("#/learning") and "案例研究" not in page.inner_text(".work-nav"))
        page.goto(URL + "#/team"); page.wait_for_selector(".learner-table, .team-grid, .page")
        check("右上角只有登出（不顯示主管姓名）；主管沒有「重新開始」", "大遊艇" not in page.inner_text("#auth-box") and page.locator("#logout-btn").count() == 1 and not page.locator("#restart-btn").is_visible())
        check("主管首頁是學員成果", page.url.endswith("#/team"))
        page.click(".work-nav a[href='#/intel']"); page.wait_for_selector(".stats-panel")
        check("主管的防詐情報：有收錄表單與轉草稿，也有官方統計", page.locator(".feed-add").count() == 1 and page.locator(".feed-act button:has-text('轉成演練草稿')").count() >= 1)
        page.click(".work-nav a[href='#/team']"); page.wait_for_selector(".learner-table, .team-grid, .page")
        page.goto(URL + "#/public"); page.wait_for_selector(".learner-table, .team-grid, .page"); page.wait_for_timeout(300)
        check("主管登入後沒有民眾體驗：開 #/public 會回主管首頁", page.url.endswith("#/team") and page.locator("#pub-story-card").count() == 0)
        sup_h = {"x-supervisor": "s1", "x-supervisor-pin": "pw1"}
        api("/demo-data", {"action": "seed"}, sup_h)
        page.goto(URL + "#/team"); page.reload(); page.wait_for_selector("text=全部學員")
        page.click("text=全部學員"); page.wait_for_selector(".learner-table tbody tr .corr-cell")
        heads = page.locator(".learner-table thead th").all_inner_texts()
        check("主管學員成果表有「訂正（重練）」欄", "訂正（重練）" in heads)
        check("有訂正的學員顯示「已訂正 N 次」與原次→訂正後分數（含差）、沒訂正的顯示「未訂正」", page.locator(".corr-cell .chip.fit:has-text('已訂正')").count() >= 3 and "→" in page.inner_text(".corr-cell") and page.locator("td:has-text('未訂正')").count() >= 1)
        page.locator("tr:has(.corr-cell) th a").first.click(); page.wait_for_selector("#corr-panel table")
        check("學員頁：訂正區列出原次分數、訂正後分數與差，重練那列標出原次", page.locator("#corr-panel tbody tr").count() >= 1 and "訂正後分數" in page.inner_text("#corr-panel") and page.locator("td:has-text('原次')").count() >= 1)
        api("/demo-data", {"action": "clear"}, sup_h)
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
        page.click("#login-btn"); page.fill("#login-name", "小明"); page.select_option("#login-group", "其他"); page.click(".login-form button[type=submit]"); page.wait_for_selector("#case-start")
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
