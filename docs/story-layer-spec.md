# ストーリーレイヤー(レイヤー4)仕様

- 版: v0.1(2026-08-03。新規)
- 目的: Blockland のリージョン種別 `STORY`(blockland `docs/design.md` §7.1)の選定を、本ツールで塗って
  `region_control.json` の `STORY` エントリ相当として出力できるようにする。
- 発注元: blockland design §25 #2(オーナー決定 v4.38・2026-08-03)。

## 0. レイヤー番号についての注記(design.md との差異)

blockland `docs/design.md` v4.38(§7.1・§25 #2)は「`STORY` リージョンの選定は
**map_makerのレイヤー3機能**で行う」と記載している。これは地理圏(レイヤー2 =
`zone_map.json`)の塗り分けツールを延長する、という**方式**の決定であり、その方針自体は
そのまま踏襲する。

ただし記載時点で想定されていなかった事情として、map_maker 側では**レイヤー3の番号は
既に「区画ティア」(`parcel_tier_map.json`。design §21.2 v3.00・2026-07-25 決定・実装済み)
が占有している**。区画ティアとストーリーは無関係の別機能であり、番号を奪い合う理由もない
ため、本仕様では**レイヤー4として新規追加**する。design.md 側の「レイヤー3」という表記は
今後修正が必要(本書 v0.1 時点では未修正)。

## 1. 概念

既存のレイヤー1(バイオーム)・レイヤー2(地理圏)・レイヤー3(区画ティア)と**同一グリッド**
の第4のグリッド。レイヤー2 と同じ「描画先グリッドとパレットを差し替える」方式
(`zone-layer-spec.md` §5 の A 方針)に乗せる。レイヤー2 と同様、**水域は塗れない**
(§3)。レイヤー3 と同様、**全セルを塗る必要はない**(未塗り = 通常の `AGENCY`/`OWNED`
等であり STORY ではない、という意味を持つ)。

## 2. 章パレット(データ駆動・可変長)

塗る対象は「STORYリージョンかどうか」の二値ではなく、**章番号(`story_chapter`。1始まりの
整数)ごとに色分けしたパレット**。地理圏の30色のような固定色数パレットとは異なり、**章数を
決め打ちしない可変長設計**にする。

- コードは固定3文字 `S` + 章番号2桁(`S01`〜`S99`)。他レイヤーと同じ固定3文字フォーマット
  を保つことで、行シリアライズ・undo・autosave の既存機構をそのまま流用する。
- 既定は8章(`S01`〜`S08`)。パレット上部の「+ 章を追加」「− 最終章を外す」で章数を伸縮できる。
  上限は仕様として決め打ちしないが、固定3文字コードの都合で実務上 99 章が上限(想定の
  1〜8章程度に対して十分な余裕がある)。
- 章の色は最初の16章まで固定の判別しやすい色を割り当て、以降は黄金角ローテーションで自動
  生成する(想定超過時のフォールバック)。
- 未塗りセンチネルは他レイヤーと同じ `___`。
- 塗り済みグリッドに現在のパレット章数を超える章コードが含まれる場合(例: 章数を減らした
  後に古い `.blmap`/`story_regions.json` を読み込んだ場合)、そのコードが選択不能にならない
  よう自動的にパレットを伸ばす。

## 3. 塗りのルール

- 通常のペン/塗りつぶし/ブラシ型消しゴム/マジック消しゴムが使える(レイヤー2と同じツール
  集合。レイヤー3のようなブロックスタンプ制限はない)。
- **水域バイオームのセルには塗れない**(レイヤー2と同じマスク機構を流用。`colorFamily`
  が `"ocean_deep"` または `"ocean_reef"` で、かつ `roam_weight === 0` のセル)。棚氷(`ISH`)など陸として扱われる
  海洋ファミリーは塗れる(レイヤー2と同じ例外)。
- **全陸セルを塗る必要はない**(レイヤー2の「全陸塗り必須」とは性質が異なる。STORY は
  マップの一部リージョンだけが対象)。書き出し時に「STORYリージョン0件」でもエラーにしない。
- レイヤー1(バイオーム)で該当セルを水域に塗り替えた場合、対応するレイヤー4のセルは
  未塗りへ自動的に戻る(レイヤー2と同じ挙動。zone-layer-spec.md §5 参照)。
- 投げ縄(選択)変形にはレイヤー3(区画ティア)と同様に**追従しない**(ストーリー配置は
  マップ確定後の作業であり、地理圏のような「陸だけに広げる」補完規則がなじまないため)。
  キャンバスのサイズ変更・切り取りには追従する。

## 4. 出力(`story_regions.json`)

`region_control.json`(blockland design.md §7.1)のスキーマ:

```json
{
  "version": 1,
  "default_type": "AGENCY",
  "regions": {
    "<city_rx>,<city_rz>": { "type": "CITY" },
    "<rx,rz>": { "type": "STORY", "story_chapter": 1 },
    "<rx,rz>": { "type": "ANARCHY" }
  }
}
```

map_maker は **`CITY`/`ANARCHY` 等の他 type を管理しない**(§6 の判断根拠を参照)。
出力する `story_regions.json` は、この `regions` のうち **`STORY` エントリだけを含む部分
JSON** とする:

```json
{
  "scheme": "story-v1",
  "layer": "story",
  "source": "Blockland Map Maker",
  "px_means": "1px = 1 region",
  "region_blocks": 64,
  "width": 1420,
  "height": 900,
  "note": "region_control.json (design.md §7.1) の STORY エントリ相当。CITY/ANARCHY 等の他 type は含まない。",
  "regions": {
    "512,300": { "type": "STORY", "story_chapter": 1 }
  }
}
```

- 座標キーは `"<x>,<y>"`(`x` = 列 = `rx`、`y` = 行 = `rz`)。`biome_map.json`/`zone_map.json`
  と同じグリッド座標系(`rows[rz][rx]` = セル)をそのまま使う(design.md §5 の
  `rows[rz]` 記法・`region_blocks=64`・`width×height` = リージョン数の対応で確認済み)。
- 未塗りセル(水域・非STORY)は `regions` に含めない。
- `regions` が空(STORYリージョン0件)でもエラーにしない(§3)。
- 読込は寸法(`width`/`height`)が現在のマップと一致する場合のみ受け付ける(zone/tier の
  読込と同様)。不明な章番号・範囲外座標・`type !== "STORY"` のエントリは無視する。読込時、
  現在のパレット章数を超える章が含まれていればパレットを自動的に伸ばす(§2)。

## 5. `region_control.json` への統合について(非目標)

`region_control.json` 本体(`version`/`default_type`/`CITY`/`ANARCHY` を含むフル
スキーマ)を組み立てる処理は**本ツールの対象外**。理由:

- `CITY`(セントラルシティ)は単一/少数の焼き込みリージョンであり、地理的な塗り分け作業では
  ない(design.md §7.1 は「ストーリー開始地点」と定義するのみで、座標選定の作業手順は
  未定義)。
- `ANARCHY` の範囲は design.md §7.1.1 時点で **[TBD]**(保留)であり、選定方式自体が
  未確定。
- したがって、現時点で map_maker が地理的に「塗る」べき type は `STORY` のみ。`CITY`/
  `ANARCHY` を含む最終的な `region_control.json` の組み立ては、区画ティアが
  `tools/expand_blmap.py` → `parcel_tier_map.json` という専用パイプラインを持つのと同様、
  blockland 側の別ツールが `story_regions.json` を(将来決まる CITY/ANARCHY の情報とともに)
  マージして生成するべきと判断する。

`CITY`/`ANARCHY` の選定方式が将来 map_maker 側の塗り分け作業になった場合は、本レイヤーを
拡張するのではなく、`region_control.json` 本体を扱う別レイヤー(または本レイヤーの type
選択を拡張する形)を改めて設計する。

## 6. 保存(.blmap)— 後方互換の要件

`.blmap`(`format: "blockland-map-set"`)に **4つ目のレイヤー `story` を追加**する
(`tier` と同じ「任意キー」方式)。

```json
{
  "format": "blockland-map-set",
  "version": 1,
  "width": 1420,
  "height": 900,
  "biome": { "scheme": "geo-v1",       "rows": ["..."] },
  "zone":  { "scheme": "zone-map-v1",  "rows": ["..."] },
  "tier":  { "scheme": "parcel-tier-v1", "rows": ["..."] },
  "story": { "scheme": "story-v1",     "rows": ["..."] }
}
```

- `version` は 1 のまま上げない(`parcel-tier-layer-spec.md` §5 と同じ理由)。`story` は
  追加キーであり、旧リーダーは無視できる。
- 読込時に `story` が無い .blmap は、レイヤー4を全面 `___` で開く(現行の
  `map/map_1420x900.blmap` は `story` を持たないため、これが壊れると既存マスターが
  開けなくなる)。
- 行フォーマットは他レイヤーと同一(1px = 固定3文字・`width×3` 文字/行・`height` 行)。

## 7. 実装メモ(既存機構の流用・触る箇所)

`app.js` は既にレイヤー1〜3を「アクティブレイヤーの抽象化」で共通コードパスに載せている
(`isZoneLayer()`/`isTierLayer()` の2分岐)。**レイヤー4はこの分岐に `isStoryLayer()` を
加えるだけ**で乗せられる。

- 状態: `state.storyGrid` / `state.selectedStoryCode` / `state.storyMask` /
  `state.storyChapterCount` を追加。`state.activeLayer` は `"biome" | "zone" | "tier" |
  "story"`。
- 章パレット `STORY_CHAPTERS` / `storyByCode` はモジュール変数(タブ間で共有)。タブ切替・
  autosave復元のたびに、切り替わった先のドキュメントの `storyChapterCount` に合わせて
  再構築する(`setStoryChapterCount()`)。
- 抽象化関数(`isZoneLayer()`/`isTierLayer()` 前提の2分岐になっていたもの):
  `isOverlayLayer()` / `activeGrid()` / `activePalette()` / `activeByCode()` /
  `activeUnpaintedCode()` / `activeMaskSet()` / `getSelectedCode()` / `setSelectedCode()` /
  `canPaint()` / `renderedPixelColor()` / `snapshotOfLayer()` / `restoreLayerSnapshot()`。
- グリッド整合: `ensureZoneGrid()`/`ensureTierGrid()` と同型の `ensureStoryGrid()` を追加し、
  寸法変更系のすべての経路(リサイズ・クロップ・タブ切替・.blmap読込・autosave復元)で
  zoneGrid/tierGrid と並べて呼ぶ。
- 塗りつぶし: レイヤー2専用だった `floodFillZoneLayer` を `floodFillOverlayLayer` へ一般化し
  (`activeGrid()` 経由)、レイヤー2・4の両方から呼ぶ。**落とし穴**:
  `pushUndo()` は `ensureZoneGrid()`/`ensureStoryGrid()` 経由でグリッド配列を新しい配列に
  差し替えるため、書き込み用のグリッド参照は必ず `pushUndo()` の**後**に取ること(区画ティア
  実装時に文書化された既知の落とし穴と同じ。本実装でも一度混入し、レイヤー2の回帰テストで
  検出・修正した)。
- 永続化: `DOCUMENT_STATE_KEYS` に `storyGrid`/`storyChapterCount` を追加。
  `createBlankDocumentState()`・`serializeCurrentDocument()`・`serializeDocumentRecord()`・
  `applyLegacyAutosaveData()`・`applyAutosaveData()`(章コード表の再構築を含む)・
  `buildMapSetPayload()`・`importMapSet()` の各経路すべてに `story` を通す。
- UI: `index.html` の `.layer-switch` にボタン追加、ファイルタブに出力/読込/クリアボタン
  追加、章パレットの伸縮ボタン追加、`els` に要素を登録、`updateLayerUi()` / `setActiveLayer()`
  を4値化。
- テスト: `tests/story-layer-e2e.mjs`(塗り・塗りつぶし・消しゴム・水域マスク・章の追加/削除・
  `story_regions.json` の出力/読込往復・`.blmap` 往復・`story` 無し `.blmap` の後方互換・
  レイヤー1で水域に塗り替えた際の自動未塗り化)。

## 8. 発見した既存の表示バグ(本実装で修正)

`renderedPixelColor()` が `if (!isZoneLayer())` で早期returnしており、レイヤー3(区画
ティア)の分岐が到達不能になっていた(区画ティアが常にバイオーム色のまま表示され、55%/45%
合成が効いていなかった)。レイヤー4を同じ関数に追加する際に発見し、`state.activeLayer ===
"biome"` に修正した。区画ティアのグリッドデータ自体は正しく、表示のみの不具合。

## 9. 非目標(やらないこと)

- `region_control.json` 本体(`CITY`/`ANARCHY`/`version`/`default_type` を含む)の組み立て
  → §5 参照。
- 章構成(何章にするか・各章の使用リージョン)の実際の塗り分け → オーナー/ストーリー担当の
  手作業(design §25 #2 に残置)。
- STORY の自動推定(ストーリー内容からの逆算) → やらない。塗りは人手。
