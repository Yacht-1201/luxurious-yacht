"""隨機模式與新處置步驟的瀏覽器驗收（規則模擬，不連網）。用法：python3 test/ui-random.py"""
import json, os, shutil, subprocess, tempfile, time, urllib.request
from playwright.sync_api import sync_playwright, expect

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PORT = 3311
SHOTS = os.environ.get("SHOTS", "/tmp/shots-random"); os.makedirs(SHOTS, exist_ok=True)
env = {k: v for k, v in os.environ.items() if not k.startswith(("ANTHROPIC_", "AWS_", "BEDROCK_", "SHIELDLAB_"))}
env.update(FORCE_MOCK="1", PORT=str(PORT), SESSIONS_FILE=os.path.join(tempfile.gettempdir(), f"uir-{time.time()}.json"))
srv = subprocess.Popen(["node", "server.js"], cwd=ROOT, env=env, stdout=subprocess.PIPE, text=True); srv.stdout.readline()
URL = f"http://localhost:{PORT}/"
n = {"ok": 0}
def check(name, cond):
    print(("  ✓ " if cond else "  ✗ ") + name)
    if not cond: raise AssertionError(name)
    n["ok"] += 1
def post(path, body):
    r = urllib.request.Request(f"{URL}api{path}", data=json.dumps(body).encode(), headers={"content-type": "application/json"}, method="POST")
    return json.load(urllib.request.urlopen(r))
def ask(page, text, count):
    page.locator("#q-input").fill(text); page.locator("#q-input").press("Enter")
    expect(page.locator(".msg.customer")).to_have_count(count); expect(page.locator("#q-input")).to_be_enabled()

try:
    me = post("/learners", {"name": "小明", "group": ""})
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path=os.environ.get("CHROME_BIN") or shutil.which("google-chrome") or shutil.which("chromium"), args=["--no-sandbox"])
        page = b.new_context(viewport={"width": 1280, "height": 900}, locale="zh-TW").new_page()
        errors = []
        page.on("dialog", lambda d: d.accept())
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.on("console", lambda m: errors.append(m.text) if m.type == "error" and "Failed to load resource" not in m.text else None)
        page.goto(URL); page.evaluate("(me)=>localStorage.setItem('drill.learner', JSON.stringify(me))", me); page.goto(URL + "#/"); page.reload()

        print("\n[首頁]")
        page.wait_for_selector("#random-start")
        check("首頁有隨機客戶卡，說明可能是正常客戶", "可能被騙，也可能完全正常" in page.inner_text("#random-start"))
        page.screenshot(path=f"{SHOTS}/1-home.png")
        check("首頁只有兩個練習模式：個案練習、隨機客戶", page.locator(".case-card").count() == 2 and page.locator("#case-start").count() == 1)
        check("首頁沒有官方統計與近期新型手法（已移到防詐情報）", page.locator(".rank-panel").count() == 0 and page.locator(".feed-panel").count() == 0 and page.locator(".case-group").count() == 0)
        page.click(".work-nav a[href='#/intel']"); page.wait_for_selector(".rank-panel")
        check("防詐情報頁：官方統計、近期新型手法、手法分類；導覽列標示目前頁", page.locator(".feed-panel").count() == 1 and page.locator(".intel-group").count() >= 3 and page.locator(".work-nav a[aria-current=page]").inner_text() == "防詐情報")
        page.screenshot(path=f"{SHOTS}/1b-intel.png")
        page.click(".work-nav a[href='#/']"); page.wait_for_selector("#case-start")
        page.click("#case-start"); page.wait_for_selector(".drill-opts")
        check("個案練習：開始後是固定情境（不是隨機），下拉選單可切換各情境", page.locator("#opt-case").input_value() != "RANDOM" and page.locator("#opt-case option").count() >= 10)
        page.click(".work-nav a[href='#/']"); page.wait_for_selector("#random-start")

        print("\n[隨機演練中]")
        page.click("#random-start"); page.wait_for_selector(".drill-opts")
        head = page.inner_text(".chat-head")
        check("對話頂欄只顯示年齡層與客戶狀態", ("年輕人" in head or "中年人" in head or "長者" in head) and "隨機客戶" in page.inner_text("body"))
        check("案例標題不外洩（沒有案例編號）", "C0" not in head and "C1" not in head)
        check("題型下拉有「隨機客戶」且被選取", page.locator("#opt-case").input_value() == "RANDOM")
        check("有「再抽一位」按鈕", page.locator("#opt-reroll").count() == 1)
        page.screenshot(path=f"{SHOTS}/2-chat.png")
        check("櫃台場景有畫出客戶與排隊的人", page.locator(".scene svg").count() == 1 and page.locator(".scene .qp").count() >= 1)
        check("提示只列大方向，沒有現成問法按鈕", page.locator(".hint-item").count() >= 1 and page.locator(".hint-q").count() == 0)
        check("剛開始：叫號 020、後方排隊 1 位", "020" in page.inner_text(".scene") and "1 位" in page.inner_text(".strip .qcell"))
        page.evaluate("()=>{const o=Date.now.bind(Date);Date.now=()=>o()+100000}")  # 時間快轉 100 秒
        page.wait_for_function("()=>document.querySelector('.strip .qcell b').textContent==='3 位'", timeout=5000)
        check("過了 100 秒：叫號走到 023、排隊增加為 3 位（沒問任何問題）", "023" in page.inner_text(".scene") and "3 位" in page.inner_text(".strip .qcell") and len(page.query_selector_all(".strip .qcell .qdots i")) == 3)
        page.wait_for_timeout(2500)  # 等所有人的搖晃動畫都開始跑（以前動畫會把人搬出畫面，只在重畫的瞬間看得到）
        geo = page.evaluate("""() => { const sc = document.querySelector('.scene svg').getBoundingClientRect();
          return [...document.querySelectorAll('.scene .qslot')].map((g) => { const r = g.getBoundingClientRect(); return r.width > 10 && r.height > 20 && r.left >= sc.left && r.right <= sc.right && r.top >= sc.top && r.bottom <= sc.bottom; }); }""")
        check("排隊的人數＝顯示的 3 位，而且動畫跑起來後每個人都還在畫面內", len(geo) == 3 and all(geo))
        sayings = page.evaluate("() => [...document.querySelectorAll('.scene .qsay')].map((g) => g.textContent.trim())")
        check("等了 100 秒：排隊的人開始抱怨（有台詞、會輪流換句）", len(sayings) >= 3 and all(sayings) and len(set(sayings)) >= 2)
        page.evaluate("()=>{const o=Date.now.bind(Date);Date.now=()=>o()+400000}")  # 再快轉：排隊最多 8 位
        page.wait_for_function("()=>document.querySelector('.strip .qcell b').textContent==='8 位'", timeout=5000)
        check("排隊上限 8 位", "8 位" in page.inner_text(".strip .qcell"))
        page.wait_for_timeout(2500)
        geo8 = page.evaluate("""() => { const sc = document.querySelector('.scene svg').getBoundingClientRect();
          return [...document.querySelectorAll('.scene .qslot')].map((g) => { const r = g.getBoundingClientRect(); return r.width > 10 && r.left >= sc.left && r.right <= sc.right; }); }""")
        check("排隊 8 位：畫面上就是 8 個人，一堆人都在", len(geo8) == 8 and all(geo8))
        speakers8 = page.evaluate("() => [...new Set([...document.querySelectorAll('.scene .qsay')].map((g) => g.dataset.speaker))].length")
        check("等了很久（500 秒）：不只一個人在抱怨", speakers8 >= 2)
        check("心情標籤用新的耐心階段（平靜）", "客戶看起來：平靜" in page.inner_text(".mood-tag"))
        stages = page.evaluate("""() => ({
          ex: [100, 64, 39, 19].map((p) => Scene.expressionOf('calm', p)),
          conf: Scene.expressionOf('confused', 80), confLow: Scene.expressionOf('confused', 10), imp: Scene.expressionOf('impatient', 90),
          svgs: new Set([100, 64, 39, 19].map((p) => Scene.svg({ mood: 'calm', queue: 3, ticket: 21, patience: p, look: { band: 'senior', gender: 'f', seed: 3 } }))).size,
          looks: new Set(['youth', 'middle', 'senior'].flatMap((b) => ['m', 'f'].map((g) => Scene.svg({ mood: 'calm', queue: 1, ticket: 21, patience: 100, look: { band: b, gender: g, seed: 5 } })))).size })""")
        check("耐心 100／64／39／19 依序是 平靜→不安→不耐煩→快發火", stages["ex"] == ["calm", "uneasy", "irritated", "furious"] and stages["conf"] == "confused" and stages["confLow"] == "furious" and stages["imp"] == "irritated")
        check("四個耐心階段畫面各不相同；三個年齡層×兩種性別畫出六種不同的人", stages["svgs"] == 4 and stages["looks"] == 6)
        lv = page.evaluate("() => [0, 74, 75, 149, 150, 269, 270].map((s) => Scene.waitLevel(s))")
        check("等待時間階段：<75 秒 0、75 起 1、150 起 2、270 起 3", lv == [0, 0, 1, 1, 2, 2, 3])
        ask(page, "請問您好，這筆錢是做什麼用的呢？", 2)
        ask(page, "請問現在有沒有人在指示您怎麼操作這筆匯款？聽得懂嗎？", 3)

        print("\n[處置表單]")
        check("三個選項：確認放款／待審查／請警方協助", all(page.get_by_role("radio", name=x).count() == 1 for x in ["確認放款", "待審查", "請警方協助"]))
        check("原本的「請主管處理」「繼續核對」已移除", "請主管處理" not in page.inner_text("body") and "等主管" not in page.inner_text("body"))
        check("一開始看不到「要審查什麼」欄位", not page.locator("#review").is_visible())
        page.get_by_role("radio", name="待審查").check()
        check("選待審查：出現必填的審查欄位", page.locator("#review").is_visible())
        page.locator("#rationale").fill("客戶說法前後不一致。")
        page.get_by_role("button", name="提交判斷並結案").click()
        check("待審查沒寫審查項目：擋下並提示", "要寫下你打算審查什麼" in page.inner_text("form .form-err, .form-err"))
        page.get_by_role("radio", name="請警方協助").check()
        check("改選警方：審查欄位收起，理由標籤改為必填的報請原因", (not page.locator("#review").is_visible()) and "報請警方的原因（必填）" in page.locator("form", has=page.locator("#rationale")).inner_text())
        page.screenshot(path=f"{SHOTS}/3-form-police.png")
        page.get_by_role("radio", name="待審查").check()
        page.locator("#review").fill("收款人身分、款項用途與可核對的文件")
        page.get_by_role("button", name="提交判斷並結案").click()
        try: page.wait_for_selector("#reveal-btn", timeout=8000)
        except Exception:
            page.screenshot(path=f"{SHOTS}/err.png"); print("ERR TEXT:", page.inner_text(".form-err"), errors); raise
        stage = page.inner_text("#app")
        check("結案頁顯示你要審查的項目；揭曉前仍看不到設定", "要審查：「收款人身分" in stage and "深信不疑" not in stage and "投入程度" not in stage)

        print("\n[揭曉]")
        page.click("#reveal-btn"); page.wait_for_selector(".random-reveal"); time.sleep(1.5)
        rv = page.inner_text(".random-reveal")
        check("揭曉卡：年齡層、情緒、投入程度", all(w in rv for w in ["年齡層：", "當下情緒：", "對這件事的態度："]))
        txt = page.inner_text("#app")
        check("結果頁有理由評分區塊與你要審查的項目", ("理由" in txt) and "收款人身分" in txt and page.locator(".reason-box").count() >= 1)
        check("結果頁說明耐心分（結案時客戶耐心）", "耐心分" in page.inner_text(".score-note") or "耐心分" in page.inner_text("body"))
        check("結果頁有「顧客心得」卡：口吻、三項星等、規則模擬標示、加分說明", page.locator(".customer-review").count() == 1 and "規則模擬（不是 AI）" in page.inner_text(".customer-review") and page.locator(".customer-review .cr-star").count() == 3 and "只評你的溝通方式" in page.inner_text(".customer-review"))
        page.screenshot(path=f"{SHOTS}/4-result.png", full_page=True)
        page.locator(".customer-review").screenshot(path=f"{SHOTS}/4b-review.png")

        print("\n[結案後離開：不刪成績]")
        done_id = page.url.split("#/s/")[1].split("?")[0]
        status_of = lambda i: page.evaluate("async (i) => (await fetch('/api/sessions/' + i)).status", i)
        check("結果頁按鈕叫「選擇下一個情境」（舊的「重新開始，選另一個案例」已移除）", page.get_by_role("button", name="選擇下一個情境").count() == 1 and "重新開始，選另一個案例" not in page.inner_text("body"))
        page.get_by_role("button", name="選擇下一個情境").click(); page.wait_for_selector("#random-start")
        check("選擇下一個情境：回到選案頁，剛結案的成績還在（沒有被刪除）", status_of(done_id) == 200 and page.evaluate("async (i) => (await (await fetch('/api/sessions/' + i)).json()).status", done_id) == "finished")
        page.goto(URL + "#/s/" + done_id); page.wait_for_selector("#reveal-btn, .reveal-zone", state="attached")
        page.click("#restart-btn"); page.wait_for_selector("#random-start")
        check("右上「重新開始」：結案成績同樣保留", status_of(done_id) == 200)
        check("伺服器拒絕刪除已結案成績（409）", page.evaluate("async (i) => (await fetch('/api/sessions/' + i, { method: 'DELETE' })).status", done_id) == 409)
        page.goto(URL + "#/s/" + done_id); page.wait_for_selector("#reveal-btn, .reveal-zone", state="attached")

        print("\n[換一位／換題型]")
        page.click("#random-start") if page.locator("#random-start").count() else page.goto(URL + "#/")
        page.wait_for_selector("#random-start"); page.click("#random-start"); page.wait_for_selector("#opt-reroll")
        ask(page, "收款人是誰？", 2)
        page.click("#opt-reroll"); expect(page.locator(".msg.customer")).to_have_count(1)
        check("再抽一位：對話重新開始、仍是隨機客戶", page.locator("#opt-case").input_value() == "RANDOM")
        check("隨機客戶：題型與客戶狀態是鎖住的（一進來就抽好、不能改），客戶狀態是抽到的那個、不是「隨機」",
              page.locator("#opt-case").is_disabled() and page.locator("#opt-persona").is_disabled() and page.locator("#opt-persona").input_value() in ("calm", "hurried", "nervous")
              and page.locator("#opt-persona option").count() == 3)
        check("隨機客戶：只有客戶語言可以換，並說明為什麼不能改", page.locator("#opt-lang").is_enabled() and "不能更改" in page.inner_text("#opts-locked-note"))
        page.goto(URL + "#/"); page.wait_for_selector("#case-start"); page.click("#case-start"); page.wait_for_selector(".drill-opts")
        check("固定題型：沒有再抽按鈕，三個下拉都能改，頂欄顯示案例資訊",
              page.locator("#opt-reroll").count() == 0 and page.locator("#opt-case").is_enabled() and page.locator("#opt-persona").is_enabled() and page.locator("#opt-lang").is_enabled()
              and ("C01" in page.inner_text(".chat-head") or "v1" in page.inner_text(".chat-head")))
        check("沒有主控台錯誤", not errors)
        if errors: print(errors)
        b.close()
    print(f"\n全部通過：{n['ok']} 項")
finally:
    srv.kill()
