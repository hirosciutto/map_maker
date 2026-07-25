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
  assert.deepEqual(codes, ["C12", "C09", "C04"], `パレットが4値でない: ${codes}`);

  // 1. 塗りは整列ブロック単位(C09 = 3×3、原点整列)。海の上でも塗れる = 沿岸都市を塗れる
  await page.locator('.palette-row[data-code="C09"]').click();
  await paintAt(page, 4, 4); // (3,3)-(5,5) のブロックに吸着する
  for (const [x, y] of [[3, 3], [5, 3], [3, 5], [5, 5], [4, 4]]) {
    assert.equal(await tierAt(page, x, y), "C09", `ブロックが欠けている: ${x},${y}`);
  }
  assert.equal(await tierAt(page, 2, 2), "___", "ブロック外へはみ出している");
  assert.equal(await tierAt(page, 6, 6), "___", "ブロック外へはみ出している");

  // 1b. C12 は 4×4角削り(12セル)。四隅は塗らない = 生成時に 1px 区画になる
  await page.locator('.palette-row[data-code="C12"]').click();
  assert.equal(await page.locator("#brushSizeLabel").textContent(), "12 (4×4角削り) 固定 / C12");
  await paintAt(page, 21, 21); // (20,20)-(23,23) のブロックへ吸着
  for (const [x, y] of [[21, 20], [22, 20], [20, 21], [23, 21], [20, 22], [23, 22], [21, 23], [22, 23]]) {
    assert.equal(await tierAt(page, x, y), "C12", `C12 の縁が欠けている: ${x},${y}`);
  }
  for (const [x, y] of [[20, 20], [23, 20], [20, 23], [23, 23]]) {
    assert.equal(await tierAt(page, x, y), "___", `四隅が塗られている: ${x},${y}`);
  }
  assert.equal(await tierAt(page, 24, 21), "___", "ブロック外へはみ出している");
  await page.locator('.palette-row[data-code="C09"]').click();

  // 2. ペンサイズは選べない(ティアが塗り単位を決める)
  assert.equal(
    await page.locator('[data-brush-size="12"]').isDisabled(),
    true,
    "レイヤー3でペンサイズが選べてしまう",
  );
  assert.equal(await page.locator("#brushSizeLabel").textContent(), "9 (3×3) 固定 / C09");

  // 3. 重ね塗り不可: 既存ブロックに重なる塗りは一切通らない
  await page.locator('.palette-row[data-code="C04"]').click();
  assert.equal(await page.locator("#brushSizeLabel").textContent(), "4 (2×2) 固定 / C04");
  await paintAt(page, 4, 4); // C09 ブロックの内側 → 拒否
  assert.equal(await tierAt(page, 4, 4), "C09", "重ね塗りできてしまった");
  await paintAt(page, 5, 2); // (4,2)-(5,3) は (5,3) が C09 と重なる → ブロックごと拒否
  assert.equal(await tierAt(page, 4, 2), "___", "一部が重なるブロックが置けてしまった");

  // 4. 空いている場所には置ける。Undo で戻る
  await paintAt(page, 9, 9); // (8,8)-(9,9)
  assert.equal(await tierAt(page, 8, 8), "C04");
  await page.keyboard.press("Control+z");
  assert.equal(await tierAt(page, 8, 8), "___", "Undo で戻らない");

  // 5. 消せるのはマジック消しゴムだけ(ブラシ型消しゴムは出さない)
  assert.equal(
    await page.locator('.tool-option:has(input[value="zone-erase"])').isHidden(),
    true,
    "レイヤー3にブラシ型消しゴムが出ている",
  );
  assert.equal(
    await page.locator('.tool-option:has(input[value="fill"])').isHidden(),
    true,
    "レイヤー3に塗りつぶしが出ている",
  );
  await setTool("zone-magic-erase");
  await paintAt(page, 4, 4);
  for (const [x, y] of [[3, 3], [5, 5], [4, 4]]) {
    assert.equal(await tierAt(page, x, y), "___", `都市が消えていない: ${x},${y}`);
  }
  await setTool("paint");
  await page.locator('.palette-row[data-code="C09"]').click();
  await paintAt(page, 4, 4); // 以降の永続化テスト用に置き直す

  // 6. レイヤー1(バイオーム)の塗りはレイヤー3を消さない
  await page.locator("#layerBiomeBtn").click();
  await page.locator('.palette-row[data-code="PLN"]').click();
  await paintAt(page, 4, 4);
  assert.equal(await page.evaluate(() => window.__mapMakerTest.getCell(4, 4)), "PLN");
  await page.locator("#layerTierBtn").click();
  assert.equal(await tierAt(page, 4, 4), "C09", "レイヤー1の塗りでティアが消えた");

  // 7. タブを増やして戻ってもティアが保たれる(DOCUMENT_STATE_KEYS)
  await page.getByRole("button", { name: "新しいマップ" }).click();
  await page.waitForTimeout(200);
  await page.locator("#layerTierBtn").click();
  assert.equal(await tierAt(page, 4, 4), "___", "新規タブにティアが漏れている");
  await page.locator(".document-tab").first().click();
  await page.waitForTimeout(200);
  await page.locator("#layerTierBtn").click();
  assert.equal(await tierAt(page, 4, 4), "C09", "タブを戻したらティアが消えた");

  // 8. リロードしても復元される(autosave 経路)
  await page.waitForTimeout(700); // autosave のデバウンス待ち
  await page.reload();
  await page.waitForFunction(() => window.__mapMakerTest?.ready);
  assert.equal(await page.evaluate(() => window.__mapMakerTest.getLayer()), "tier");
  assert.equal(await tierAt(page, 4, 4), "C09", "リロードでティアが失われた");

  // 9. .blmap の往復: tier を書き出し、読み戻せる
  const blmap = JSON.parse(await page.evaluate(() => window.__mapMakerTest.mapSetJson()));
  assert.equal(blmap.tier?.scheme, "parcel-tier-v1");
  assert.equal(blmap.tier.rows.length, blmap.height);
  assert.equal(blmap.tier.rows[4].slice(4 * 3, 4 * 3 + 3), "C09");

  await page.evaluate((text) => window.__mapMakerTest.loadMapSetJson(text), JSON.stringify(blmap));
  await page.locator("#layerTierBtn").click();
  assert.equal(await tierAt(page, 4, 4), "C09", ".blmap 往復でティアが失われた");

  // 10. tier を持たない旧 .blmap も従来どおり開ける(後方互換)
  const legacy = { ...blmap };
  delete legacy.tier;
  await page.evaluate((text) => window.__mapMakerTest.loadMapSetJson(text), JSON.stringify(legacy));
  await page.locator("#layerTierBtn").click();
  assert.equal(await tierAt(page, 4, 4), "___", "tier 無し .blmap の読込で未塗りにならない");
  assert.equal(
    await page.evaluate(() => window.__mapMakerTest.getCell(4, 4)),
    "PLN",
    "tier 無し .blmap でレイヤー1が壊れた",
  );

  assert.equal(errors.length, 0, errors.join("; "));
  console.log("tier-layer-e2e: all tests passed");
} finally {
  if (browser) await browser.close();
  server.kill("SIGKILL");
}
