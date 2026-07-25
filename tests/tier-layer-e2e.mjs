/**
 * レイヤー3(区画ティア)の E2E。docs/parcel-tier-layer-spec.md v0.1。
 * 実行: node tests/tier-layer-e2e.mjs
 *
 * 重点は「塗りが消えないこと」。レイヤー3は永続化経路(autosave / タブ / .blmap)の
 * どれか1つでも漏れると塗りが失われるため、往復を明示的に検証する。
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chromium } from "playwright";

const PORT = 8884;
const BASE = `http://127.0.0.1:${PORT}`;
const AUTOSAVE_KEY = "blockland-map-maker-autosave";
const APP_IDB_NAME = "blockland-map-maker-files";
const AUTOSAVE_IDB_STORE = "autosave";
const AUTOSAVE_IDB_KEY = "current";

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitForServer(url, timeoutMs = 10000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      if ((await fetch(url)).ok) return;
    } catch {
      // retry
    }
    await wait(100);
  }
  throw new Error(`server not ready: ${url}`);
}

async function clearAutosaveStorage(page) {
  await page.evaluate(async ({ lsKey, dbName, store, key }) => {
    localStorage.removeItem(lsKey);
    await new Promise((resolve, reject) => {
      const req = indexedDB.open(dbName);
      req.onsuccess = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(store)) {
          db.close();
          resolve();
          return;
        }
        const tx = db.transaction(store, "readwrite");
        tx.objectStore(store).delete(key);
        tx.oncomplete = () => {
          db.close();
          resolve();
        };
        tx.onerror = () => reject(tx.error);
      };
      req.onerror = () => reject(req.error);
    });
  }, { lsKey: AUTOSAVE_KEY, dbName: APP_IDB_NAME, store: AUTOSAVE_IDB_STORE, key: AUTOSAVE_IDB_KEY });
}

function cellPos(x, y, zoom) {
  return { x: x * zoom + zoom / 2, y: y * zoom + zoom / 2 };
}

async function paintAt(page, x, y) {
  const zoom = await page.evaluate(() => window.__mapMakerTest.getZoom());
  await page.locator("#mapCanvas").click({ position: cellPos(x, y, zoom) });
}

const tierAt = (page, x, y) =>
  page.evaluate(([x, y]) => window.__mapMakerTest.getTierCell(x, y), [x, y]);

const server = spawn("python3", ["-m", "http.server", String(PORT)], {
  cwd: "/Users/nakashima/works/map_maker",
  stdio: "ignore",
});

let browser;
try {
  await waitForServer(`${BASE}/index.html`);
  browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));

  await page.goto(`${BASE}/index.html?test=1`);
  await clearAutosaveStorage(page);
  await page.reload();
  await page.waitForFunction(() => window.__mapMakerTest?.ready);
  await page.evaluate(() => {
    document.getElementById("canvasWrap").scrollLeft = 0;
    document.getElementById("canvasWrap").scrollTop = 0;
  });
  await page.locator("#clearMaskBtn").click();

  async function setTool(tool) {
    await page.evaluate((value) => {
      const input = document.querySelector(`input[name="tool"][value="${value}"]`);
      input.checked = true;
      input.dispatchEvent(new Event("change", { bubbles: true }));
    }, tool);
  }

  // 全面が海(OCN)の新規マップ。レイヤー3は海マスクを持たないのでそのまま塗れる。
  await page.locator("#layerTierBtn").click();
  assert.equal(await page.evaluate(() => window.__mapMakerTest.getLayer()), "tier");
  assert.equal(
    await page.locator("#paletteHeading").textContent(),
    "区画ティア(レイヤー3)",
  );
  const codes = await page.locator("#paletteList .palette-row").evaluateAll(
    (rows) => rows.map((row) => row.dataset.code),
  );
  assert.deepEqual(codes, ["CR9", "RG4"], `パレットが3値でない: ${codes}`);

  // 1. 塗り(海の上でも塗れる = 沿岸都市を塗れる)
  await page.locator('.palette-row[data-code="CR9"]').click();
  await page.locator('[data-brush-size="1"]').click();
  await paintAt(page, 4, 4);
  assert.equal(await tierAt(page, 4, 4), "CR9");
  assert.equal(await tierAt(page, 5, 4), "___");

  // 2. 未塗り領域の塗りつぶし(バイオーム境界に縛られない)
  await page.locator('.palette-row[data-code="RG4"]').click();
  await setTool("fill");
  await paintAt(page, 5, 4);
  assert.equal(await tierAt(page, 5, 4), "RG4");
  assert.equal(await tierAt(page, 40, 30), "RG4", "塗りつぶしが全体に届いていない");
  assert.equal(await tierAt(page, 4, 4), "CR9", "塗りつぶしが既存のティアを侵食した");

  // 3. Undo で塗りつぶし前へ戻る(レイヤー3のスナップショット)
  await page.keyboard.press("Control+z");
  assert.equal(await tierAt(page, 40, 30), "___");
  assert.equal(await tierAt(page, 4, 4), "CR9");

  // 4. ブラシ型消しゴム
  await setTool("zone-erase");
  await paintAt(page, 4, 4);
  assert.equal(await tierAt(page, 4, 4), "___");

  // 5. レイヤー1(バイオーム)の塗りはレイヤー3を消さない
  await setTool("paint");
  await page.locator('.palette-row[data-code="CR9"]').click();
  await paintAt(page, 7, 7);
  assert.equal(await tierAt(page, 7, 7), "CR9");
  await page.locator("#layerBiomeBtn").click();
  await page.locator('.palette-row[data-code="PLN"]').click();
  await paintAt(page, 7, 7);
  assert.equal(await page.evaluate(() => window.__mapMakerTest.getCell(7, 7)), "PLN");
  await page.locator("#layerTierBtn").click();
  assert.equal(await tierAt(page, 7, 7), "CR9", "レイヤー1の塗りでティアが消えた");

  // 6. タブを増やして戻ってもティアが保たれる(DOCUMENT_STATE_KEYS)
  await page.getByRole("button", { name: "新しいマップ" }).click();
  await page.waitForTimeout(200);
  await page.locator("#layerTierBtn").click();
  assert.equal(await tierAt(page, 7, 7), "___", "新規タブにティアが漏れている");
  await page.locator(".document-tab").first().click();
  await page.waitForTimeout(200);
  await page.locator("#layerTierBtn").click();
  assert.equal(await tierAt(page, 7, 7), "CR9", "タブを戻したらティアが消えた");

  // 7. リロードしても復元される(autosave 経路)
  await page.waitForTimeout(700); // autosave のデバウンス待ち
  await page.reload();
  await page.waitForFunction(() => window.__mapMakerTest?.ready);
  assert.equal(await page.evaluate(() => window.__mapMakerTest.getLayer()), "tier");
  assert.equal(await tierAt(page, 7, 7), "CR9", "リロードでティアが失われた");

  // 8. .blmap の往復: tier を書き出し、読み戻せる
  const blmap = JSON.parse(await page.evaluate(() => window.__mapMakerTest.mapSetJson()));
  assert.equal(blmap.tier?.scheme, "parcel-tier-v1");
  assert.equal(blmap.tier.rows.length, blmap.height);
  assert.equal(blmap.tier.rows[7].slice(7 * 3, 7 * 3 + 3), "CR9");

  await page.evaluate((text) => window.__mapMakerTest.loadMapSetJson(text), JSON.stringify(blmap));
  await page.locator("#layerTierBtn").click();
  assert.equal(await tierAt(page, 7, 7), "CR9", ".blmap 往復でティアが失われた");

  // 9. tier を持たない旧 .blmap も従来どおり開ける(後方互換)
  const legacy = { ...blmap };
  delete legacy.tier;
  await page.evaluate((text) => window.__mapMakerTest.loadMapSetJson(text), JSON.stringify(legacy));
  await page.locator("#layerTierBtn").click();
  assert.equal(await tierAt(page, 7, 7), "___", "tier 無し .blmap の読込で未塗りにならない");
  assert.equal(
    await page.evaluate(() => window.__mapMakerTest.getCell(7, 7)),
    "PLN",
    "tier 無し .blmap でレイヤー1が壊れた",
  );

  assert.equal(errors.length, 0, errors.join("; "));
  console.log("tier-layer-e2e: all tests passed");
} finally {
  if (browser) await browser.close();
  server.kill("SIGKILL");
}
