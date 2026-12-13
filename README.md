# 中文二甲點名系統（網頁版）

多人同步、只有持有完整連結的人能存取的點名系統。

## 同學簽到

**簽到連結：https://reurl.cc/YG64MO**

在開放簽到的場次，輸入姓名＋學號（須相符）即可簽到。管理員連結不公開，請勿外傳。

## 架構

- **前端**：`index.html` 單檔靜態頁，放在 GitHub Pages。程式碼不含名單、學號或密鑰，並設 `noindex` 不被搜尋引擎收錄。
- **後端**：Google Apps Script 網頁應用程式（`Code.gs`），每次請求驗證密鑰。
- **儲存**：Google 試算表（`students` / `sessions` / `records` 三張表），存在管理員自己的 Google 雲端。
- **存取控制**：連結格式為
  `https://<帳號>.github.io/<repo>/#api=<Apps Script 網址>&k=<密鑰>`
  密鑰放在 `#` 後面，不會送到 GitHub、也不寫進程式碼。沒有完整連結的人打開網頁只會看到「需要完整連結」，後端也會拒絕無密鑰的請求。
  - 管理員密鑰（`ADMIN_KEY`）：完整功能——新增場次、點名、歷史編輯、統計、CSV 匯出、名單管理、匯入/匯出、開放同學簽到。
  - 簽到密鑰（`CHECKIN_KEY`）：同學只能對目前開放的場次以姓名＋學號簽到，看不到名單與紀錄。姓名與學號須相符，防代簽。
- 想換密鑰：改 Script Properties 的值即可，舊連結立刻失效。

## 部署步驟

### 1. 後端（Google Apps Script）

1. 到 [script.google.com](https://script.google.com) 新增專案，把 `Code.gs` 全部內容貼上取代預設程式碼。
2. 左側「專案設定」→「指令碼屬性」（Script Properties）新增兩筆：
   - `ADMIN_KEY`：管理員密鑰（自訂一串夠長的隨機字串）
   - `CHECKIN_KEY`：同學簽到密鑰（另一串隨機字串）
3. 回到編輯器，選擇函式 `setup` 執行一次（會要求授權，允許即可）。它會建立試算表「中文二甲點名系統資料」並把 ID 存進指令碼屬性。
4. 右上「部署」→「新增部署作業」→ 類型選「網頁應用程式」：
   - 執行身分：**我**
   - 誰可以存取：**任何人**（把關靠密鑰，不是靠 Google 登入）
5. 複製產生的網頁應用程式網址（`https://script.google.com/macros/s/…/exec`）。
   - 之後若修改 `Code.gs`，要「部署」→「管理部署作業」→ 編輯 → 版本選「新版本」才會生效。

### 2. 前端（GitHub Pages）

1. 把 `index.html`、`Code.gs`、`README.md` 推到 GitHub repo（**不要**推任何含名單/學號/密鑰的檔案，例如種子資料 JSON）。
2. repo 的 Settings → Pages → Source 選 `main` 分支、根目錄，儲存。
3. 等一兩分鐘，網站會在 `https://<帳號>.github.io/<repo>/` 上線。

### 3. 組連結開始用

- 管理員連結：`https://<帳號>.github.io/<repo>/#api=<Apps Script 網址>&k=<ADMIN_KEY>`
  第一次用管理員連結打開後，到「設定」貼上 `CHECKIN_KEY`，即可產生同學簽到連結。
- 匯入既有資料：管理員頁「設定」→「匯入 JSON」，選種子資料檔（會取代後端全部資料）。
- 同學簽到：先在某場次按「開放同學簽到」，把簽到連結傳給同學；簽完按「關閉簽到」。

## 隱私說明

- repo 內只有程式碼，不含學生名單、學號、密鑰；名單與紀錄只存在管理員的 Google 試算表。
- 網頁設 `noindex, nofollow`，且無密鑰拿不到任何資料。
- 持有管理員連結等同完整權限，請勿外傳；外洩時更換 `ADMIN_KEY` 即可。
