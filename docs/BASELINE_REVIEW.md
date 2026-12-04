# PROJECT_STATUS — 銀行臨櫃防詐演練

> 狀態快照日期：2026-12-02（版本 `0.1.0`，尚未對外上線）
> 用途：交給外部審查者（產品＋技術）時的單一事實來源。本文件區分三種說法，請審查者留意：
> **【已驗證】**＝我在本次盤點中實際執行或重現過；**【程式碼推斷】**＝讀程式碼得出、沒有實際重現；**【未驗證】**＝目前沒有證據。
> 專案內所有人物、單據、情境均為虛構，僅供防詐教育訓練。

---

## 1. 專案是什麼

- **名稱**：銀行臨櫃防詐演練（臺大 × 華南金融科技黑客松參賽作品，預定展示日 2026-12-04）。
- **使用者**：銀行櫃員／新進行員（訓練情境）。
- **核心玩法**：櫃員用自然語言向「AI 客戶」發問（客戶只說「我要匯三萬元給朋友。」），問出背景後，選擇處置——**繼續核對／暫停並補查／請主管協助**——並用一句話寫理由。結案後揭曉案情、顯示取得與未取得的資訊、評估處置、給星等／分數／徽章，並可回到任一輪「重問」做並排比較。
- **兩個案例**（開場白完全相同，背景要靠問出來）：
  - **案例 A**：電話指示下的匯款（疑似詐騙），預期處置＝暫停並補查。
  - **案例 B**：分攤旅費的正常匯款，有訂房確認單與分攤紀錄可核對，預期處置＝取得佐證後可繼續核對。
- **產品原則（設計約束）**：
  1. 進行中**不得洩漏**尚未揭露的線索（含任何 API 回應、提示詞、畫面）。
  2. 結案回饋裡的「引用原句」一律由伺服器紀錄取得，不經過模型。
  3. 畫面必須誠實標示**實際**使用的是 Bedrock、Anthropic 還是「規則模擬」。
  4. 金鑰只存在伺服器環境變數，不進程式碼、不進前端。
  5. 客戶「耐心／排隊」等壓力表現只依櫃員問法與輪數計算，**與案情無關**。

---

## 2. 架構總覽

```
瀏覽器（原生 JS 單頁，hash 路由）
  #/               選案
  #/s/:id          對話（進行中）或 結案回饋（已結案；先停在「你的決定」，按「揭曉案情」才顯示結果）
  #/compare/:parentId/:branchId   並排比較
        │  fetch /api/*  （無登入；以隨機 session id 區分演練）
        ▼
server.js（Node http，零框架）── 靜態檔 public/ ＋ REST API
        │
        ▼
lib/engine.js（遊戲核心：由「turns 重播」推導一切狀態）
   ├─ lib/llm.js        供應商選擇與統一介面：classify() / customerReply() / status()
   │     ├─ lib/bedrock.js   Amazon Bedrock Converse（單一佇列、重試、降級、健康狀態）
   │     ├─ Anthropic Messages API（舊接法，直接 fetch）
   │     └─ lib/mock.js      規則模擬（關鍵字／正規式 + 預寫台詞）
   ├─ lib/prompts.js    語意辨識提示詞與解析（只含「意圖定義」，不含案情）
   ├─ lib/cases.js      載入並驗證 data/（案例、意圖、徽章）
   └─ lib/store.js      記憶體 Map ＋ var/sessions.json 落地
data/  intents.json、badges.json、cases/case-a.json、case-b.json、attachments/*.html
```

### 一輪提問的資料流（`POST /api/sessions/:id/ask`）
1. `engine.ask` 驗證：狀態需為 active；去空白後 1–200 字；未超過 30 輪；同一 session 若正在處理上一題回 429。
2. **語意辨識** `llm.classify`：輸出「這句話在問哪些意圖（intent id）＋是否太模糊（vague）」。模型回傳案例沒有的 id 會被丟棄。
3. **程式決定揭露**：`planTurn` 依案例 `clues[].triggers` 判斷本輪新取得哪些線索；`probes` 處理「問過但客戶不給答案」。
4. **客戶台詞**：Bedrock／規則模擬模式下，一律由程式從案例資料（`mockReply` 等）組出；**不是模型生成**。只有舊的 Anthropic 接法會讓模型生成回覆。
5. 記錄這一輪（含 `engine`：bedrock／llm／mock／mock-fallback），存檔，回傳 `publicSession`。

### 狀態是「重播」出來的
`obtainedMap`、`probeMap`、`pressureOf`、`flagsOf`、評估、徽章全部從 `session.turns` 重新計算；所以任何一輪「當時的狀態」都能還原，重練分支只需複製前綴輪次。

---

## 3. 技術框架與依賴

| 項目 | 內容 |
|---|---|
| 執行環境 | Node.js。`package.json` 宣告 `>=20.6`；README 寫「20.6 以上」；`server.js` 檔頭註解仍寫「18+」（不一致，見 §12）。沙盒實測 v22.23.5；使用者本機 v26.14.0。 |
| 後端 | 原生 `node:http`，無 Express；無資料庫；無建置步驟。 |
| 前端 | 原生 JavaScript（`public/app.js`，815 行，單一檔案）＋ CSS（368 行）＋ 單一 `index.html`；無框架、無打包、無 TypeScript。場景插圖為內嵌 SVG；成績卡為瀏覽器端 canvas 產 PNG。 |
| 執行期依賴 | 僅 `@aws-sdk/client-bedrock-runtime ^3.700.0`（**選用**：沒設 `BEDROCK_MODEL_ID` 時不會載入）。**沒有 lockfile**。 |
| 啟動 | `npm start` ＝ `node --env-file-if-exists=.env server.js`（預設 `PORT=3000`）。 |
| 測試工具 | Node 內建（`assert`、`child_process`）＋ **Python Playwright 與本機 Chrome**（`test/ui-*.py`，**未在 `package.json` 宣告**；`ui-check.py` 寫死 `executable_path="/usr/bin/google-chrome"`）。 |
| 無 | CI、lint、formatter、型別檢查、Dockerfile、部署設定、日誌框架、監控。 |

### 程式規模（行數）
`server.js` 142｜`lib/engine.js` 455、`bedrock.js` 155、`llm.js` 119、`cases.js` 84、`prompts.js` 49、`store.js` 46、`mock.js` 41｜`public/app.js` 815、`style.css` 368、`index.html` 39｜`test/acceptance.js` 550、`bedrock.js` 299、`ui-check.py` 200、`ui-bedrock.py` 78｜資料：`intents.json` 102、`case-a.json` 165、`case-b.json` 165、`badges.json` 58。

---

## 4. HTTP API

| 方法與路徑 | 說明 |
|---|---|
| `GET /api/status` | 目前實際模式與標籤（`mode: mock｜llm｜bedrock`、`degraded`、`errorName`、`model`、`region`…）。 |
| `GET /api/cases` | 選案清單，只回 `id／label／notice`，不含任何案情。 |
| `POST /api/sessions` `{caseId}` | 建立演練。 |
| `GET /api/sessions/:id` | 公開視圖（`publicSession`）：對話、已取得資訊、`pressure`、分支清單；**進行中不含星等／分數／案情／期望處置**。 |
| `DELETE /api/sessions/:id` | 只放棄「還沒結案」的對話（再抽一位、換設定、重新開始）；已結案的成績或其底下有已結案的重練，一律回 409「已結案的成績不能刪除」。 |
| `POST /api/sessions/:id/ask` `{text}` | 發問一輪。 |
| `POST /api/sessions/:id/decision` `{choice, rationale}` | 提交處置（`continue｜pause｜supervisor`，理由 4–200 字）並結案。 |
| `GET /api/sessions/:id/feedback` | 結案回饋（星等、分數、徽章、時間軸、案情真相…）；未結案回 409。 |
| `POST /api/sessions/:id/branch` `{turnId}` | 從某輪「發問前」開重練分支（`"END"`＝接在最後一輪之後補問）。 |
| `GET /api/sessions/:id/compare/:branchId` | 並排比較。 |
| `GET /api/sessions/:id/attachments/:attId` | 附件（模擬單據 HTML）。**只在對應線索已於「這個演練」揭露後才放行**，否則 403；回應帶 CSP `default-src 'none'; style-src 'unsafe-inline'`。 |

其他：請求本文上限 20 KB（413）；所有回應 `cache-control: no-store`；靜態檔路徑穿越有檢查（**【已驗證】** `..%2f..%2fserver.js` → 403）。

---

## 5. 資料模型

**session**（存於 `var/sessions.json`，陣列）：`id`（8 byte 隨機 hex）、`caseId`、`status`（active／finished）、`turns[]`、`decision`（`{choice,label,rationale,at}`｜null）、`branchOf`、`forkTurnId`、`forkN`、`createdAt`；執行期旗標 `busy` 不落地。

**turn**：`id`（T1…）、`n`、`teller`、`reply`、`intents[]`、`vague`、`mode`（answer／clarify／fallback）、`newClues[]`、`repeatedClues[]`、`probes[]`、`engine`、`modelCalls`（Bedrock 實際呼叫次數，含重試）、`at`；分支前綴輪次另帶 `inherited: true`。

**案例 JSON**（`data/cases/*.json`，載入時驗證）：`id／label／opening／persona／fixedFacts／fallbackReplies／clues[]／scoring`。
- `clues[]`：`id、keyClue、title、pendingTitle、summary、evidence(self_report｜corroborated｜none)、needsCorroboration、corroboratedBy[]、triggers[]、probes{intent→line}、disclosure、mockReply、repeatReply、whyItMatters、suggestedQuestion、rationaleHints[](正規式)、attachments[]`。
- `scoring`：`expectedText`、`caseSummary`（結案才揭曉的案情）、`decisions{continue,pause,supervisor → 規則[]}`；規則 `{when:{has,hasAny,hasNot,citesObtained}, level, explain}`，**由上而下第一條符合者生效**。
- 目前：案例 A 4 條線索（`A_THIRD_PARTY` 關鍵、`A_NO_DOCS`、`A_PAYEE`、`A_PURPOSE`）；案例 B 4 條（`B_INITIATOR`、`B_PURPOSE`、`B_PAYEE` 為自述且需佐證，`B_DOCS` 為關鍵佐證、附 2 份模擬單據）。

**意圖**（`data/intents.json`，共 7 個，兩案共用）：`ask_initiator`、`ask_third_party`、`ask_scam_direct`、`ask_urgency`、`ask_docs`、`ask_payee`、`ask_purpose`。每個含 `description`、`examples`（給模型看）與 `patterns/strip`（給規則模擬用的正規式）。

**徽章**（`data/badges.json`，共 8 枚）：問到源頭、要求佐證、問清對象與用途、精準提問（≥3 輪且無模糊／重複）、理由有憑有據、滴水不漏（無待查證）、快狠準（≤6 輪且處置為最適合／可接受）、處置與證據相符（最適合）。條件欄位限於 `askedAny／askedAll／minTurns／maxTurns／noVague／noRepeat／rationaleSupported／nothingPending／levelAny`，載入時驗證。

**計分**（完全由程式規則決定，無模型參與）：處置評估等級→星等／稱號／基本分：最適合 3★ 防詐守門員 80、可接受 2★ 穩健櫃員 65、依據不足 1★ 還需要更多證據 40、不建議 0★ 這筆需要重新評估 20；每枚徽章 +4，總分上限 100（回報的 `scoreBonus` 是封頂後的實際加分）。

**櫃台壓力**（只看櫃員問法）：耐心起始 100，每輪 −3，太模糊 −8、重複問同一意圖 −8（下限 0）；排隊人數 `min(6, 1+⌊輪數/4⌋)`；表情：上一輪太模糊→困惑，上一輪重複或耐心<35→不耐煩，否則平靜；叫號 `20+輪數`。**耐心歸零沒有任何後果**（純表現層，不影響評分或能否發問）。

---

## 6. 已實作功能

| 功能 | 狀態 | 驗證方式 |
|---|---|---|
| 選案（只顯示代號，不含案情） | 完成 | API 測試斷言選案資料不含任何案情字詞 |
| 自由輸入提問 → 意圖辨識 → 程式揭露線索 | 完成 | API 測試（同義問法、反例、一句雙問、模糊、閒聊） |
| 不洩漏未揭露線索（API、Bedrock 請求、Anthropic 提示詞） | 完成 | 測試逐一檢查 API 回應與送給模型的請求不含秘密字串；B 案附件在 `ask_docs` 命中前回 403 |
| 證據強度標示（客戶自述／有佐證可核對／客戶表示無佐證）與「自述後來被佐證」 | 完成 | API 測試 |
| 模擬單據附件（B：訂房確認單、費用分攤紀錄） | 完成 | 403 gating 測試、UI 開啟測試 |
| 提交處置＋一句理由；理由「有依據／純推測」檢查（`rationaleHints` 正規式） | 完成（規則式） | API 測試 |
| 結案回饋：已取得／仍待查證、逐字引用原句、可跳回對話、建議追問 | 完成 | API＋UI 測試 |
| 分段揭曉：先看決定，按「揭曉案情」才顯示成績與案情；重新整理維持狀態 | 完成 | UI 測試 |
| 星等／分數／稱號／8 種徽章；回放時間軸；「最有價值的一問／最可惜的一刻」 | 完成 | API＋UI 測試 |
| 櫃台場景（客戶表情、排隊、叫號）、耐心條、證據儀表 | 完成 | UI 測試＋人工看截圖 |
| 重練分支（從任一輪發問前重問）＋並排比較（含兩邊星等分數與增減分） | 完成 | API＋UI 測試 |
| 重新開始／選擇下一個情境（不刪已結案成績；只放棄未結案對話，落地檔不殘留） | 完成 | API 測試（檢查落地檔） |
| 成績卡 PNG 下載（canvas；不含案情與對話內容） | 完成 | UI 測試（驗 PNG 檔頭）；人工看過 1 張 |
| 模式誠實標示（徽章與橫幅依「實際」模式變色；每輪標籤；Bedrock 失敗時改標「呼叫失敗…目前實際使用規則模擬」，恢復後自動切回） | 完成 | API＋UI（假 SDK） |
| 動畫只播新內容；`prefers-reduced-motion` 關閉動畫 | 完成 | UI 測試（檢查 computed animation） |
| 手機版（390 px 無橫向捲動、頂欄不固定） | 完成（僅 Chrome 模擬） | UI 測試 |
| 新增案例／徽章只需改 JSON（載入時驗證） | 完成 | 啟動時驗證；無額外測試 |

---

## 7. 尚未完成／刻意不做

**刻意不做（設計決定）**
- 不讓模型生成客戶台詞（Bedrock 模式只做語意分類），避免模型把未揭露線索說溜嘴。
- 不讓模型評分或判斷理由好壞，評估全為規則。

**尚未完成**
- 只有 **2 個案例／7 個意圖**，沒有題庫、難度分級、隨機化。
- 無登入／權限、無教官／主管後台、無多人同步、無成績紀錄或排行榜、無資料匯出。
- 無語音；僅繁體中文，無 i18n。
- 無正式資料庫、無資料保存期限／清除機制、無備份。
- 無部署文件與設定（Dockerfile、HTTPS、反向代理、程序管理）、無 CI、無 lint／型別。
- 無限流、無併發／負載測試、無成本與延遲量測。
- **Bedrock 辨識準確度沒有做過系統性評測**（沒有標註資料集與準確率數字）。
- 案例內容未經銀行／防詐領域專家審閱（均為作者虛構）。
- 無無障礙（a11y）稽核、無色彩對比量測；Safari 僅由使用者手動開過，Firefox 未測。
- 無隱私／法遵審查（目前不收個資，但提問內容會存在伺服器檔案）。

---

## 8. AI 模型串接

### 供應商優先順序（`lib/llm.js`）
1. `FORCE_MOCK=1` → 規則模擬（示範備援）。
2. 設了 `BEDROCK_MODEL_ID` → **Amazon Bedrock（赴賽版）**；缺 `AWS_REGION` 或找不到 SDK 時降為規則模擬，並把原因顯示在畫面橫幅。
3. 設了 `ANTHROPIC_API_KEY` → Anthropic Messages API（舊接法；預設模型字串 `claude-sonnet-5-5`，可用 `ANTHROPIC_MODEL` 覆寫；逾時 25 秒）。
4. 否則 → **規則模擬模式**（關鍵字＋預寫台詞），畫面標「規則模擬模式（未接通 AI）」。

### Bedrock 細節（`lib/bedrock.js`）
- **只用於語意分類**；呼叫 Converse API：`temperature: 0`、`maxTokens: 150`，system＝分類器指示＋意圖清單，user＝最近 4 輪對話＋本輪提問；要求輸出單一 JSON `{"intents":[…],"vague":bool}`，解析時以案例意圖清單過濾（模型編造的 id 丟棄）。
- **模型看不到任何案情**：提示詞只含意圖定義（描述＋範例）與最近對話（客戶台詞是已揭露的內容）。
- 客戶端：`new BedrockRuntimeClient({ region, maxAttempts: 1 })`；**不傳憑證**，由 AWS SDK 預設憑證鏈讀取。SDK 內建重試關閉，避免在佇列外偷偷多打。
- **單一全域佇列**：所有呼叫（含重試）串行，任兩次呼叫開始時間至少相隔 1.2 秒；每次嘗試逾時 12 秒。
- **重試**：只對暫時性錯誤（Throttling／5xx／逾時／網路重置等），預設最多再試 2 次、指數退避後**重新排隊**；`BEDROCK_MAX_RETRIES=0` 可讓每輪嚴格最多 1 次呼叫。⇒ 「每輪最多 1 次」是「**邏輯上** 1 次」，預設最壞情況一輪會打 3 次，若競賽規定是硬上限請改設 0。
- **降級**：失敗（含重試用盡）→ 該輪改用規則模擬，`engine: 'mock-fallback'`，畫面標示；健康狀態只反映「實際呼叫」結果，**啟動時不做探測呼叫**；下一次成功即自動切回。
- 實際使用的模型與區域：文件預設 `amazon.nova-lite-v1:0`、`us-west-2`（由環境變數決定，程式碼未寫死）。

### 驗證現況與缺口
- **【已驗證】** 假的 `@aws-sdk/client-bedrock-runtime`（`test/fake-aws`，手寫、會檢查 Converse 請求格式）下：請求內容、單次呼叫、佇列間隔、重試、降級與畫面標示、請求不含秘密字串——共 21＋12 項測試通過。
- **【使用者回報、專案內無日誌佐證】** 使用者已在自己的 Mac 上用工作坊臨時憑證接通真實 Bedrock（徽章轉綠、可正常對話）。
- **【未驗證】** 真實 SDK 在本沙盒從未執行（沙盒禁止 `npm install`）；Nova Lite 對各種說法的辨識準確度、延遲、費用皆未量測；Bedrock 對 `maxTokens` 等參數在其他模型上的相容性未測。
- **已踩過的環境坑（README 尚未收錄）**：若環境變數 `AWS_BEARER_TOKEN_BEDROCK` 被設成空值或錯誤格式，AWS SDK 會改走 bearer 驗證並**忽略** IAM 憑證，錯誤訊息像「request could not be signed with `token`…」或「Invalid API Key format」；工作坊臨時憑證會過期，須在同一個終端機視窗重新 export 並重啟伺服器。
- Anthropic 舊接法：回覆由模型生成，**防洩漏只靠「只給模型已揭露＋本輪允許的事實」與提示詞約束**，沒有程式層的輸出過濾；只用假的 Anthropic 端點測過，從未對真實模型測過。

---

## 9. 資料儲存

| 位置 | 內容 | 備註 |
|---|---|---|
| 伺服器記憶體 `Map` | 所有 session | 啟動時從檔案載入 |
| `var/sessions.json`（`SESSIONS_FILE` 可改路徑） | 全部 session 的完整 JSON 陣列 | 每次 `put/save` **同步整檔重寫**（先寫 `.tmp` 再 `rename`）；無鎖、無 TTL、無清理；單程序假設；`var/` 已列入 `.gitignore` |
| 瀏覽器 `localStorage['drill.session']` | 「根」演練 id，供回到選案頁時提示繼續 | 重新開始會清除 |
| 瀏覽器 `sessionStorage['revealed.<id>']`、`['prefill.<id>']` | 該局是否已按「揭曉案情」；補問預填句 | 重新開始會 `sessionStorage.clear()` |
| 專案檔案 `data/` | 案例、意圖、徽章、模擬單據 | 唯讀，隨程式部署 |

不蒐集個資；但櫃員輸入的提問與理由（最長 200 字）會原文存進 `var/sessions.json`，沒有加密或保存期限。

---

## 10. 安全與隱私

- **憑證**：程式碼不含任何金鑰；`.env` 已在 `.gitignore`；`.env.example` 只有註解與空值；程式只從環境變數讀取（`ANTHROPIC_API_KEY`、`ANTHROPIC_MODEL`、`ANTHROPIC_BASE_URL`、`AWS_REGION`、`BEDROCK_MODEL_ID`、`BEDROCK_MAX_RETRIES`、`FORCE_MOCK`、`PORT`、`SESSIONS_FILE`；AWS 憑證由 SDK 自行讀取）。**【已驗證】** 本次打包前掃描原始碼：無金鑰格式、無高熵長字串、無私人路徑／個資，詳見 §14。
- **前端 XSS**：前端以 `createTextNode` 組 DOM；唯一使用 `innerHTML` 的是櫃台場景 SVG（`public/app.js` 共 3 處呼叫，皆為 `sceneSvg()`），內容為固定樣板，插入的值只有伺服器給的數字（經 `Number()` 轉型）與查表的表情字串；程式中沒有 `eval`、`document.write`、`insertAdjacentHTML`。【程式碼檢視＋grep，非正式資安稽核】
- **附件隔離**：附件路由有 403 gating，回應加 CSP；前端以 `<iframe sandbox="">`（空 sandbox，最嚴格）在對話框顯示。
- **無驗證／無限流**：任何人拿到 session id 即可讀寫該演練（id 為 64 bit 隨機）；`POST /api/sessions` 與 `/ask` 沒有限流，Bedrock 佇列沒有長度上限。
- 沒有設定 CORS 標頭（同源使用）；沒有 HTTPS（預設本機 http）。

---

## 11. 已知 Bug

### 已重現（本次在暫存伺服器上實測）

| # | 嚴重度 | 問題 | 位置 | 重現與影響 |
|---|---|---|---|---|
| B1 | 中（UI 觸發不到，需手造請求） | **處置值用物件查表，`constructor`／`toString`／`__proto__` 等會通過驗證**。`submitDecision` 先把 session 標為 `finished` 並存檔，之後 `buildFeedback` 對 `decisions[choice].find` 丟 `TypeError` | `lib/engine.js:196`（`DECISIONS[choice]`）、`:181` | `POST /decision {"choice":"constructor","rationale":"測試測試測試"}` → HTTP 500；該 session 已永久 `finished` 且 `decision` 內容異常，`GET /feedback` 一律 500，無法重做。建議改 `Object.hasOwn(DECISIONS, choice)` 並在評估前驗證。 |
| B2 | **高（產品／計分設計）** | **零努力拿滿分**：完全不發問、直接選「暫停並補查」→ 兩案都得「最適合」3★「防詐守門員」80 分 | `case-a.json`、`case-b.json` 的 `decisions.pause` 最後一條無 `when` 的 `fit` 規則 | 實測：案例 A、B 皆 0 輪暫停＝80 分、無徽章。「一律暫停」是支配策略，會削弱「用證據做判斷」的訓練目的與評分公信力。 |
| B3 | 低 | **畸形網址回 500 而非 400**：`decodeURIComponent` 丟 `URIError`，被當成伺服器錯誤並印出堆疊 | `server.js:111` | `GET /%E0%A4%A` → HTTP 500。 |
| B4 | 低 | **`text` 不是字串也會被接受**：`{"text":{"a":1}}` 被轉成 `"[object Object]"` 當成櫃員提問存起來 | `lib/engine.js:100` | 汙染對話紀錄；UI 觸發不到。 |

### 由程式碼推斷（未實際重現）
- **S1**：`evaluate()` 取 `decisions[choice].find(...)` 的結果後直接讀 `rule.level`；案例驗證只要求每種處置「至少 1 條規則」，**沒有要求有一條無 `when` 的保底規則**，作者漏寫時會在結案後 500。
- **S2**：`package.json` 的 `start` 用了 `--env-file-if-exists`，這個旗標比 `--env-file`（20.6）晚加入，`engines >=20.6` 可能過寬；`server.js` 註解「18+」與 README「20.6+」互相矛盾。（沙盒 v22 與使用者 v26 都支援。）
- **S3**：評分只看「評估等級」，**理由好壞只影響 `supervisor` 規則的 `citesObtained` 與「理由有憑有據」徽章**；`pause`／`continue` 規則完全忽略理由，理由寫「asdf」也一樣得分（長度只要 ≥4 字）。
- **S4**：Bedrock **健康狀態是整個程序共用**：任何一個使用者的失敗會讓所有人的徽章變橘，直到下一次成功呼叫。

---

## 12. 技術限制與風險

1. **吞吐量**：Bedrock 全域佇列每 1.2 秒才放行一次呼叫（≈0.8 次／秒）。多人同時操作（例如展示現場評審同時玩）會線性排隊；前端沒有逾時／取消，只在 3 秒後顯示「目前使用人數較多」。佇列無長度上限。
2. **單程序假設**：記憶體 Map＋整檔重寫；多程序／多機會互相覆蓋；session 數量無上限，整檔同步重寫成本隨資料量線性成長，會阻塞事件迴圈。
3. **規則模擬靠關鍵字／正規式**：罕見說法可能辨識不到；「太模糊」判定含啟發式（未匹配任何意圖且字數 ≤4 即視為模糊）可能誤判短句。
4. **理由判斷是正規式**（`rationaleHints`）：同義但措辭不同的理由會被誤判為「純推測」，反之亦然。
5. **壓力無後果**：客戶耐心／排隊純屬表現層，不影響流程與評分。
6. **無鎖定／重複送出**：同一 session 重複送出以 `busy` 旗標回 429 防護，但 `busy` 只在單程序有效。
7. **前端為 815 行單檔**，無模組化、無元件測試；路由靠 hash。
8. **測試可攜性**：UI 測試依賴 Python＋Playwright＋寫死的 Chrome 路徑，未宣告於 `package.json`；`npm test` 只跑 API 與 Bedrock 接法兩組。
9. **`.git` 已初始化但沒有任何提交**，沒有版本歷史。
10. **真實 AWS 路徑沒有自動化測試**（成本／憑證因素），僅靠手動。

---

## 13. 測試與驗證證據

| 測試 | 指令 | 結果（2026-12-02，打包前重跑） | 覆蓋 |
|---|---|---|---|
| API 驗收 | `node test/acceptance.js`（`npm test` 的一部分） | **54 項通過** | 模式標示、選案無案情、兩案線索揭露與同義問法、附件 403 gating、回饋引用逐字等於紀錄、自述 vs 佐證、重新開始與落地檔、重練分支與比較、櫃台壓力與徽章與星等、A/B 壓力一致（不洩案情）、進行中資料無成績欄位、Anthropic 路徑（假端點）的提示詞不洩漏與失敗降級 |
| Bedrock 接法 | `node test/bedrock.js`（`npm test` 的一部分） | **21 項通過** | 假 SDK：請求格式、每輪單次呼叫、佇列間隔、重試／降級、請求不含秘密、不傳憑證 |
| 畫面（規則模擬模式） | `python3 test/ui-check.py` | **54 項通過** | 真實 Chrome：完整流程、揭曉 gating、PNG 下載、時間軸跳轉、比較頁、手機寬度無橫向捲動、無 console 錯誤、動畫只播新內容 |
| 畫面（Bedrock 模式） | `python3 test/ui-bedrock.py` | **12 項通過** | 假 SDK：徽章／橫幅／每輪標籤如實反映 Bedrock、失敗降級、自動恢復 |

**驗證的限制**：以上全在沙盒的 Chrome＋假 SDK／假端點進行；沒有真實 AWS／真實 Anthropic 自動化測試、沒有負載測試、沒有 Safari／Firefox 自動化、沒有 a11y 稽核。測試「通過」不代表 §11 的 Bug 不存在（B1–B4 當時沒有對應測試）。

---

## 14. 敏感資訊掃描結果（打包前）

對專案目錄（排除 `.git`、`var/`）掃描：
- 金鑰／憑證格式（AWS `AKIA/ASIA…`、Bedrock `ABSK…`／`bedrock-api-key-…`、`sk-ant-…`、`sk-…`、GitHub／Google／Slack token、私鑰區塊、JWT、AWS session token 前綴）：**0 筆**。
- 高熵長字串（≥32 字元）：**0 筆**。
- 私人路徑（`/Users/…`、`/home/…`、`C:\Users`）、電子郵件、台灣手機號碼格式、IP 位址、身分證字號格式、作者姓名：**0 筆**。
- 憑證相關字眼只出現在：讀環境變數的程式碼、README／`.env.example` 說明、以及測試用假值（`test-key-123`、`x`，僅供假端點使用）。
- 外部網址只有 `https://api.anthropic.com`（舊接法預設端點）、`localhost`、SVG 命名空間。
- `.git/config` 沒有遠端；`.env*` 只有 `.env.example`。
- `var/sessions.json`（執行期資料）**不打包**。

---

## 15. 如何執行

```bash
# 需要 Node 20.6+（建議 22+）
npm install                 # 只有要用 Bedrock 才需要（安裝 @aws-sdk/client-bedrock-runtime）
npm start                   # 什麼都不設定 → 規則模擬模式，http://localhost:3000
npm test                    # API 驗收＋Bedrock 接法驗收（不需 npm install，使用 test/fake-aws）

# 接通 Bedrock（憑證走 AWS SDK 預設憑證鏈：環境變數／AWS_PROFILE／SSO）
export AWS_REGION=us-west-2 BEDROCK_MODEL_ID=amazon.nova-lite-v1:0
npm start                   # 畫面右上徽章會顯示實際模式；第一次呼叫前顯示「（尚未呼叫）」

# 畫面測試（需要 Chrome 與 python playwright；ui-check.py 的 Chrome 路徑寫死 /usr/bin/google-chrome）
python3 test/ui-check.py
python3 test/ui-bedrock.py
```

---

## 16. 這份 ZIP 的內容與排除項

**包含**：`server.js`、`lib/`、`public/`、`data/`、`test/`、`package.json`、`.gitignore`、`.env.example`（設定範本）、`README.md`、本檔 `PROJECT_STATUS.md`。
**排除**：`.git/`、`var/`（含 `sessions.json` 執行期資料）、任何 `.env`、`*.log`、截圖與暫存檔、既有的舊 ZIP、真實的 `node_modules`（專案根目錄本來就沒有安裝，也沒有 lockfile）。
**特別說明**：`test/fake-aws/node_modules/@aws-sdk/client-bedrock-runtime/` 是**專案自己手寫的測試替身**（2 個檔案、約 3.6 KB，不是真的 AWS SDK），因為測試以 `NODE_PATH` 指到這個路徑，所以**刻意保留**；刪掉它 `test/bedrock.js` 與 `test/ui-bedrock.py` 就無法執行。

---

## 17. 建議外部審查聚焦的問題

**產品**
1. 計分是否公平？B2（零努力暫停滿分）應如何修：暫停需附帶最低探索量？依「是否問到關鍵線索」加權？
2. 「耐心／排隊」目前沒有後果，是否該有（例如耐心歸零時客戶離開、強制結案）才算有「壓力」？
3. 2 個案例是否足以展示？難度與題庫擴充方向？
4. 案例內容（話術、單據、處置預期）是否符合真實臨櫃防詐流程？需要哪些專家審閱？

**技術**
5. 「模型只做分類、程式揭露線索」的防洩漏設計是否充分？有沒有繞過路徑（例如提示注入讓分類器回傳全部意圖）？
6. Bedrock 佇列／重試設計是否符合競賽規則（尤其是「每輪最多 1 次」的語意）與展示現場的併發？
7. 儲存方案（JSON 檔）在展示與後續使用上的風險；是否需要資料庫、TTL、限流？
8. 針對 §11–12 的清單排修復優先順序；建議補哪些測試（B1–B4 的回歸測試、準確度評測集、負載測試）。
9. 部署與營運面：HTTPS、反向代理、程序管理、日誌、金鑰管理（工作坊臨時憑證會過期）。

---

## 18. 版本歷程摘要（為審查者了解脈絡）

1. **v1**：兩案、自由輸入、線索揭露、結案回饋（引用原句、自述 vs 佐證）、重練分支與並排比較、規則模擬／Anthropic 接法。
2. **Bedrock 版**：新增 Bedrock Converse 轉接層（只分類、單一佇列、重試、降級、誠實標示），以假 SDK 測試；其後由使用者在本機接通真實 Bedrock。
3. **v2 改版（遊戲化）**：視覺改版、櫃台場景、耐心／排隊、證據儀表、分段揭曉、星等／分數／徽章、回放時間軸、成績卡 PNG、比較頁計分板；修正「每問一題整頁重播進場動畫」問題。
