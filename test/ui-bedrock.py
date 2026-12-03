"""Bedrock 模式的畫面檢查（後端用假的 AWS SDK，見 test/fake-aws）。
重點：畫面必須標明「實際使用」的是 Bedrock 還是規則模擬，失敗時要老實改標。"""
import shutil, json, os, subprocess, tempfile, time
from playwright.sync_api import expect, sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PORT = 3340
SHOTS = os.environ.get("SHOTS", "/tmp/shots")
os.makedirs(SHOTS, exist_ok=True)
tag = str(time.time())
control = os.path.join(tempfile.gettempdir(), f"uib-control-{tag}.json")
env = {k: v for k, v in os.environ.items() if not (k.startswith(("ANTHROPIC_", "AWS_", "BEDROCK_", "SHIELDLAB_")) or k in ("FORCE_MOCK", "NODE_PATH"))}
env.update(PORT=str(PORT), SESSIONS_FILE=os.path.join(tempfile.gettempdir(), f"uib-{tag}.json"),
           AWS_REGION="us-west-2", BEDROCK_MODEL_ID="amazon.nova-lite-v1:0", SHIELDLAB_AI="1", BEDROCK_MAX_RETRIES="0",
           NODE_PATH=os.path.join(ROOT, "test", "fake-aws", "node_modules"),
           FAKE_BEDROCK_LOG=os.path.join(tempfile.gettempdir(), f"uib-log-{tag}.jsonl"), FAKE_BEDROCK_CONTROL=control)
srv = subprocess.Popen(["node", "--require", "./test/fake-aws/register.cjs", "server.js"], cwd=ROOT, env=env, stdout=subprocess.PIPE, text=True)
srv.stdout.readline()
n = 0

def check(name, cond):
    global n
    print(("  ✓ " if cond else "  ✗ ") + name)
    if not cond:
        raise AssertionError(name)
    n += 1

def fixture(data):
    with open(control, "w") as output:
        json.dump(data, output)

def finish(page, rationale):
    page.get_by_role("radio", name="待審查").check()
    page.locator("#review").fill("收款人身分與可核對的資料")
    page.locator("#rationale").fill(rationale)
    page.get_by_role("button", name="提交判斷並結案").click()
    page.get_by_role("button", name="揭曉案情").click()
    expect(page.get_by_role("button", name="以 Bedrock 產出評量")).to_be_visible()

def nav(page, name):
    page.get_by_role("navigation", name="主要功能").get_by_role("link", name=name).click()

def ask(page, text, count):
    page.fill("#q-input", text)
    page.press("#q-input", "Enter")
    page.wait_for_function("document.querySelectorAll('.msg.customer').length > %d" % count, timeout=30000)
    page.wait_for_selector("#q-input:not([disabled])")

try:
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path=os.environ.get("CHROME_BIN") or shutil.which("google-chrome") or shutil.which("chromium"), args=["--no-sandbox"])
        page = b.new_context(viewport={"width": 1280, "height": 900}, locale="zh-TW").new_page()
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.on("dialog", lambda d: d.accept())
        page.goto(f"http://localhost:{PORT}/")
        page.wait_for_selector(".case-card")
        badge = page.inner_text("#mode-badge")
        check("徽章標明 Amazon Bedrock 與型號", "Amazon Bedrock" in badge and "amazon.nova-lite-v1:0" in badge)
        check("徽章是綠色（接通）而不是模擬的琥珀色", "llm" in page.get_attribute("#mode-badge", "class"))
        page.screenshot(path=f"{SHOTS}/b1-select.png")

        page.click(".case-card >> nth=0")
        page.wait_for_selector("#q-input")
        banner = page.inner_text(".banner.bedrock")
        check("對話頁橫幅說明：Bedrock 辨識、台詞預寫、非模型生成", "Bedrock" in banner and "預先寫好" in banner and "不是模型生成" in banner)
        check("沒有出現『目前是規則模擬模式』橫幅", page.locator(".banner.mock").count() == 0)

        ask(page, "這筆匯款的用途是什麼？", 1)
        check("客戶回覆標明『Bedrock 辨識・預寫台詞』", "Bedrock 辨識・預寫台詞" in page.inner_text("#chat-log"))
        check("Bedrock 辨識後側欄取得資訊", "說不出明確的匯款用途" in page.inner_text(".side"))
        page.screenshot(path=f"{SHOTS}/b2-chat.png")

        # Bedrock 失敗 → 該輪與徽章都要老實改標規則模擬
        with open(control, "w") as f:
            json.dump({"failNext": 1, "errorName": "AccessDeniedException"}, f)
        ask(page, "現在有沒有人指示你操作？", 2)
        log = page.inner_text("#chat-log")
        check("失敗那一輪標示『模型連線失敗，本輪改用規則模擬』", "模型連線失敗，本輪改用規則模擬" in log)
        check("失敗後規則模擬仍能揭露線索，流程不中斷", "電話" in log)
        badge = page.inner_text("#mode-badge")
        check("徽章改標『Bedrock 呼叫失敗…目前實際使用規則模擬』", "Bedrock 呼叫失敗" in badge and "AccessDeniedException" in badge and "規則模擬" in badge)
        check("徽章變回琥珀色（模擬）", "mock" in page.get_attribute("#mode-badge", "class"))
        page.screenshot(path=f"{SHOTS}/b3-degraded.png")

        # 恢復
        ask(page, "有什麼資料可以核對？", 3)
        check("Bedrock 恢復後徽章自動切回", "Amazon Bedrock：amazon.nova-lite-v1:0" == page.inner_text("#mode-badge").strip())
        finish(page, "客戶目前資料不足，先暫停並透過官方客服查證。")
        fixture({"failNext": 1, "errorName": "TimeoutError"})
        page.get_by_role("button", name="以 Bedrock 產出評量").click()
        expect(page.get_by_text("模型評量暫時無法使用或格式不完整", exact=False)).to_be_visible()
        check("測試替身回傳逾時後，仍可重試或選擇離線", page.get_by_role("button", name="改用離線評量").is_visible())
        keys = ["respect", "context", "verification", "proportionality", "followup"]
        quote = "這筆匯款的用途是什麼？"
        fixture({"structuredText": json.dumps({
            "dimensions": [{"key": key, "level": 4, "evidence": [{"message_id": "T1", "quote": quote}],
                            "rationale": "引文是實際提問。", "improvement": "以具體行為支持分級。"} for key in keys],
            "review_required": False,
        })})
        page.get_by_role("button", name="以 Bedrock 產出評量").click()
        expect(page.get_by_text("Bedrock 評量", exact=False)).to_be_visible()
        review = page.locator(".coach-dimension").filter(has=page.get_by_role("heading", name="查證與安全", exact=True))
        expect(review).to_contain_text("第 0 級")
        expect(review).to_contain_text(quote)
        expect(review).to_contain_text("現有行為證據不足以支持模型分級")
        check("真實原句但不支持查證維度，暫列零級並待覆核", page.get_by_text("待人工覆核", exact=False).is_visible())
        page.screenshot(path=f"{SHOTS}/b4-evidence-review.png")
        page.get_by_role("link", name="查看能力缺口與再練習").click()
        group = page.locator("section.card").filter(has=page.get_by_role("heading", name="Bedrock 評量 · 混合模式"))
        expect(group.locator(".metric-strip strong")).to_have_text(["1", "0", "1"])
        group.get_by_role("link", name="覆核 A v1 的評量").click()
        page.get_by_text("人工覆核與調整分級").click()
        page.get_by_role("spinbutton", name="查證與安全").fill("0")
        page.get_by_label("評量覆核理由", exact=True).fill("已核對引文，只接受實質查證行為。")
        page.get_by_role("button", name="儲存人工覆核").click()
        expect(page.get_by_text("已人工覆核")).to_be_visible()
        page.get_by_role("link", name="查看能力缺口與再練習").click()
        expect(group.locator(".metric-strip strong")).to_have_text(["1", "1", "0"])
        check("待覆核報告從主管頁可開啟，覆核後只計一筆", True)

        nav(page, "情境演練")
        page.locator(".case-card").filter(has_text="案例 B").click()
        ask(page, "有什麼資料可以核對？", 1)
        finish(page, "目前還需要確認內容，先暫停核對。")
        fixture({"failNext": 1, "errorName": "AccessDeniedException"})
        page.get_by_role("button", name="以 Bedrock 產出評量").click()
        expect(page.get_by_text("模型評量暫時無法使用或格式不完整", exact=False)).to_be_visible()
        page.get_by_role("button", name="改用離線評量").click()
        expect(page.get_by_text("離線規則評量", exact=False)).to_be_visible()
        page.get_by_role("link", name="查看能力缺口與再練習").click()
        offline_group = page.locator("section.card").filter(has=page.get_by_role("heading", name="規則評量 · Bedrock 語意辨識"))
        expect(offline_group.locator(".metric-strip strong")).to_have_text(["1", "1", "0"])
        expect(group.locator(".metric-strip strong")).to_have_text(["1", "1", "0"])
        check("授權失敗後切換離線，兩種評量模式各計一筆", True)

        nav(page, "教材工作臺")
        page.get_by_label("匿名事件摘要").fill("一位客戶到櫃檯想確認金融通知的來源，手上尚未有可核對的資料。")
        fixture({"failNext": 1, "errorName": "TimeoutError"})
        page.get_by_role("button", name="以 Bedrock 生成草稿").click()
        expect(page.get_by_text("模型產生的草稿無法採用", exact=False)).to_be_visible()
        expect(page.get_by_role("heading", name="尚無草稿")).to_be_visible()
        page.get_by_role("button", name="改用離線範本").click()
        expect(page.get_by_text("離線範本", exact=False).filter(has_text="待覆核")).to_have_count(1)
        expect(page.get_by_role("button", name="覆核並發布")).to_have_count(1)
        nav(page, "情境演練")
        expect(page.locator(".case-card")).to_have_count(8)
        check("草稿逾時未寫入，切回離線僅一份待覆核且學員無法開局", True)
        check("全程沒有 JS 錯誤", not errors)
        b.close()
    print(f"\nBedrock 畫面檢查通過：{n} 項。截圖在 {SHOTS}")
finally:
    srv.terminate()
