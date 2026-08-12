/**
 * レイヤー3(区画ティア)の E2E。
 * 実行: node tests/tier-layer-e2e.mjs
 */
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { chromium } from "playwright";
import { startStaticServer } from "./serve-static.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PORT = 8884;
const BASE = `http://127.0.0.1:${PORT}`;
const AUTOSAVE_KEY = "blockland-map-maker-autosave";
const APP_IDB_NAME = "blockland-map-maker-files";
const AUTOSAVE_IDB_STORE = "autosave";
const AUTOSAVE_IDB_KEY = "current";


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

async function dragPaint(page, x0, y0, x1, y1) {
  const zoom = await page.evaluate(() => window.__mapMakerTest.getZoom());
  const canvas = page.locator("#mapCanvas");
  await canvas.hover({ position: cellPos(x0, y0, zoom) });
  await page.mouse.down();
  await canvas.hover({ position: cellPos(x1, y1, zoom) });
  await page.mouse.up();
}

const tierAt = (page, x, y) =>
  page.evaluate(([x, y]) => window.__mapMakerTest.getTierCell(x, y), [x, y]);

const server = await startStaticServer(REPO_ROOT, PORT);

let browser;
try {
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

  async function useLandCanvas() {
    await page.evaluate(() => {
      window.__mapMakerTest.setBiomeRows(Array(256).fill("PLN".repeat(256)));
      document.getElementById("layerTierBtn").click();
    });
  }

  await page.locator("#layerTierBtn").click();
  assert.equal(await page.evaluate(() => window.__mapMakerTest.getLayer()), "tier");

  const codes = await page.locator("#paletteList .palette-row").evaluateAll(
    (rows) => rows.map((row) => row.dataset.code),
  );
  assert.deepEqual(codes, ["C12", "C09", "C04"]);

  // 水系バイオーム上は塗れない
  await page.locator('.palette-row[data-code="C09"]').click();
  await paintAt(page, 4, 4);
  assert.equal(await tierAt(page, 4, 4), "___", "海のみのマップに塗れてしまった");

  await useLandCanvas();

  // 1. 通常ブラシで1px塗り・重ね塗り可能
  await page.locator('.palette-row[data-code="C09"]').click();
  await page.locator('[data-brush-size="1"]').click();
  await paintAt(page, 4, 4);
  assert.equal(await tierAt(page, 4, 4), "C09");
  await page.locator('.palette-row[data-code="C04"]').click();
  await paintAt(page, 4, 4);
  assert.equal(await tierAt(page, 4, 4), "C04", "重ね塗りできない");

  const tierRenderedColor = await page.evaluate(async () => {
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const canvas = document.getElementById("mapCanvas");
    const actual = [...canvas.getContext("2d").getImageData(4, 4, 1, 1).data.slice(0, 3)];
    const swatch = document.querySelector('.palette-row[data-code="C04"] .swatch');
    const tierRgb = getComputedStyle(swatch).backgroundColor.match(/\d+/g).slice(0, 3).map(Number);
    const landRgb = [79, 125, 42];
    const expected = tierRgb.map((v, i) => Math.round(v * 0.55 + landRgb[i] * 0.45));
    return { actual, expected };
  });
  assert.deepEqual(tierRenderedColor.actual, tierRenderedColor.expected, "キャンバスにティア色が反映されない");

  // 2. ブラシサイズ4(2×2)とドラッグ描画
  await useLandCanvas();
  await page.locator('.palette-row[data-code="C09"]').click();
  await page.locator('[data-brush-size="4"]').click();
  assert.equal(await page.locator('[data-brush-size="12"]').isDisabled(), false);
  await dragPaint(page, 10, 10, 13, 10);
  assert.equal(await tierAt(page, 10, 10), "C09");
  assert.equal(await tierAt(page, 11, 10), "C09");
  assert.equal(await tierAt(page, 10, 11), "C09");
  assert.equal(await tierAt(page, 11, 11), "C09");

  // 3. 塗りつぶし（未塗りの連結領域全体。既存ティアは維持）
  await useLandCanvas();
  await setTool("paint");
  await page.locator('.palette-row[data-code="C09"]').click();
  await page.locator('[data-brush-size="4"]').click();
  await paintAt(page, 30, 30);
  assert.equal(await tierAt(page, 30, 30), "C09");
  await setTool("fill");
  await page.locator('.palette-row[data-code="C12"]').click();
  await paintAt(page, 20, 20);
  assert.equal(await tierAt(page, 20, 20), "C12");
  assert.equal(await tierAt(page, 0, 0), "C12", "塗りつぶしが未塗り領域に広がらない");
  assert.equal(await tierAt(page, 30, 30), "C09", "塗りつぶしが既存ティアを上書きした");

  // 4. ブラシ消しゴム
  await setTool("zone-erase");
  await page.locator('[data-brush-size="1"]').click();
  await paintAt(page, 20, 20);
  assert.equal(await tierAt(page, 20, 20), "___");
  assert.equal(await tierAt(page, 21, 20), "C12", "ブラシ消しゴムが広がりすぎた");

  // 5. マジック消しゴム（接続する同ティアのみ）
  await setTool("paint");
  await page.locator('.palette-row[data-code="C09"]').click();
  await page.locator('[data-brush-size="1"]').click();
  for (const [x, y] of [[40, 40], [41, 40], [40, 41], [41, 41]]) {
    await paintAt(page, x, y);
  }
  await setTool("zone-magic-erase");
  await paintAt(page, 40, 40);
  assert.equal(await tierAt(page, 40, 40), "___");
  assert.equal(await tierAt(page, 41, 41), "___");
  assert.equal(await tierAt(page, 42, 42), "C12", "マジック消しゴムが離れたティアまで消した");

  await setTool("paint");
  await page.locator('.palette-row[data-code="C09"]').click();
  await page.locator('[data-brush-size="1"]').click();
  await paintAt(page, 4, 4);

  // 6. レイヤー1の塗りはレイヤー3を消さない
  await page.locator("#layerBiomeBtn").click();
  await page.locator('.palette-row[data-code="PLN"]').click();
  await paintAt(page, 4, 4);
  await page.locator("#layerTierBtn").click();
  assert.equal(await tierAt(page, 4, 4), "C09");

  // 7. 永続化
  await page.waitForTimeout(700);
  await page.reload();
  await page.waitForFunction(() => window.__mapMakerTest?.ready);
  assert.equal(await tierAt(page, 4, 4), "C09");

  const blmap = JSON.parse(await page.evaluate(() => window.__mapMakerTest.mapSetJson()));
  assert.equal(blmap.tier?.scheme, "parcel-tier-v1");
  assert.equal(blmap.tier.rows[4].slice(4 * 3, 4 * 3 + 3), "C09");

  // 8. .blmap 再読み込み: 新規タブを作らず、現在タブのメモリだけ上書きする
  const tabCountBeforeReload = await page.locator(".document-tab").count();
  await page.evaluate(() => window.__mapMakerTest.setZoom(7));
  await page.locator("#layerTierBtn").click();
  const reloaded = structuredClone(blmap);
  reloaded.biome.rows[4] =
    reloaded.biome.rows[4].slice(0, 4 * 3) + "FOR" + reloaded.biome.rows[4].slice(4 * 3 + 3);
  reloaded.tier.rows[4] =
    reloaded.tier.rows[4].slice(0, 4 * 3) + "C12" + reloaded.tier.rows[4].slice(4 * 3 + 3);
  await page.evaluate(
    (text) => window.__mapMakerTest.reloadMapSetJson(text, "reloaded.blmap"),
    JSON.stringify(reloaded),
  );
  assert.equal(await page.locator(".document-tab").count(), tabCountBeforeReload, "再読み込みで新規タブが増えた");
  assert.equal(await page.evaluate(() => window.__mapMakerTest.getLayer()), "tier", "再読み込みで作業中レイヤーが変わった");
  assert.equal(await page.evaluate(() => window.__mapMakerTest.getZoom()), 7, "再読み込みでズームが変わった");
  assert.equal(await page.evaluate(() => window.__mapMakerTest.getCell(4, 4)), "FOR", "再読み込みでレイヤー1が更新されない");
  assert.equal(await tierAt(page, 4, 4), "C12", "再読み込みでレイヤー3が更新されない");

  assert.equal(errors.length, 0, errors.join("; "));
  console.log("tier-layer-e2e: all tests passed");
} finally {
  if (browser) await browser.close();
  await server.close();
}
