# 区画ティアレイヤー(レイヤー3)仕様

- 版: v0.1(2026-07-25。新規)
- 目的: Blockland の土地一次販売(blockland `docs/design.md` §21.2)で、**実地理の大都市中心部には 1px 区画を置かず 4px(2×2)/9px(3×3)の大区画のみを配置する**(=まとめ買い強制)ため、その「どこを大区画帯にするか」を人手で塗るレイヤーを追加する。
- 発注元: オーナー決定 2026-07-25(案2「粗いティアレイヤー1枚+決定論ツールによる機械生成」を採用)。
- 実装担当: Cursor Composer 2.5。本書が受け入れ条件。
- **本レイヤーは区画そのものではない**。区画の実タイリング(3×3/2×2 の整列・重なり/欠けの禁止)は blockland 側の決定論ツール `tools/gen_parcels.py` が生成する。本レイヤーが持つのは「この帯は大区画にする」という**粗い指定**だけ。

## 1. 概念

既存のレイヤー1(バイオーム)・レイヤー2(地理圏)と**同一グリッド**の第3のグリッド。レイヤー2 と同じ「描画先グリッドとパレットを差し替える」方式(`zone-layer-spec.md` §5 の A 方針)に乗せる。レイヤー2 と違い、**全セルを塗る必要はない**(未塗り=通常 1px 販売が既定)。

## 2. ティアコード(3値・固定3文字)

| code | 意味 | 生成される区画 | 暫定色 |
|:---:|---|---|:---:|
| `CR9` | 大都市中心部(9px帯) | 3×3 を優先、埋まらない端は 2×2 → 1px へ降格 | `#d81b60` |
| `RG4` | 大都市外縁(4px帯) | 2×2 を優先、埋まらない端は 1px へ降格 | `#fb8c00` |
| `___` | 未指定(既定) | 1px | (塗らない) |

- 未塗りセンチネルは既存2レイヤーと同じ `___`(固定3文字を保つことで行シリアライズ・undo・autosave をそのまま流用できる)。
- コード表はデータ駆動(`const PARCEL_TIERS = [...]`)にし、値の追加・改名ができること。
- **端の降格ルールは暫定**。確定はオーナー判断(blockland `docs/design.md` §25 TBD #76)。map_maker 側は塗るだけなので、この判断が変わっても本レイヤーの仕様は変わらない。

## 3. 塗りのルール

- **粗くてよい**。塗るのは主要都市周辺だけで、世界の大半は未塗りのまま(=1px)。
- **完成条件・検証エラーは設けない**(レイヤー2 の「全陸塗り必須」に相当するものは無い)。未塗りは正常な状態。
- **海に塗れてよい**(レイヤー2 と異なり水域マスクをかけない)。沿岸都市では 3×3 帯が海にかかるのが普通であり、**非売セル(海・CITY 等)の除外は blockland 側の生成ツールが行う**ため、ここで塗っても実害がない。塗り作業を止めない方を優先する。
- **消しゴム**: 選択中のブラシ形状・サイズで `___` に戻せること(レイヤー2 のブラシ型消しゴム相当)。マジック消しゴムは本レイヤーでは不要。
- 塗り分けの実作業(どの都市をどのティアにするか)は**オーナーが行う**。AI が推測で塗らないこと。

## 4. UI 要件

1. **レイヤー切替**: 既存の「レイヤー1: バイオーム / レイヤー2: 地理圏」の並びに **「レイヤー3: 区画ティア」** を追加(`index.html` の `.layer-switch`)。
2. **パレット**: レイヤー3 選択時はパレットが 3値(`CR9`/`RG4`/`___`)に切り替わる。見出しは「区画ティア(レイヤー3)」。
3. **下敷き表示**: レイヤー3 編集中は**レイヤー1(バイオーム)を淡色で下敷き表示**する。塗り済みティアはその上に半透明で重ねる(海岸線・都市位置を見ながら塗るため)。レイヤー2 の `zoneTransparent` に相当する「透かし表示」トグルは**常時 ON 相当**でよく、専用トグルは不要。
   - 推奨実装: `renderedPixelColor()` にレイヤー3 分岐を足し、ティア色 55% + バイオーム色 45% の合成、未塗りセルはバイオーム色そのままを返す。
4. **ツール**: `paint` / `fill` / `picker` / `pan` / ブラシ型消しゴムのみ有効(レイヤー2 と同じ制限方式 = `setActiveLayer()` の許可ツール集合)。`select`/`crop`/`guide`/置換は本レイヤーでは無効でよい。
5. **被覆チェックパネル・限定塗りセレクタ**(レイヤー2 専用UI)は**レイヤー3 では非表示**にすること(`updateLayerUi()` は現状 `isZoneLayer()` の真偽で出し分けているため、3値化に伴う分岐修正が必要)。

## 5. 保存(.blmap)— 後方互換の要件

`.blmap`(`format: "blockland-map-set"`)に **3つ目のレイヤー `tier` を追加**する。

```json
{
  "format": "blockland-map-set",
  "version": 1,
  "width": 1420,
  "height": 900,
  "biome": { "scheme": "geo-v1",   "rows": ["..."] },
  "zone":  { "scheme": "zone-map-v1", "rows": ["..."] },
  "tier":  { "scheme": "parcel-tier-v1", "rows": ["..."] }
}
```

- **`version` は 1 のまま上げないこと**。blockland 側の展開ツール `tools/expand_blmap.py` は `version != 1` を致命エラーにする。`tier` は追加キーであり、旧リーダーは無視できる(前方互換)。展開ツール側も `tier` を**任意キー**として扱うよう改修済み。
- **読込時に `tier` が無い .blmap は、レイヤー3 を全面 `___` で開くこと**(現行の `map/map_1420x900.blmap` は `tier` を持たないため、これが壊れると既存マスターが開けなくなる)。
- 行フォーマットは他レイヤーと同一(1px = 固定3文字・`width×3` 文字/行・`height` 行)。

## 6. 出力(`parcel_tier_map.json`)

「zone_map出力」と同じ位置(ファイルタブ)に **「parcel_tier_map出力」ボタン**と読込を追加する。

```json
{
  "width": 1420,
  "height": 900,
  "scheme": "parcel-tier-v1",
  "layer": "parcel_tier",
  "source": "Blockland Map Maker",
  "px_means": "1px = 1 region",
  "region_blocks": 64,
  "legend": {
    "CR9": { "jp": "大都市中心部(9px帯)", "color": "#d81b60" },
    "RG4": { "jp": "大都市外縁(4px帯)",   "color": "#fb8c00" }
  },
  "rows": ["___CR9CR9..."]
}
```

- `legend` に `___` は**含めない**(未塗りセンチネルであり凡例値ではない)。
- 未塗りセルがあっても**エラーにしない**(§3)。
- 読込は zone_map 読込と同様、寸法不一致なら拒否・未知コードは `___` に落とす。

## 7. 実装メモ(既存機構の流用・触る箇所)

`app.js` は「アクティブレイヤーの抽象化」で既に2レイヤーを共通コードパスに載せている。**`isZoneLayer()` の真偽2分岐を3値の `state.activeLayer` 分岐へ広げる**のが改修の本体。

- 状態: `state.tierGrid` / `state.selectedTierCode` を追加。`state.activeLayer` は `"biome" | "zone" | "tier"`。
- 抽象化関数(いずれも `isZoneLayer()` 前提の2分岐になっている): `activeGrid()` / `activePalette()` / `activeByCode()` / `getSelectedCode()` / `setSelectedCode()` / `canPaint()` / `pickBiomeAt()` / `renderedPixelColor()`。
- グリッド整合: `ensureZoneGrid()` と同型の `ensureTierGrid()` を追加し、**寸法変更系のすべての経路**で zoneGrid と並べて呼ぶこと。現在 `state.zoneGrid` を触っている箇所(リサイズ・クロップ・スケール・投げ縄移動・タブ切替)を漏れなく追随させる。
- undo/redo: `snapshotOfLayer()` / `restoreLayerSnapshot()` / `pushUndo()` がレイヤー名で分岐している。`"tier"` を追加する。
- 永続化: `DOCUMENT_STATE_KEYS` に `tierGrid` を追加。`createBlankDocumentState()`・`serializeCurrentDocument()`・`serializeDocumentRecord()`・autosave 復元(`data.zoneRows` を読む箇所)・`buildMapSetPayload()`・`importMapSet()` の6経路すべてに `tier` を通す。**1箇所でも漏れるとタブ切替や自動保存でティアの塗りが消える**。
- UI: `index.html` の `.layer-switch` にボタン追加、ファイルタブに出力/読込ボタン追加、`els` に要素を登録、`updateLayerUi()` / `setActiveLayer()` を3値化。
- テスト: `tests/layer-paint-e2e.mjs` に倣い、レイヤー3 での塗り・消しゴム・レイヤー切替後の保持・`.blmap` 往復(保存→読込でティアが保たれる)・`tier` 無し .blmap の読込を追加すること。`window.__mapMakerTest` に `getTierCell(x,y)` を追加してよい。

## 8. 非目標(やらないこと)

- 区画のタイリング(3×3/2×2 の実配置)・区画台帳の生成 → blockland `tools/gen_parcels.py` の担当。
- 価格・NFT・販売状態の表示 → 本ツールの責務外(blockland_api)。
- ティアの自動推定(都市の自動検出) → **やらない**。塗りはオーナーの手作業。
- 4値以上へのティア拡張 → 現時点では不要(YAGNI)。ただしコード表はデータ駆動にしておく(§2)。
