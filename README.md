# Blockland Map Maker

Blockland の `biome_map` を手作業で編集するための静的Webツールです。

## 起動

```bash
cd /Users/nakashima/works/map_maker
python3 -m http.server 5173
```

ブラウザで `http://localhost:5173/` を開きます。

## できること

- 複数マップを上部タブで同時に開いて編集（新規作成・画像/JSON・`.blmap` 読み込みは新規タブ）
- レイヤー、Undo/Redo、ズーム、グリッド、ファイル/ツール設定、`.blmap` 保存先をタブごとに保持
- パレットの選択・ハイライト/マスクと描画ツール・ブラシサイズは全タブで共有
- 投げ縄選択を別タブへドラッグすると、選択内容を複製（移動元のマップは変更しない）
- 投げ縄で縮小した際に選択元から削れたセルは `DPO` 深海へ置換
- レイヤー2・3専用消しゴム
  - ブラシ型消しゴム: ブラシ形状・サイズで地理圏(区画ティア)を未塗りへ戻す
  - マジック消しゴム: クリック位置と上下左右に接続する同色を一括消去
- レイヤー3(区画ティア): 土地一次販売の大区画帯を塗る(`CR9`=9px帯 / `RG4`=4px帯 / 未塗り=1px)
  - 主要都市の周辺だけを粗く塗る。全面を塗る必要はなく、海の上にも塗れる
  - `parcel_tier_map.json` を出力し、blockland の `tools/gen_parcels.py` が区画台帳を機械生成する
  - 仕様は `docs/parcel-tier-layer-spec.md`
- `256×256` / `384×256` / `512×512` / `768×512` の新規マップ作成
- PNG/JPEG/WebP画像の読み込み
  - 読み込んだ各ピクセルは、必ず許可済みバイオーム色の最近傍へ量子化されます
- `biome_map.json` の読み込み（ファイル選択）
- 許可済みバイオーム色だけでのペイント
- パレット左チェックによるバイオームハイライト
- パレット中央チェックによるバイオームマスク
  - 例: `海` をマスクすると、海セルを塗り替えずに陸だけ編集できます
- ノイズガイド
  - `ノイズガイド` ツールで海岸線などをなぞる
  - `ノイズ実行` で、選択中バイオームをガイド周辺へ不規則に描き込み
  - マスクしたバイオームは侵食されません
- PNG / JSON 出力
- バイオーム置換
  - 置換先に `面したバイオーム` を選ぶと、対象マスの上下左右にある「対象マス自身とは異なるバイオーム」からランダムで1つを選んで置換します
  - このモードでは、上下左右に別バイオームが存在しないマスは置換対象になりません

## バイオーム制約

./docs/geo-reproduction-design.md を参照してください。

## 標高ティア

各バイオームは実在地域の代表標高（m）を `elevation` として持ちます。出典: [blockland/docs/design.md](../blockland/docs/design.md) §5.A.0。

| ティア | 代表m | 用途 |
|---|---:|---|
| T−2 | −8000 | 海溝 |
| T−1 | −4000 | 深海 |
| T0 | −100 | 大陸棚・浅海 |
| T1 | 0 | 海岸 |
| T2 | 100 | 低地平野 |
| T3 | 500 | 丘陵・台地 |
| T4 | 1200 | 高地・低高原 |
| T5 | 2200 | 山地 |
| T6 | 3500 | 高々度高原・氷冠 |
| T7 | 4800 | 高山・超高高原 |
| T8 | 6500 | 超高山 |
| T9 | 8500 | 極高山 |

## 標高マッピング（elevToY）

実標高（m）をブロック Y へ写す区分線形マッピングです。海面 Y = 62。

| 実標高帯 | 縮尺 | Y範囲 |
|---|---|---|
| −8000 〜 −400 m（深海・海溝） | 段階圧縮 ≈271 m/ブロック | Y14 〜 42 |
| −400 〜 2000 m（海面下盆地〜低地〜山地） | 1ブロック = 20 m | Y42 〜 162 |
| 2000 〜 5000 m（高山帯） | 1ブロック = 40 m | Y162 〜 237 |
| 5000 〜 8500 m（最高峰帯） | 1ブロック ≈ 58.3 m | Y237 〜 297 |

## 確定バイオーム一覧（62種・標高昇順）

出典: [blockland/docs/design.md](../blockland/docs/design.md) §5.A.0。`ISL` 南国の島は v2.10 で廃止。

| elevation | code | 旧 | jp / name | category | temp | humidity | relief | color |
|---:|:---:|:---:|---|---|---|---|---|:---:|
| -8000 | `TRN` | — | 海溝 / ocean_trench | coastal | cold | wet | rugged | `#152b40` |
| -4000 | `DPO` | — | 深海 / deep_ocean | coastal | cold | wet | rolling | `#1b3a67` |
| -200 | `DEP` | — | 海面下盆地 / depression | arid | hot | dry | flat | `#d4a93f` |
| -100 | `SHF` | — | 浅海・大陸棚 / shelf_sea | coastal | temperate | wet | flat | `#1a4b74` |
| 0 | `OCN` | `O` | 海 / ocean | coastal | temperate | wet | flat | `#3873a8` |
| 0 | `MNG` | — | マングローブ / mangrove | coastal | hot | wet | flat | `#3d706c` |
| 5 | `BCH` | `B` | 浜 / beach | coastal | temperate | wet | flat | `#ffe1b2` |
| 50 | `TWN` | `T` | セントラルシティ / town | hub | temperate | mid | flat | `#837e7d` |
| 50 | `WET` | `W` | 湿地 / wetland | wetland | temperate | wet | flat | `#428376` |
| 100 | `PLN` | `P` | 平原 / plains | grassland | temperate | mid | flat | `#4f7d2a` |
| 100 | `JGL` | `J` | 平地ジャングル / lowland_jungle | jungle | hot | wet | flat | `#116b44` |
| 100 | `PLR` | — | 極地砂漠 / polar_desert | frozen | cold | dry | flat | `#92bfa9` |
| 150 | `MDW` | `Y` | 花畑メドウ / meadow | grassland | temperate | mid | flat | `#6db92c` |
| 200 | `FOR` | `R` | 森林 / forest | forest | temperate | mid | rolling | `#386b2d` |
| 200 | `DSR` | `D` | 砂漠 / desert | arid | hot | dry | rolling | `#d4bd6b` |
| 250 | `SAV` | `V` | サバンナ / savanna | grassland | hot | dry | flat | `#b6dc82` |
| 300 | `SNW` | `S` | 雪原 / snowfield | frozen | cold | mid | flat | `#a7cfba` |
| 300 | `SHR` | — | 硬葉低木地 / shrubland | grassland | temperate | dry | rolling | `#616034` |
| 300 | `DRF` | — | 熱帯季節林 / dry_forest | jungle | hot | mid | rolling | `#228650` |
| 400 | `TND` | `U` | ツンドラ / tundra | frozen | cold | dry | flat | `#709d89` |
| 400 | `STP` | — | 温帯ステップ / steppe | grassland | temperate | dry | flat | `#818147` |
| 400 | `THN` | — | 半乾燥低木 / thorn_scrub | arid | hot | dry | flat | `#dcbc5c` |
| 500 | `WDH` | `F` | 山林 / wooded_hills | forest | temperate | mid | rugged | `#40842a` |
| 500 | `ICE` | — | 氷床 / ice_sheet | frozen | cold | wet | flat | `#7ec3d9` |
| 600 | `TGA` | `C` | タイガ / taiga | forest | cold | mid | rolling | `#204f3d` |
| 800 | `PLT` | `A` | 高原 / plateau | grassland | temperate | mid | rolling | `#86873d` |
| 800 | `DRU` | — | 丘陵季節林 / monsoon_upland | jungle | hot | mid | rolling | `#1eb171` |
| 900 | `CTG` | `H` | 寒冷タイガ / cold_taiga | forest | cold | mid | rolling | `#286348` |
| 900 | `MJG` | `G` | 山地ジャングル / montane_jungle | jungle | hot | wet | rugged | `#1bb268` |
| 1000 | `MSA` | `E` | メサ / mesa | mountain | hot | dry | rugged | `#a04e32` |
| 1000 | `DPL` | `Q` | 乾燥高原 / dry_plateau | arid | temperate | dry | rolling | `#dac78e` |
| 1000 | `CDS` | — | 寒冷砂漠 / cold_desert | arid | cold | dry | rolling | `#966a4a` |
| 1000 | `SVH` | — | 高地サバンナ / highland_savanna | grassland | hot | dry | rolling | `#a1a45b` |
| 1100 | `MFR` | — | 山地林 / montane_forest | forest | temperate | mid | rugged | `#8ed07f` |
| 1200 | `RPL` | `L` | 岩石高原 / rocky_plateau | mountain | temperate | dry | rolling | `#c6542e` |
| 1200 | `MOR` | `2` | 高層湿原 / high_moor | wetland | cold | wet | flat | `#8ac8c1` |
| 1200 | `IFD` | — | 氷原 / icefield | frozen | cold | wet | rolling | `#7fb9da` |
| 1300 | `HST` | — | 高原ステップ / highland_steppe | grassland | cold | dry | rolling | `#b0a766` |
| 1400 | `RFM` | — | 中山ジャングル / montane_rainforest | jungle | hot | wet | rugged | `#24ce74` |
| 1500 | `SUB` | `1` | 亜高山林 / subalpine_forest | forest | cold | mid | rugged | `#65a88e` |
| 1500 | `HDS` | `Z` | 高地砂漠 / highland_desert | arid | temperate | dry | rolling | `#f2e9c5` |
| 1800 | `VOL` | `K` | 火山 / volcano | mountain | hot | dry | peak | `#da7461` |
| 1900 | `SST` | — | 亜高山ステップ / subalpine_steppe | grassland | cold | dry | rolling | `#d1cfb4` |
| 2000 | `MTN` | `M` | 山岳 / mountain | mountain | cold | mid | rugged | `#2e3236` |
| 2000 | `GLC` | `I` | 氷河・山岳 / glacier | frozen | cold | wet | rugged | `#9bacbf` |
| 2000 | `CLF` | — | 雲霧林 / cloud_forest | jungle | hot | wet | rugged | `#6ce4a5` |
| 2200 | `CDM` | — | 山地寒冷砂漠 / montane_cold_desert | arid | cold | dry | rolling | `#ac9276` |
| 2500 | `ALG` | `3` | 高山草原 / alpine_grassland | alpine | cold | mid | rolling | `#6b7847` |
| 2800 | `ARK` | — | 高山岩稜 / alpine_rock | mountain | cold | mid | rugged | `#4c535c` |
| 3000 | `ALT` | `4` | 高山ツンドラ / alpine_tundra | alpine | cold | dry | rolling | `#818f4d` |
| 3200 | `CDH` | — | 高地寒冷砂漠 / high_cold_desert | arid | cold | dry | flat | `#d1c4b9` |
| 3500 | `SNM` | `X` | 雪の山岳 / snowy_mtn | alpine | cold | mid | peak | `#afb6bc` |
| 3500 | `IDM` | — | 氷冠高原 / ice_dome | frozen | cold | wet | flat | `#c8e3ee` |
| 3600 | `SLT` | — | 塩原 / salt_flat | arid | cold | dry | flat | `#ccb396` |
| 3600 | `HRK` | — | 高峰岩壁 / high_rock | mountain | cold | dry | rugged | `#545e6c` |
| 3800 | `AFF` | — | 高山荒原 / alpine_fell | alpine | cold | dry | rolling | `#b7c09c` |
| 4200 | `CHL` | — | 寒冷高原 / cold_highland | alpine | cold | dry | flat | `#c6d2a6` |
| 4500 | `HGL` | — | 高地氷河 / high_glacier | frozen | cold | wet | rugged | `#b4c8d6` |
| 4800 | `HMT` | — | 高山 / high_mountain | alpine | cold | mid | rugged | `#bec4c9` |
| 5500 | `PSN` | — | 万年雪冠 / permanent_snow | alpine | cold | wet | peak | `#ced1d3` |
| 6800 | `XPK` | — | 超高山峰 / extreme_peak | alpine | cold | dry | peak | `#dededf` |
| 8500 | `HIM` | — | 極高山・ヒマラヤ / himalaya | alpine | cold | dry | peak | `#f2f5f5` |

旧1文字コードは「旧」列に従って3文字コードへ変換します。旧 `R=火山島` と解釈できる古い JSON は `VOL` へ移行します（v1.88 以降の `R` は `FOR` 森林）。

## biome_map.json の読み込み

`ファイル > 画像/JSONを読み込み` から `biome_map.json` を選択してください。
