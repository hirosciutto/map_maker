/**
 * レイヤー4(ストーリー)の E2E。docs/story-layer-spec.md v0.1。
 * 実行: node tests/story-layer-e2e.mjs
 *
 * 重点は「レイヤー2(地理圏)と同じ塗り分けツールの延長」であることの確認
 * (水域マスク・塗りつぶし境界・章パレットの伸縮・story_regions.json往復・.blmap往復)。
 */
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { chromium } from "playwright";
import { startStaticServer } from "./serve-static.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PORT = 8886;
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

const storyAt = (page, x, y) =>
  page.evaluate(([x, y]) => window.__mapMakerTest.getStoryCell(x, y), [x, y]);

async function setTool(page, tool) {
  await page.evaluate((value) => {
    const input = document.querySelector(`input[name="tool"][value="${value}"]`);
    input.checked = true;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  }, tool);
}

const server = await startStaticServer(REPO_ROOT, PORT);

let browser;
try {
  browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("dialog", (dialog) => dialog.accept()); // 確認ダイアログは常に承認する

  await page.goto(`${BASE}/index.html?test=1`);
  await clearAutosaveStorage(page);
  await page.reload();
  await page.waitForFunction(() => window.__mapMakerTest?.ready);
  await page.evaluate(() => {
    document.getElementById("canvasWrap").scrollLeft = 0;
    document.getElementById("canvasWrap").scrollTop = 0;
  });
  await page.locator("#clearMaskBtn").click();

  // 0. レイヤー切替・見出し・既定8章パレット
  await page.locator("#layerStoryBtn").click();
  assert.equal(await page.evaluate(() => window.__mapMakerTest.getLayer()), "story");
  assert.equal(await page.locator("#paletteHeading").textContent(), "ストーリー(レイヤー4)");
  const codes = await page.locator("#paletteList .palette-row").evaluateAll(
    (rows) => rows.map((row) => row.dataset.code),
  );
  assert.deepEqual(
    codes,
    ["S01", "S02", "S03", "S04", "S05", "S06", "S07", "S08"],
    `既定の章パレットが8章でない: ${codes}`,
  );

  // 1. 陸には塗れる。水域(OCN)には塗れない
  await page.evaluate(() => {
    window.__mapMakerTest.setGrids(
      ["PLNPLNOCN", "PLNPLNOCN", "OCNOCNOCN"],
      ["_________", "_________", "_________"],
    );
  });
  await page.locator("#layerStoryBtn").click();
  await page.locator('.palette-row[data-code="S01"]').click();
  await paintAt(page, 0, 0);
  assert.equal(await storyAt(page, 0, 0), "S01", "陸に塗れなかった");
  await paintAt(page, 2, 0); // 水域
  assert.equal(await storyAt(page, 2, 0), "___", "水域に塗れてしまった");

  // 2. 塗りつぶしはレイヤー1の同一バイオームの連結範囲だけに効く(zone-layer-spec.md と同じ境界規則)
  await page.evaluate(() => {
    window.__mapMakerTest.setGrids(
      ["PLNPLNFOR", "PLNPLNFOR", "FORFORFOR"],
      ["_________", "_________", "_________"],
    );
  });
  await page.locator("#layerStoryBtn").click();
  await setTool(page, "fill");
  await page.locator('.palette-row[data-code="S02"]').click();
  await paintAt(page, 0, 0);
  assert.equal(await storyAt(page, 0, 0), "S02");
  assert.equal(await storyAt(page, 1, 1), "S02");
  assert.equal(await storyAt(page, 2, 0), "___", "隣接バイオームへ塗りつぶしが漏れた");
  assert.equal(await storyAt(page, 0, 2), "___", "隣接バイオームへ塗りつぶしが漏れた");

  // 2b. 全面水域では塗りつぶしを起点にできず、何も塗られない(クラッシュしないことも確認)
  await page.evaluate(() => {
    window.__mapMakerTest.setGrids(
      ["OCNOCNOCN", "OCNOCNOCN", "OCNOCNOCN"],
      ["_________", "_________", "_________"],
    );
  });
  await page.locator("#layerStoryBtn").click();
  await paintAt(page, 1, 1);
  assert.equal(await storyAt(page, 1, 1), "___", "水域始点の塗りつぶしが効いてしまった");

  // 3. 消しゴム: ブラシ型は塗った範囲だけ、マジックは接続する同章だけを消す
  await page.evaluate(() => {
    window.__mapMakerTest.setGrids(
      ["PLNPLNPLN", "PLNPLNPLN", "PLNPLNPLN"],
      ["_________", "_________", "_________"],
    );
  });
  await page.locator("#layerStoryBtn").click();
  await setTool(page, "paint");
  await page.locator('.palette-row[data-code="S03"]').click();
  await page.locator('[data-brush-size="1"]').click();
  await paintAt(page, 0, 0);
  await paintAt(page, 1, 0);
  await paintAt(page, 2, 2); // 離れたセル(マジック消しゴムで巻き込まれないことの確認用)
  assert.equal(await storyAt(page, 0, 0), "S03");
  assert.equal(await storyAt(page, 1, 0), "S03");
  assert.equal(await storyAt(page, 2, 2), "S03");

  await setTool(page, "zone-erase");
  await paintAt(page, 0, 0);
  assert.equal(await storyAt(page, 0, 0), "___", "ブラシ型消しゴムが効かない");
  assert.equal(await storyAt(page, 1, 0), "S03", "ブラシ型消しゴムが隣まで消してしまった");

  await setTool(page, "zone-magic-erase");
  await paintAt(page, 1, 0);
  assert.equal(await storyAt(page, 1, 0), "___", "マジック消しゴムが効かない");
  assert.equal(await storyAt(page, 2, 2), "S03", "マジック消しゴムが非連結セルまで消してしまった");

  // 4. レイヤー1で水域に塗り替えると、対応するレイヤー4セルは自動的に未塗りへ戻る
  await setTool(page, "paint");
  await page.locator('.palette-row[data-code="S04"]').click();
  await paintAt(page, 2, 2);
  assert.equal(await storyAt(page, 2, 2), "S04");
  await page.locator("#layerBiomeBtn").click();
  await page.locator('.palette-row[data-code="OCN"]').click();
  await paintAt(page, 2, 2);
  assert.equal(await page.evaluate(() => window.__mapMakerTest.getCell(2, 2)), "OCN");
  await page.locator("#layerStoryBtn").click();
  assert.equal(await storyAt(page, 2, 2), "___", "レイヤー1を水域にしてもレイヤー4の塗りが残った");

  // 5. 章パレットの伸縮(上限を決め打ちしない可変長)
  const countBefore = codes.length;
  await page.locator("#storyChapterAddBtn").click();
  const codesAfterAdd = await page.locator("#paletteList .palette-row").evaluateAll(
    (rows) => rows.map((row) => row.dataset.code),
  );
  assert.equal(codesAfterAdd.length, countBefore + 1, "章を追加してもパレットが伸びない");
  assert.equal(codesAfterAdd.at(-1), "S09", "追加した章のコードが期待どおりでない");
  await page.locator("#storyChapterRemoveBtn").click(); // S09 は未使用なので確認ダイアログは出ない
  const codesAfterRemove = await page.locator("#paletteList .palette-row").evaluateAll(
    (rows) => rows.map((row) => row.dataset.code),
  );
  assert.equal(codesAfterRemove.length, countBefore, "章を外してもパレットが縮まない");

  // 6. story_regions.json の出力/読込往復(region_control.json の STORY エントリ相当)
  await page.evaluate(() => {
    window.__mapMakerTest.setGrids(
      ["PLNPLNOCN", "PLNPLNOCN", "OCNOCNOCN"],
      ["_________", "_________", "_________"],
    );
  });
  await page.locator("#layerStoryBtn").click();
  await setTool(page, "paint");
  await page.locator('.palette-row[data-code="S01"]').click();
  await paintAt(page, 0, 0);
  await page.locator('.palette-row[data-code="S02"]').click();
  await paintAt(page, 1, 1);

  const storyJsonText = await page.evaluate(() => window.__mapMakerTest.storyRegionsJson());
  const storyJson = JSON.parse(storyJsonText);
  assert.equal(storyJson.scheme, "story-v1");
  assert.equal(storyJson.width, 3);
  assert.equal(storyJson.height, 3);
  assert.deepEqual(storyJson.regions["0,0"], { type: "STORY", story_chapter: 1 });
  assert.deepEqual(storyJson.regions["1,1"], { type: "STORY", story_chapter: 2 });
  assert.equal(Object.keys(storyJson.regions).length, 2, "水域や未塗りセルが regions に混入した");

  // クリアしてから読み戻し、塗りが復元されることを確認(クリアボタンは「ファイル」タブ)
  await page.locator('.sidebar .tab[data-tab="file"]').click();
  await page.locator("#clearStoryMapBtn").click();
  assert.equal(await storyAt(page, 0, 0), "___", "クリアが効いていない");
  await page.evaluate(
    (text) => window.__mapMakerTest.loadStoryRegionsJson(text),
    storyJsonText,
  );
  assert.equal(await storyAt(page, 0, 0), "S01", "story_regions.json 往復で章1の塗りが失われた");
  assert.equal(await storyAt(page, 1, 1), "S02", "story_regions.json 往復で章2の塗りが失われた");

  // 7. STORYリージョン0件でもエラーにならない(空 regions の出力)
  await page.locator("#clearStoryMapBtn").click();
  const emptyJsonText = await page.evaluate(() => window.__mapMakerTest.storyRegionsJson());
  const emptyJson = JSON.parse(emptyJsonText);
  assert.deepEqual(emptyJson.regions, {}, "0件でも出力できるはずが失敗した");
  await page.locator('.sidebar .tab[data-tab="palette"]').click(); // レイヤー切替ボタンへ戻る

  // 8. タブを増やして戻ってもストーリーが保たれる(DOCUMENT_STATE_KEYS)
  await page.evaluate(
    (text) => window.__mapMakerTest.loadStoryRegionsJson(text),
    storyJsonText,
  );
  await page.getByRole("button", { name: "新しいマップ" }).click();
  await page.waitForTimeout(200);
  await page.locator("#layerStoryBtn").click();
  assert.equal(await storyAt(page, 0, 0), "___", "新規タブにストーリーが漏れている");
  await page.locator(".document-tab").first().click();
  await page.waitForTimeout(200);
  await page.locator("#layerStoryBtn").click();
  assert.equal(await storyAt(page, 0, 0), "S01", "タブを戻したらストーリーが消えた");

  // 9. リロードしても復元される(autosave 経路)
  await page.waitForTimeout(700); // autosave のデバウンス待ち
  await page.reload();
  await page.waitForFunction(() => window.__mapMakerTest?.ready);
  assert.equal(await page.evaluate(() => window.__mapMakerTest.getLayer()), "story");
  assert.equal(await storyAt(page, 0, 0), "S01", "リロードでストーリーが失われた");

  // 10. .blmap の往復: story を書き出し、読み戻せる
  const blmap = JSON.parse(await page.evaluate(() => window.__mapMakerTest.mapSetJson()));
  assert.equal(blmap.story?.scheme, "story-v1");
  assert.equal(blmap.story.rows.length, blmap.height);
  assert.equal(blmap.story.rows[0].slice(0, 3), "S01");

  await page.evaluate((text) => window.__mapMakerTest.loadMapSetJson(text), JSON.stringify(blmap));
  await page.locator("#layerStoryBtn").click();
  assert.equal(await storyAt(page, 0, 0), "S01", ".blmap 往復でストーリーが失われた");

  // 11. story を持たない旧 .blmap も従来どおり開ける(後方互換)
  const legacy = { ...blmap };
  delete legacy.story;
  await page.evaluate((text) => window.__mapMakerTest.loadMapSetJson(text), JSON.stringify(legacy));
  await page.locator("#layerStoryBtn").click();
  assert.equal(await storyAt(page, 0, 0), "___", "story 無し .blmap の読込で未塗りにならない");
  assert.equal(
    await page.evaluate(() => window.__mapMakerTest.getCell(0, 0)),
    "PLN",
    "story 無し .blmap でレイヤー1が壊れた",
  );

  assert.equal(errors.length, 0, errors.join("; "));
  console.log("story-layer-e2e: all tests passed");
} finally {
  if (browser) await browser.close();
  await server.close();
}
