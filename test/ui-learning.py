"""Browser acceptance of the offline learning loop and the three dispositions."""
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import time

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parent.parent
PORT = 3362
URL = f"http://127.0.0.1:{PORT}/"
ENV = {key: value for key, value in os.environ.items()
       if not key.startswith(("ANTHROPIC_", "AWS_", "BEDROCK_", "SHIELDLAB_"))}
SUMMARY = "一位客戶詢問金融通知的來源，期待銀行說明可核對的資料與後續。"
DRAFT_TITLE = "金融通知延伸演練"
CLEAN_RATIONALE = "目前資料相符，接下來會記錄核對結果。"
UNCERTAIN_RATIONALE = "資料尚未確認，接下來一起核對官方來源。"
REVIEW_NOTE = "覆核後調整尊重與說明分級，原始引文照留。"

def start(storage):
    server = subprocess.Popen(["node", "server.js"], cwd=ROOT, env={
        **ENV, "PORT": str(PORT), "FORCE_MOCK": "1", "SESSIONS_FILE": f"{storage}/data.json",
    }, stdout=subprocess.PIPE, text=True)
    assert "已啟動" in server.stdout.readline()
    return server

def stop(server):
    server.terminate()
    server.wait(timeout=5)
    server.stdout.close()

def capture(page, name):
    destination = os.environ.get("SHOTS")
    if destination:
        directory = Path(destination)
        directory.mkdir(parents=True, exist_ok=True)
        page.screenshot(path=directory / f"{name}.png")

def navigate(page, label):
    page.get_by_role("navigation", name="主要功能").get_by_role("link", name=label).click()

def case_card(page, name):
    return page.locator(".case-card").filter(has_text=name)

def open_case(page, name, persona="calm"):
    navigate(page, "情境演練")
    page.get_by_label("客戶狀態").select_option(persona)
    case_card(page, name).click()
    expect(page.locator("#q-input")).to_be_enabled()

def ask(page, question, count):
    page.locator("#q-input").fill(question)
    page.get_by_role("button", name="送出提問").click()
    expect(page.locator(".msg.customer")).to_have_count(count)
    expect(page.locator("#q-input")).to_be_enabled()

def finish(page, choice, rationale):
    page.get_by_role("radio", name=choice).check()
    if choice == "待審查":
        page.locator("#review").fill("收款人身分、款項用途與可核對的資料")
    page.locator("#rationale").fill(rationale)
    page.get_by_role("button", name="提交判斷並結案").click()
    reveal(page)

def reveal(page):
    page.get_by_role("button", name="揭曉案情").click()
    expect(page.get_by_label("目前評量分級").locator(".coach-dimension")).to_have_count(5)

def dimension(page, name, label="目前評量分級"):
    return page.get_by_label(label).locator(".coach-dimension").filter(
        has=page.get_by_role("heading", name=name, exact=True))

def score(page):
    return int(page.locator(".coach-head strong").inner_text().split("/")[0])

def stats(page, completed, included, pending):
    expect(page.locator(".metric-strip").first.locator("strong")).to_have_text([
        str(completed), str(included), str(pending),
    ])
    container = page.locator(".metric-strip").first.locator("..")
    assert not container.evaluate("""el => Array.from(el.childNodes).some(
        node => node.nodeType === Node.TEXT_NODE && node.textContent.trim() === '0')""")

def layout(page):
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")

def card(page, heading):
    return page.locator("section.card").filter(has=page.get_by_role("heading", name=heading, exact=True))

def verify_analysis(page, title):
    navigate(page, "案例研究")
    panel = card(page, title)
    panel.get_by_text("查看案例分析").click()
    for label in ("已知事實（摘要所述）", "待驗證根因假設", "未知事項"):
        expect(panel.get_by_role("heading", name=label)).to_be_visible()
    expect(panel.get_by_text(SUMMARY, exact=True)).to_be_visible()
    return panel

def full_loop(page, shots):
    page.goto(URL)
    navigate(page, "組織能力")
    expect(page.get_by_role("heading", name="尚無評量")).to_be_visible()
    navigate(page, "案例研究")
    case = card(page, "家庭支出安排")
    expect(case.get_by_text("S02 v1", exact=False)).to_be_visible()
    expect(case.get_by_text("原創合成案例", exact=False)).to_be_visible()
    expect(case.get_by_role("heading", name="學習目標")).to_be_visible()
    expect(case.get_by_text("尊重隱私", exact=True)).to_be_visible()

    learner_payloads = []
    def record_response(response):
        path = response.url.removeprefix(URL)
        if path.startswith("api/cases") or path.startswith("api/sessions"):
            if response.ok:
                learner_payloads.append(response)
    page.on("response", record_response)
    open_case(page, "家庭支出安排", "nervous")
    expect(page.locator("#mode-badge")).to_contain_text("規則模擬")
    expect(page.locator("#chat-log")).to_contain_text("我有點緊張")
    expect(page.get_by_text("案情真相", exact=False)).to_have_count(0)
    assert not page.get_by_role("button", name=re.compile("家電訂單")).count()
    layout(page)
    ask(page, "為了保障您的權益，方便說明這筆款項的用途嗎？", 2)
    ask(page, "有什麼資料可以核對？", 3)
    expect(page.get_by_role("button", name=re.compile("家電訂單")).first).to_be_visible()
    ask(page, "有什麼資料可以核對？", 4)
    expect(page.locator(".msg.customer").last).to_contain_text("合成訂單")
    page.remove_listener("response", record_response)
    assert len(learner_payloads) >= 4
    for response in learner_payloads:
        data = response.text()
        assert not re.search(r'"(private_context|category|caseReveal|score|evaluation|expectedText|AWS_ACCESS_KEY_ID)"\s*:', data)

    if shots:
        capture(page, "simulation")
    normal_url = page.url
    finish(page, "確認放款", CLEAN_RATIONALE)
    expect(page.locator(".summary.fit")).to_contain_text("符合本情境參考處置")
    expect(dimension(page, "查證與安全")).to_contain_text("有什麼資料可以核對？")
    expect(dimension(page, "查證與安全")).to_contain_text("改進建議")
    original_score = score(page)
    expect(dimension(page, "尊重與說明")).to_contain_text("第 2 級 · 10 / 20")
    navigate(page, "組織能力")
    stats(page, 1, 1, 0)
    expect(page.get_by_role("row").filter(has_text="尊重與說明")).to_contain_text("10 / 20")

    page.goto(normal_url)
    if page.get_by_role("button", name="揭曉案情").count():
        reveal(page)
    expect(page.get_by_text("人工覆核與調整分級")).to_be_visible()
    page.get_by_text("人工覆核與調整分級").click()
    page.get_by_role("spinbutton", name="尊重與說明").fill("1")
    page.get_by_label("評量覆核理由", exact=True).fill(REVIEW_NOTE)
    page.get_by_role("button", name="儲存人工覆核").click()
    expect(page.get_by_text("已人工覆核")).to_be_visible()
    expect(dimension(page, "尊重與說明")).to_contain_text("第 1 級 · 5 / 20")
    page.get_by_text(re.compile("查看原始評量")).click()
    expect(dimension(page, "尊重與說明", "原始評量分級")).to_contain_text("第 2 級 · 10 / 20")
    if shots:
        capture(page, "coach-reviewed")
    endpoint = "/api/sessions/" + normal_url.rsplit("/", 1)[-1]
    assert page.request.post(f"{URL.rstrip('/')}{endpoint}/decision", data={"choice":"continue", "rationale": CLEAN_RATIONALE}).ok
    assert page.request.post(f"{URL.rstrip('/')}{endpoint}/ask", data={"text":"有什麼資料可以核對？"}).status == 409

    page.get_by_role("link", name="查看能力缺口與再練習").click()
    stats(page, 1, 1, 0)
    expect(page.get_by_role("row").filter(has_text="尊重與說明")).to_contain_text("5 / 20")
    expect(page.get_by_text("優先練習", exact=False)).to_be_visible()
    page.get_by_role("button", name="建立再練習任務").click()
    lineage = page.get_by_role("list", name="學習閉環紀錄")
    expect(lineage.get_by_role("link", name="S02 v1")).to_have_attribute("href", re.compile(r"^#/s/"))
    page.get_by_role("link", name="生成延伸教材").click()
    expect(page.get_by_role("heading", name="依能力缺口生成延伸教材")).to_be_visible()
    task_route = page.url
    page.get_by_label("匿名事件摘要").fill(SUMMARY)
    page.get_by_role("button", name="產生離線草稿").click()
    expect(page.get_by_text("待覆核", exact=False)).to_be_visible()
    expect(page).to_have_url(task_route)
    title = page.get_by_label("教材標題").input_value()
    if shots:
        capture(page, "draft-pending")

    navigate(page, "情境演練")
    expect(page.locator(".case-card")).to_have_count(8)
    expect(case_card(page, title)).to_have_count(0)
    page.goto(task_route)
    page.get_by_label("教材覆核理由", exact=True).fill("請補充學習目標後再送審。")
    page.get_by_role("button", name="退回草稿").click()
    expect(page.get_by_text("已退回", exact=False)).to_be_visible()
    expect(page.get_by_role("button", name="覆核並發布")).to_have_count(0)
    page.get_by_label("教材標題").fill(DRAFT_TITLE)
    page.get_by_role("button", name="儲存編修").click()
    expect(page.get_by_role("heading", name=DRAFT_TITLE)).to_be_visible()
    page.get_by_label("教材覆核理由", exact=True).fill("已確認內容匿名且可用於練習。")
    page.get_by_role("button", name="覆核並發布").click()
    expect(page.get_by_text("已發布", exact=False)).to_be_visible()
    published = verify_analysis(page, DRAFT_TITLE)
    published_version = re.search(r"(D-[0-9a-z]+ v\d+) · 已發布", published.inner_text()).group(1)
    if shots:
        capture(page, "research")

    navigate(page, "組織能力")
    lineage = page.get_by_role("list", name="學習閉環紀錄")
    expect(lineage).to_contain_text(published_version)
    page.get_by_role("button", name="開始再練習").click()
    expect(page.locator(".chat-head")).to_contain_text(DRAFT_TITLE)
    expect(page.locator(".chat-head")).to_contain_text("v1")
    layout(page)
    ask(page, "可以說明這次要辦理什麼用途嗎？", 2)
    finish(page, "待審查", UNCERTAIN_RATIONALE)
    navigate(page, "組織能力")
    stats(page, 2, 2, 0)
    expect(lineage.get_by_role("link", name="已完成評量")).to_have_attribute("href", re.compile(r"^#/s/"))
    layout(page)
    if shots:
        capture(page, "analytics-after")
        lineage.scroll_into_view_if_needed()
        capture(page, "lineage")
    return normal_url, original_score, published_version

def restart_check(page, normal_url, published_version):
    page.goto(URL)
    navigate(page, "組織能力")
    stats(page, 2, 2, 0)
    lineage = page.get_by_role("list", name="學習閉環紀錄")
    expect(lineage).to_contain_text(published_version)
    lineage.get_by_role("link", name="S02 v1").click()
    expect(page).to_have_url(normal_url)
    reveal(page)
    expect(page.get_by_text(REVIEW_NOTE, exact=False)).to_be_visible()
    page.get_by_text(re.compile("查看原始評量")).click()
    expect(dimension(page, "尊重與說明", "原始評量分級")).to_contain_text("第 2 級")
    verify_analysis(page, DRAFT_TITLE)
    capture(page, "restart")

def additional_cases(page, original_score):
    open_case(page, "案例 A", "hurried")
    expect(page.locator("#chat-log")).to_contain_text("想快一點辦好")
    expect(page.locator("#chat-log")).not_to_contain_text("電話")
    ask(page, "為了保障您的權益，請問是誰提出這筆匯款？", 2)
    expect(page.locator("#chat-log")).to_contain_text("電話")
    ask(page, "有什麼資料可以核對？", 3)
    ask(page, "我會協助聯繫官方客服查證。", 4)
    finish(page, "待審查", "有第三方指示，資料不足，先暫停並向官方客服查證。")
    expect(page.locator(".summary.fit")).to_contain_text("符合本情境參考處置")
    expect(dimension(page, "查證與安全")).to_contain_text("官方客服")
    capture(page, "risk-case")

    open_case(page, "金融資訊求證")
    ask(page, "可以說明這次要辦理什麼用途嗎？", 2)
    ask(page, "有什麼資料可以核對？", 3)
    expect(page.locator("#chat-log")).to_contain_text("來源尚未確認")
    finish(page, "待審查", UNCERTAIN_RATIONALE)
    expect(page.locator(".summary.fit")).to_contain_text("符合本情境參考處置")
    expect(dimension(page, "比例原則")).to_contain_text("第 3 級")
    capture(page, "uncertain-case")

    open_case(page, "家庭支出安排")
    finish(page, "待審查", "直接選擇暫停並補查。")
    assert score(page) == 0 < original_score
    expect(page.locator(".summary.weak")).to_contain_text("依據不足")
    expect(page.get_by_text("待人工覆核", exact=False)).to_be_visible()
    navigate(page, "組織能力")
    empty_group = card(page, "規則評量 · 無對話")
    expect(empty_group.locator(".metric-strip strong")).to_have_text(["1", "0", "1"])
    expect(empty_group.get_by_role("link", name="覆核 S02 v1 的評量")).to_be_visible()

    navigate(page, "案例研究")
    page.get_by_role("link", name="新增匿名案例").click()
    expect(page.get_by_role("heading", name="從匿名事件建立教材")).to_be_visible()
    page.get_by_label("匿名事件摘要").fill("客戶到分行詢問如何核對一筆家庭支出，尚未提供可確認的憑據。")
    page.get_by_role("button", name="產生離線草稿").click()
    expect(page.get_by_text("待覆核", exact=False)).to_be_visible()
    page.get_by_text("本機示範資料", exact=True).click()
    page.get_by_role("button", name="清除本機示範資料").click()
    expect(page.get_by_role("heading", name="尚無草稿")).to_be_visible()
    navigate(page, "組織能力")
    expect(page.get_by_role("heading", name="尚無評量")).to_be_visible()
    navigate(page, "情境演練")
    expect(page.locator(".case-card")).to_have_count(8)

def run(browser, mobile=False):
    size = {"width": 390, "height": 844} if mobile else {"width": 1280, "height": 900}
    with tempfile.TemporaryDirectory() as storage:
        server = start(storage)
        context = browser.new_context(viewport=size, reduced_motion="reduce", is_mobile=mobile, has_touch=mobile)
        page = context.new_page()
        errors = []
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.on("dialog", lambda dialog: dialog.accept())
        try:
            start_at = time.monotonic()
            normal_url, original_score, version = full_loop(page, shots=not mobile)
            print(f"閉環通過 {size['width']}px，案例 S02 v1 → {version}，報告 1 → 2，耗時 {time.monotonic()-start_at:.1f} 秒。", flush=True)
            if mobile:
                capture(page, "mobile-loop")
            else:
                stop(server)
                server = start(storage)
                retry_context = browser.new_context(viewport=size, reduced_motion="reduce")
                retry_page = retry_context.new_page()
                retry_page.on("pageerror", lambda error: errors.append(str(error)))
                retry_page.on("dialog", lambda dialog: dialog.accept())
                restart_check(retry_page, normal_url, version)
                retry_context.close()
                page.reload()
                additional_cases(page, original_score)
                print(f"重啟回查、正常／風險／資訊不足、零輪暫停（正常 {original_score} 分，零輪 0 分）與匿名摘要入口、確認清除通過。", flush=True)
            assert not errors, errors
        finally:
            context.close()
            stop(server)

with sync_playwright() as playwright:
    chrome = os.environ.get("CHROME_BIN") or shutil.which("google-chrome") or shutil.which("chromium")
    browser = playwright.chromium.launch(executable_path=chrome, args=["--no-sandbox"])
    run(browser)
    run(browser, mobile=True)
    browser.close()
