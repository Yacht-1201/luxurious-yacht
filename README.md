# ShieldLab｜防詐組織學習平台

Nailoong Tech Unit（第 48 隊）· 2026 臺大 × 華南金融科技黑客松 · 賽道二 AI for Trust & Safety

在瀏覽器練習臨櫃核對客戶需求，查看五維能力和逐字證據，讓主管把實際練習缺口轉成待審教材。內建 19 個原創合成情境（C01–C13、S01–S06），涵蓋正常、風險及資訊不足，並依 165 官方統計的手法排行分組。教材可編修、退回、核准、發布及再練。附件、處置星等、逐輪重問、並排比較和 PNG 成績卡都保留。

## 功能一覽

| 頁面 | 給誰 | 內容 |
|---|---|---|
| 情境演練 `#/` | 學員 | 只有兩個練習模式：**個案練習**（全部固定情境合成一個入口，進去後用對話頁的下拉選單切換情境、客戶狀態、語言）與**隨機客戶**。輸入姓名（選填組別）後開始。多輪對話、三種客戶風格；客戶可說國語／English（英文客戶只聽得懂英文）並附中文字幕，可朗讀台詞與語音輸入。卡住時只提示還沒問到的大方向。結案後分段揭曉星等、徽章、時間軸與儀表圖表 |
| 防詐情報 `#/intel` | 全部 | 165 官方受害統計（件數與財損前五名）、「每日新型手法」（主管可收錄附官方或主要新聞來源的匿名摘要，轉成教材草稿），以及依官方排行分組的手法分類，每類可直接開始練習 |
| 我的成績 `#/me` | 學員 | 個人歷次分數、走勢與五維雷達 |
| 學員成果 `#/team` | 主管 | 我的班／未分班／全部學員；次數、平均、進步幅度、最弱能力、能力熱度圖；認領與指派學員 |
| 成效估算 `#/effect` | 主管 | 首次 vs 最近、同案例重練的前後比較，附 95% 信賴區間、效果量與限制說明；CSV 匯出 |
| 班級週報 `#/report` | 主管 | 期間內演練數、合格率、最弱能力、建議加練案例、需關心名單；可複製成文字或列印成 PDF |
| 案例研究 `#/research` | 主管 | 案例來源、版本、已知與未知，可建立延伸教材 |
| 組織能力 `#/organization` | 主管 | 依演練與評量來源分組的五維聚合、趨勢、評等分布，建立再練習任務 |
| 教材工作臺 `#/learning` | 主管 | 草稿編修、退回、核准、發布，發布後才出現在選案頁 |

情境演練頁的新機制（12/3）：
- **隨機客戶**：題型選「隨機客戶」，系統抽案情、年齡層（年輕人／中年人／長者）、情緒與「態度」（配合坦白／深信不疑／半信半疑／警覺）；進行中不洩漏案情，結案才揭曉。
- **處置三選一**：確認放款／待審查（要寫審查什麼）／請警方協助（要寫報請原因）；另有最多 8 分的「理由分」。
- **櫃台場景**：客戶外觀依年齡層與性別更換，表情隨耐心變化，叫號與後方排隊依時間變化（每 30 秒走一號、每 45 秒多一位排隊，最多 8 位）。
- **提示只給方向**：「不知道怎麼問？」只列還沒問到的大方向，不給現成問法；英文客戶只聽得懂英文，用中文問他會說聽不懂（算一輪、耐心下降、不洩漏資訊）。
- **耐心分**：結案時客戶剩下的耐心 × 6 分（最多 +6），問得精準、不繞圈子的人拿得多；和速度分（最多 +10，看作答時間）同一道門檻。
- **顧客心得**：結案時由「扮演客戶的人」評櫃員的溝通方式（聽得懂／被尊重／有安全感），最多加 5 分，不影響成效估算用的核心分數。

主管頁可一鍵載入 10 位標示「（示範）」的虛構學員供展示，成效估算、週報與匯出都可勾選「只看真實學員」排除。

## 安裝及啟動

使用 Node.js 22.9 以上。解壓後，在專案資料夾執行：

```bash
node -v
FORCE_MOCK=1 npm start
```

在同一台電腦開啟 [ShieldLab](http://127.0.0.1:3000)。離線模式免安裝相依套件。預設只監聽本機。若 3000 已使用，執行 `PORT=3100 FORCE_MOCK=1 npm start` 並以 3100 開啟。終端機按 Ctrl+C 即可關閉。

### 主管登入

主管名單在 [data/supervisors.json](data/supervisors.json)。沒設 PIN 時是本機展示模式，主管頁不驗證身分。**透過隧道網址（`ALLOW_TUNNEL_HOST`）開放給別人試用前，務必設定 PIN**，否則任何人都能進主管頁：

```bash
SUPERVISOR_PINS=大遊艇:<PIN1>,黃以甯:<PIN2>,劉書翔:<PIN3>,賴伯恩:<PIN4> FORCE_MOCK=1 npm start
```

PIN 不要提交到 GitHub，也不要含逗號、冒號、中文或空白。另可設 `SUPERVISOR_PIN` 作為總管 PIN。學員演練不需要 PIN。

### 部署成公開連結（Render）

不需要終端機，全部在 [Render](https://render.com) 網頁上操作：

1. 註冊 Render 後按 **New → Web Service**，選 **Public Git Repository**，貼上本 repo 網址。
2. Runtime 選 Node，Build Command 填 `npm install`，Start Command 填 `npm start`，Instance Type 選 Free。
3. 在 **Environment Variables** 加入：`ANTHROPIC_API_KEY`（金鑰）、`SUPERVISOR_PINS`（主管 PIN，格式見上節）、`NODE_VERSION`＝`22`。
4. 按 Deploy，完成後頁面上方的 `https://….onrender.com` 就是連結。

伺服器偵測到 Render 會自動對外開放並只放行該網址。免費方案閒置 15 分鐘會休眠，下次開啟需等約一分鐘；休眠或重新部署後，演練紀錄與學員資料會清空（展示前可在主管頁重新載入示範資料）。其他主機可用 `HOST=0.0.0.0` 搭配 `PUBLIC_HOSTS=你的網域` 達成相同效果。

### 接通 AI（Anthropic API key）

在專案資料夾建立 `.env`（已被 gitignore，不會提交），設定範本在 [.env.example](.env.example)：

```bash
ANTHROPIC_API_KEY=sk-ant-你的金鑰
# 選填：預設 claude-sonnet-5-5；想更快、更省可改 claude-haiku-5-5
# ANTHROPIC_MODEL=claude-haiku-5-5
```

然後執行 `npm start`（不要加 `FORCE_MOCK=1`）。設了金鑰後，語意辨識、客戶台詞、英文／台語翻譯、五維 AI 評量與教材草稿都由同一把金鑰處理；不需要 `npm ci`，也不需要 AWS。若只想讓演練走 AI、評量與草稿維持規則版，加 `SHIELDLAB_AI=0`。

結案時會多 1 次模型呼叫，由「扮演客戶的人」寫顧客心得（加分最多 +5）；要省這 1 次呼叫就設 `BEDROCK_CUSTOMER_REVIEW=0`（名稱沿用舊的，Anthropic 也適用），會改用規則版心得。

上台前執行 `npm run check:live`，會用同一組設定實際問兩輪，確認語意辨識與客戶台詞都走 AI。金鑰只在伺服器端讀取，不會送到瀏覽器，也不要寫進任何會提交的檔案。

`FORCE_MOCK=1` 會強制離線（規則模擬），可作為網路或額度出問題時的備援。舊的 Amazon Bedrock 接法仍保留在 `lib/bedrock.js`，只在沒有 `ANTHROPIC_API_KEY` 時才會被使用，本文件不再說明。

### 錄影操作

先正常完成一局演練，揭曉後查看「五維證據式評量」；若使用額外模型模式，點擊按鈕產出評量。可開啟人工覆核、更改有證據的分級並儲存理由。前往「組織能力」建立再練習任務，從該任務生成教材。如果要以匿名事件作起點，直接打開「教材工作臺」或從「案例研究」建立延伸教材。儲存編修後填覆核理由並發布，再回到組織能力開啟再練習。詳見 [Demo、Pitch 與評審問答](docs/DEMO.md)。

## 架構

```mermaid
flowchart TD
    R["案例研究"] --> D["待審教材"]
    D --> A["人工核准"]
    A --> S["多輪演練"]
    S --> C["五維評量"]
    C --> O["組織能力"]
    O --> D
    O --> S
    S -.-> B["Claude API"]
    D -.-> B
    C -.-> B
```

瀏覽器使用原生 JavaScript，Node HTTP 伺服器由 `lib/engine.js` 驅動既有案例解鎖及分支，`lib/coach.js` 計算能力評量，`lib/learning.js` 負責教材、覆核及分組分析。所有狀態由單程序以原子換檔寫入 `var/sessions.json`。可用 `SESSIONS_FILE` 指向測試用檔案，舊版陣列格式會自動讀取。已發布教材不可原地編修，可由案例研究建立延伸教材。教材 ID、版本、來源案例與任務連結會留存。

## 資料與限制

- C01–C13 是團隊原創的合成情境（由 [scripts/gen-cases.py](scripts/gen-cases.py) 產生），S01–S06 來自 [原始規格種子](docs/spec/03_cases.json)，以合成台詞與查證紀錄供演練。原有 A/B 兩案已移到 `test/fixtures/cases/`，只在自動測試載入。專案無真實客戶或真實交易資料。
- 選案頁的手法排行取自 165 打詐儀錶板公開統計（[data/threat-intel.json](data/threat-intel.json)），分組標題不含手法名稱以免洩漏案情。C13（視訊／Deepfake）標示為新興風險、非官方排行。
- 台語為文字字幕、無語音；內建翻譯詞庫目前只涵蓋 C01 與 C13，其他案例需連上模型即時翻譯，失敗時只顯示國語。語音輸入使用瀏覽器內建 SpeechRecognition，Chrome 會將音訊送到 Google。
- 公開來源衍生教材可保存 HTTPS 來源，編輯者須核對摘要並處理匿名性。離線範本將輸入摘要、待驗證假設和未知分開；模型輸出同樣須覆核。公開背景見 [中央社 2025-08-07](https://www.cna.com.tw/news/afe/202508070194.aspx) 與 [原始 PRD](docs/spec/01_PRD.md)。
- 五維訓練分數與原有處置星等各有用途。離線評量以可見文字規則作示範，分級可能漏掉同義表達。模型評量由程式核對逐字引文與權重，文字品質、跨次一致性及銀行實務效度仍需試辦。
- 組織能力依演練來源及評量來源分組，標示混合模式，待覆核與零輪報告先排除於平均分數。全部資料皆為合成練習；示範學員只在主管手動載入時建立，並在畫面與 CSV 中標示「示範」。
- 成效估算為學員自己的前後比較，沒有對照組，含練習效應與案例難度差異，不代表銀行實際成效。
- 學員登入只有姓名、無密碼；主管 PIN 是單機原型的簡易保護，不是正式身分認證，也沒有分行資料隔離。模型提示與結構驗證降低部分風險，無法全面辨識提示注入或匿名化不足。正式導入前須補齊權限、稽核及資料保留制度。
- 教材工作臺底部可清除本機示範資料（僅限管理員），會保留內建案例。僅清除目前演練和其重練分支可用右上「重新開始」。

## 執行測試

```bash
npm test
python3 test/ui-learning.py
```

`npm test` 中的 `test/anthropic.test.js` 以本機假的 Anthropic 伺服器驗證 API key 接法（辨識、台詞、評量、草稿、重試）。畫面測試需 Python Playwright 與 Chromium（可設 `CHROME_BIN` 指定執行檔）。所有自動化驗收用本機資料及模型測試替身，不動用真實模型額度。詳見 [實測報告](TEST_REPORT.md)。

## 既有演練機制

### 畫面如何標示「實際使用」什麼

- 徽章 **已接通模型：型號**（綠）＝已設定 `ANTHROPIC_API_KEY`，對話頁上方會說明 AI 負責辨識與台詞。
- 徽章 **規則模擬模式（未接通 AI）**＝沒有設定金鑰，或設了 `FORCE_MOCK=1`。
- 每一輪客戶回覆都有標籤：`AI 辨識・AI 生成台詞`／`規則模擬`／`語意辨識失敗（錯誤名稱），改用規則`等，失敗會寫明是哪一階段。

## 運作方式

每一輪提問：

1. **語意辨識**：AI（或規則模擬）只拿「意圖定義」與最近對話，不拿任何案情，輸出這句話在問哪些意圖。模型回傳案例沒有的意圖 id 會被丟掉。
2. **程式決定可揭露的資訊**：依案例資料的 `triggers` 判斷本輪新取得哪些線索；`probes` 處理「問過但客戶不給答案」。
3. **客戶台詞**：接通 AI 時由模型生成，但模型只收到已揭露與本輪允許的事實；輸出若含不該揭露的內容、簡體字或角色錯亂，退回案例預寫台詞（`mockReply` 等）。規則模擬模式一律用預寫台詞。
4. 結案回饋的引用一律由輪次 ID 從伺服器紀錄取得原句，不經過模型。

### AI 呼叫規則

- **每輪最多兩次呼叫**：語意辨識一次、客戶台詞一次；選英文或台語時再加一次翻譯。一般結案與建立重練分支不呼叫模型。五維評量與教材草稿只在使用者按下按鈕時呼叫。
- **重試**：節流（429）、過載（529）、5xx 與逾時等一下再試一次；金鑰錯誤（401）等不重試。評量與草稿若輸出不是合法 JSON，會再要求一次。
- 重試用盡或不可重試的失敗：該輪改用規則模擬或預寫台詞並標示，流程不中斷；評量與草稿則提示可改用離線版本。

線索有三種證據強度：`self_report`（客戶自述）、`corroborated`（有佐證可核對）、`none`（客戶表示無佐證）。自述可被其他線索佐證（`corroboratedBy`）。櫃員「問過」或只在理由裡「猜到」都不算取得；處置評估只看對話中實際取得的線索。

附件由伺服器依「該演練是否已揭露對應線索」放行，未揭露時回 403。

## 遊戲化與結案揭曉（v2 改版）

- **櫃台場景**：對話頁上方是動態櫃台（客戶表情、後方排隊人數、叫號）。表情與排隊**只依你的問法與輪數**計算（太模糊、重複問、問太久都會讓客戶耐心下降），**不依案情**；A、B 兩案問同樣的話，數值與表情一模一樣（有測試守著）。
- **證據儀表**：右側色條只統計「已經取得」的資訊（有佐證／客戶自述／客戶表示無佐證），不會透露還有幾項沒問到。
- **分段揭曉**：結案後先只看到自己的決定與理由，按「🎭 揭曉案情」才出現星等、分數、徽章、案情真相、關鍵時刻、回放時間軸、處置評估、已取得與待查證、完整對話。揭曉狀態存在瀏覽器 sessionStorage，重新整理不會重播；重新開始會清掉。
- **星等與分數**：由處置評估等級決定（符合本情境參考處置 3★ 80 分、可接受 2★ 65、依據不足 1★ 40、不適合 0★ 20），每枚徽章 +4 分、上限 100。顯示的「判斷＋徽章」是封頂後的實際加分。
- **徽章**：定義在 `data/badges.json`（`id / icon / title / desc / when`），由伺服器依對話紀錄判定，每枚徽章會指向真正發生的那一輪，可點回原句。`when` 可用條件：`askedAny`、`askedAll`（意圖 id）、`minTurns`、`maxTurns`、`noVague`、`noRepeat`、`rationaleSupported`、`nothingPending`、`levelAny`；載入時會驗證欄位與意圖 id，寫錯會在啟動時報錯。
- **成績卡**：「下載成績卡（PNG）」在瀏覽器內以 canvas 繪製，只含處置、星等、分數、徽章與統計，**不含案情與對話內容**，轉貼不會劇透。
- **重練比較**：並排比較頁有兩邊星等、分數與增減分。
- 動畫只讓「新出現」的內容播放；系統設定「減少動態效果」時全部關閉。

## 新增案例

在 `data/cases/` 放一個 JSON（`case-c01.json` 為範本，或修改 `scripts/gen-cases.py` 後重新產生），重啟即生效；格式有誤時啟動會直接報錯並指出欄位。

| 欄位 | 說明 |
|---|---|
| `id` `label` `opening` | 代號、選案顯示名稱、客戶開場白 |
| `persona` | 客戶說話風格（給模型） |
| `fixedFacts[]` | 固定事實；`speakable: true` 才會交給模型當「一律可說」 |
| `fallbackReplies[]` | 問到範圍外時的通用回覆（不得含案情） |
| `clues[]` | 線索：`id`、`title`/`summary`、`evidence`、`triggers`（揭露條件＝意圖 ID）、`probes`（問過但不給答案）、`disclosure`（給模型的事實）、`mockReply`/`repeatReply`（模擬台詞）、`attachments`、`corroboratedBy`、`needsCorroboration`、`keyClue`、`suggestedQuestion`、`rationaleHints` |
| `scoring.decisions` | 評分依據：三種處置各一串規則，由上而下第一條符合者生效；條件 `has`/`hasAny`/`hasNot`/`citesObtained`，等級 `fit`/`acceptable`/`weak`/`unfit` |
| `scoring.caseSummary` `expectedText` | 結案顯示的案例全貌與演練預期 |
| `intents[]`（選填） | 本案專屬意圖；共用意圖在 `data/intents.json` |

意圖定義（`data/intents.json`）的 `description`/`examples` 給模型分類用，`patterns` 是規則模擬模式用的正規式（陣列＝需同時符合）。附件 HTML 放 `data/attachments/`。

## 目錄

```
server.js            HTTP 伺服器與 API
lib/engine.js        線索揭露、回饋、評估、重練分支、並排比較
lib/llm.js           AI 接法（Anthropic API key → 規則模擬）、辨識、台詞、翻譯、結構化輸出
lib/bedrock.js       舊的 Bedrock 轉接層（保留，未設 API key 時才會用到）
lib/prompts.js       語意辨識提示詞與解析
lib/mock.js          規則模擬（關鍵字辨識＋預寫台詞）
lib/cases.js         案例載入與驗證
lib/store.js         工作階段（記憶體＋JSON 落地）
lib/coach.js         五維規準、逐字驗證、人工覆核
lib/learning.js      案例研究、教材審核、組織能力與再練習
lib/curriculum.js    三種客戶風格與 S01–S06 種子情境
lib/team.js          學員登入、學員成果彙整
lib/supervisors.js   主管帳號、PIN 驗證與分班
lib/history.js       歷次演練彙整（圖表用）
lib/effect.js        成效估算（前後比較、信賴區間）
lib/report.js        班級週報
lib/export.js        CSV 匯出（防公式注入）
lib/threat.js        官方手法排行、每日新型手法收錄
lib/translate.js     客戶台詞英文／台語版本與字幕
lib/demo.js          示範學員資料
data/                intents.json、badges.json、supervisors.json、threat-intel.json、translations-common.json、cases/、attachments/
public/              前端（原生 JS，無建置步驟）；charts.js 自製 SVG 圖表、speech.js 朗讀與語音輸入
scripts/             gen-cases.py（產生 C 系列案例）、live-check.js（上台前檢查）、bedrock-check.js（舊）、review-handoff.js
test/                npm test 的各組測試、ui-*.py（Playwright）、fake-aws/（舊 Bedrock 測試用的假 SDK）、fixtures/cases/（A/B 測試案例）
```

## 階段交接與獨立審查

每個重大階段將實測結果、決策與附圖記入 `docs/reviews/`，再執行：

```bash
npm run review:handoff -- 2026-12-02-competition-rc
```

以本次階段代號替換範例，會更新根目錄的 [REVIEW_HANDOFF.md](REVIEW_HANDOFF.md)。可用 `SHOTS=docs/reviews/evidence/<階段代號> python3 test/ui-learning.py` 從合成測試操作擷取畫面。審查觸發、回覆處理及重測流程見 [AGENTS.md](AGENTS.md)。

## 網站驗收重跑

離線使用 `FORCE_MOCK=1 npm start` 開啟 [http://127.0.0.1:3000](http://127.0.0.1:3000)。測試完成後可按 `Ctrl+C`。用 Playwright 與 Chromium 執行下列驗收，指令自行建立合成測試資料與測試伺服器。

```bash
npm test
python3 test/ui-learning.py
```

`test/ui-learning.py` 走桌面與手機全閉環、重啟回查及三類情境。要保存畫面，可用 `SHOTS` 指定資料夾。
