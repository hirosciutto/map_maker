import {
  brushOrigin,
  brushPaintCells,
  getBrushShape,
  normalizeBrushSize,
  PEN_BRUSH_SIZES,
} from "./brush-shapes.js?v=4";
import { HABITAT } from "./habitat-data.js?v=4";
import { buildCoverage, findDead, repaint as repaintCoverage } from "./coverage-logic.js?v=4";
import {
  applySelectionContentReplace,
  applySelectionMove,
  applySelectionRotate,
  applySelectionScale,
  buildSelectionCells,
  cellsFromEntries,
  cellsInsidePolygon,
  computeScaleFromCorner,
  computeScaleFromEdge,
  cropGridToRect,
  entriesFromCells,
  getSelectionBoxHandles,
  hitHandlePoint,
  hitRotateHandleOutside,
  resizeGrid,
  resizeGridCanvas,
  rotateEntries,
  selectionBounds,
  selectionMapsEqual,
  transformEntriesAffine,
} from "./lasso-logic.js?v=4";
import {
  chunkString,
  detectMapGeometry,
  recoverMixedCodeRows,
  sanitizeGridCodes,
} from "./map-io.js?v=4";
import {
  ADJACENT_REPLACE_TARGET,
  LAND_SELECTOR,
  chooseAdjacentReplacement,
  cellMatchesReplaceRule as cellMatchesReplaceRuleAt,
  collectReplacePreviewCells as collectReplacePreviewCellsAt,
  familyKeyFromSelector,
  getReplaceTargetsForRule as getReplaceTargetsForRuleAt,
  hasAdjacentBiome as hasAdjacentBiomeAt,
  isFamilySelector,
  makeFamilySelector,
} from "./replace-logic.js?v=4";
import { terrainProfileForBiome } from "./biome-schema.js?v=1";
import { eraseConnectedZone, eraseZoneCells } from "./zone-erase-logic.js?v=1";

// バイオーム定義の追加フィールド（配置の基準）:
//   category    : 地形カテゴリ（hub/grassland/forest/jungle/mountain/alpine/arid/frozen/wetland/inland_water/coastal）
//   elevation   : 標高の基準点（メートル実値の目安。海面=0）
//   temp        : 気温（cold=寒 / temperate=温 / hot=暑）
//   humidity    : 湿度（dry=乾 / mid=普通 / wet=湿）
//   relief      : 起伏（flat/rolling/rugged/peak。3D生成時の起伏振幅の目安）
//   surfaceElevation / bedElevation / iceThickness:
//                 地表面・地下岩盤・氷厚の代表標高（m）。非氷系は surface=bed=elevation, thickness=0。
//   surfaceRelief / bedRelief:
//                 表面と地下岩盤を個別生成するための起伏。
//   iceGrounding : none/grounded/floating。浮遊棚氷では岩盤と氷厚を加算して表面を求めない。
//   colorFamily : 配色ファミリー（COLOR_FAMILIES のキー。色相・彩度を共有するグループ）
//   note        : 特徴の自由記述メモ
// パレットは基本 category → elevation 昇順で並べる。
// コードは固定3文字の大文字ニーモニック（docs/geo-reproduction-design.md 付録A準拠）。

// 配色ファミリー定義: 同じファミリー内は色相(h)・彩度(s)を固定し、
// 標高をファミリー内の最小〜最大で正規化して明度(l: lmin〜lmax)を振る。
// 単一メンバーのファミリーは lmin === lmax（固定の明度）。
const COLOR_FAMILIES = {
  ocean_deep:        { jp: "深海・海洋",           h: 210, s: 55,  lmin: 14, lmax: 44 },
  ocean_reef:        { jp: "珊瑚礁・暖浅海",       h: 185, s: 58,  lmin: 49, lmax: 49 },
  freshwater:        { jp: "淡水湖",               h: 195, s: 58,  lmin: 45, lmax: 45 },
  saline_water:      { jp: "塩湖",                 h: 200, s: 24,  lmin: 47, lmax: 47 },
  beach:             { jp: "砂浜",                 h: 37,  s: 100, lmin: 85, lmax: 85 },
  wetland_mangrove:  { jp: "マングローブ・湿地",   h: 170, s: 35,  lmin: 32, lmax: 72 },
  grassland_low:     { jp: "草原(低地)",           h: 90,  s: 55,  lmin: 32, lmax: 72 },
  steppe_highland:   { jp: "ステップ・高原草原",   h: 58,  s: 32,  lmin: 32, lmax: 72 },
  temperate_forest:  { jp: "温帯林",               h: 110, s: 45,  lmin: 24, lmax: 64 },
  boreal_forest:     { jp: "針葉樹林・寒地林",     h: 155, s: 38,  lmin: 26, lmax: 66 },
  rainforest:        { jp: "ジャングル・熱帯林",   h: 150, s: 65,  lmin: 24, lmax: 64 },
  arid_warm:         { jp: "温暖乾燥地",           h: 45,  s: 55,  lmin: 48, lmax: 80 },
  arid_cold:         { jp: "寒冷乾燥地",           h: 30,  s: 30,  lmin: 32, lmax: 72 },
  rock_volcanic:     { jp: "岩石台地・火山",       h: 15,  s: 60,  lmin: 38, lmax: 62 },
  alpine_grass:      { jp: "高山草原・寒冷高地",   h: 75,  s: 25,  lmin: 32, lmax: 72 },
  polar_vegetated:   { jp: "極地植生・積雪地",     h: 150, s: 28,  lmin: 58, lmax: 82 },
  ice_flat:          { jp: "氷床・平坦氷雪",       h: 185, s: 35,  lmin: 68, lmax: 92 },
  glacier:           { jp: "氷河",                 h: 208, s: 24,  lmin: 72, lmax: 84 },
  // 山岳・雪峰: 岩の山岳(暗いL帯)と万年雪の峰(明るいL帯)を同じ寒色相(h210)で束ねた複合ファミリー。
  // 岩=lmin18〜38、雪=lmin78〜96 の2帯に分かれるため、各メンバーの明度は手動配置。
  mountain_snowpeak: { jp: "山岳・雪峰",           h: 210, s: 6,   lmin: 18, lmax: 96 },
  hub:               { jp: "拠点",                 h: 0,   s: 0,   lmin: 50, lmax: 50 },
};

const BIOMES = [
  // 拠点
  { code: "TWN", name: "town", jp: "セントラルシティ", color: "#837e7d", category: "hub", elevation: 50, temp: "temperate", humidity: "mid", relief: "flat", colorFamily: "hub", note: "プレイヤー拠点となる都市" },
  // 草原・平地
  { code: "PLN", name: "plains", jp: "平原", color: "#4f7d2a", category: "grassland", elevation: 100, temp: "temperate", humidity: "mid", relief: "flat", colorFamily: "grassland_low", note: "基本となる開けた平地" },
  { code: "MDW", name: "meadow", jp: "花畑メドウ", color: "#6db92c", category: "grassland", elevation: 150, temp: "temperate", humidity: "mid", relief: "flat", colorFamily: "grassland_low", note: "花が咲く明るい草原" },
  { code: "SAV", name: "savanna", jp: "サバンナ", color: "#b6dc82", category: "grassland", elevation: 250, temp: "hot", humidity: "dry", relief: "flat", colorFamily: "grassland_low", note: "乾いた熱帯の草原" },
  { code: "SHR", name: "shrubland", jp: "硬葉低木地", color: "#616034", category: "grassland", elevation: 300, temp: "temperate", humidity: "dry", relief: "rolling", colorFamily: "steppe_highland", note: "乾いた硬葉低木がまばらに茂る土地" },
  { code: "STP", name: "steppe", jp: "温帯ステップ", color: "#818147", category: "grassland", elevation: 400, temp: "temperate", humidity: "dry", relief: "flat", colorFamily: "steppe_highland", note: "乾いた広大な温帯草原" },
  { code: "PLT", name: "plateau", jp: "高原", color: "#86873d", category: "grassland", elevation: 800, temp: "temperate", humidity: "mid", relief: "rolling", colorFamily: "steppe_highland", note: "標高の高い平坦な草地" },
  { code: "SVH", name: "highland_savanna", jp: "高地サバンナ", color: "#a1a45b", category: "grassland", elevation: 1000, temp: "hot", humidity: "dry", relief: "rolling", colorFamily: "steppe_highland", note: "標高のある乾いた草原" },
  { code: "HST", name: "highland_steppe", jp: "高原ステップ", color: "#b0a766", category: "grassland", elevation: 1300, temp: "cold", humidity: "dry", relief: "rolling", colorFamily: "steppe_highland", note: "標高の高い乾いた草地" },
  { code: "SST", name: "subalpine_steppe", jp: "亜高山ステップ", color: "#d1cfb4", category: "grassland", elevation: 1900, temp: "cold", humidity: "dry", relief: "rolling", colorFamily: "steppe_highland", note: "森林限界に近い乾いた草地" },
  // 森林
  { code: "FOR", name: "forest", jp: "森林", color: "#386b2d", category: "forest", elevation: 200, temp: "temperate", humidity: "mid", relief: "rolling", colorFamily: "temperate_forest", note: "温帯の広葉樹林" },
  { code: "WDH", name: "wooded_hills", jp: "山林", color: "#40842a", category: "forest", elevation: 500, temp: "temperate", humidity: "mid", relief: "rugged", colorFamily: "temperate_forest", note: "丘陵地の森" },
  { code: "TGA", name: "taiga", jp: "タイガ", color: "#204f3d", category: "forest", elevation: 600, temp: "cold", humidity: "mid", relief: "rolling", colorFamily: "boreal_forest", note: "寒冷な針葉樹林" },
  { code: "CTG", name: "cold_taiga", jp: "寒冷タイガ", color: "#286348", category: "forest", elevation: 900, temp: "cold", humidity: "mid", relief: "rolling", colorFamily: "boreal_forest", note: "より寒冷な針葉樹林" },
  { code: "MFR", name: "montane_forest", jp: "山地林", color: "#8ed07f", category: "forest", elevation: 1100, temp: "temperate", humidity: "mid", relief: "rugged", colorFamily: "temperate_forest", note: "斜面に広がる山地の森" },
  { code: "SUB", name: "subalpine_forest", jp: "亜高山林", color: "#65a88e", category: "forest", elevation: 1500, temp: "cold", humidity: "mid", relief: "rugged", colorFamily: "boreal_forest", note: "高標高帯の針葉樹林" },
  // ジャングル
  { code: "JGL", name: "lowland_jungle", jp: "平地ジャングル", color: "#116b44", category: "jungle", elevation: 100, temp: "hot", humidity: "wet", relief: "flat", colorFamily: "rainforest", note: "低地の熱帯雨林" },
  { code: "DRF", name: "dry_forest", jp: "熱帯季節林", color: "#228650", category: "jungle", elevation: 300, temp: "hot", humidity: "mid", relief: "rolling", colorFamily: "rainforest", note: "乾季に落葉する熱帯林" },
  { code: "DRU", name: "monsoon_upland", jp: "丘陵季節林", color: "#1eb171", category: "jungle", elevation: 800, temp: "hot", humidity: "mid", relief: "rolling", colorFamily: "rainforest", note: "季節風が吹く丘陵の疎林" },
  { code: "MJG", name: "montane_jungle", jp: "山地ジャングル", color: "#1bb268", category: "jungle", elevation: 900, temp: "hot", humidity: "wet", relief: "rugged", colorFamily: "rainforest", note: "高地の熱帯林" },
  { code: "RFM", name: "montane_rainforest", jp: "中山ジャングル", color: "#24ce74", category: "jungle", elevation: 1400, temp: "hot", humidity: "wet", relief: "rugged", colorFamily: "rainforest", note: "霧の少ない中標高の熱帯林" },
  { code: "CLF", name: "cloud_forest", jp: "雲霧林", color: "#6ce4a5", category: "jungle", elevation: 2000, temp: "hot", humidity: "wet", relief: "rugged", colorFamily: "rainforest", note: "霧に包まれた山地の熱帯林" },
  // 山岳・岩地
  { code: "MSA", name: "mesa", jp: "メサ", color: "#a04e32", category: "mountain", elevation: 1000, temp: "hot", humidity: "dry", relief: "rugged", colorFamily: "rock_volcanic", note: "赤い岩層の台地" },
  { code: "RPL", name: "rocky_plateau", jp: "岩石高原", color: "#c6542e", category: "mountain", elevation: 1200, temp: "temperate", humidity: "dry", relief: "rolling", colorFamily: "rock_volcanic", note: "岩がちの高原" },
  { code: "VOL", name: "volcano", jp: "火山", color: "#da7461", category: "mountain", elevation: 1800, elevationMode: "relative", prominence: 1800, temp: "hot", humidity: "dry", relief: "peak", colorFamily: "rock_volcanic", inherit: ["base_elevation", "climate_cover"], note: "周辺基礎標高+初期比高1800m。山麓の気候被覆は周辺から継承" },
  { code: "MTN", name: "mountain", jp: "山岳", color: "#2e3236", category: "mountain", elevation: 2000, temp: "cold", humidity: "mid", relief: "rugged", colorFamily: "mountain_snowpeak", note: "岩肌の山地" },
  { code: "ARK", name: "alpine_rock", jp: "高山岩稜", color: "#4c535c", category: "mountain", elevation: 2800, temp: "cold", humidity: "mid", relief: "rugged", colorFamily: "mountain_snowpeak", note: "森林限界を超えた岩の稜線" },
  { code: "HRK", name: "high_rock", jp: "高峰岩壁", color: "#545e6c", category: "mountain", elevation: 3600, temp: "cold", humidity: "dry", relief: "rugged", colorFamily: "mountain_snowpeak", note: "切り立った岩壁の山肌" },
  // 高山帯
  { code: "ALG", name: "alpine_grassland", jp: "高山草原", color: "#6b7847", category: "alpine", elevation: 2500, temp: "cold", humidity: "mid", relief: "rolling", colorFamily: "alpine_grass", note: "森林限界上の草地" },
  { code: "ALT", name: "alpine_tundra", jp: "高山ツンドラ", color: "#818f4d", category: "alpine", elevation: 3000, temp: "cold", humidity: "dry", relief: "rolling", colorFamily: "alpine_grass", note: "高山の凍土帯" },
  { code: "SNM", name: "snowy_mtn", jp: "雪の山岳", color: "#afb6bc", category: "alpine", elevation: 3500, temp: "cold", humidity: "mid", relief: "peak", colorFamily: "mountain_snowpeak", note: "万年雪の高峰" },
  { code: "AFF", name: "alpine_fell", jp: "高山荒原", color: "#b7c09c", category: "alpine", elevation: 3800, temp: "cold", humidity: "dry", relief: "rolling", colorFamily: "alpine_grass", note: "低木もまばらな高山の荒地" },
  { code: "CHL", name: "cold_highland", jp: "寒冷高原", color: "#c6d2a6", category: "alpine", elevation: 4200, temp: "cold", humidity: "dry", relief: "flat", colorFamily: "alpine_grass", note: "広く平坦な乾いた高地" },
  { code: "HMT", name: "high_mountain", jp: "高山", color: "#bec4c9", category: "alpine", elevation: 4800, temp: "cold", humidity: "mid", relief: "rugged", colorFamily: "mountain_snowpeak", note: "雪を頂く高標高の山地" },
  { code: "PSN", name: "permanent_snow", jp: "万年雪冠", color: "#ced1d3", category: "alpine", elevation: 5500, temp: "cold", humidity: "wet", relief: "peak", colorFamily: "mountain_snowpeak", note: "一年中溶けない雪を頂く峰" },
  { code: "XPK", name: "extreme_peak", jp: "超高山峰", color: "#dededf", category: "alpine", elevation: 6800, temp: "cold", humidity: "dry", relief: "peak", colorFamily: "mountain_snowpeak", note: "空気の薄い超高標高の峰" },
  { code: "HIM", name: "himalaya", jp: "極高山・ヒマラヤ", color: "#f2f5f5", category: "alpine", elevation: 8500, temp: "cold", humidity: "dry", relief: "peak", colorFamily: "mountain_snowpeak", note: "世界最高クラスの山頂" },
  // 乾燥地
  { code: "DEP", name: "depression", jp: "海面下盆地", color: "#d4a93f", category: "arid", elevation: -200, temp: "hot", humidity: "dry", relief: "flat", colorFamily: "arid_warm", note: "海面より低い乾いた盆地" },
  { code: "DSR", name: "desert", jp: "砂漠", color: "#d4bd6b", category: "arid", elevation: 200, temp: "hot", humidity: "dry", relief: "rolling", colorFamily: "arid_warm", note: "砂の乾燥地" },
  { code: "THN", name: "thorn_scrub", jp: "半乾燥低木", color: "#dcbc5c", category: "arid", elevation: 400, temp: "hot", humidity: "dry", relief: "flat", colorFamily: "arid_warm", note: "棘のある低木がまばらな乾燥地" },
  { code: "DPL", name: "dry_plateau", jp: "乾燥高原", color: "#dac78e", category: "arid", elevation: 1000, temp: "temperate", humidity: "dry", relief: "rolling", colorFamily: "arid_warm", note: "乾いた高原" },
  { code: "CDS", name: "cold_desert", jp: "寒冷砂漠", color: "#966a4a", category: "arid", elevation: 1000, temp: "cold", humidity: "dry", relief: "rolling", colorFamily: "arid_cold", note: "寒冷で乾いた砂礫の大地" },
  { code: "HDS", name: "highland_desert", jp: "高地砂漠", color: "#f2e9c5", category: "arid", elevation: 1500, temp: "temperate", humidity: "dry", relief: "rolling", colorFamily: "arid_warm", note: "標高の高い砂漠" },
  { code: "CDM", name: "montane_cold_desert", jp: "山地寒冷砂漠", color: "#ac9276", category: "arid", elevation: 2200, temp: "cold", humidity: "dry", relief: "rolling", colorFamily: "arid_cold", note: "斜面に広がる寒冷な乾燥地" },
  { code: "CDH", name: "high_cold_desert", jp: "高地寒冷砂漠", color: "#d1c4b9", category: "arid", elevation: 3200, temp: "cold", humidity: "dry", relief: "flat", colorFamily: "arid_cold", note: "標高の高い乾いた不毛の大地" },
  { code: "SLT", name: "salt_flat", jp: "塩原", color: "#ccb396", category: "arid", elevation: 3600, temp: "cold", humidity: "dry", relief: "flat", colorFamily: "arid_cold", inherit: ["elevation"], note: "塩の結晶が広がる乾いた平地。標高は周囲から継承" },
  // 寒冷・氷雪
  { code: "PLR", name: "polar_desert", jp: "極地砂漠", color: "#92bfa9", category: "frozen", elevation: 100, temp: "cold", humidity: "dry", relief: "flat", colorFamily: "polar_vegetated", note: "地衣類・コケがごく低密度に生える極地の裸地" },
  { code: "SNW", name: "snowfield", jp: "雪原", color: "#a7cfba", category: "frozen", elevation: 300, temp: "cold", humidity: "mid", relief: "flat", colorFamily: "polar_vegetated", note: "雪の下に草・低木が存在し得る積雪平地" },
  { code: "TND", name: "tundra", jp: "ツンドラ", color: "#709d89", category: "frozen", elevation: 400, temp: "cold", humidity: "dry", relief: "flat", colorFamily: "polar_vegetated", note: "コケ・地衣類・草本・矮性低木が生える凍土帯" },
  { code: "ISH", name: "ice_shelf", jp: "棚氷", color: "#4ca9ca", category: "coastal", elevation: 50, temp: "cold", humidity: "wet", relief: "flat", surfaceElevation: 50, bedElevation: -600, iceThickness: 450, surfaceRelief: "flat", bedRelief: "rolling", iceGrounding: "floating", colorFamily: "ocean_deep", note: "陸上氷床と接続し、海水上に浮かぶ棚氷。氷底と海底の間に海水を残す" },
  { code: "ICE", name: "ice_sheet", jp: "低地氷床", color: "#7ec3d9", category: "frozen", elevation: 500, temp: "cold", humidity: "wet", relief: "flat", surfaceElevation: 500, bedElevation: 0, iceThickness: 500, surfaceRelief: "flat", bedRelief: "flat", iceGrounding: "grounded", colorFamily: "ice_flat", note: "低地岩盤に接地する沿岸・低地の氷床" },
  { code: "IFD", name: "icefield", jp: "高原氷原", color: "#7fb9da", category: "frozen", elevation: 1200, temp: "cold", humidity: "wet", relief: "rolling", surfaceElevation: 1200, bedElevation: 500, iceThickness: 700, surfaceRelief: "rolling", bedRelief: "rolling", iceGrounding: "grounded", colorFamily: "ice_flat", note: "高原・緩斜面の岩盤を覆う接地氷原" },
  { code: "BIC", name: "basin_ice_sheet", jp: "海面下盆地氷床", color: "#97c7d7", category: "frozen", elevation: 1800, temp: "cold", humidity: "wet", relief: "flat", surfaceElevation: 1800, bedElevation: -700, iceThickness: 2500, surfaceRelief: "flat", bedRelief: "rolling", iceGrounding: "grounded", colorFamily: "ice_flat", note: "海面下盆地を厚く埋める接地氷床" },
  { code: "GLC", name: "glacier", jp: "山岳氷河", color: "#9bacbf", category: "frozen", elevation: 2000, temp: "cold", humidity: "wet", relief: "rugged", surfaceElevation: 2000, bedElevation: 1200, iceThickness: 800, surfaceRelief: "rugged", bedRelief: "rugged", iceGrounding: "grounded", colorFamily: "glacier", note: "山地・谷地形の岩盤上を流れる氷河" },
  { code: "BMI", name: "buried_mountain_ice", jp: "埋没山地氷床", color: "#aad3e7", category: "frozen", elevation: 2500, temp: "cold", humidity: "wet", relief: "rolling", surfaceElevation: 2500, bedElevation: 500, iceThickness: 2000, surfaceRelief: "rolling", bedRelief: "rugged", iceGrounding: "grounded", colorFamily: "ice_flat", note: "滑らかな氷面の下に山地・谷が埋没する接地氷床" },
  { code: "IDM", name: "ice_dome", jp: "氷冠高原", color: "#c8e3ee", category: "frozen", elevation: 3500, temp: "cold", humidity: "wet", relief: "flat", surfaceElevation: 3500, bedElevation: 500, iceThickness: 3000, surfaceRelief: "flat", bedRelief: "rolling", iceGrounding: "grounded", colorFamily: "ice_flat", note: "厚い氷によって形成された高く平らな氷冠" },
  { code: "HGL", name: "high_glacier", jp: "高地氷河", color: "#b4c8d6", category: "frozen", elevation: 4500, temp: "cold", humidity: "wet", relief: "rugged", surfaceElevation: 4500, bedElevation: 3800, iceThickness: 700, surfaceRelief: "rugged", bedRelief: "rugged", iceGrounding: "grounded", colorFamily: "glacier", note: "高標高の岩稜・谷を覆う氷河" },
  // 湿地
  { code: "WET", name: "wetland", jp: "湿地", color: "#428376", category: "wetland", elevation: 50, temp: "temperate", humidity: "wet", relief: "flat", colorFamily: "wetland_mangrove", note: "低地の湿った土地" },
  { code: "MOR", name: "high_moor", jp: "高層湿原", color: "#8ac8c1", category: "wetland", elevation: 1200, temp: "cold", humidity: "wet", relief: "flat", colorFamily: "wetland_mangrove", note: "高地の湿原" },
  // 内陸水面。標高は周囲の陸地から継承し、気温は地理圏+解決後標高から導出する。
  { code: "LAK", name: "lake", jp: "湖", color: "#3094b8", category: "inland_water", elevation: 100, temp: "temperate", humidity: "wet", relief: "flat", colorFamily: "freshwater", inherit: ["elevation"], note: "淡水の恒久的な内陸水面。河川・湿原はWET/MORを使う" },
  { code: "SLK", name: "saline_lake", jp: "塩湖", color: "#5b8495", category: "inland_water", elevation: 0, temp: "temperate", humidity: "dry", relief: "flat", colorFamily: "saline_water", inherit: ["elevation"], note: "外洋から閉じた塩水湖。乾いた塩原はSLTを使う" },
  // 水辺・海洋
  { code: "TRN", name: "ocean_trench", jp: "海溝", color: "#152b40", category: "coastal", elevation: -8000, temp: "cold", humidity: "wet", relief: "rugged", colorFamily: "ocean_deep", note: "深海底の裂け目" },
  { code: "DPO", name: "deep_ocean", jp: "深海", color: "#1b3a67", category: "coastal", elevation: -4000, temp: "cold", humidity: "wet", relief: "rolling", colorFamily: "ocean_deep", note: "光の届かない深海底" },
  { code: "SHF", name: "shelf_sea", jp: "浅海・大陸棚", color: "#1a4b74", category: "coastal", elevation: -100, temp: "temperate", humidity: "wet", relief: "flat", colorFamily: "ocean_deep", note: "陸に近い浅い海域" },
  { code: "CRF", name: "coral_reef", jp: "珊瑚礁", color: "#35b8bd", category: "coastal", elevation: -30, temp: "hot", humidity: "wet", relief: "rugged", colorFamily: "ocean_reef", note: "熱帯・亜熱帯の透明で浅い礁湖・外礁。汎用浅海SHFから珊瑚礁だけを分離する" },
  { code: "OCN", name: "ocean", jp: "海", color: "#3873a8", category: "coastal", elevation: 0, temp: "temperate", humidity: "wet", relief: "flat", colorFamily: "ocean_deep", note: "海洋" },
  { code: "MNG", name: "mangrove", jp: "マングローブ", color: "#3d706c", category: "coastal", elevation: 0, temp: "hot", humidity: "wet", relief: "flat", colorFamily: "wetland_mangrove", note: "熱帯の汽水域に茂る林" },
  { code: "BCH", name: "beach", jp: "浜", color: "#ffe1b2", category: "coastal", elevation: 5, temp: "temperate", humidity: "wet", relief: "flat", colorFamily: "beach", note: "砂浜・海岸線" },
];

// 旧コード → 現行3文字コードの移行表（docs/geo-reproduction-design.md 付録A準拠）。
// - 1文字: 旧形式マップ（1セル=1文字）
// - 3文字: 廃止コード（例: ISL 南国の島 → 2026-07-14 廃止。既存 geo_biome_world_*.json 互換）
const LEGACY_CODE_MAP = {
  T: "TWN", P: "PLN", Y: "MDW", V: "SAV", A: "PLT",
  R: "FOR", F: "WDH", 1: "SUB", C: "TGA", H: "CTG",
  J: "JGL", G: "MJG", M: "MTN", K: "VOL", L: "RPL", E: "MSA",
  3: "ALG", 4: "ALT", X: "SNM",
  D: "DSR", Q: "DPL", Z: "HDS",
  S: "SNW", I: "GLC", U: "TND",
  W: "WET", 2: "MOR",
  O: "OCN", B: "BCH", N: "JGL",
  // 廃止3文字コード（旧「南国の島」。旧1文字 N と同じく平地ジャングルへ）
  ISL: "JGL",
};

const biomeByCode = new Map(BIOMES.map((biome) => [biome.code, biome]));
const biomeByColor = new Map(BIOMES.map((biome) => [biome.color.toLowerCase(), biome]));

// ---- 地理圏レイヤー(レイヤー2 / zone_map)。docs/zone-layer-spec.md v0.3(30圏) ----
// 未塗り陸セルのセンチネル(固定3文字を保つことで既存の行シリアライズ/undo/autosaveを流用)。
const ZONE_UNPAINTED = "___";
const ZONES = [
  // 北米
  { code: "NEW", jp: "西部北米", color: "#e6194b", group: "北米" },
  { code: "NEE", jp: "東部北米", color: "#f03e5e", group: "北米" },
  // 中米・カリブ
  { code: "PAN", jp: "中米", color: "#fabed4", group: "中米・カリブ" },
  { code: "CAR", jp: "カリブ諸島", color: "#ff8fb0", group: "中米・カリブ" },
  // 南米
  { code: "AMZ", jp: "アマゾン・ギアナ", color: "#ffe119", group: "南米" },
  { code: "AND", jp: "アンデス高地", color: "#b5532a", group: "南米" },
  { code: "CHC", jp: "チャコ・セラード", color: "#e6a83a", group: "南米" },
  { code: "PAT", jp: "パンパ・パタゴニア", color: "#7fb0a3", group: "南米" },
  // アフリカ
  { code: "AFW", jp: "中央西アフリカ", color: "#9a6324", group: "アフリカ" },
  { code: "AFE", jp: "東アフリカ", color: "#b87333", group: "アフリカ" },
  { code: "AFS", jp: "南部アフリカ", color: "#7a4a15", group: "アフリカ" },
  { code: "MDG", jp: "マダガスカル", color: "#808000", group: "アフリカ" },
  // 砂漠帯
  { code: "SAH", jp: "サハラ", color: "#f58231", group: "砂漠帯" },
  { code: "ARB", jp: "アラビア・イラン", color: "#d96a1a", group: "砂漠帯" },
  // 欧州
  { code: "EUR", jp: "欧州", color: "#3cb44b", group: "欧州" },
  { code: "MED", jp: "地中海", color: "#6abf5a", group: "欧州" },
  // 中央アジア
  { code: "SIB", jp: "シベリア", color: "#469990", group: "中央アジア" },
  { code: "CAS", jp: "中央アジア", color: "#2f7d76", group: "中央アジア" },
  // 東アジア
  { code: "SIN", jp: "中国東部・朝鮮", color: "#4363d8", group: "東アジア" },
  { code: "JPN", jp: "日本", color: "#6a82e8", group: "東アジア" },
  // 南・東南アジア
  { code: "ISU", jp: "インド亜大陸", color: "#35cdf0", group: "南・東南アジア" },
  { code: "IIC", jp: "インドシナ", color: "#17b26e", group: "南・東南アジア" },
  { code: "SUN", jp: "スンダ", color: "#8b57e6", group: "南・東南アジア" },
  { code: "WLC", jp: "ワラセア", color: "#0e6e8c", group: "南・東南アジア" },
  // 豪州・オセアニア
  { code: "AUS", jp: "オーストラリア本土", color: "#f032e6", group: "豪州・オセアニア" },
  { code: "NGU", jp: "ニューギニア", color: "#d020c8", group: "豪州・オセアニア" },
  { code: "NZL", jp: "ニュージーランド", color: "#dcbeff", group: "豪州・オセアニア" },
  { code: "PAC", jp: "太平洋諸島", color: "#c8a0ff", group: "豪州・オセアニア" },
  // 極地
  { code: "ARC", jp: "北極圏", color: "#aaaaaa", group: "極地" },
  { code: "ANT", jp: "南極圏", color: "#eeeeee", group: "極地" },
  // セントラル
  { code: "CEN", jp: "セントラル", color: "#00bfa5", group: "セントラル" },
];
const zoneByCode = new Map(ZONES.map((zone) => [zone.code, zone]));

// 被覆チェック(生息域データは habitat-data.js = draft から生成)。
// セントラル(CEN)は当面、植生=地中海(MED)の動物を継承する(生成ファイルは手編集禁止のためランタイムで付与)。
const ZONE_HABITAT_ALIAS = { CEN: "MED" };
// セントラルは被覆チェックの対象外(px集計に含めない・デッド/未塗り判定しない)。
const COVERAGE_EXEMPT_ZONES = new Set(["CEN"]);

function aliasedHabitatSpecies() {
  return HABITAT.species.map((s) => {
    const extra = [];
    for (const [alias, src] of Object.entries(ZONE_HABITAT_ALIAS)) {
      if (s.zones.includes(src) && !s.zones.includes(alias)) extra.push(alias);
    }
    return extra.length ? { ...s, zones: [...s.zones, ...extra] } : s;
  });
}

const COV = buildCoverage(aliasedHabitatSpecies());
// 自動修正(近傍zone塗替)がセントラルを塗り広げないよう、修正候補からは除外する。
for (const set of Object.values(COV.zok)) {
  for (const z of COVERAGE_EXEMPT_ZONES) set.delete(z);
}

// ---- 区画ティアレイヤー(レイヤー3 / parcel_tier_map)。docs/parcel-tier-layer-spec.md v0.1 ----
// 土地一次販売の大区画帯。塗るのは主要都市周辺だけで、未塗り(`___`)が既定 = 通常の 1px 販売。
// 実際の区画タイリングは blockland/tools/gen_parcels.py が生成する(本ツールは帯を指定するだけ)。
const TIER_UNPAINTED = "___";
const TIER_SCHEME = "parcel-tier-v1";
const PARCEL_TIERS = [
  { code: "C12", jp: "超大都市中心部", color: "#8e24aa", group: "区画ティア" },
  { code: "C09", jp: "大都市中心部", color: "#d81b60", group: "区画ティア" },
  { code: "C04", jp: "大都市外縁", color: "#fb8c00", group: "区画ティア" },
];
const tierByCode = new Map(PARCEL_TIERS.map((tier) => [tier.code, tier]));

// ---- ストーリーレイヤー(レイヤー4 / story_regions)。docs/story-layer-spec.md v0.1 ----
// リージョンが STORY(ストーリーで使用)かどうか+章番号を塗る。blockland design.md v4.38 は
// 「map_makerのレイヤー3機能」と表記するが、map_maker側では区画ティアが既にレイヤー3を
// 占有済み(design v3.00・2026-07-25)のため、本ツールでは次番のレイヤー4として実装する
// (docs/story-layer-spec.md §0 に経緯を明記)。塗りの仕組み自体はレイヤー2(地理圏)の延長。
const STORY_UNPAINTED = "___";
const STORY_SCHEME = "story-v1";
// 章コードは固定3文字("S"+章番号2桁)。既存レイヤーの行シリアライズ/undo/autosaveをそのまま流用する。
function storyChapterCode(chapter) {
  return `S${String(chapter).padStart(2, "0")}`;
}
// 章の識別色。最初の16章はカラーホイールで判別しやすい固定パレット、
// それ以降(通常は使わない想定)は黄金角ローテーションで自動生成する(上限を決め打ちしない)。
const STORY_CHAPTER_COLORS = [
  "#e6194b", "#3cb44b", "#4363d8", "#f58231", "#911eb4", "#42d4f4", "#f032e6", "#bfef45",
  "#fabed4", "#469990", "#dcbeff", "#9a6324", "#800000", "#aaffc3", "#808000", "#ffd8b1",
];
function storyChapterColor(chapter) {
  if (chapter <= STORY_CHAPTER_COLORS.length) return STORY_CHAPTER_COLORS[chapter - 1];
  const hue = Math.round((chapter * 137.508) % 360); // 黄金角
  return hslToHex(hue, 65, 50);
}
// 章パレット(データ駆動・可変長)。既定は8章。「+章を追加」で伸ばせる(上限は決め打ちしない。
// 固定3文字コードの都合で実務上 99 章までだが、想定(1〜8章程度)を大幅に超える余裕がある)。
const STORY_DEFAULT_CHAPTER_COUNT = 8;
const STORY_MAX_CHAPTERS = 99;
function buildStoryChapters(count) {
  const n = Math.max(1, Math.min(STORY_MAX_CHAPTERS, count));
  return Array.from({ length: n }, (_, i) => {
    const chapter = i + 1;
    return {
      code: storyChapterCode(chapter),
      jp: `第${chapter}章`,
      color: storyChapterColor(chapter),
      chapter,
      group: "ストーリー",
    };
  });
}
let STORY_CHAPTERS = buildStoryChapters(STORY_DEFAULT_CHAPTER_COUNT);
let storyByCode = new Map(STORY_CHAPTERS.map((story) => [story.code, story]));
// 章数の変更(パレットの再構築)。既存の塗りコードは変わらない(コード表を差し替えるだけ)。
function setStoryChapterCount(count) {
  const n = Math.max(1, Math.min(STORY_MAX_CHAPTERS, Math.round(count) || 1));
  if (n === STORY_CHAPTERS.length) return;
  STORY_CHAPTERS = buildStoryChapters(n);
  storyByCode = new Map(STORY_CHAPTERS.map((story) => [story.code, story]));
  state.storyChapterCount = n;
  if (!storyByCode.has(state.selectedStoryCode)) state.selectedStoryCode = STORY_CHAPTERS[0].code;
}
// 塗り済みグリッドに現在のパレットを超える章コードがあれば、それが隠れないようパレットを伸ばす
// (章数を減らした後に .blmap 等を読み込んでも、既存の塗りが選択不能にならないようにするため)。
function growStoryChaptersToFit(grid) {
  let maxChapter = STORY_CHAPTERS.length;
  for (const row of grid) {
    for (const code of row) {
      if (code === STORY_UNPAINTED) continue;
      const m = /^S(\d{2})$/.exec(code);
      if (m) maxChapter = Math.max(maxChapter, Number(m[1]));
    }
  }
  if (maxChapter > STORY_CHAPTERS.length) setStoryChapterCount(maxChapter);
}

// アクティブレイヤー抽象化(A方針: 描画先グリッド+パレットを差し替えて既存コードパスを共用)
function isZoneLayer() {
  return state.activeLayer === "zone";
}
function isTierLayer() {
  return state.activeLayer === "tier";
}
function isStoryLayer() {
  return state.activeLayer === "story";
}
// レイヤー1の上に重なる塗りレイヤー(未塗り `___` を持ち、消しゴムが使える)。
function isOverlayLayer() {
  return isZoneLayer() || isTierLayer() || isStoryLayer();
}
function activeGrid() {
  if (isTierLayer()) return state.tierGrid;
  if (isStoryLayer()) return state.storyGrid;
  return isZoneLayer() ? state.zoneGrid : state.grid;
}
function activePalette() {
  if (isTierLayer()) return PARCEL_TIERS;
  if (isStoryLayer()) return STORY_CHAPTERS;
  return isZoneLayer() ? ZONES : BIOMES;
}
function activeByCode() {
  if (isTierLayer()) return tierByCode;
  if (isStoryLayer()) return storyByCode;
  return isZoneLayer() ? zoneByCode : biomeByCode;
}
// アクティブレイヤーの未塗りセンチネル(レイヤー1は未塗りを持たない)。
function activeUnpaintedCode() {
  if (isTierLayer()) return TIER_UNPAINTED;
  if (isStoryLayer()) return STORY_UNPAINTED;
  return isZoneLayer() ? ZONE_UNPAINTED : null;
}
function activeMaskSet() {
  if (isTierLayer()) return state.tierMask;
  if (isStoryLayer()) return state.storyMask;
  return isZoneLayer() ? state.zoneMask : state.mask;
}
function getSelectedCode() {
  if (isTierLayer()) return state.selectedTierCode;
  if (isStoryLayer()) return state.selectedStoryCode;
  return isZoneLayer() ? state.selectedZoneCode : state.selectedCode;
}
function setSelectedCode(code) {
  if (isTierLayer()) state.selectedTierCode = code;
  else if (isStoryLayer()) state.selectedStoryCode = code;
  else if (isZoneLayer()) state.selectedZoneCode = code;
  else state.selectedCode = code;
}
function isWaterCell(x, y) {
  // レイヤー2・4の塗り可否判定用。棚氷(ISH)など roam>0 の陸は塗れるよう除外する。
  return isZoneWaterBiome(biomeByCode.get(state.grid?.[y]?.[x]));
}
function isTierWaterCell(x, y) {
  // レイヤー3: 海洋・湖など水系バイオーム上はスタンプ不可(1pxでも重なれば拒否)。
  return isWaterBiome(biomeByCode.get(state.grid?.[y]?.[x]));
}
// zoneGrid をレイヤー1の寸法に合わせる(重なる範囲は保持・不足は未塗りで補う)。
function ensureZoneGrid() {
  const next = [];
  for (let y = 0; y < state.height; y++) {
    const row = [];
    for (let x = 0; x < state.width; x++) {
      const prev = state.zoneGrid?.[y]?.[x];
      row.push(zoneByCode.has(prev) ? prev : ZONE_UNPAINTED);
    }
    next.push(row);
  }
  state.zoneGrid = next;
}
// tierGrid をレイヤー1の寸法に合わせる(重なる範囲は保持・不足は未塗りで補う)。
function ensureTierGrid() {
  const next = [];
  for (let y = 0; y < state.height; y++) {
    const row = [];
    for (let x = 0; x < state.width; x++) {
      const prev = state.tierGrid?.[y]?.[x];
      row.push(tierByCode.has(prev) ? prev : TIER_UNPAINTED);
    }
    next.push(row);
  }
  state.tierGrid = next;
}
// storyGrid をレイヤー1の寸法に合わせる(重なる範囲は保持・不足は未塗りで補う)。
function ensureStoryGrid() {
  const next = [];
  for (let y = 0; y < state.height; y++) {
    const row = [];
    for (let x = 0; x < state.width; x++) {
      const prev = state.storyGrid?.[y]?.[x];
      row.push(storyByCode.has(prev) ? prev : STORY_UNPAINTED);
    }
    next.push(row);
  }
  state.storyGrid = next;
}

const AUTOSAVE_KEY = "blockland-map-maker-autosave";
const AUTOSAVE_VERSION = 3;
const APP_IDB_NAME = "blockland-map-maker-files";
const APP_IDB_VERSION = 2;
const BLMAP_IDB_STORE = "handles";
const AUTOSAVE_IDB_STORE = "autosave";
const AUTOSAVE_IDB_KEY = "current";
const EYEDROPPER_CURSOR = `url("data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 20 20"><path fill="#fff" stroke="#111" stroke-width="1.2" d="M2 18l2-2 9-9 2 2-9 9H2v-2zm12-11 1.4-1.4a1.4 1.4 0 0 1 2 2L15 9l-2-2z"/></svg>',
)}") 2 18, crosshair`;
const REPLACE_MODES = [
  { value: "touching", label: "面している" },
  { value: "not_touching", label: "面していない" },
  { value: "always", label: "条件なし" },
];
const TOOL_VALUES = new Set(["paint", "fill", "picker", "guide", "pan", "select", "crop"]);
const LAYER_VALUES = new Set(["biome", "zone", "tier", "story"]);
// レイヤー2・3(重なり塗りレイヤー)で使えるツール。それ以外はレイヤー1専用。
const OVERLAY_TOOLS = new Set(["paint", "fill", "picker", "pan", "zone-erase", "zone-magic-erase"]);
function toolsForActiveLayer() {
  if (isOverlayLayer()) return OVERLAY_TOOLS;
  return TOOL_VALUES;
}
function normalizeToolForActiveLayer() {
  if (toolsForActiveLayer().has(state.tool)) return false;
  state.tool = "paint";
  return true;
}
let autosaveTimer = null;
let autosaveWriteChain = Promise.resolve();
let mapImageData = null;
let dirtyMapBounds = null;
let dirtyMapFrame = null;

const state = {
  width: 256,
  height: 256,
  grid: [],
  selectedCode: "PLN",
  activeLayer: "biome",
  zoneGrid: [],
  selectedZoneCode: "NEW",
  zoneTransparent: false,
  zoneBiomeFilter: "", // "" = 制限なし。biomeコードを入れるとそのバイオームのセルにのみ塗れる
  tierGrid: [],
  selectedTierCode: "C09",
  tierMask: new Set(), // レイヤー3(区画ティア)で塗り替え不可にする tier コード
  storyGrid: [],
  selectedStoryCode: "S01",
  storyMask: new Set(), // レイヤー4(ストーリー)で塗り替え不可にする章コード
  storyChapterCount: STORY_DEFAULT_CHAPTER_COUNT,
  cityLabels: [], // レイヤー3のQA用オーバーレイ(pxへの町名タグ)。CSV読込+手入力。保存/出力には含めない
  showCityLabels: false,
  pickingLabelPoint: false, // 「地図で選択」モード中(次のcanvasクリックを座標取得に使う)
  cityLabelCsvHeader: null, // 読み込んだCSVのヘッダー(エクスポートで同じ列構成を復元するため)
  cityLabelCsvIdx: null,
  draggingLabel: null, // タグのドラッグ移動中 {index, moved}

  coverage: { dead: [], unpainted: [], showDead: false, checked: 0, byPair: {} },
  coordMarker: null, // 座標一覧から選んだセルを示す一時マーカー {x,y}
  highlight: new Set(),
  mask: new Set(),
  zoneMask: new Set(), // レイヤー2(地理圏)で塗り替え不可にする zone コード
  zoom: 4,
  brushSize: 1,
  tool: "paint",
  isDrawing: false,
  lastCell: null,
  guidePoints: [],
  showGrid: false,
  replaceRules: [],
  replacePreviewActive: false,
  optionKeyHeld: false,
  selection: null,
  selectInteraction: null,
  pendingSelectionEdit: null,
  cropInteraction: null,
  pendingCrop: null,
  undoStack: [],
  redoStack: [],
  panStart: null,
  wrapScrollStart: null,
  isPinching: false,
  lastCanvasPoint: null,
  lastCanvasPointFloat: null,
  aspectRatioLocked: false,
  aspectRatio: 1,
};

const canvas = document.getElementById("mapCanvas");
const ctx = canvas.getContext("2d", { alpha: false });
const guideCanvas = document.getElementById("guideCanvas");
const guideCtx = guideCanvas.getContext("2d");
const wrap = document.getElementById("canvasWrap");
const brushCursor = document.getElementById("brushCursor");

const els = {
  mapInfo: document.getElementById("mapInfo"),
  cursorInfo: document.getElementById("cursorInfo"),
  selectedInfo: document.getElementById("selectedInfo"),
  message: document.getElementById("message"),
  paletteList: document.getElementById("paletteList"),
  paletteHeading: document.getElementById("paletteHeading"),
  paletteHint: document.getElementById("paletteHint"),
  layerBiomeBtn: document.getElementById("layerBiomeBtn"),
  layerZoneBtn: document.getElementById("layerZoneBtn"),
  layerTierBtn: document.getElementById("layerTierBtn"),
  exportTierJsonBtn: document.getElementById("exportTierJsonBtn"),
  layerStoryBtn: document.getElementById("layerStoryBtn"),
  exportStoryJsonBtn: document.getElementById("exportStoryJsonBtn"),
  importStoryInput: document.getElementById("importStoryInput"),
  storyChapterRow: document.getElementById("storyChapterRow"),
  storyChapterAddBtn: document.getElementById("storyChapterAddBtn"),
  storyChapterRemoveBtn: document.getElementById("storyChapterRemoveBtn"),
  storyChapterCountLabel: document.getElementById("storyChapterCountLabel"),
  zoneTransRow: document.getElementById("zoneTransRow"),
  zoneTransToggle: document.getElementById("zoneTransToggle"),
  zoneFilterRow: document.getElementById("zoneFilterRow"),
  zoneBiomeFilter: document.getElementById("zoneBiomeFilter"),
  tierCityLabelRow: document.getElementById("tierCityLabelRow"),
  cityLabelToggle: document.getElementById("cityLabelToggle"),
  importCityLabelsInput: document.getElementById("importCityLabelsInput"),
  cityLabelCount: document.getElementById("cityLabelCount"),
  clearCityLabelsBtn: document.getElementById("clearCityLabelsBtn"),
  exportCityLabelsBtn: document.getElementById("exportCityLabelsBtn"),
  cityLabelNameInput: document.getElementById("cityLabelNameInput"),
  cityLabelXInput: document.getElementById("cityLabelXInput"),
  cityLabelZInput: document.getElementById("cityLabelZInput"),
  cityLabelPickBtn: document.getElementById("cityLabelPickBtn"),
  cityLabelAddBtn: document.getElementById("cityLabelAddBtn"),
  cityLabelList: document.getElementById("cityLabelList"),
  exportZoneJsonBtn: document.getElementById("exportZoneJsonBtn"),
  importZoneInput: document.getElementById("importZoneInput"),
  importTierInput: document.getElementById("importTierInput"),
  exportMapSetBtn: document.getElementById("exportMapSetBtn"),
  exportMapSetAsBtn: document.getElementById("exportMapSetAsBtn"),
  importMapSetBtn: document.getElementById("importMapSetBtn"),
  reloadMapSetBtn: document.getElementById("reloadMapSetBtn"),
  importMapSetInput: document.getElementById("importMapSetInput"),
  blmapPathInfo: document.getElementById("blmapPathInfo"),
  coveragePanel: document.getElementById("coveragePanel"),
  coverageCheckBtn: document.getElementById("coverageCheckBtn"),
  coverageFixBtn: document.getElementById("coverageFixBtn"),
  coverageFillBtn: document.getElementById("coverageFillBtn"),
  coverageShowToggle: document.getElementById("coverageShowToggle"),
  coverageResult: document.getElementById("coverageResult"),
  coordModal: document.getElementById("coordModal"),
  coordModalTitle: document.getElementById("coordModalTitle"),
  coordModalList: document.getElementById("coordModalList"),
  coordModalClose: document.getElementById("coordModalClose"),
  toolField: document.getElementById("toolField"),
  brushSizeField: document.getElementById("brushSizeField"),
  brushSizeLabel: document.getElementById("brushSizeLabel"),
  zoomRange: document.getElementById("zoomRange"),
  zoomLabel: document.getElementById("zoomLabel"),
  noiseRadius: document.getElementById("noiseRadius"),
  noiseRadiusLabel: document.getElementById("noiseRadiusLabel"),
  noiseDensity: document.getElementById("noiseDensity"),
  noiseDensityLabel: document.getElementById("noiseDensityLabel"),
  noiseJitter: document.getElementById("noiseJitter"),
  noiseJitterLabel: document.getElementById("noiseJitterLabel"),
  showGridToggle: document.getElementById("showGridToggle"),
  replaceRulesList: document.getElementById("replaceRulesList"),
  importScale: document.getElementById("importScale"),
  canvasWidthInput: document.getElementById("canvasWidthInput"),
  canvasHeightInput: document.getElementById("canvasHeightInput"),
  canvasSizeCurrent: document.getElementById("canvasSizeCurrent"),
  aspectLockBtn: document.getElementById("aspectLockBtn"),
  selectionConfirmActions: document.getElementById("selectionConfirmActions"),
  selectionConfirmBtn: document.getElementById("selectionConfirmBtn"),
  selectionCancelBtn: document.getElementById("selectionCancelBtn"),
  documentTabList: document.getElementById("documentTabList"),
  addDocumentTabBtn: document.getElementById("addDocumentTabBtn"),
};

const DOCUMENT_STATE_KEYS = [
  "width", "height", "grid", "activeLayer", "zoneGrid", "zoneTransparent", "zoneBiomeFilter",
  "tierGrid",
  "storyGrid", "storyChapterCount",
  "coverage", "zoom", "guidePoints", "showGrid", "replaceRules", "replacePreviewActive",
  "selection", "selectInteraction", "pendingSelectionEdit", "cropInteraction", "pendingCrop",
  "undoStack", "redoStack", "aspectRatioLocked", "aspectRatio",
];
const documents = new Map();
let activeDocumentId = null;
let documentSequence = 0;
const DOCUMENT_TAB_HOVER_DELAY = 1000;
let selectionTabHoverTimer = null;
let selectionTabHoverId = null;
let selectionTabHoverPoint = null;
let crossTabSelectionDrag = null;

function getActiveDocument() {
  return activeDocumentId ? documents.get(activeDocumentId) ?? null : null;
}

function nextDocumentId() {
  documentSequence += 1;
  return `map-${Date.now().toString(36)}-${documentSequence.toString(36)}`;
}

function activeSidebarTab() {
  return document.querySelector(".sidebar .tab.active")?.dataset.tab || "palette";
}

function capturePanelState() {
  return {
    sidebarTab: activeSidebarTab(),
    importScale: els.importScale?.value || "1",
    canvasSizeMode: document.querySelector('input[name="canvasSizeMode"]:checked')?.value || "stretch",
    canvasAnchor: getCanvasAnchor(),
    noiseRadius: els.noiseRadius?.value || "8",
    noiseDensity: els.noiseDensity?.value || "35",
    noiseJitter: els.noiseJitter?.value || "3",
    fileScrollTop: document.getElementById("fileTab")?.scrollTop || 0,
    toolsScrollTop: document.getElementById("toolsTab")?.scrollTop || 0,
  };
}

function captureDocumentState() {
  const data = {};
  for (const key of DOCUMENT_STATE_KEYS) data[key] = state[key];
  return data;
}

function saveActiveDocumentState() {
  const documentRecord = getActiveDocument();
  if (!documentRecord) return;
  documentRecord.state = captureDocumentState();
  documentRecord.panelState = capturePanelState();
  documentRecord.scrollLeft = wrap.scrollLeft;
  documentRecord.scrollTop = wrap.scrollTop;
  documentRecord.fileHandle = blmapFileHandle;
}

function createBlankDocumentState(width = 256, height = 256) {
  return {
    width,
    height,
    grid: createGrid(width, height, "OCN"),
    activeLayer: "biome",
    zoneGrid: createGrid(width, height, ZONE_UNPAINTED),
    zoneTransparent: false,
    zoneBiomeFilter: "",
    tierGrid: createGrid(width, height, TIER_UNPAINTED),
    storyGrid: createGrid(width, height, STORY_UNPAINTED),
    storyChapterCount: STORY_DEFAULT_CHAPTER_COUNT,
    coverage: { dead: [], unpainted: [], showDead: false, checked: 0, byPair: {} },
    zoom: 4,
    guidePoints: [],
    showGrid: false,
    replaceRules: [],
    replacePreviewActive: false,
    selection: null,
    selectInteraction: null,
    pendingSelectionEdit: null,
    cropInteraction: null,
    pendingCrop: null,
    undoStack: [],
    redoStack: [],
    aspectRatioLocked: false,
    aspectRatio: width / height,
  };
}

function setSidebarTab(tabName) {
  const requested = document.querySelector(`.sidebar .tab[data-tab="${tabName}"]`);
  const tab = requested || document.querySelector('.sidebar .tab[data-tab="palette"]');
  if (!tab) return;
  document.querySelectorAll(".sidebar .tab").forEach((item) => item.classList.toggle("active", item === tab));
  document.querySelectorAll(".sidebar .panel").forEach((item) => {
    item.classList.toggle("active", item.id === `${tab.dataset.tab}Tab`);
  });
}

function applyPanelState(panelState = {}) {
  setSidebarTab(panelState.sidebarTab || "palette");
  if (els.importScale) els.importScale.value = panelState.importScale || "1";
  const sizeMode = panelState.canvasSizeMode === "canvas" ? "canvas" : "stretch";
  const sizeModeInput = document.querySelector(`input[name="canvasSizeMode"][value="${sizeMode}"]`);
  if (sizeModeInput) sizeModeInput.checked = true;
  const anchor = panelState.canvasAnchor in CANVAS_ANCHOR_LABELS ? panelState.canvasAnchor : "center";
  const anchorInput = document.querySelector(`input[name="canvasAnchor"][value="${anchor}"]`);
  if (anchorInput) anchorInput.checked = true;
  syncCanvasAnchorUi();
  if (els.noiseRadius) els.noiseRadius.value = panelState.noiseRadius || "8";
  if (els.noiseDensity) els.noiseDensity.value = panelState.noiseDensity || "35";
  if (els.noiseJitter) els.noiseJitter.value = panelState.noiseJitter || "3";
  requestAnimationFrame(() => {
    const filePanel = document.getElementById("fileTab");
    const toolsPanel = document.getElementById("toolsTab");
    if (filePanel) filePanel.scrollTop = Number(panelState.fileScrollTop) || 0;
    if (toolsPanel) toolsPanel.scrollTop = Number(panelState.toolsScrollTop) || 0;
  });
}

function renderDocumentTabs() {
  if (!els.documentTabList) return;
  els.documentTabList.innerHTML = "";
  for (const documentRecord of documents.values()) {
    const item = document.createElement("div");
    item.className = `document-tab${documentRecord.id === activeDocumentId ? " active" : ""}`;
    item.dataset.documentId = documentRecord.id;
    item.setAttribute("role", "presentation");

    const select = document.createElement("button");
    select.className = "document-tab-select";
    select.type = "button";
    select.textContent = documentRecord.title;
    select.title = documentRecord.title;
    select.setAttribute("role", "tab");
    select.setAttribute("aria-selected", documentRecord.id === activeDocumentId ? "true" : "false");
    select.addEventListener("click", () => activateDocument(documentRecord.id));

    const close = document.createElement("button");
    close.className = "document-tab-close";
    close.type = "button";
    close.textContent = "×";
    close.title = `${documentRecord.title} を閉じる`;
    close.setAttribute("aria-label", `${documentRecord.title} を閉じる`);
    close.addEventListener("click", () => closeDocument(documentRecord.id));

    item.append(select, close);
    els.documentTabList.appendChild(item);
  }
  els.documentTabList.querySelector(".document-tab.active")?.scrollIntoView({ block: "nearest", inline: "nearest" });
}

function clearSelectionTabHover() {
  clearTimeout(selectionTabHoverTimer);
  selectionTabHoverTimer = null;
  selectionTabHoverId = null;
  selectionTabHoverPoint = null;
  els.documentTabList?.querySelectorAll(".document-tab.drag-hover").forEach((item) => {
    item.classList.remove("drag-hover");
  });
}

function syncCoverageUi() {
  if (els.coverageShowToggle) els.coverageShowToggle.checked = Boolean(state.coverage.showDead);
  if (!state.coverage.checked && !state.coverage.dead.length && !state.coverage.unpainted.length) {
    if (els.coverageResult) els.coverageResult.textContent = "";
    if (els.coverageFixBtn) els.coverageFixBtn.disabled = true;
    return;
  }
  renderCoverageResult(state.coverage);
}

function restoreDocumentState(documentRecord) {
  for (const key of DOCUMENT_STATE_KEYS) state[key] = documentRecord.state[key];
  // STORY_CHAPTERS はタブ間で共有のモジュール変数なので、切替のたびに対象タブの章数へ合わせる。
  setStoryChapterCount(state.storyChapterCount || STORY_DEFAULT_CHAPTER_COUNT);
  ensureStoryGrid();
  state.isDrawing = false;
  state.lastCell = null;
  state.panStart = null;
  state.wrapScrollStart = null;
  state.isPinching = false;
  state.lastCanvasPoint = null;
  state.lastCanvasPointFloat = null;
  state.optionKeyHeld = false;
  blmapFileHandle = documentRecord.fileHandle || null;
  applyPanelState(documentRecord.panelState);
  syncZoomUi();
  els.showGridToggle.checked = state.showGrid;
  els.zoneTransToggle.checked = state.zoneTransparent;
  buildZoneBiomeFilter();
  if (els.zoneBiomeFilter) els.zoneBiomeFilter.value = state.zoneBiomeFilter || "";
  normalizeToolForActiveLayer();
  updateLayerUi();
  buildPalette();
  renderReplaceRules();
  syncToolUi();
  syncBrushSizeUi();
  syncAspectLockButton();
  syncSelectionConfirmUi();
  syncCoverageUi();
  syncBlmapPathUi();
  mapImageData = null;
  dirtyMapBounds = null;
  resizeCanvases(false);
  render();
  requestAnimationFrame(() => {
    wrap.scrollLeft = documentRecord.scrollLeft || 0;
    wrap.scrollTop = documentRecord.scrollTop || 0;
  });
}

function activateDocument(id) {
  if (id === activeDocumentId || !documents.has(id)) return;
  saveActiveDocumentState();
  activeDocumentId = id;
  restoreDocumentState(documents.get(id));
  renderDocumentTabs();
  scheduleAutosave();
}

function openDocumentTab(title, documentState, options = {}) {
  saveActiveDocumentState();
  const id = options.id || nextDocumentId();
  const documentRecord = {
    id,
    title: title || `マップ ${documents.size + 1}`,
    state: documentState,
    panelState: options.panelState || capturePanelState(),
    scrollLeft: options.scrollLeft || 0,
    scrollTop: options.scrollTop || 0,
    fileHandle: options.fileHandle || null,
    fileName: options.fileName || null,
  };
  documents.set(id, documentRecord);
  activeDocumentId = id;
  restoreDocumentState(documentRecord);
  renderDocumentTabs();
  scheduleAutosave();
  return documentRecord;
}

function closeDocument(id) {
  const documentRecord = documents.get(id);
  if (!documentRecord) return;
  if (!window.confirm(`「${documentRecord.title}」を閉じますか？`)) return;
  const ids = [...documents.keys()];
  const index = ids.indexOf(id);
  const wasActive = id === activeDocumentId;
  documents.delete(id);
  idbDeleteHandle(`${BLMAP_HANDLE_KEY}:${id}`).catch(() => {});
  if (documents.size === 0) {
    activeDocumentId = null;
    openDocumentTab("新規マップ", createBlankDocumentState());
  } else if (wasActive) {
    activeDocumentId = ids[index + 1] && documents.has(ids[index + 1]) ? ids[index + 1] : ids[index - 1];
    restoreDocumentState(documents.get(activeDocumentId));
  }
  renderDocumentTabs();
  scheduleAutosave();
}

function hexToRgb(hex) {
  const value = hex.replace("#", "");
  return {
    r: parseInt(value.slice(0, 2), 16),
    g: parseInt(value.slice(2, 4), 16),
    b: parseInt(value.slice(4, 6), 16),
  };
}

function rgbToHex(r, g, b) {
  return `#${[r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("")}`;
}

// h:0-360 / s,l:0-100 → "#rrggbb"(ストーリー章パレットの自動生成色に使用)。
function hslToHex(h, s, l) {
  const sat = s / 100;
  const light = l / 100;
  const k = (n) => (n + h / 30) % 12;
  const a = sat * Math.min(light, 1 - light);
  const f = (n) => light - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  const toByte = (n) => Math.round(f(n) * 255);
  return rgbToHex(toByte(0), toByte(8), toByte(4));
}

const paletteRgb = BIOMES.map((biome) => ({ ...biome, rgb: hexToRgb(biome.color) }));

function nearestBiome(r, g, b) {
  let best = paletteRgb[0];
  let bestDistance = Infinity;
  for (const biome of paletteRgb) {
    const dr = r - biome.rgb.r;
    const dg = g - biome.rgb.g;
    const db = b - biome.rgb.b;
    const distance = dr * dr + dg * dg + db * db;
    if (distance < bestDistance) {
      bestDistance = distance;
      best = biome;
    }
  }
  return best;
}

function mapDims() {
  return { width: state.width, height: state.height };
}

function createGrid(width, height = width, code = "OCN") {
  return Array.from({ length: height }, () => Array.from({ length: width }, () => code));
}

function upscaleGrid(grid, factor) {
  const sourceH = grid.length;
  const sourceW = grid[0].length;
  const next = createGrid(sourceW * factor, sourceH * factor, "OCN");
  for (let sy = 0; sy < sourceH; sy++) {
    for (let sx = 0; sx < sourceW; sx++) {
      const code = grid[sy][sx];
      for (let dy = 0; dy < factor; dy++) {
        for (let dx = 0; dx < factor; dx++) {
          next[sy * factor + dy][sx * factor + dx] = code;
        }
      }
    }
  }
  return next;
}

function downscaleGrid(grid, factor) {
  const sourceH = grid.length;
  const sourceW = grid[0].length;
  const targetW = sourceW / factor;
  const targetH = sourceH / factor;
  const next = createGrid(targetW, targetH, "OCN");
  for (let ty = 0; ty < targetH; ty++) {
    for (let tx = 0; tx < targetW; tx++) {
      next[ty][tx] = grid[ty * factor][tx * factor];
    }
  }
  return next;
}

function applyImportScale(grid, scaleMode) {
  const height = grid.length;
  const width = grid[0].length;
  if (scaleMode === "2") {
    return { grid: upscaleGrid(grid, 2), width: width * 2, height: height * 2 };
  }
  if (scaleMode === "half") {
    if (width % 2 !== 0 || height % 2 !== 0) {
      throw new Error("半分に縮小するには幅・高さが偶数である必要があります");
    }
    return { grid: downscaleGrid(grid, 2), width: width / 2, height: height / 2 };
  }
  return { grid, width, height };
}

function biomeSelectOptions(selectedCode = "PLN") {
  return BIOMES.map(
    (biome) => `<option value="${biome.code}"${biome.code === selectedCode ? " selected" : ""}>${biome.jp}</option>`,
  ).join("");
}

function isOceanDeepBiome(biome) {
  return Boolean(biome && (biome.colorFamily === "ocean_deep" || biome.colorFamily === "ocean_reef"));
}

function isOceanDeepCode(code) {
  return isOceanDeepBiome(biomeByCode.get(code));
}

function isInlandWaterBiome(biome) {
  return Boolean(biome && biome.category === "inland_water");
}

function isWaterBiome(biome) {
  return isOceanDeepBiome(biome) || isInlandWaterBiome(biome);
}

// レイヤー2(地理圏)の観点で「水域＝塗り不要/塗れない」セルか。
// 海洋ファミリーでも roam>0 の棚氷(ISH)などは陸として塗れる(例外)。
function isZoneWaterBiome(biome) {
  // zone未割当なのは海洋だけ。LAK/SLKは周辺陸の地理圏を持ち、気候導出に使う。
  return Boolean(biome && isOceanDeepBiome(biome) && !(HABITAT.roam[biome.code] > 0));
}
function isZoneWaterCode(code) {
  return isZoneWaterBiome(biomeByCode.get(code));
}

function getReplaceMatchContext() {
  const familyCodes = new Map();
  for (const biome of BIOMES) {
    if (!familyCodes.has(biome.colorFamily)) familyCodes.set(biome.colorFamily, new Set());
    familyCodes.get(biome.colorFamily).add(biome.code);
  }
  const landCodes = new Set(BIOMES.filter((biome) => !isWaterBiome(biome)).map((biome) => biome.code));
  return { familyCodes, landCodes };
}

function replaceSelectorOptions(selectedValue = "PLN") {
  const groupOptions = [
    `<option value="${LAND_SELECTOR}"${selectedValue === LAND_SELECTOR ? " selected" : ""}>陸地全て</option>`,
    ...biomesGroupedByColorFamily().map(
      (group) => {
        const value = makeFamilySelector(group.key);
        return `<option value="${value}"${selectedValue === value ? " selected" : ""}>${group.label} 全て</option>`;
      },
    ),
  ].join("");
  return [
    `<optgroup label="まとめて">${groupOptions}</optgroup>`,
    `<optgroup label="個別">${biomeSelectOptions(selectedValue)}</optgroup>`,
  ].join("");
}

function replaceTargetOptions(selectedCode = "PLN") {
  return [
    `<option value="${ADJACENT_REPLACE_TARGET}"${selectedCode === ADJACENT_REPLACE_TARGET ? " selected" : ""}>面したバイオーム</option>`,
    biomeSelectOptions(selectedCode),
  ].join("");
}

function normalizeReplaceRule(rule) {
  if (!rule || typeof rule !== "object") return null;
  const mode = REPLACE_MODES.some((item) => item.value === rule.mode) ? rule.mode : "touching";

  const normalizeSelector = (raw, fallback) => {
    if (raw === LAND_SELECTOR) return LAND_SELECTOR;
    if (typeof raw === "string" && isFamilySelector(raw) && COLOR_FAMILIES[familyKeyFromSelector(raw)]) {
      return raw;
    }
    const migrated = migrateLegacyCode(raw);
    return biomeByCode.has(migrated) ? migrated : fallback;
  };

  const rawTo = rule.to === ADJACENT_REPLACE_TARGET ? ADJACENT_REPLACE_TARGET : migrateLegacyCode(rule.to);
  const from = normalizeSelector(rule.from, "BCH");
  const to = rawTo === ADJACENT_REPLACE_TARGET || biomeByCode.has(rawTo) ? rawTo : "PLN";
  const adjacent = normalizeSelector(rule.adjacent, "OCN");
  return { mode, adjacent, from, to };
}

function createReplaceRule() {
  return { mode: "touching", adjacent: "OCN", from: "BCH", to: "PLN" };
}

function labelForReplaceSelector(selector) {
  if (selector === LAND_SELECTOR) return "陸地全て";
  if (isFamilySelector(selector)) {
    const family = COLOR_FAMILIES[familyKeyFromSelector(selector)];
    return family ? `${family.jp} 全て` : selector;
  }
  return biomeByCode.get(selector)?.jp ?? selector;
}

function setMessage(text) {
  els.message.textContent = text;
}

function serializeCurrentDocument() {
  sanitizeStateGrid();
  return {
    version: 2,
    width: state.width,
    height: state.height,
    size: state.width === state.height ? state.width : undefined,
    rows: state.grid.map((row) => row.join("")),
    selectedCode: state.selectedCode,
    activeLayer: state.activeLayer,
    selectedZoneCode: state.selectedZoneCode,
    zoneRows: (state.zoneGrid.length ? state.zoneGrid : []).map((row) => row.join("")),
    selectedTierCode: state.selectedTierCode,
    tierRows: (state.tierGrid.length ? state.tierGrid : []).map((row) => row.join("")),
    selectedStoryCode: state.selectedStoryCode,
    storyRows: (state.storyGrid.length ? state.storyGrid : []).map((row) => row.join("")),
    storyChapterCount: state.storyChapterCount,
    highlight: [...state.highlight],
    mask: [...state.mask],
    zoneMask: [...state.zoneMask],
    zoom: state.zoom,
    brushSize: state.brushSize,
    tool: state.tool,
    guidePoints: state.guidePoints,
    showGrid: state.showGrid,
    replaceRules: state.replaceRules,
    noiseRadius: Number(els.noiseRadius.value),
    noiseDensity: Number(els.noiseDensity.value),
    noiseJitter: Number(els.noiseJitter.value),
    zoneTransparent: state.zoneTransparent,
    zoneBiomeFilter: state.zoneBiomeFilter,
    aspectRatioLocked: state.aspectRatioLocked,
    aspectRatio: state.aspectRatio,
    panelState: capturePanelState(),
  };
}

function serializeDocumentRecord(documentRecord) {
  const currentId = activeDocumentId;
  if (documentRecord.id === currentId) return serializeCurrentDocument();
  const data = documentRecord.state;
  return {
    version: 2,
    width: data.width,
    height: data.height,
    size: data.width === data.height ? data.width : undefined,
    rows: data.grid.map((row) => row.join("")),
    selectedCode: state.selectedCode,
    activeLayer: data.activeLayer,
    selectedZoneCode: state.selectedZoneCode,
    zoneRows: data.zoneGrid.map((row) => row.join("")),
    selectedTierCode: state.selectedTierCode,
    tierRows: (data.tierGrid ?? []).map((row) => row.join("")),
    selectedStoryCode: state.selectedStoryCode,
    storyRows: (data.storyGrid ?? []).map((row) => row.join("")),
    storyChapterCount: data.storyChapterCount,
    highlight: [...state.highlight],
    mask: [...state.mask],
    zoom: data.zoom,
    brushSize: state.brushSize,
    tool: state.tool,
    guidePoints: data.guidePoints,
    showGrid: data.showGrid,
    replaceRules: data.replaceRules,
    noiseRadius: Number(documentRecord.panelState.noiseRadius),
    noiseDensity: Number(documentRecord.panelState.noiseDensity),
    noiseJitter: Number(documentRecord.panelState.noiseJitter),
    zoneTransparent: data.zoneTransparent,
    zoneBiomeFilter: data.zoneBiomeFilter,
    aspectRatioLocked: data.aspectRatioLocked,
    aspectRatio: data.aspectRatio,
    panelState: documentRecord.panelState,
  };
}

function serializeAutosave() {
  saveActiveDocumentState();
  if (!documents.size) return serializeCurrentDocument();
  return {
    version: AUTOSAVE_VERSION,
    activeDocumentId,
    common: {
      selectedCode: state.selectedCode,
      selectedZoneCode: state.selectedZoneCode,
      highlight: [...state.highlight],
      mask: [...state.mask],
      zoneMask: [...state.zoneMask],
      selectedTierCode: state.selectedTierCode,
      tierMask: [...state.tierMask],
      selectedStoryCode: state.selectedStoryCode,
      storyMask: [...state.storyMask],
      tool: state.tool,
      brushSize: state.brushSize,
    },
    documents: [...documents.values()].map((documentRecord) => ({
      id: documentRecord.id,
      title: documentRecord.title,
      fileName: documentRecord.fileName,
      scrollLeft: documentRecord.scrollLeft,
      scrollTop: documentRecord.scrollTop,
      data: serializeDocumentRecord(documentRecord),
    })),
  };
}

function openAppIdb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(APP_IDB_NAME, APP_IDB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(BLMAP_IDB_STORE)) {
        db.createObjectStore(BLMAP_IDB_STORE);
      }
      if (!db.objectStoreNames.contains(AUTOSAVE_IDB_STORE)) {
        db.createObjectStore(AUTOSAVE_IDB_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idbGet(storeName, key) {
  const db = await openAppIdb();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, "readonly");
      const req = tx.objectStore(storeName).get(key);
      req.onsuccess = () => resolve(req.result ?? null);
      req.onerror = () => reject(req.error);
    });
  } finally {
    db.close();
  }
}

async function idbPut(storeName, key, value) {
  const db = await openAppIdb();
  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, "readwrite");
      tx.objectStore(storeName).put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

async function idbDelete(storeName, key) {
  const db = await openAppIdb();
  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, "readwrite");
      tx.objectStore(storeName).delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

function saveAutosave() {
  const data = serializeAutosave();
  autosaveWriteChain = autosaveWriteChain.then(async () => {
    try {
      await idbPut(AUTOSAVE_IDB_STORE, AUTOSAVE_IDB_KEY, data);
      return true;
    } catch (error) {
      console.warn("autosave failed", error);
      if (error instanceof DOMException && error.name === "QuotaExceededError") {
        setMessage("オートセーブ失敗: 保存容量の上限に達しました");
      }
      return false;
    }
  });
  return autosaveWriteChain;
}

function scheduleAutosave() {
  clearTimeout(autosaveTimer);
  autosaveTimer = setTimeout(() => {
    saveAutosave().catch((error) => console.warn("autosave failed", error));
  }, 400);
}

function flushAutosave() {
  clearTimeout(autosaveTimer);
  saveAutosave().catch((error) => console.warn("autosave failed", error));
}

function isLegacyJungleIsleLegend(legend) {
  const entry = legend?.G;
  if (!entry) return false;
  return entry.name === "jungle_isle" || entry.jp === "ジャングル島";
}

function isLegacyVolcanoIsleLegend(legend) {
  const entry = legend?.R;
  if (!entry) return false;
  return entry.name === "volcano_isle" || entry.jp === "火山島" || entry.jp === "火山島(旧互換)";
}

function normalizeBiomeCode(code, { legacyJungleIsle = false, legacyVolcanoIsle = false } = {}) {
  if (legacyJungleIsle && code === "G") return "J";
  if (legacyVolcanoIsle && code === "R") return "K";
  return code;
}

// 旧1文字コードを新3文字コードへ移行する（新形式のコードはそのまま通過する）。
function migrateLegacyCode(code, options = {}) {
  const fixed = normalizeBiomeCode(code, options);
  return LEGACY_CODE_MAP[fixed] ?? fixed;
}

function normalizeRows(rows, options = {}) {
  const geometry = options.geometry || detectMapGeometry(rows);
  if (!geometry) return null;
  const { cellWidth } = geometry;

  const normalizedRows = [];
  for (const row of rows) {
    const rawCodes = cellWidth === 1 ? row.split("") : chunkString(row, 3);
    let normalizedRow = "";
    for (const rawCode of rawCodes) {
      const code = migrateLegacyCode(rawCode, options);
      if (!biomeByCode.has(code)) return null;
      normalizedRow += code;
    }
    normalizedRows.push(normalizedRow);
  }
  return normalizedRows;
}

function tryRecoverMixedRows(rows, data, options = {}) {
  return recoverMixedCodeRows(rows, {
    width: data?.width,
    height: data?.height,
    validCodes: biomeByCode.keys(),
    legacyCodes: Object.keys(LEGACY_CODE_MAP),
    migrateCode: (code) => migrateLegacyCode(code, options),
  });
}

// normalizeRows が返す行文字列は常に新形式（3文字/マス）。グリッド配列へ分解する。
function rowsToGrid(rows) {
  return rows.map((row) => chunkString(row, 3));
}

function sanitizeStateGrid() {
  state.grid = sanitizeGridCodes(
    state.grid,
    (code) => migrateLegacyCode(code),
    (code) => biomeByCode.has(code),
    "OCN",
  );
}

function applyLegacyAutosaveData(data) {
  if (typeof data.version !== "number" || data.version > 2) return false;

  const rows = data.rows;
  if (!Array.isArray(rows) || rows.length === 0) return false;
  let geometry = detectMapGeometry(rows);
  let normalizedRows = geometry ? normalizeRows(rows, { geometry }) : null;
  if (!normalizedRows) {
    const recovered = tryRecoverMixedRows(rows, data);
    if (!recovered) return false;
    geometry = recovered.geometry;
    normalizedRows = recovered.rows;
  }

  state.width = geometry.width;
  state.height = geometry.height;
  state.grid = rowsToGrid(normalizedRows);
  sanitizeStateGrid();
  state.zoneGrid = [];
  ensureZoneGrid();
  if (Array.isArray(data.zoneRows)) {
    for (let y = 0; y < state.height; y++) {
      const row = data.zoneRows[y];
      if (typeof row !== "string") continue;
      for (let x = 0; x < state.width; x++) {
        const code = row.slice(x * 3, x * 3 + 3);
        if (zoneByCode.has(code)) state.zoneGrid[y][x] = code;
      }
    }
  }
  state.tierGrid = [];
  ensureTierGrid();
  if (Array.isArray(data.tierRows)) {
    for (let y = 0; y < state.height; y++) {
      const row = data.tierRows[y];
      if (typeof row !== "string") continue;
      for (let x = 0; x < state.width; x++) {
        const code = row.slice(x * 3, x * 3 + 3);
        if (tierByCode.has(code)) state.tierGrid[y][x] = code;
      }
    }
  }
  state.storyChapterCount = Number.isInteger(data.storyChapterCount) && data.storyChapterCount > 0
    ? data.storyChapterCount
    : STORY_DEFAULT_CHAPTER_COUNT;
  setStoryChapterCount(state.storyChapterCount);
  state.storyGrid = [];
  ensureStoryGrid();
  if (Array.isArray(data.storyRows)) {
    for (let y = 0; y < state.height; y++) {
      const row = data.storyRows[y];
      if (typeof row !== "string") continue;
      for (let x = 0; x < state.width; x++) {
        const code = row.slice(x * 3, x * 3 + 3);
        if (storyByCode.has(code)) state.storyGrid[y][x] = code;
      }
    }
    growStoryChaptersToFit(state.storyGrid);
  }
  state.selectedZoneCode = zoneByCode.has(data.selectedZoneCode) ? data.selectedZoneCode : "NEW";
  state.selectedTierCode = tierByCode.has(data.selectedTierCode) ? data.selectedTierCode : "C09";
  state.selectedStoryCode = storyByCode.has(data.selectedStoryCode) ? data.selectedStoryCode : "S01";
  state.activeLayer = LAYER_VALUES.has(data.activeLayer) ? data.activeLayer : "biome";
  const selectedCode = migrateLegacyCode(data.selectedCode);
  state.selectedCode = biomeByCode.has(selectedCode) ? selectedCode : "PLN";
  state.highlight = new Set(
    Array.isArray(data.highlight)
      ? data.highlight.map((code) => migrateLegacyCode(code)).filter((code) => biomeByCode.has(code))
      : [],
  );
  state.mask = new Set(
    Array.isArray(data.mask)
      ? data.mask.map((code) => migrateLegacyCode(code)).filter((code) => biomeByCode.has(code))
      : [],
  );
  state.zoneMask = new Set(
    Array.isArray(data.zoneMask) ? data.zoneMask.filter((code) => zoneByCode.has(code)) : [],
  );
  state.tierMask = new Set(
    Array.isArray(data.tierMask) ? data.tierMask.filter((code) => tierByCode.has(code)) : [],
  );
  state.storyMask = new Set(
    Array.isArray(data.storyMask) ? data.storyMask.filter((code) => storyByCode.has(code)) : [],
  );
  state.zoom = typeof data.zoom === "number" ? normalizeZoom(data.zoom) : 4;
  state.brushSize = normalizeBrushSize(data.brushSize);
  state.tool = TOOL_VALUES.has(data.tool) ? data.tool : "paint";
  state.guidePoints = Array.isArray(data.guidePoints) ? data.guidePoints : [];
  state.showGrid = Boolean(data.showGrid);
  state.zoneTransparent = Boolean(data.zoneTransparent);
  state.zoneBiomeFilter = typeof data.zoneBiomeFilter === "string" ? data.zoneBiomeFilter : "";
  state.aspectRatioLocked = Boolean(data.aspectRatioLocked);
  state.aspectRatio = Number.isFinite(data.aspectRatio) && data.aspectRatio > 0
    ? data.aspectRatio
    : state.width / state.height;
  state.replaceRules = Array.isArray(data.replaceRules)
    ? data.replaceRules.map(normalizeReplaceRule).filter(Boolean)
    : [];
  state.undoStack = [];
  state.redoStack = [];
  state.replacePreviewActive = false;

  syncZoomUi();
  if (typeof data.noiseRadius === "number") els.noiseRadius.value = String(data.noiseRadius);
  if (typeof data.noiseDensity === "number") els.noiseDensity.value = String(data.noiseDensity);
  if (typeof data.noiseJitter === "number") els.noiseJitter.value = String(data.noiseJitter);
  els.showGridToggle.checked = state.showGrid;
  return true;
}

function applyAutosaveData(data) {
  if (data?.version !== AUTOSAVE_VERSION || !Array.isArray(data.documents)) {
    return applyLegacyAutosaveData(data);
  }

  const common = data.common || {};
  const restoredDocuments = [];
  for (const serialized of data.documents) {
    if (!serialized?.data || !applyLegacyAutosaveData(serialized.data)) continue;
    restoredDocuments.push({
      id: typeof serialized.id === "string" ? serialized.id : nextDocumentId(),
      title: typeof serialized.title === "string" ? serialized.title : `マップ ${restoredDocuments.length + 1}`,
      state: captureDocumentState(),
      panelState: serialized.data.panelState || {},
      scrollLeft: Number(serialized.scrollLeft) || 0,
      scrollTop: Number(serialized.scrollTop) || 0,
      fileHandle: null,
      fileName: typeof serialized.fileName === "string" ? serialized.fileName : null,
    });
  }
  if (!restoredDocuments.length) return false;

  const selectedCode = migrateLegacyCode(common.selectedCode);
  state.selectedCode = biomeByCode.has(selectedCode) ? selectedCode : "PLN";
  state.selectedZoneCode = zoneByCode.has(common.selectedZoneCode) ? common.selectedZoneCode : "NEW";
  state.highlight = new Set(
    Array.isArray(common.highlight)
      ? common.highlight.map((code) => migrateLegacyCode(code)).filter((code) => biomeByCode.has(code))
      : [],
  );
  state.mask = new Set(
    Array.isArray(common.mask)
      ? common.mask.map((code) => migrateLegacyCode(code)).filter((code) => biomeByCode.has(code))
      : [],
  );
  state.zoneMask = new Set(
    Array.isArray(common.zoneMask) ? common.zoneMask.filter((code) => zoneByCode.has(code)) : [],
  );
  state.selectedTierCode = tierByCode.has(common.selectedTierCode) ? common.selectedTierCode : "C09";
  state.tierMask = new Set(
    Array.isArray(common.tierMask) ? common.tierMask.filter((code) => tierByCode.has(code)) : [],
  );
  // selectedStoryCode/storyMask は章コード表がドキュメント毎に伸縮しうるため、下の active 切替後に検証する。
  const restoredSelectedStoryCode = typeof common.selectedStoryCode === "string" ? common.selectedStoryCode : "S01";
  const restoredStoryMaskCodes = Array.isArray(common.storyMask) ? common.storyMask : [];
  state.tool = TOOL_VALUES.has(common.tool) ? common.tool : "paint";
  state.brushSize = normalizeBrushSize(common.brushSize);

  documents.clear();
  for (const documentRecord of restoredDocuments) documents.set(documentRecord.id, documentRecord);
  activeDocumentId = documents.has(data.activeDocumentId) ? data.activeDocumentId : restoredDocuments[0].id;
  const active = documents.get(activeDocumentId);
  for (const key of DOCUMENT_STATE_KEYS) state[key] = active.state[key];
  // STORY_CHAPTERS はタブ間で共有のモジュール変数。復元ループの最後に処理したドキュメントの
  // 章数で上書きされている可能性があるため、実際にアクティブになるドキュメントの章数へ合わせ直す。
  setStoryChapterCount(state.storyChapterCount || STORY_DEFAULT_CHAPTER_COUNT);
  ensureStoryGrid();
  state.selectedStoryCode = storyByCode.has(restoredSelectedStoryCode) ? restoredSelectedStoryCode : "S01";
  state.storyMask = new Set(restoredStoryMaskCodes.filter((code) => storyByCode.has(code)));
  applyPanelState(active.panelState);
  return true;
}

async function loadAutosave() {
  try {
    let data = await idbGet(AUTOSAVE_IDB_STORE, AUTOSAVE_IDB_KEY);
    if (!data) {
      const raw = localStorage.getItem(AUTOSAVE_KEY);
      if (!raw) return false;
      data = JSON.parse(raw);
      try {
        await idbPut(AUTOSAVE_IDB_STORE, AUTOSAVE_IDB_KEY, data);
        localStorage.removeItem(AUTOSAVE_KEY);
      } catch (error) {
        console.warn("autosave migration failed", error);
      }
    }
    return applyAutosaveData(data);
  } catch {
    return false;
  }
}

function updateInfo() {
  els.mapInfo.textContent = `${state.width}×${state.height}`;
  if (els.canvasSizeCurrent) {
    els.canvasSizeCurrent.textContent = `${state.width}×${state.height}`;
  }
  const editingSize =
    document.activeElement === els.canvasWidthInput ||
    document.activeElement === els.canvasHeightInput;
  if (els.canvasWidthInput && !editingSize) {
    els.canvasWidthInput.value = String(state.width);
  }
  if (els.canvasHeightInput && !editingSize) {
    els.canvasHeightInput.value = String(state.height);
  }
  if (!editingSize && state.aspectRatioLocked && state.height > 0) {
    state.aspectRatio = state.width / state.height;
  }
  const selectedCode = getSelectedCode();
  const selected = activeByCode().get(selectedCode);
  els.selectedInfo.textContent = selected
    ? `選択: ${selectedCode} ${selected.jp}`
    : `選択: ${selectedCode ?? "-"}`;
  const shape = getBrushShape(state.brushSize);
  els.brushSizeLabel.textContent = `${state.brushSize} (${shape.label})`;
  els.zoomLabel.textContent = `${state.zoom}x`;
  els.noiseRadiusLabel.textContent = els.noiseRadius.value;
  els.noiseDensityLabel.textContent = `${els.noiseDensity.value}%`;
  els.noiseJitterLabel.textContent = els.noiseJitter.value;
}

const CANVAS_INSET = 24;
const pinchZoomActivePointers = new Map();

function touchDistance(touches) {
  const dx = touches[0].clientX - touches[1].clientX;
  const dy = touches[0].clientY - touches[1].clientY;
  return Math.hypot(dx, dy);
}

function touchMidpoint(touches) {
  return {
    x: (touches[0].clientX + touches[1].clientX) / 2,
    y: (touches[0].clientY + touches[1].clientY) / 2,
  };
}

function bindPinchZoom() {
  let pointerPinchStart = null;
  let touchPinchStart = null;
  let gestureStartZoom = null;
  let trackpadPinchZoom = null;
  let trackpadPinchTimer = null;

  function stopPinch() {
    pointerPinchStart = null;
    touchPinchStart = null;
    gestureStartZoom = null;
    state.isPinching = false;
  }

  function beginPinch() {
    state.isPinching = true;
    state.isDrawing = false;
    state.lastCell = null;
  }

  function isOverCanvasArea(clientX, clientY) {
    const rect = wrap.getBoundingClientRect();
    return clientX >= rect.left && clientX <= rect.right
      && clientY >= rect.top && clientY <= rect.bottom;
  }

  function wheelPinchDelta(event) {
    let delta = -event.deltaY;
    if (event.deltaMode === 1) delta *= 16;
    else if (event.deltaMode === 2) delta *= 800;
    return delta;
  }

  function zoomFromPinch(baseZoom, scale, anchorX, anchorY) {
    if (applyZoom(baseZoom * scale, anchorX, anchorY)) render();
  }

  function resetTrackpadPinch() {
    trackpadPinchZoom = null;
    clearTimeout(trackpadPinchTimer);
  }

  function onWheelPinch(event) {
    const isPinch = event.ctrlKey;
    if (!isPinch) {
      resetTrackpadPinch();
      return;
    }
    if (!isOverCanvasArea(event.clientX, event.clientY)) return;

    event.preventDefault();
    event.stopPropagation();

    if (trackpadPinchZoom == null) trackpadPinchZoom = state.zoom;
    trackpadPinchZoom *= Math.exp(wheelPinchDelta(event) * 0.01);
    if (applyZoom(trackpadPinchZoom, event.clientX, event.clientY)) render();

    clearTimeout(trackpadPinchTimer);
    trackpadPinchTimer = setTimeout(resetTrackpadPinch, 180);
  }

  document.addEventListener("wheel", onWheelPinch, { passive: false, capture: true });

  wrap.addEventListener("gesturestart", (event) => {
    event.preventDefault();
    gestureStartZoom = state.zoom;
    beginPinch();
  }, { passive: false });

  wrap.addEventListener("gesturechange", (event) => {
    event.preventDefault();
    if (gestureStartZoom == null) return;
    zoomFromPinch(gestureStartZoom, event.scale, event.clientX, event.clientY);
  }, { passive: false });

  wrap.addEventListener("gestureend", (event) => {
    event.preventDefault();
    stopPinch();
  }, { passive: false });

  wrap.addEventListener("touchstart", (event) => {
    if (event.touches.length !== 2) return;
    event.preventDefault();
    beginPinch();
    touchPinchStart = {
      distance: touchDistance(event.touches),
      zoom: state.zoom,
    };
  }, { passive: false });

  wrap.addEventListener("touchmove", (event) => {
    if (event.touches.length !== 2 || !touchPinchStart) return;
    event.preventDefault();
    const midpoint = touchMidpoint(event.touches);
    const scale = touchDistance(event.touches) / touchPinchStart.distance;
    zoomFromPinch(touchPinchStart.zoom, scale, midpoint.x, midpoint.y);
  }, { passive: false });

  wrap.addEventListener("touchend", (event) => {
    if (event.touches.length >= 2) return;
    if (touchPinchStart) stopPinch();
  });

  wrap.addEventListener("touchcancel", () => {
    if (touchPinchStart) stopPinch();
  });

  function syncPointerPinch() {
    if (pinchZoomActivePointers.size !== 2) {
      pointerPinchStart = null;
      if (!touchPinchStart && gestureStartZoom == null) state.isPinching = false;
      return;
    }
    const [a, b] = [...pinchZoomActivePointers.values()];
    pointerPinchStart = {
      distance: Math.hypot(a.x - b.x, a.y - b.y),
      zoom: state.zoom,
    };
    beginPinch();
  }

  wrap.addEventListener("pointerdown", (event) => {
    if (event.pointerType === "touch") return;
    pinchZoomActivePointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pinchZoomActivePointers.size === 2) syncPointerPinch();
  }, { capture: true });

  wrap.addEventListener("pointermove", (event) => {
    if (event.pointerType === "touch") return;
    if (!pinchZoomActivePointers.has(event.pointerId)) return;
    pinchZoomActivePointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pinchZoomActivePointers.size !== 2 || !pointerPinchStart) return;
    event.preventDefault();
    const [a, b] = [...pinchZoomActivePointers.values()];
    const scale = Math.hypot(a.x - b.x, a.y - b.y) / pointerPinchStart.distance;
    const midpoint = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    zoomFromPinch(pointerPinchStart.zoom, scale, midpoint.x, midpoint.y);
  }, { capture: true });

  function releasePointer(event) {
    if (event.pointerType === "touch") return;
    pinchZoomActivePointers.delete(event.pointerId);
    if (pinchZoomActivePointers.size === 2) syncPointerPinch();
    else if (pointerPinchStart) stopPinch();
  }

  wrap.addEventListener("pointerup", releasePointer, { capture: true });
  wrap.addEventListener("pointercancel", (event) => {
    releasePointer(event);
    pinchZoomActivePointers.delete(event.pointerId);
  }, { capture: true });
}

// スライダーは ZOOM_LEVELS のインデックスを値に持つ(1未満は0.25刻み、1以上は1刻み)
const ZOOM_LEVELS = [0.25, 0.5, 0.75, ...Array.from({ length: 32 }, (_, i) => i + 1)];
const ZOOM_MIN = ZOOM_LEVELS[0];
const ZOOM_MAX = ZOOM_LEVELS[ZOOM_LEVELS.length - 1];

function normalizeZoom(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return 4;
  const clamped = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, num));
  return clamped >= 1 ? Math.round(clamped) : Math.round(clamped * 4) / 4;
}

function zoomSliderIndex(zoom) {
  let best = 0;
  for (let i = 1; i < ZOOM_LEVELS.length; i++) {
    if (Math.abs(ZOOM_LEVELS[i] - zoom) < Math.abs(ZOOM_LEVELS[best] - zoom)) best = i;
  }
  return best;
}

function syncZoomUi() {
  els.zoomRange.value = String(zoomSliderIndex(state.zoom));
  els.zoomLabel.textContent = `${state.zoom}x`;
}

function applyZoom(nextZoom, anchorClientX, anchorClientY) {
  const clamped = normalizeZoom(nextZoom);
  if (clamped === state.zoom) return false;

  const wrapRect = wrap.getBoundingClientRect();
  const oldZoom = state.zoom;
  const viewX = anchorClientX - wrapRect.left + wrap.scrollLeft;
  const viewY = anchorClientY - wrapRect.top + wrap.scrollTop;
  const mapX = (viewX - CANVAS_INSET) / oldZoom;
  const mapY = (viewY - CANVAS_INSET) / oldZoom;

  state.zoom = clamped;
  syncZoomUi();
  resizeCanvases(false);

  const newViewX = mapX * state.zoom + CANVAS_INSET;
  const newViewY = mapY * state.zoom + CANVAS_INSET;
  wrap.scrollLeft = Math.max(0, newViewX - (anchorClientX - wrapRect.left));
  wrap.scrollTop = Math.max(0, newViewY - (anchorClientY - wrapRect.top));
  updateInfo();
  return true;
}

function resizeCanvases(centerScroll = true) {
  const pxW = Math.round(state.width * state.zoom);
  const pxH = Math.round(state.height * state.zoom);
  if (canvas.width !== state.width || canvas.height !== state.height) {
    canvas.width = state.width;
    canvas.height = state.height;
    mapImageData = null;
    dirtyMapBounds = null;
  }
  canvas.style.width = `${pxW}px`;
  canvas.style.height = `${pxH}px`;
  guideCanvas.width = pxW;
  guideCanvas.height = pxH;
  guideCanvas.style.width = `${pxW}px`;
  guideCanvas.style.height = `${pxH}px`;
  if (centerScroll) {
    wrap.scrollLeft = Math.max(0, (pxW + CANVAS_INSET * 2 - wrap.clientWidth) / 2);
    wrap.scrollTop = Math.max(0, (pxH + CANVAS_INSET * 2 - wrap.clientHeight) / 2);
  }
}

function renderedPixelColor(x, y) {
  const biome = biomeByCode.get(state.grid[y][x]) ?? biomeByCode.get("OCN");
  // レイヤー1(バイオーム)のみ、ハイライト減光の対象になる。
  if (!isOverlayLayer()) {
    const rgb = hexToRgb(biome.color);
    const dim = state.highlight.size > 0 && !state.highlight.has(state.grid[y][x]);
    return dim
      ? { r: Math.round(rgb.r * 0.32), g: Math.round(rgb.g * 0.32), b: Math.round(rgb.b * 0.32) }
      : rgb;
  }

  if (isTierLayer()) {
    // レイヤー1を下敷きに、塗り済みティアを重ねる(海もマスクしない = 沿岸都市を塗れる)。
    const underlay = hexToRgb(biome.color);
    const tier = tierByCode.get(state.tierGrid?.[y]?.[x]);
    if (!tier) {
      return {
        r: Math.round(underlay.r * 0.5 + 128 * 0.5),
        g: Math.round(underlay.g * 0.5 + 128 * 0.5),
        b: Math.round(underlay.b * 0.5 + 128 * 0.5),
      };
    }
    const rgb = hexToRgb(tier.color);
    return {
      r: Math.round(rgb.r * 0.55 + underlay.r * 0.45),
      g: Math.round(rgb.g * 0.55 + underlay.g * 0.45),
      b: Math.round(rgb.b * 0.55 + underlay.b * 0.45),
    };
  }

  if (isStoryLayer()) {
    // 真の水域(海)だけ暗トーンに落とす(レイヤー2と同じ扱い。塗れないことを視覚化)。
    if (isZoneWaterBiome(biome)) {
      const rgb = hexToRgb(biome.color);
      return {
        r: Math.round(rgb.r * 0.35),
        g: Math.round(rgb.g * 0.35),
        b: Math.round(rgb.b * 0.35),
      };
    }
    const story = storyByCode.get(state.storyGrid?.[y]?.[x]);
    if (story) return hexToRgb(story.color); // 塗り済みは章色そのまま(不透明)
    const rgb = hexToRgb(biome.color);
    return {
      r: Math.round(rgb.r * 0.5 + 128 * 0.5),
      g: Math.round(rgb.g * 0.5 + 128 * 0.5),
      b: Math.round(rgb.b * 0.5 + 128 * 0.5),
    };
  }

  const zone = zoneByCode.get(state.zoneGrid?.[y]?.[x]);
  // 真の水域(海)だけ暗トーンに落とす。棚氷ISHなど陸扱いの海洋ファミリーは陸として描く。
  if (isZoneWaterBiome(biome)) {
    const rgb = hexToRgb(biome.color);
    return {
      r: Math.round(rgb.r * 0.35),
      g: Math.round(rgb.g * 0.35),
      b: Math.round(rgb.b * 0.35),
    };
  }
  if (zone) {
    const rgb = hexToRgb(zone.color);
    if (!state.zoneTransparent) return rgb;
    const underlay = hexToRgb(biome.color);
    return {
      r: Math.round(rgb.r * 0.5 + underlay.r * 0.5),
      g: Math.round(rgb.g * 0.5 + underlay.g * 0.5),
      b: Math.round(rgb.b * 0.5 + underlay.b * 0.5),
    };
  }
  const rgb = hexToRgb(biome.color);
  return {
    r: Math.round(rgb.r * 0.5 + 128 * 0.5),
    g: Math.round(rgb.g * 0.5 + 128 * 0.5),
    b: Math.round(rgb.b * 0.5 + 128 * 0.5),
  };
}

function writeRenderedPixel(image, x, y) {
  const rgb = renderedPixelColor(x, y);
  const offset = (y * state.width + x) * 4;
  image.data[offset] = rgb.r;
  image.data[offset + 1] = rgb.g;
  image.data[offset + 2] = rgb.b;
  image.data[offset + 3] = 255;
}

function flushDirtyMapRender() {
  if (dirtyMapFrame !== null) {
    cancelAnimationFrame(dirtyMapFrame);
    dirtyMapFrame = null;
  }
  if (!dirtyMapBounds || !mapImageData) return;
  const { minX, minY, maxX, maxY } = dirtyMapBounds;
  dirtyMapBounds = null;
  ctx.putImageData(
    mapImageData,
    0,
    0,
    minX,
    minY,
    maxX - minX + 1,
    maxY - minY + 1,
  );
}

function queueMapCellRender(x, y) {
  if (!mapImageData || mapImageData.width !== state.width || mapImageData.height !== state.height) {
    render();
    return;
  }
  writeRenderedPixel(mapImageData, x, y);
  if (!dirtyMapBounds) {
    dirtyMapBounds = { minX: x, minY: y, maxX: x, maxY: y };
  } else {
    dirtyMapBounds.minX = Math.min(dirtyMapBounds.minX, x);
    dirtyMapBounds.minY = Math.min(dirtyMapBounds.minY, y);
    dirtyMapBounds.maxX = Math.max(dirtyMapBounds.maxX, x);
    dirtyMapBounds.maxY = Math.max(dirtyMapBounds.maxY, y);
  }
  if (dirtyMapFrame === null) {
    dirtyMapFrame = requestAnimationFrame(() => {
      dirtyMapFrame = null;
      flushDirtyMapRender();
    });
  }
}

function render() {
  if (dirtyMapFrame !== null) {
    cancelAnimationFrame(dirtyMapFrame);
    dirtyMapFrame = null;
  }
  dirtyMapBounds = null;
  mapImageData = ctx.createImageData(state.width, state.height);
  for (let y = 0; y < state.height; y++) {
    for (let x = 0; x < state.width; x++) writeRenderedPixel(mapImageData, x, y);
  }
  ctx.putImageData(mapImageData, 0, 0);
  renderGuide();
  updateInfo();
  scheduleAutosave();
  if (state.lastCanvasPoint) updateBrushCursor(state.lastCanvasPoint);
}

function renderGuide() {
  guideCtx.clearRect(0, 0, guideCanvas.width, guideCanvas.height);
  if (state.showGrid) {
    guideCtx.save();
    guideCtx.strokeStyle = "rgba(255, 255, 255, 0.18)";
    guideCtx.lineWidth = 1;
    const w = state.width * state.zoom;
    const h = state.height * state.zoom;
    const step = state.zoom;
    guideCtx.beginPath();
    for (let x = 0; x <= state.width; x++) {
      const px = x * step + 0.5;
      guideCtx.moveTo(px, 0);
      guideCtx.lineTo(px, h);
    }
    for (let y = 0; y <= state.height; y++) {
      const py = y * step + 0.5;
      guideCtx.moveTo(0, py);
      guideCtx.lineTo(w, py);
    }
    guideCtx.stroke();
    guideCtx.restore();
  }
  renderReplacePreview();
  renderBrushCursor();
  renderSelection();
  renderDeadOverlay();
  renderCoordMarker();
  renderCropOverlay();
  renderCityLabels();
  if (state.guidePoints.length < 2) return;
  guideCtx.save();
  guideCtx.scale(state.zoom, state.zoom);
  guideCtx.strokeStyle = "rgba(255, 50, 210, 0.9)";
  guideCtx.lineWidth = Math.max(1, 2 / state.zoom);
  guideCtx.lineCap = "round";
  guideCtx.lineJoin = "round";
  guideCtx.beginPath();
  guideCtx.moveTo(state.guidePoints[0].x + 0.5, state.guidePoints[0].y + 0.5);
  for (const point of state.guidePoints.slice(1)) {
    guideCtx.lineTo(point.x + 0.5, point.y + 0.5);
  }
  guideCtx.stroke();
  guideCtx.restore();
}

function renderCropOverlay() {
  const rect = getActiveCropRect();
  if (!rect) return;

  const step = state.zoom;
  const px = rect.x0 * step;
  const py = rect.y0 * step;
  const pw = rect.width * step;
  const ph = rect.height * step;
  const fullW = state.width * step;
  const fullH = state.height * step;

  guideCtx.save();
  guideCtx.fillStyle = "rgba(10, 14, 20, 0.55)";
  // dim outside crop rect
  guideCtx.fillRect(0, 0, fullW, py);
  guideCtx.fillRect(0, py, px, ph);
  guideCtx.fillRect(px + pw, py, fullW - px - pw, ph);
  guideCtx.fillRect(0, py + ph, fullW, fullH - py - ph);

  guideCtx.strokeStyle = "rgba(255, 210, 80, 0.95)";
  guideCtx.lineWidth = 2;
  guideCtx.setLineDash([6, 4]);
  guideCtx.strokeRect(px + 1, py + 1, pw - 2, ph - 2);
  guideCtx.setLineDash([]);

  const label = `${rect.width}×${rect.height}`;
  guideCtx.font = "12px sans-serif";
  guideCtx.fillStyle = "rgba(20, 24, 32, 0.85)";
  const textW = guideCtx.measureText(label).width + 10;
  const labelX = Math.min(px + 6, fullW - textW - 4);
  const labelY = Math.max(16, py - 6);
  guideCtx.fillRect(labelX, labelY - 12, textW, 16);
  guideCtx.fillStyle = "#ffe08a";
  guideCtx.fillText(label, labelX + 5, labelY);
  guideCtx.restore();
}

function getReplaceTargetsForRule(rule) {
  return getReplaceTargetsForRuleAt(
    rule,
    state.grid,
    mapDims(),
    (x, y) => canPaint(x, y),
    getReplaceMatchContext(),
  );
}

function collectReplacePreviewCells() {
  return collectReplacePreviewCellsAt(
    state.replaceRules,
    state.grid,
    mapDims(),
    (x, y) => canPaint(x, y),
    getReplaceMatchContext(),
  );
}

function renderReplacePreview() {
  if (!state.replacePreviewActive) return;
  const cells = collectReplacePreviewCells();
  if (!cells.size) return;

  guideCtx.save();
  guideCtx.imageSmoothingEnabled = false;
  const step = state.zoom;
  guideCtx.fillStyle = "rgba(255, 210, 60, 0.5)";
  guideCtx.strokeStyle = "rgba(255, 160, 0, 0.85)";
  guideCtx.lineWidth = 1;
  for (const key of cells) {
    const [x, y] = key.split(",").map(Number);
    const px = x * step;
    const py = y * step;
    guideCtx.fillRect(px, py, step, step);
    if (step > 1) {
      guideCtx.strokeRect(px + 0.5, py + 0.5, step - 1, step - 1);
    }
  }
  guideCtx.restore();
}

function previewReplaceRules() {
  if (!state.replaceRules.length) {
    setMessage("置換ルールがありません");
    return;
  }
  state.replacePreviewActive = true;
  syncCanvasCursor();
  renderGuide();
  const count = collectReplacePreviewCells().size;
  setMessage(count > 0 ? `プレビュー: ${count} マスが置換対象` : "置換対象はありません");
}

function clearReplacePreview() {
  if (!state.replacePreviewActive) return;
  state.replacePreviewActive = false;
  syncCanvasCursor();
  renderGuide();
  setMessage("プレビューを解除しました");
}

function refreshReplacePreviewIfActive() {
  if (!state.replacePreviewActive) return;
  renderGuide();
}

function clearSelection() {
  state.selection = null;
  state.selectInteraction = null;
  clearPendingSelectionEdit({ silent: true });
  clearPendingCrop({ silent: true });
}

function syncSelectionConfirmUi() {
  if (!els.selectionConfirmActions) return;
  els.selectionConfirmActions.hidden = !(state.pendingSelectionEdit || state.pendingCrop);
}

function clearPendingSelectionEdit({ silent = false } = {}) {
  if (!state.pendingSelectionEdit) {
    syncSelectionConfirmUi();
    return;
  }
  const wasCrossTabTransfer = Boolean(state.pendingSelectionEdit.crossTabTransfer);
  state.pendingSelectionEdit = null;
  if (wasCrossTabTransfer) state.selection = null;
  syncSelectionConfirmUi();
  if (!silent) setMessage("変形をキャンセルしました");
}

function setPendingSelectionEdit(edit) {
  clearPendingCrop({ silent: true });
  state.pendingSelectionEdit = edit;
  syncSelectionConfirmUi();
  setMessage("変形を確認: ○で確定、×でキャンセル");
}

function normalizeCropRect(a, b) {
  const x0 = Math.max(0, Math.min(state.width - 1, Math.min(a.x, b.x)));
  const x1 = Math.max(0, Math.min(state.width - 1, Math.max(a.x, b.x)));
  const y0 = Math.max(0, Math.min(state.height - 1, Math.min(a.y, b.y)));
  const y1 = Math.max(0, Math.min(state.height - 1, Math.max(a.y, b.y)));
  return {
    x0,
    y0,
    x1,
    y1,
    width: x1 - x0 + 1,
    height: y1 - y0 + 1,
  };
}

function getActiveCropRect() {
  if (state.cropInteraction) {
    return normalizeCropRect(state.cropInteraction.start, state.cropInteraction.current);
  }
  return state.pendingCrop;
}

function clearPendingCrop({ silent = false } = {}) {
  if (!state.pendingCrop && !state.cropInteraction) {
    syncSelectionConfirmUi();
    return;
  }
  state.pendingCrop = null;
  state.cropInteraction = null;
  syncSelectionConfirmUi();
  if (!silent) setMessage("切り取りをキャンセルしました");
}

function restorePaintToolAfterCrop() {
  if (state.tool === "crop") {
    state.tool = "paint";
    syncToolUi();
  }
}

function setPendingCrop(rect) {
  clearPendingSelectionEdit({ silent: true });
  state.pendingCrop = rect;
  syncSelectionConfirmUi();
  setMessage(`切り取り確認 ${rect.width}×${rect.height}: ○で確定、×でキャンセル`);
}

function cancelPendingCrop() {
  if (!state.pendingCrop && !state.cropInteraction) return;
  clearPendingCrop();
  restorePaintToolAfterCrop();
  renderGuide();
}

function confirmPendingCrop() {
  const rect = state.pendingCrop;
  if (!rect) return;
  if (rect.width === state.width && rect.height === state.height && rect.x0 === 0 && rect.y0 === 0) {
    clearPendingCrop({ silent: true });
    restorePaintToolAfterCrop();
    setMessage("キャンバス全体と同じため切り取りませんでした");
    renderGuide();
    return;
  }
  state.pendingCrop = null;
  state.cropInteraction = null;
  syncSelectionConfirmUi();
  pushUndo();
  const prevZone = state.zoneGrid;
  const prevTier = state.tierGrid;
  const prevStory = state.storyGrid;
  const fitsCurrent = (grid) => grid?.length === state.height && grid[0]?.length === state.width;
  const cropped = cropGridToRect(state.grid, rect);
  const zoneCropped = fitsCurrent(prevZone) ? cropGridToRect(prevZone, rect) : null;
  const tierCropped = fitsCurrent(prevTier) ? cropGridToRect(prevTier, rect) : null;
  const storyCropped = fitsCurrent(prevStory) ? cropGridToRect(prevStory, rect) : null;
  state.grid = cropped.grid;
  state.width = cropped.width;
  state.height = cropped.height;
  state.zoneGrid = zoneCropped?.grid ?? [];
  state.tierGrid = tierCropped?.grid ?? [];
  state.storyGrid = storyCropped?.grid ?? [];
  ensureZoneGrid();
  ensureTierGrid();
  ensureStoryGrid();
  clearSelection();
  restorePaintToolAfterCrop();
  resizeCanvases();
  render();
  setMessage(`切り取り: ${cropped.width}×${cropped.height}`);
  flushAutosave();
}

function cancelPendingAction() {
  if (state.pendingCrop || state.cropInteraction) {
    cancelPendingCrop();
    return;
  }
  cancelPendingSelectionEdit();
}

function confirmPendingAction() {
  if (state.pendingCrop) {
    confirmPendingCrop();
    return;
  }
  confirmPendingSelectionEdit();
}

function getWorkingSelection() {
  if (!state.selection) return null;
  if (state.pendingSelectionEdit?.cells) {
    return {
      cells: state.pendingSelectionEdit.cells,
      entries: state.pendingSelectionEdit.entries,
    };
  }
  return state.selection;
}

function bakePendingFromDisplayed() {
  if (!state.selection) {
    clearPendingSelectionEdit({ silent: true });
    return;
  }
  const cells = getDisplayedSelectionCells();
  if (!cells?.size) {
    clearPendingSelectionEdit({ silent: true });
    return;
  }
  if (selectionMapsEqual(cells, state.selection.cells)) {
    clearPendingSelectionEdit({ silent: true });
    return;
  }
  let scaleTransform = null;
  let isShrink = false;
  if (state.selectInteraction?.type === "scale") {
    const t = currentScaleAffine(state.selectInteraction);
    // 元エントリと累積変換を保存し、次のスケールが原データから生成できるようにする
    scaleTransform = { sourceEntries: state.selectInteraction.sourceEntries, sx: t.sx, sy: t.sy, tx: t.tx, ty: t.ty };
    isShrink = t.sx < 1 || t.sy < 1;
  }
  // クロスタブ複製中の追加変形でも複製セマンティクス(元を消さない)を維持する
  const crossTabTransfer = state.pendingSelectionEdit?.crossTabTransfer || null;
  // レイヤー2を同一変換で追従させる(setPendingSelectionEdit で pending を差し替える前に取得)。
  const zoneCells = getDisplayedSelectionZoneCells();
  setPendingSelectionEdit({
    cells: new Map(cells),
    entries: entriesFromCells(cells),
    clearCode: "DPO",
    fillCleared: !isShrink,
    zoneCells,
    ...(scaleTransform ? { scaleTransform } : {}),
    ...(crossTabTransfer ? { crossTabTransfer } : {}),
  });
}

function updateScaleInteractionFromPointer(uniform) {
  const interaction = state.selectInteraction;
  if (interaction?.type !== "scale") return;
  const pointF = state.lastCanvasPointFloat;
  if (!pointF) return;
  interaction.scale =
    interaction.mode === "scale-corner"
      ? computeScaleFromCorner(interaction.baseBounds, interaction.handle, pointF, uniform)
      : computeScaleFromEdge(interaction.baseBounds, interaction.handle, pointF, uniform);
  renderGuide();
}

// このドラッグのスケール率(表示ボックス基準)を累積変換へ合成した対角アフィンを返す。
// center 空間で d = a + (d-a)*f を base(sx,sy,tx,ty) と合成 → new_s = f*s, new_t = f*t + a*(1-f)
function currentScaleAffine(interaction) {
  const base = interaction.baseTransform;
  const s = interaction.scale;
  if (!s) return base;
  return {
    sx: s.scaleX * base.sx,
    sy: s.scaleY * base.sy,
    tx: s.scaleX * base.tx + s.anchorX * (1 - s.scaleX),
    ty: s.scaleY * base.ty + s.anchorY * (1 - s.scaleY),
  };
}

function scaledDisplayCells(interaction) {
  const t = currentScaleAffine(interaction);
  return cellsFromEntries(
    transformEntriesAffine(interaction.sourceEntries, t.sx, t.sy, t.tx, t.ty),
  );
}

function cancelPendingSelectionEdit() {
  if (!state.pendingSelectionEdit) return;
  clearPendingSelectionEdit();
  renderGuide();
}

function confirmPendingSelectionEdit() {
  const pending = state.pendingSelectionEdit;
  if (!pending?.cells || !state.selection) return;
  if (pending.crossTabTransfer) {
    confirmCrossTabSelectionTransfer(pending);
    return;
  }
  state.pendingSelectionEdit = null;
  syncSelectionConfirmUi();
  // 移動元セル(レイヤー2をクリアする対象)を、biome を書き換える前に控える
  const zoneSourceKeys = pending.zoneCells ? [...state.selection.cells.keys()] : null;
  // レイヤー2も変えるので両レイヤーを1手で戻せる undo を積む
  if (pending.zoneCells) pushUndoBiomeAndZone();
  else pushUndo();
  const result = applySelectionContentReplace(
    state.grid,
    state.selection.cells,
    pending.cells,
    mapDims(),
    (x, y) => canPaint(x, y),
    { clearCode: pending.clearCode, fillCleared: pending.fillCleared },
  );
  state.grid = result.grid;
  // レイヤー2をレイヤー1と同じ形で移動(移動元は未塗りへ、移動先へ塗りを配置)。
  // 最終陸セル=移動先セル+隙間補完セル(拡大時)。
  if (pending.zoneCells) {
    const finalKeys = new Set(result.cells.keys());
    for (const key of result.gapFilledKeys ?? []) finalKeys.add(key);
    applyZoneSelectionTransform(zoneSourceKeys, pending.zoneCells, finalKeys);
  }
  state.selection.cells = result.cells;
  state.selection.entries = entriesFromCells(result.cells);
  render();
  const parts = [`変形を確定: ${result.moved} マス`];
  if (result.gapFilled > 0) parts.push(`隙間 ${result.gapFilled} マスを周囲で補完`);
  if (result.sourceFilled > 0) parts.push(`元位置 ${result.sourceFilled} マスを周囲で補完`);
  if (result.stayed > 0) parts.push(`${result.stayed} マスは移動不可`);
  setMessage(parts.join("、"));
  flushAutosave();
}

// レイヤー2をレイヤー1の投げ縄変形に追従させる。
// 移動元セル(移動先に無いもの)を未塗りへ戻し、移動先セルへ塗りを配置する。
// 拡大で生じる隙間は、最終的な陸セル(finalCells)の内側に限って塗り済み zone を伝播させ、
// biome(隙間補完で中実になる)と同じ形になるようにする。海側へは広げない。
function applyZoneSelectionTransform(sourceKeys, zoneCells, finalSet) {
  ensureZoneGrid();
  const next = state.zoneGrid.map((row) => row.slice());
  const inBounds = (x, y) => x >= 0 && y >= 0 && x < state.width && y < state.height;
  const targetKeys = new Set(zoneCells.keys());
  for (const key of sourceKeys) {
    if (targetKeys.has(key)) continue;
    const [x, y] = key.split(",").map(Number);
    if (inBounds(x, y)) next[y][x] = ZONE_UNPAINTED;
  }
  for (const [key, code] of zoneCells) {
    const [x, y] = key.split(",").map(Number);
    if (inBounds(x, y)) next[y][x] = code;
  }
  // 拡大時の隙間埋め: 最終陸セルの範囲内でのみ、隣接の塗り済み zone を伝播
  let changed = true;
  while (changed) {
    changed = false;
    for (const key of finalSet) {
      const [x, y] = key.split(",").map(Number);
      if (!inBounds(x, y) || next[y][x] !== ZONE_UNPAINTED) continue;
      const counts = new Map();
      for (const [dx, dy] of [[0, -1], [0, 1], [-1, 0], [1, 0]]) {
        const nx = x + dx;
        const ny = y + dy;
        if (!inBounds(nx, ny) || !finalSet.has(`${nx},${ny}`)) continue;
        const c = next[ny][nx];
        if (c === ZONE_UNPAINTED) continue;
        counts.set(c, (counts.get(c) || 0) + 1);
      }
      if (!counts.size) continue;
      let best = null;
      let bestCount = -1;
      for (const [c, n] of counts) if (n > bestCount) { best = c; bestCount = n; }
      next[y][x] = best;
      changed = true;
    }
  }
  state.zoneGrid = next;
}

function confirmCrossTabSelectionTransfer(pending) {
  const transfer = pending.crossTabTransfer;
  const sourceDocument = documents.get(transfer.sourceDocumentId);
  if (!sourceDocument || sourceDocument.id === activeDocumentId) {
    setMessage("移動元のタブが見つからないため確定できません");
    return;
  }

  const targetCells = pending.cells;
  const canPlaceAll = [...targetCells.keys()].every((key) => {
    const [x, y] = key.split(",").map(Number);
    return canPaint(x, y);
  });
  if (!canPlaceAll) {
    setMessage("移動先がキャンバス外またはマスク中です。配置を調整してください");
    return;
  }

  pushUndo();
  const inserted = applySelectionContentReplace(
    state.grid,
    new Map(),
    targetCells,
    mapDims(),
    (x, y) => canPaint(x, y),
  );
  state.grid = inserted.grid;
  state.selection = {
    cells: inserted.cells,
    entries: entriesFromCells(inserted.cells),
  };
  state.pendingSelectionEdit = null;
  syncSelectionConfirmUi();
  render();
  setMessage(`「${transfer.sourceTitle}」から ${inserted.moved} マス複製しました（移動元は保持）`);
  flushAutosave();
}

function isCellSelected(x, y) {
  return Boolean(state.selection?.cells.has(`${x},${y}`));
}

function isDisplayedCellSelected(x, y) {
  const cells = getDisplayedSelectionCells();
  return Boolean(cells?.has(`${x},${y}`));
}

function isSelectionTransforming() {
  const type = state.selectInteraction?.type;
  return Boolean(
    state.pendingSelectionEdit ||
      type === "move" ||
      type === "rotate" ||
      type === "scale",
  );
}

function finalizeLasso(points) {
  const keys = cellsInsidePolygon(points, mapDims());
  if (!keys.length) {
    setMessage("選択範囲がありません");
    return;
  }
  const cells = buildSelectionCells(keys, state.grid);
  state.selection = {
    cells,
    entries: entriesFromCells(cells),
  };
  setMessage(`選択: ${keys.length} マス`);
}

function commitSelectionMove(dx, dy) {
  if (!state.selection || (dx === 0 && dy === 0)) return;

  pushUndo();
  const result = applySelectionMove(
    state.grid,
    state.selection.cells,
    dx,
    dy,
    mapDims(),
    (x, y) => canPaint(x, y),
  );
  state.grid = result.grid;
  state.selection.cells = result.cells;
  state.selection.entries = entriesFromCells(result.cells);
  render();
  const parts = [`移動: ${result.moved} マス`];
  if (result.sourceFilled > 0) parts.push(`元位置 ${result.sourceFilled} マスを周囲で補完`);
  if (result.stayed > 0) parts.push(`${result.stayed} マスは移動不可`);
  setMessage(parts.join("、"));
}

function getDisplayedSelectionCells() {
  if (!state.selection) return null;
  const working = getWorkingSelection();

  if (state.selectInteraction?.type === "rotate") {
    const { angle, center, baseEntries } = state.selectInteraction;
    if (angle !== 0 && center) {
      return cellsFromEntries(rotateEntries(baseEntries, center.cx, center.cy, angle));
    }
    return cellsFromEntries(baseEntries);
  }
  if (state.selectInteraction?.type === "scale") {
    return scaledDisplayCells(state.selectInteraction);
  }
  if (state.selectInteraction?.type === "move") {
    const { offset, baseCells } = state.selectInteraction;
    if (!offset || (offset.dx === 0 && offset.dy === 0)) return baseCells;
    const display = new Map();
    for (const [key, code] of baseCells) {
      const [x, y] = key.split(",").map(Number);
      display.set(`${x + offset.dx},${y + offset.dy}`, code);
    }
    return display;
  }

  return working.cells;
}

// 変形中の基準位置における「現在のレイヤー2コード」。
// 連続変形では直前の pending.zoneCells を、無ければ実 zoneGrid を参照する。
function zoneCodeAtBase(key) {
  const pendingZone = state.pendingSelectionEdit?.zoneCells;
  if (pendingZone?.has(key)) return pendingZone.get(key);
  const [x, y] = key.split(",").map(Number);
  return state.zoneGrid?.[y]?.[x] ?? ZONE_UNPAINTED;
}

// getDisplayedSelectionCells と同じ位置変換を、コードだけレイヤー2に差し替えて適用する。
// これによりレイヤー1の投げ縄変形にレイヤー2が同一形状で追従できる。
function getDisplayedSelectionZoneCells() {
  if (!state.selection) return null;
  const interaction = state.selectInteraction;

  if (interaction?.type === "rotate") {
    const { angle, center, baseEntries } = interaction;
    const zoneEntries = baseEntries.map((e) => ({ x: e.x, y: e.y, code: zoneCodeAtBase(`${e.x},${e.y}`) }));
    if (angle !== 0 && center) return cellsFromEntries(rotateEntries(zoneEntries, center.cx, center.cy, angle));
    return cellsFromEntries(zoneEntries);
  }
  if (interaction?.type === "scale") {
    const t = currentScaleAffine(interaction);
    const zoneEntries = interaction.sourceEntries.map((e) => ({ x: e.x, y: e.y, code: zoneCodeAtBase(`${e.x},${e.y}`) }));
    return cellsFromEntries(transformEntriesAffine(zoneEntries, t.sx, t.sy, t.tx, t.ty));
  }
  if (interaction?.type === "move") {
    const { offset, baseCells } = interaction;
    const dx = offset?.dx ?? 0;
    const dy = offset?.dy ?? 0;
    const display = new Map();
    for (const [key] of baseCells) {
      const [x, y] = key.split(",").map(Number);
      display.set(`${x + dx},${y + dy}`, zoneCodeAtBase(key));
    }
    return display;
  }

  const working = getWorkingSelection();
  const out = new Map();
  for (const key of working.cells.keys()) out.set(key, zoneCodeAtBase(key));
  return out;
}

function updateSelectionTabHover(event) {
  if (!state.isDrawing || state.tool !== "select" || state.selectInteraction?.type !== "move") {
    clearSelectionTabHover();
    return;
  }
  const pointed = document.elementFromPoint(event.clientX, event.clientY);
  const tab = pointed instanceof Element ? pointed.closest(".document-tab") : null;
  const targetId = tab?.dataset.documentId;
  if (!targetId || targetId === activeDocumentId) {
    clearSelectionTabHover();
    return;
  }
  const targetDocument = documents.get(targetId);
  if (!targetDocument || targetDocument.state.pendingSelectionEdit || targetDocument.state.pendingCrop) {
    clearSelectionTabHover();
    if (targetDocument) setMessage("確定待ちの操作があるタブへは移動できません");
    return;
  }

  selectionTabHoverPoint = { clientX: event.clientX, clientY: event.clientY };
  if (selectionTabHoverId === targetId) return;
  clearSelectionTabHover();
  selectionTabHoverId = targetId;
  selectionTabHoverPoint = { clientX: event.clientX, clientY: event.clientY };
  tab.classList.add("drag-hover");
  selectionTabHoverTimer = setTimeout(() => {
    const point = selectionTabHoverPoint;
    if (!point || selectionTabHoverId !== targetId) return;
    switchSelectionDragToDocument(targetId, point);
  }, DOCUMENT_TAB_HOVER_DELAY);
}

function switchSelectionDragToDocument(targetId, pointer) {
  const targetDocument = documents.get(targetId);
  const displayed = getDisplayedSelectionCells();
  if (!targetDocument || !displayed?.size || targetId === activeDocumentId) {
    clearSelectionTabHover();
    return;
  }

  const sourcePoint = canvasPoint(pointer);
  const relativeEntries = [...displayed.entries()].map(([key, code]) => {
    const [x, y] = key.split(",").map(Number);
    return { dx: x - sourcePoint.x, dy: y - sourcePoint.y, code };
  });
  if (!crossTabSelectionDrag) {
    const sourceDocument = getActiveDocument();
    if (!sourceDocument || !state.selection?.cells.size) return;
    crossTabSelectionDrag = {
      sourceDocumentId: sourceDocument.id,
      sourceTitle: sourceDocument.title,
      sourceCells: new Map(state.selection.cells),
    };
  } else if (activeDocumentId !== crossTabSelectionDrag.sourceDocumentId) {
    state.selection = null;
    state.pendingSelectionEdit = null;
  }

  state.selectInteraction = null;
  state.isDrawing = false;
  clearSelectionTabHover();
  activateDocument(targetId);
  if (state.activeLayer !== "biome") setActiveLayer("biome");
  state.tool = "select";
  syncToolUi();

  const targetPoint = canvasPoint(pointer);
  const baseCells = new Map();
  for (const entry of relativeEntries) {
    baseCells.set(`${targetPoint.x + entry.dx},${targetPoint.y + entry.dy}`, entry.code);
  }
  state.selection = {
    cells: baseCells,
    entries: entriesFromCells(baseCells),
  };
  state.pendingSelectionEdit = null;
  state.selectInteraction = {
    type: "move",
    grab: targetPoint,
    offset: { dx: 0, dy: 0 },
    baseCells,
    baseEntries: entriesFromCells(baseCells),
  };
  state.isDrawing = true;
  renderGuide();
  setMessage(`「${targetDocument.title}」へ切り替えました。そのまま配置してください`);
}

function finishCrossTabSelectionDrag() {
  if (!crossTabSelectionDrag || activeDocumentId === crossTabSelectionDrag.sourceDocumentId) return false;
  const cells = getDisplayedSelectionCells();
  if (!cells?.size) return false;
  state.pendingSelectionEdit = {
    cells: new Map(cells),
    entries: entriesFromCells(cells),
    crossTabTransfer: crossTabSelectionDrag,
  };
  crossTabSelectionDrag = null;
  state.selectInteraction = null;
  state.isDrawing = false;
  state.lastCell = null;
  syncSelectionConfirmUi();
  renderGuide();
  setMessage("別タブへの移動を確認: ○で確定、×でキャンセル");
  return true;
}

function renderSelectionBox() {
  if (!state.selection || state.selectInteraction?.type === "lasso") return;
  const geometry = getSelectionBoxGeometry();
  if (!geometry) return;

  const step = state.zoom;
  guideCtx.save();
  guideCtx.strokeStyle = "rgba(100, 180, 255, 0.95)";
  guideCtx.fillStyle = "rgba(255, 255, 255, 0.95)";
  guideCtx.lineWidth = 1.5;
  guideCtx.beginPath();
  guideCtx.moveTo(geometry.corners[0].x * step, geometry.corners[0].y * step);
  for (const corner of geometry.corners.slice(1)) {
    guideCtx.lineTo(corner.x * step, corner.y * step);
  }
  guideCtx.closePath();
  guideCtx.stroke();

  const handleSize = Math.max(7, step * 0.4);
  const drawHandle = (handle) => {
    const hx = handle.x * step;
    const hy = handle.y * step;
    guideCtx.fillRect(hx - handleSize / 2, hy - handleSize / 2, handleSize, handleSize);
    guideCtx.strokeRect(hx - handleSize / 2 + 0.5, hy - handleSize / 2 + 0.5, handleSize - 1, handleSize - 1);
  };
  for (const corner of geometry.corners) drawHandle(corner);
  for (const edge of geometry.edges) drawHandle(edge);
  guideCtx.restore();
}

function renderSelection() {
  if (state.selectInteraction?.type === "lasso" && state.selectInteraction.points.length >= 2) {
    guideCtx.save();
    guideCtx.scale(state.zoom, state.zoom);
    guideCtx.strokeStyle = "rgba(100, 180, 255, 0.95)";
    guideCtx.lineWidth = Math.max(1, 2 / state.zoom);
    guideCtx.lineCap = "round";
    guideCtx.lineJoin = "round";
    guideCtx.setLineDash([4, 3]);
    guideCtx.beginPath();
    const first = state.selectInteraction.points[0];
    guideCtx.moveTo(first.x + 0.5, first.y + 0.5);
    for (const point of state.selectInteraction.points.slice(1)) {
      guideCtx.lineTo(point.x + 0.5, point.y + 0.5);
    }
    guideCtx.stroke();
    guideCtx.restore();
  }

  const cells = getDisplayedSelectionCells();
  if (!cells?.size) return;

  guideCtx.save();
  guideCtx.imageSmoothingEnabled = false;
  const step = state.zoom;
  const transforming = isSelectionTransforming();

  if (transforming && state.selection && !state.pendingSelectionEdit?.crossTabTransfer) {
    for (const key of state.selection.cells.keys()) {
      if (cells.has(key)) continue;
      const [x, y] = key.split(",").map(Number);
      if (x < 0 || y < 0 || x >= state.width || y >= state.height) continue;
      guideCtx.fillStyle = "rgba(18, 22, 30, 0.72)";
      guideCtx.fillRect(x * step, y * step, step, step);
    }
    for (const [key, code] of cells) {
      const [x, y] = key.split(",").map(Number);
      if (x < 0 || y < 0 || x >= state.width || y >= state.height) continue;
      const biome = biomeByCode.get(code) ?? biomeByCode.get("OCN");
      guideCtx.fillStyle = biome.color;
      guideCtx.fillRect(x * step, y * step, step, step);
    }
  }

  guideCtx.fillStyle = "rgba(100, 180, 255, 0.28)";
  guideCtx.strokeStyle = "rgba(100, 180, 255, 0.95)";
  guideCtx.lineWidth = 1;
  for (const key of cells.keys()) {
    const [x, y] = key.split(",").map(Number);
    if (x < 0 || y < 0 || x >= state.width || y >= state.height) continue;
    const px = x * step;
    const py = y * step;
    guideCtx.fillRect(px, py, step, step);
    if (step > 1) {
      guideCtx.strokeRect(px + 0.5, py + 0.5, step - 1, step - 1);
    }
  }
  guideCtx.restore();
  renderSelectionBox();
}

function snapshotOfLayer(layer) {
  if (layer === "zone") {
    ensureZoneGrid();
    return state.zoneGrid.map((row) => row.join("")).join("\n");
  }
  if (layer === "tier") {
    ensureTierGrid();
    return state.tierGrid.map((row) => row.join("")).join("\n");
  }
  if (layer === "story") {
    ensureStoryGrid();
    return state.storyGrid.map((row) => row.join("")).join("\n");
  }
  sanitizeStateGrid();
  return state.grid.map((row) => row.join("")).join("\n");
}

// 3文字コードの行文字列を現在の寸法のグリッドへ戻す。寸法不一致なら null。
function gridFromSnapshot(snapshot) {
  const grid = snapshot.split("\n").map((row) => {
    const cells = [];
    for (let i = 0; i < row.length; i += 3) cells.push(row.slice(i, i + 3));
    return cells;
  });
  if (grid.length !== state.height || (grid[0]?.length ?? 0) !== state.width) return null;
  return grid;
}

function restoreLayerSnapshot(layer, snapshot) {
  if (layer === "zone" || layer === "tier" || layer === "story") {
    const grid = gridFromSnapshot(snapshot);
    if (!grid) return false;
    if (layer === "zone") state.zoneGrid = grid;
    else if (layer === "tier") state.tierGrid = grid;
    else state.storyGrid = grid;
    if (state.activeLayer !== layer) setActiveLayer(layer);
    else render();
    return true;
  }
  return restoreSnapshot(snapshot);
}

function pushUndo() {
  state.undoStack.push({ layer: state.activeLayer, snapshot: snapshotOfLayer(state.activeLayer) });
  if (state.undoStack.length > 80) state.undoStack.shift();
  state.redoStack.length = 0;
}

function zoneSnapshotString() {
  ensureZoneGrid();
  return state.zoneGrid.map((row) => row.join("")).join("\n");
}

function applyZoneSnapshotString(snapshot) {
  const rows = snapshot.split("\n");
  const grid = rows.map((row) => {
    const cells = [];
    for (let i = 0; i < row.length; i += 3) cells.push(row.slice(i, i + 3));
    return cells;
  });
  if (grid.length !== state.height || (grid[0]?.length ?? 0) !== state.width) return false;
  state.zoneGrid = grid;
  return true;
}

// レイヤー1操作がレイヤー2も変える場合(投げ縄移動など)に両レイヤーを1手で戻せるようにする。
function pushUndoBiomeAndZone() {
  state.undoStack.push({
    layer: "biome",
    snapshot: snapshotOfLayer("biome"),
    zoneSnapshot: zoneSnapshotString(),
  });
  if (state.undoStack.length > 80) state.undoStack.shift();
  state.redoStack.length = 0;
}

function snapshotGrid() {
  sanitizeStateGrid();
  return state.grid.map((row) => row.join("")).join("\n");
}

function restoreSnapshot(snapshot) {
  const previousScrollLeft = wrap.scrollLeft;
  const previousScrollTop = wrap.scrollTop;
  const rows = snapshot.split("\n");
  let geometry = detectMapGeometry(rows);
  let normalizedRows = geometry ? normalizeRows(rows, { geometry }) : null;
  if (!normalizedRows) {
    const recovered = tryRecoverMixedRows(rows, {
      width: state.width,
      height: rows.length,
    });
    if (!recovered) return false;
    geometry = recovered.geometry;
    normalizedRows = recovered.rows;
  }
  state.width = geometry.width;
  state.height = geometry.height;
  state.grid = rowsToGrid(normalizedRows);
  sanitizeStateGrid();
  ensureZoneGrid();
  clearSelection();
  resizeCanvases(false);
  wrap.scrollLeft = previousScrollLeft;
  wrap.scrollTop = previousScrollTop;
  if (state.activeLayer !== "biome") setActiveLayer("biome");
  else render();
  return true;
}

function undo() {
  if (!state.undoStack.length) return;
  const previous = state.undoStack.pop();
  const hasZone = previous.zoneSnapshot != null;
  const current = {
    layer: previous.layer,
    snapshot: snapshotOfLayer(previous.layer),
    ...(hasZone ? { zoneSnapshot: zoneSnapshotString() } : {}),
  };
  if (!restoreLayerSnapshot(previous.layer, previous.snapshot)) {
    state.undoStack.push(previous);
    setMessage("Undo に失敗しました（スナップショットを復元できません）");
    return;
  }
  if (hasZone && applyZoneSnapshotString(previous.zoneSnapshot)) render();
  state.redoStack.push(current);
  flushAutosave();
}

function redo() {
  if (!state.redoStack.length) return;
  const next = state.redoStack.pop();
  const hasZone = next.zoneSnapshot != null;
  const current = {
    layer: next.layer,
    snapshot: snapshotOfLayer(next.layer),
    ...(hasZone ? { zoneSnapshot: zoneSnapshotString() } : {}),
  };
  if (!restoreLayerSnapshot(next.layer, next.snapshot)) {
    state.redoStack.push(next);
    setMessage("Redo に失敗しました（スナップショットを復元できません）");
    return;
  }
  if (hasZone && applyZoneSnapshotString(next.zoneSnapshot)) render();
  state.undoStack.push(current);
  flushAutosave();
}

function canPaint(x, y) {
  if (x < 0 || y < 0 || x >= state.width || y >= state.height) return false;
  if (isTierLayer()) {
    if (isTierWaterCell(x, y)) return false;
    return !state.tierMask.has(state.tierGrid[y]?.[x]);
  }
  if (isZoneLayer()) {
    if (isWaterCell(x, y)) return false; // 地理圏は水域(海)には塗れない
    if (state.zoneMask.has(state.zoneGrid[y]?.[x])) return false; // マスクした地理圏は塗り替え不可
    // バイオーム限定塗り: フィルタ指定時は、その biome のセルにのみ塗れる
    if (state.zoneBiomeFilter && state.grid[y][x] !== state.zoneBiomeFilter) return false;
    return true;
  }
  if (isStoryLayer()) {
    if (isWaterCell(x, y)) return false; // ストーリーも水域(海)には塗れない(story-layer-spec.md §3)
    if (state.storyMask.has(state.storyGrid[y]?.[x])) return false; // マスクした章は塗り替え不可
    return true;
  }
  return !state.mask.has(state.grid[y][x]);
}

function isOptionPickActive(event) {
  return Boolean(event?.altKey || state.optionKeyHeld);
}

function pickBiomeAt(x, y) {
  if (x < 0 || y < 0 || x >= state.width || y >= state.height) return;
  const code = activeGrid()[y][x];
  if (isOverlayLayer() && !activeByCode().has(code)) return; // 未塗り/海はスポイト不可
  setSelectedCode(code);
  syncPaletteState();
  render();
}

function syncCanvasCursor() {
  if (state.replacePreviewActive) {
    canvas.style.cursor = "";
    hideBrushCursor();
    return;
  }
  if (state.draggingLabel) {
    canvas.style.cursor = "grabbing";
    hideBrushCursor();
    return;
  }
  // レイヤー3でタグの上に乗っているときは掴めることを示す
  if (state.lastCanvasPoint && findCityLabelAt(state.lastCanvasPoint) >= 0) {
    canvas.style.cursor = "grab";
    hideBrushCursor();
    return;
  }
  if (state.optionKeyHeld) {
    canvas.style.cursor = EYEDROPPER_CURSOR;
    hideBrushCursor();
    return;
  }
  const isPaint = state.tool === "paint" || (isOverlayLayer() && state.tool === "zone-erase");
  if (isPaint && state.brushSize > 1) {
    canvas.style.cursor = "none";
  } else if (state.tool === "select") {
    const interaction = state.selectInteraction?.type;
    if (interaction === "move" || interaction === "rotate" || interaction === "scale") {
      canvas.style.cursor = "grabbing";
    } else {
      const hit = hitSelectionHandle(state.lastCanvasPointFloat);
      if (hit?.type === "rotate") canvas.style.cursor = "grab";
      else if (hit?.type === "scale-corner") {
        canvas.style.cursor = hit.id === "tl" || hit.id === "br" ? "nwse-resize" : "nesw-resize";
      } else if (hit?.type === "scale-edge") {
        canvas.style.cursor = hit.id === "l" || hit.id === "r" ? "ew-resize" : "ns-resize";
      } else if (state.lastCanvasPoint && isDisplayedCellSelected(state.lastCanvasPoint.x, state.lastCanvasPoint.y)) {
        canvas.style.cursor = "grab";
      } else {
        canvas.style.cursor = "crosshair";
      }
    }
  } else if (state.tool === "crop") {
    canvas.style.cursor = "crosshair";
  } else {
    canvas.style.cursor = "";
  }
  if (state.lastCanvasPoint) updateBrushCursor(state.lastCanvasPoint);
  else hideBrushCursor();
}

function syncToolUi() {
  for (const input of els.toolField.querySelectorAll('input[name="tool"]')) {
    input.checked = input.value === state.tool;
  }
  syncCanvasCursor();
  renderGuide();
}

function syncBrushSizeUi() {
  for (const button of els.brushSizeField.querySelectorAll("[data-brush-size]")) {
    button.classList.toggle("active", Number(button.dataset.brushSize) === state.brushSize);
    button.disabled = false;
  }

  syncCanvasCursor();
  updateInfo();
  renderGuide();
}

function hideBrushCursor() {
  brushCursor.hidden = true;
}

function updateBrushCursor(point) {
  if (state.replacePreviewActive) {
    hideBrushCursor();
    return;
  }
  const isBrushTool = state.tool === "paint" || (isOverlayLayer() && state.tool === "zone-erase");
  if (state.optionKeyHeld || !isBrushTool || state.brushSize === 1) {
    hideBrushCursor();
    return;
  }

  const shape = getBrushShape(state.brushSize);
  if (state.brushSize === 4) {
    const origin = brushOrigin(point.x, point.y, shape);
    const left = CANVAS_INSET + origin.x * state.zoom;
    const top = CANVAS_INSET + origin.y * state.zoom;
    const size = shape.width * state.zoom;
    brushCursor.hidden = false;
    brushCursor.style.width = `${size}px`;
    brushCursor.style.height = `${size}px`;
    brushCursor.style.left = `${left}px`;
    brushCursor.style.top = `${top}px`;
    return;
  }

  hideBrushCursor();
  if (isBrushTool && state.brushSize > 4) {
    renderGuide();
  }
}

function renderBrushCursor() {
  const isBrushTool = state.tool === "paint" || (isOverlayLayer() && state.tool === "zone-erase");
  if (!state.lastCanvasPoint || state.replacePreviewActive || state.optionKeyHeld || !isBrushTool) {
    return;
  }
  if (state.brushSize <= 4) return;

  drawGuideCells(brushPaintCells(state.lastCanvasPoint.x, state.lastCanvasPoint.y, state.brushSize));
}

// ガイドキャンバスへセル集合を白半透明で描く(ブラシ・スタンプの予告表示)。
function drawGuideCells(cells) {
  if (!cells.length) return;
  guideCtx.save();
  guideCtx.imageSmoothingEnabled = false;
  const step = state.zoom;
  guideCtx.fillStyle = "rgba(255, 255, 255, 0.22)";
  guideCtx.strokeStyle = "rgba(255, 255, 255, 0.95)";
  guideCtx.lineWidth = 1;
  for (const { x, y } of cells) {
    const px = x * step;
    const py = y * step;
    guideCtx.fillRect(px, py, step, step);
    if (step > 1) {
      guideCtx.strokeRect(px + 0.5, py + 0.5, step - 1, step - 1);
    }
  }
  guideCtx.restore();
}

function paintCell(cx, cy, code = getSelectedCode()) {
  const grid = activeGrid();
  for (const { x, y } of brushPaintCells(cx, cy, state.brushSize)) {
    if (!canPaint(x, y)) continue;
    const changed = grid[y][x] !== code;
    grid[y][x] = code;
    // レイヤー1で水域にしたセルはレイヤー2・4を未塗りに戻す(zone-layer-spec.md §5)。
    // 棚氷(ISH)など陸扱いの海洋ファミリーは塗りを保持する。
    if (!isOverlayLayer() && isZoneWaterCode(code)) {
      if (state.zoneGrid?.[y]) state.zoneGrid[y][x] = ZONE_UNPAINTED;
      if (state.storyGrid?.[y]) state.storyGrid[y][x] = STORY_UNPAINTED;
    }
    if (changed) queueMapCellRender(x, y);
  }
  if (isZoneLayer()) invalidateCoverageIfShown();
}

// 編集で被覆結果が古くなったら破棄(赤オーバーレイを消し「再チェック」を促す)。安価にガード。
function invalidateCoverageIfShown() {
  if (!state.coverage.dead.length && !state.coverage.unpainted.length && !state.coverage.showDead) return;
  state.coverage.dead = [];
  state.coverage.unpainted = [];
  state.coverage.showDead = false;
  if (els.coverageShowToggle) els.coverageShowToggle.checked = false;
  if (els.coverageFixBtn) els.coverageFixBtn.disabled = true;
  if (els.coverageResult) els.coverageResult.innerHTML = '<div class="cov-sub">編集しました。再チェックしてください。</div>';
}

function linePaint(a, b, code = getSelectedCode()) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const steps = Math.max(Math.abs(dx), Math.abs(dy), 1);
  for (let i = 0; i <= steps; i++) {
    const x = Math.round(a.x + (dx * i) / steps);
    const y = Math.round(a.y + (dy * i) / steps);
    paintCell(x, y, code);
  }
}

// レイヤー2・3 共通のブラシ型消しゴム(対象はアクティブレイヤーのグリッド)。
function eraseZoneBrush(cx, cy) {
  const grid = activeGrid();
  const empty = activeUnpaintedCode();
  if (!empty) return 0;
  const cells = brushPaintCells(cx, cy, state.brushSize);
  const changed = cells.filter(({ x, y }) => canPaint(x, y) && grid[y]?.[x] !== empty);
  const erased = eraseZoneCells(grid, cells, (x, y) => canPaint(x, y), empty);
  if (erased > 0) {
    for (const { x, y } of changed) queueMapCellRender(x, y);
    invalidateCoverageIfShown();
  }
  return erased;
}

function lineEraseZone(a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const steps = Math.max(Math.abs(dx), Math.abs(dy), 1);
  for (let i = 0; i <= steps; i++) {
    eraseZoneBrush(Math.round(a.x + (dx * i) / steps), Math.round(a.y + (dy * i) / steps));
  }
  render();
}

function magicEraseZone(x, y) {
  const empty = activeUnpaintedCode();
  if (!empty) return 0;
  const erased = eraseConnectedZone(
    activeGrid(),
    x,
    y,
    (px, py) => canPaint(px, py),
    empty,
  );
  if (erased > 0) {
    invalidateCoverageIfShown();
    render();
    setMessage(
      isTierLayer()
        ? `接続する同ティアを ${erased} マス消去しました`
        : isStoryLayer()
          ? `接続する同章のストーリーリージョンを ${erased} マス消去しました`
          : `接続する同色の地理圏を ${erased} マス消去しました`,
    );
    scheduleAutosave();
  }
  return erased;
}

function floodFillBiomeLayer(x, y) {
  if (!canPaint(x, y)) return;
  const from = state.grid[y][x];
  const to = getSelectedCode();
  if (from === to) return;
  pushUndo();
  const grid = state.grid;
  const queue = [{ x, y }];
  const seen = new Set();
  while (queue.length) {
    const point = queue.pop();
    const key = `${point.x},${point.y}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (point.x < 0 || point.y < 0 || point.x >= state.width || point.y >= state.height) continue;
    if (grid[point.y][point.x] !== from || !canPaint(point.x, point.y)) continue;
    grid[point.y][point.x] = to;
    if (isZoneWaterCode(to)) {
      if (state.zoneGrid?.[point.y]) state.zoneGrid[point.y][point.x] = ZONE_UNPAINTED;
      if (state.storyGrid?.[point.y]) state.storyGrid[point.y][point.x] = STORY_UNPAINTED;
    }
    queue.push({ x: point.x + 1, y: point.y });
    queue.push({ x: point.x - 1, y: point.y });
    queue.push({ x: point.x, y: point.y + 1 });
    queue.push({ x: point.x, y: point.y - 1 });
  }
  render();
}

function buildBiomeMaskFrom(x, y, biomeAtClick) {
  const biomeLayer = state.grid;
  const mask = new Set();
  const queue = [{ x, y }];
  const seen = new Set();
  while (queue.length) {
    const point = queue.pop();
    const key = `${point.x},${point.y}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const px = point.x;
    const py = point.y;
    if (px < 0 || py < 0 || px >= state.width || py >= state.height) continue;
    if (biomeLayer[py][px] !== biomeAtClick) continue;
    if (!canPaint(px, py)) continue;
    mask.add(key);
    queue.push({ x: px + 1, y: py }, { x: px - 1, y: py }, { x: px, y: py + 1 }, { x: px, y: py - 1 });
  }
  return mask;
}

// レイヤー2(地理圏)・レイヤー4(ストーリー)共通の塗りつぶし。同一バイオームで
// 連結する範囲だけを塗り替える(バイオーム境界=地理的な塗り分け境界という前提)。
function floodFillOverlayLayer(x, y) {
  if (!canPaint(x, y)) return;
  const biomeAtClick = state.grid[y][x];
  const from = activeGrid()[y][x];
  const to = getSelectedCode();
  if (from === to) return;
  const biomeMask = buildBiomeMaskFrom(x, y, biomeAtClick);
  pushUndo();
  // pushUndo() は ensureZoneGrid()/ensureStoryGrid() 経由でグリッド配列を新しいものに
  // 差し替えるため、書き込み用の参照は必ず pushUndo() の「後」に取る(tier実装時の既知の落とし穴)。
  const grid = activeGrid();
  const queue = [{ x, y }];
  const seen = new Set();
  while (queue.length) {
    const point = queue.pop();
    const key = `${point.x},${point.y}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const px = point.x;
    const py = point.y;
    if (px < 0 || py < 0 || px >= state.width || py >= state.height) continue;
    if (!biomeMask.has(key)) continue;
    if (grid[py][px] !== from) continue;
    grid[py][px] = to;
    queue.push({ x: px + 1, y: py }, { x: px - 1, y: py }, { x: px, y: py + 1 }, { x: px, y: py - 1 });
  }
  invalidateCoverageIfShown();
  scheduleAutosave();
  render();
}

function floodFillTierLayer(x, y) {
  if (!canPaint(x, y)) return;
  const from = state.tierGrid[y][x];
  const to = getSelectedCode();
  if (from === to) return;
  pushUndo();
  const grid = state.tierGrid;
  const queue = [{ x, y }];
  const seen = new Set();
  while (queue.length) {
    const point = queue.pop();
    const key = `${point.x},${point.y}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (point.x < 0 || point.y < 0 || point.x >= state.width || point.y >= state.height) continue;
    if (grid[point.y][point.x] !== from || !canPaint(point.x, point.y)) continue;
    grid[point.y][point.x] = to;
    queue.push({ x: point.x + 1, y: point.y });
    queue.push({ x: point.x - 1, y: point.y });
    queue.push({ x: point.x, y: point.y + 1 });
    queue.push({ x: point.x, y: point.y - 1 });
  }
  render();
}

function floodFill(x, y) {
  if (state.activeLayer === "zone" || state.activeLayer === "story") {
    floodFillOverlayLayer(x, y);
    return;
  }
  if (state.activeLayer === "tier") {
    floodFillTierLayer(x, y);
    return;
  }
  floodFillBiomeLayer(x, y);
}

function canvasPoint(event) {
  const rect = canvas.getBoundingClientRect();
  const x = Math.floor((event.clientX - rect.left) / state.zoom);
  const y = Math.floor((event.clientY - rect.top) / state.zoom);
  return { x, y };
}

function canvasPointFloat(event) {
  const rect = canvas.getBoundingClientRect();
  return {
    x: (event.clientX - rect.left) / state.zoom,
    y: (event.clientY - rect.top) / state.zoom,
  };
}

function getSelectionTransform() {
  if (!state.selection) return { dx: 0, dy: 0, angle: 0, center: null, scale: null };
  if (state.selectInteraction?.type === "move") {
    return {
      dx: state.selectInteraction.offset.dx,
      dy: state.selectInteraction.offset.dy,
      angle: 0,
      center: null,
      scale: null,
    };
  }
  if (state.selectInteraction?.type === "rotate") {
    return {
      dx: 0,
      dy: 0,
      angle: state.selectInteraction.angle,
      center: state.selectInteraction.center,
      scale: null,
    };
  }
  if (state.selectInteraction?.type === "scale") {
    return {
      dx: 0,
      dy: 0,
      angle: 0,
      center: null,
      scale: state.selectInteraction.scale,
    };
  }
  return { dx: 0, dy: 0, angle: 0, center: null, scale: null };
}

function getSelectionBoxGeometry() {
  if (!state.selection) return null;
  const rotateOutset = Math.max(0.55, 10 / state.zoom);

  if (state.selectInteraction?.type === "scale") {
    const bounds = selectionBounds(scaledDisplayCells(state.selectInteraction))
      || state.selectInteraction.baseBounds;
    if (!bounds) return null;
    return getSelectionBoxHandles(bounds, 0, rotateOutset);
  }

  if (state.selectInteraction?.type === "rotate") {
    const { baseEntries, center, angle } = state.selectInteraction;
    const bounds = selectionBounds(cellsFromEntries(baseEntries));
    if (!bounds || !center) return null;
    return getSelectionBoxHandles(
      { ...bounds, cx: center.cx, cy: center.cy },
      angle,
      rotateOutset,
    );
  }

  const cells = getDisplayedSelectionCells();
  const bounds = selectionBounds(cells);
  if (!bounds) return null;
  return getSelectionBoxHandles(bounds, 0, rotateOutset);
}

function hitSelectionHandle(pointF) {
  if (!pointF || !state.selection || state.selectInteraction?.type === "lasso") return null;
  const geometry = getSelectionBoxGeometry();
  if (!geometry) return null;

  const scaleRadius = Math.max(0.45, 7 / state.zoom);
  const rotateInner = Math.max(0.35, 5 / state.zoom);
  const rotateOuter = Math.max(0.7, 12 / state.zoom);

  const rotateId = hitRotateHandleOutside(
    pointF.x,
    pointF.y,
    geometry.corners,
    geometry.rotateHandles,
    rotateInner,
    rotateOuter,
  );
  if (rotateId) return { type: "rotate", id: rotateId };

  const cornerId = hitHandlePoint(pointF.x, pointF.y, geometry.corners, scaleRadius);
  if (cornerId) return { type: "scale-corner", id: cornerId };

  const edgeId = hitHandlePoint(pointF.x, pointF.y, geometry.edges, scaleRadius);
  if (edgeId) return { type: "scale-edge", id: edgeId };

  return null;
}

function commitSelectionRotate(angle, center) {
  if (!state.selection || angle === 0 || !center) return;

  pushUndo();
  const result = applySelectionRotate(
    state.grid,
    state.selection.cells,
    center.cx,
    center.cy,
    angle,
    mapDims(),
    (x, y) => canPaint(x, y),
  );
  state.grid = result.grid;
  state.selection.cells = result.cells;
  state.selection.entries = entriesFromCells(result.cells);
  render();
  const parts = [`回転: ${result.moved} マス`];
  if (result.gapFilled > 0) parts.push(`隙間 ${result.gapFilled} マスを周囲で補完`);
  if (result.sourceFilled > 0) parts.push(`元位置 ${result.sourceFilled} マスを周囲で補完`);
  if (result.stayed > 0) parts.push(`${result.stayed} マスは移動不可`);
  setMessage(parts.join("、"));
}

function commitSelectionScale(scale) {
  if (!state.selection || !scale) return;
  if (scale.scaleX === 1 && scale.scaleY === 1) return;

  pushUndo();
  const result = applySelectionScale(
    state.grid,
    state.selection.cells,
    scale.anchorX,
    scale.anchorY,
    scale.scaleX,
    scale.scaleY,
    mapDims(),
    (x, y) => canPaint(x, y),
  );
  state.grid = result.grid;
  state.selection.cells = result.cells;
  state.selection.entries = entriesFromCells(result.cells);
  render();
  const parts = [`変形: ${result.moved} マス`];
  if (result.gapFilled > 0) parts.push(`隙間 ${result.gapFilled} マスを周囲で補完`);
  if (result.sourceFilled > 0) parts.push(`元位置 ${result.sourceFilled} マスを周囲で補完`);
  if (result.stayed > 0) parts.push(`${result.stayed} マスは移動不可`);
  setMessage(parts.join("、"));
}

function parsePositiveInt(value) {
  const n = Math.round(Number(value));
  return Number.isFinite(n) && n >= 1 ? n : null;
}

function syncAspectLockButton() {
  if (!els.aspectLockBtn) return;
  els.aspectLockBtn.setAttribute("aria-pressed", state.aspectRatioLocked ? "true" : "false");
  els.aspectLockBtn.title = state.aspectRatioLocked ? "縦横比固定中（クリックで解除）" : "縦横比を固定";
  els.aspectLockBtn.setAttribute(
    "aria-label",
    state.aspectRatioLocked ? "縦横比ロック解除" : "縦横比ロック",
  );
}

function captureAspectRatioFromInputs() {
  const width = parsePositiveInt(els.canvasWidthInput.value) ?? state.width;
  const height = parsePositiveInt(els.canvasHeightInput.value) ?? state.height;
  state.aspectRatio = width / height;
}

function setAspectRatioLocked(locked) {
  state.aspectRatioLocked = locked;
  if (locked) captureAspectRatioFromInputs();
  syncAspectLockButton();
}

function syncLinkedSizeInput(source) {
  if (!state.aspectRatioLocked || state.aspectRatio <= 0) return;
  if (source === "width") {
    const width = parsePositiveInt(els.canvasWidthInput.value);
    if (!width) return;
    els.canvasHeightInput.value = String(Math.max(1, Math.round(width / state.aspectRatio)));
  } else {
    const height = parsePositiveInt(els.canvasHeightInput.value);
    if (!height) return;
    els.canvasWidthInput.value = String(Math.max(1, Math.round(height * state.aspectRatio)));
  }
}

function getCanvasSizeMode() {
  const selected = document.querySelector('input[name="canvasSizeMode"]:checked');
  return selected?.value === "canvas" ? "canvas" : "stretch";
}

const CANVAS_ANCHOR_LABELS = {
  "top-left": "左上",
  top: "上",
  "top-right": "右上",
  left: "左",
  center: "中央",
  right: "右",
  "bottom-left": "左下",
  bottom: "下",
  "bottom-right": "右下",
};

function getCanvasAnchor() {
  const value = document.querySelector('input[name="canvasAnchor"]:checked')?.value;
  return value in CANVAS_ANCHOR_LABELS ? value : "center";
}

function syncCanvasAnchorUi() {
  const enabled = getCanvasSizeMode() === "canvas";
  document.getElementById("canvasAnchorField")?.classList.toggle("disabled", !enabled);
  document.querySelectorAll('input[name="canvasAnchor"]').forEach((input) => {
    input.disabled = !enabled;
  });
}

function applyCanvasSize(rawWidth, rawHeight) {
  const width = parsePositiveInt(rawWidth);
  const height = parsePositiveInt(rawHeight);
  if (!width || !height) {
    setMessage("横・縦はそれぞれ 1 以上の整数を指定してください");
    return;
  }
  if (width === state.width && height === state.height) {
    setMessage(`サイズはすでに ${width}×${height} です`);
    return;
  }
  const mode = getCanvasSizeMode();
  const anchor = getCanvasAnchor();
  const modeLabel =
    mode === "canvas"
      ? `切り取り／海余白（起点: ${CANVAS_ANCHOR_LABELS[anchor]}）`
      : "伸縮（最近傍）";
  const ok = window.confirm(
    `マップサイズを ${state.width}×${state.height} → ${width}×${height} に変更します。\n方法: ${modeLabel}\nよろしいですか？`,
  );
  if (!ok) {
    setMessage("サイズ変更をキャンセルしました");
    updateInfo();
    return;
  }
  pushUndo();
  ensureZoneGrid(); // 変換前に zoneGrid を旧寸法へ揃える
  ensureTierGrid(); // レイヤー3も同様
  ensureStoryGrid(); // レイヤー4も同様
  if (mode === "canvas") {
    state.grid = resizeGridCanvas(state.grid, width, height, "DPO", anchor);
    state.zoneGrid = resizeGridCanvas(state.zoneGrid, width, height, ZONE_UNPAINTED, anchor);
    state.tierGrid = resizeGridCanvas(state.tierGrid, width, height, TIER_UNPAINTED, anchor);
    state.storyGrid = resizeGridCanvas(state.storyGrid, width, height, STORY_UNPAINTED, anchor);
  } else {
    state.grid = resizeGrid(state.grid, width, height, "DPO");
    state.zoneGrid = resizeGrid(state.zoneGrid, width, height, ZONE_UNPAINTED); // レイヤー2も同じ伸縮
    state.tierGrid = resizeGrid(state.tierGrid, width, height, TIER_UNPAINTED); // レイヤー3も同じ伸縮
    state.storyGrid = resizeGrid(state.storyGrid, width, height, STORY_UNPAINTED); // レイヤー4も同じ伸縮
  }
  state.width = width;
  state.height = height;
  ensureZoneGrid(); // 念のため整合(通常は不変)
  ensureTierGrid();
  ensureStoryGrid();
  if (state.aspectRatioLocked) state.aspectRatio = width / height;
  clearSelection();
  resizeCanvases();
  render();
  setMessage(
    mode === "canvas"
      ? `サイズを ${width}×${height} に変更しました（切り取り／海余白・起点: ${CANVAS_ANCHOR_LABELS[anchor]}）`
      : `サイズを ${width}×${height} に変更しました（伸縮）`,
  );
}

function biomesGroupedByColorFamily() {
  const familyOrder = Object.keys(COLOR_FAMILIES);
  const grouped = new Map(familyOrder.map((key) => [key, []]));
  for (const biome of BIOMES) {
    if (!grouped.has(biome.colorFamily)) grouped.set(biome.colorFamily, []);
    grouped.get(biome.colorFamily).push(biome);
  }
  for (const biomes of grouped.values()) {
    biomes.sort((a, b) => a.elevation - b.elevation);
  }
  return familyOrder
    .filter((key) => grouped.get(key).length > 0)
    .map((key) => ({
      key,
      label: COLOR_FAMILIES[key].jp,
      biomes: grouped.get(key),
    }));
}

function biomeTooltip(biome) {
  const parts = [];
  if (typeof biome.elevation === "number") parts.push(`標高 ${biome.elevation}m`);
  if (typeof biome.surfaceElevation === "number" && typeof biome.bedElevation === "number") {
    parts.push(`氷表 ${biome.surfaceElevation}m / 氷底 ${biome.bedElevation}m`);
    if (typeof biome.iceThickness === "number") parts.push(`氷厚 ${biome.iceThickness}m`);
  }
  const head = `${biome.jp}(${biome.code})`;
  return parts.length ? `${head}｜${parts.join("｜")}` : head;
}

function createPaletteRow(biome) {
  const row = document.createElement("div");
  row.className = "palette-row";
  row.dataset.code = biome.code;
  row.title = biomeTooltip(biome);
  const elev = typeof biome.elevation === "number"
    ? `<span class="biome-elev">${biome.elevation}m</span>`
    : "";
  row.innerHTML = `
    <input class="highlight-toggle" type="checkbox" title="ハイライト">
    <input class="mask-toggle" type="checkbox" title="マスク">
    <span class="swatch" style="background:${biome.color}"></span>
    <span class="biome-name">
      <strong>${biome.jp}</strong>
      <span class="biome-meta">${biome.code}</span>
      ${elev}
    </span>
  `;
  row.addEventListener("click", (event) => {
    if (event.target.matches("input")) return;
    state.selectedCode = biome.code;
    syncPaletteState();
    render();
  });
  row.querySelector(".highlight-toggle").addEventListener("change", (event) => {
    if (event.target.checked) state.highlight.add(biome.code);
    else state.highlight.delete(biome.code);
    render();
  });
  row.querySelector(".mask-toggle").addEventListener("change", (event) => {
    if (event.target.checked) state.mask.add(biome.code);
    else state.mask.delete(biome.code);
    syncPaletteState();
    scheduleAutosave();
  });
  return row;
}

function createZoneRow(zone) {
  const row = document.createElement("div");
  row.className = "palette-row zone-row";
  row.dataset.code = zone.code;
  row.innerHTML = `
    <input class="mask-toggle" type="checkbox" title="マスク">
    <span class="swatch" style="background:${zone.color}"></span>
    <span class="biome-name">
      <strong>${zone.jp}</strong>
      <span class="biome-meta">${zone.code}</span>
    </span>
  `;
  row.addEventListener("click", (event) => {
    if (event.target.matches("input")) return;
    state.selectedZoneCode = zone.code;
    syncPaletteState();
    render();
  });
  row.querySelector(".mask-toggle").addEventListener("change", (event) => {
    if (event.target.checked) state.zoneMask.add(zone.code);
    else state.zoneMask.delete(zone.code);
    syncPaletteState();
    scheduleAutosave();
  });
  return row;
}

// レイヤー3のパレット行(構造はレイヤー2と同じ。選択先とマスク集合だけが違う)。
function createTierRow(tier) {
  const row = document.createElement("div");
  row.className = "palette-row zone-row";
  row.dataset.code = tier.code;
  row.innerHTML = `
    <input class="mask-toggle" type="checkbox" title="マスク">
    <span class="swatch" style="background:${tier.color}"></span>
    <span class="biome-name">
      <strong>${tier.jp}</strong>
      <span class="biome-meta">${tier.code}</span>
    </span>
  `;
  row.addEventListener("click", (event) => {
    if (event.target.matches("input")) return;
    state.selectedTierCode = tier.code;
    syncPaletteState();
    syncBrushSizeUi();
    render();
  });
  row.querySelector(".mask-toggle").addEventListener("change", (event) => {
    if (event.target.checked) state.tierMask.add(tier.code);
    else state.tierMask.delete(tier.code);
    syncPaletteState();
    scheduleAutosave();
  });
  return row;
}

// レイヤー4のパレット行(構造はレイヤー2と同じ。選択先とマスク集合だけが違う)。
function createStoryRow(story) {
  const row = document.createElement("div");
  row.className = "palette-row zone-row";
  row.dataset.code = story.code;
  row.innerHTML = `
    <input class="mask-toggle" type="checkbox" title="マスク">
    <span class="swatch" style="background:${story.color}"></span>
    <span class="biome-name">
      <strong>${story.jp}</strong>
      <span class="biome-meta">${story.code}</span>
    </span>
  `;
  row.addEventListener("click", (event) => {
    if (event.target.matches("input")) return;
    state.selectedStoryCode = story.code;
    syncPaletteState();
    render();
  });
  row.querySelector(".mask-toggle").addEventListener("change", (event) => {
    if (event.target.checked) state.storyMask.add(story.code);
    else state.storyMask.delete(story.code);
    syncPaletteState();
    scheduleAutosave();
  });
  return row;
}

function zonesGroupedByGroup() {
  const groups = [];
  const byLabel = new Map();
  for (const zone of ZONES) {
    if (!byLabel.has(zone.group)) {
      const entry = { label: zone.group, zones: [] };
      byLabel.set(zone.group, entry);
      groups.push(entry);
    }
    byLabel.get(zone.group).zones.push(zone);
  }
  return groups;
}

function buildPalette() {
  els.paletteList.innerHTML = "";
  if (isTierLayer()) {
    const section = document.createElement("section");
    section.className = "palette-family";
    const title = document.createElement("h3");
    title.className = "palette-family-title";
    title.textContent = "区画ティア";
    section.appendChild(title);
    const rows = document.createElement("div");
    rows.className = "palette-family-rows";
    for (const tier of PARCEL_TIERS) rows.appendChild(createTierRow(tier));
    section.appendChild(rows);
    els.paletteList.appendChild(section);
  } else if (isStoryLayer()) {
    const section = document.createElement("section");
    section.className = "palette-family";
    const title = document.createElement("h3");
    title.className = "palette-family-title";
    title.textContent = "ストーリー章";
    section.appendChild(title);
    const rows = document.createElement("div");
    rows.className = "palette-family-rows";
    for (const story of STORY_CHAPTERS) rows.appendChild(createStoryRow(story));
    section.appendChild(rows);
    els.paletteList.appendChild(section);
  } else if (isZoneLayer()) {
    for (const group of zonesGroupedByGroup()) {
      const section = document.createElement("section");
      section.className = "palette-family";
      const title = document.createElement("h3");
      title.className = "palette-family-title";
      title.textContent = group.label;
      section.appendChild(title);
      const rows = document.createElement("div");
      rows.className = "palette-family-rows";
      for (const zone of group.zones) rows.appendChild(createZoneRow(zone));
      section.appendChild(rows);
      els.paletteList.appendChild(section);
    }
  } else {
    for (const group of biomesGroupedByColorFamily()) {
      const section = document.createElement("section");
      section.className = "palette-family";
      const title = document.createElement("h3");
      title.className = "palette-family-title";
      title.textContent = group.label;
      section.appendChild(title);
      const rows = document.createElement("div");
      rows.className = "palette-family-rows";
      for (const biome of group.biomes) rows.appendChild(createPaletteRow(biome));
      section.appendChild(rows);
      els.paletteList.appendChild(section);
    }
  }
  syncPaletteState();
}

function syncPaletteState() {
  const selected = getSelectedCode();
  const maskSet = activeMaskSet();
  for (const row of els.paletteList.querySelectorAll(".palette-row")) {
    const code = row.dataset.code;
    row.classList.toggle("selected", code === selected);
    row.classList.toggle("masked", maskSet.has(code));
    const highlightToggle = row.querySelector(".highlight-toggle");
    const maskToggle = row.querySelector(".mask-toggle");
    if (highlightToggle) highlightToggle.checked = state.highlight.has(code);
    if (maskToggle) maskToggle.checked = maskSet.has(code);
  }
}

const LAYER_HEADINGS = {
  biome: "バイオーム",
  zone: "地理圏(レイヤー2)",
  tier: "区画ティア(レイヤー3)",
  story: "ストーリー(レイヤー4)",
};
const LAYER_HINTS = {
  biome: "チェックONでハイライト。マスクONの色は塗り替え不可。",
  zone: "レイヤー1を淡色下敷きに、陸だけを地理圏で塗る。海は自動割当。マスクONの地理圏は塗り替え不可。",
  tier: "主要都市の周辺だけを大区画帯で塗る。通常のブラシ・塗りつぶし・消しゴムが使える。水系バイオームには塗れない。未塗り=通常の1px販売。",
  story: "STORYリージョンにするセルを章ごとの色で塗る。海には塗れない。未塗りのままでよい(全塗り必須ではない)。",
};

function updateLayerUi() {
  if (els.layerBiomeBtn) els.layerBiomeBtn.classList.toggle("active", state.activeLayer === "biome");
  if (els.layerZoneBtn) els.layerZoneBtn.classList.toggle("active", state.activeLayer === "zone");
  if (els.layerTierBtn) els.layerTierBtn.classList.toggle("active", state.activeLayer === "tier");
  if (els.layerStoryBtn) els.layerStoryBtn.classList.toggle("active", state.activeLayer === "story");
  if (els.paletteHeading) els.paletteHeading.textContent = LAYER_HEADINGS[state.activeLayer] ?? LAYER_HEADINGS.biome;
  if (els.paletteHint) {
    els.paletteHint.textContent = LAYER_HINTS[state.activeLayer] ?? LAYER_HINTS.biome;
  }
  if (els.coveragePanel) els.coveragePanel.hidden = !isZoneLayer();
  if (els.zoneTransRow) els.zoneTransRow.hidden = !isZoneLayer();
  if (els.zoneFilterRow) els.zoneFilterRow.hidden = !isZoneLayer();
  if (els.storyChapterRow) els.storyChapterRow.hidden = !isStoryLayer();
  if (els.storyChapterCountLabel) els.storyChapterCountLabel.textContent = String(STORY_CHAPTERS.length);
  if (els.tierCityLabelRow) els.tierCityLabelRow.hidden = !isTierLayer();
  for (const tool of els.toolField.querySelectorAll("[data-zone-tool]")) {
    tool.hidden = !isOverlayLayer();
  }
  if (!isZoneLayer() && state.coverage.showDead) {
    state.coverage.showDead = false;
    if (els.coverageShowToggle) els.coverageShowToggle.checked = false;
  }
}

function setActiveLayer(layer) {
  if (!LAYER_VALUES.has(layer)) return;
  if (layer !== "tier" && state.pickingLabelPoint) stopPickingLabelPoint();
  state.activeLayer = layer;
  if (layer === "zone") ensureZoneGrid();
  if (layer === "tier") ensureTierGrid();
  if (layer === "story") ensureStoryGrid();
  const toolChanged = normalizeToolForActiveLayer();
  updateLayerUi();
  buildPalette();
  syncBrushSizeUi();
  if (toolChanged) syncToolUi();
  render();
}

// レイヤー2「バイオーム限定塗り」のセレクタを構築(BIOMES から。色ファミリー順)。
function buildZoneBiomeFilter() {
  if (!els.zoneBiomeFilter) return;
  const opts = ['<option value="">制限なし(全バイオーム)</option>'];
  for (const group of biomesGroupedByColorFamily()) {
    opts.push(`<optgroup label="${group.label}">`);
    for (const b of group.biomes) {
      if (isZoneWaterBiome(b)) continue; // 海は塗れないので除外(棚氷ISHなど陸は含める)
      opts.push(`<option value="${b.code}">${b.jp}(${b.code})</option>`);
    }
    opts.push("</optgroup>");
  }
  els.zoneBiomeFilter.innerHTML = opts.join("");
  els.zoneBiomeFilter.value = state.zoneBiomeFilter || "";
}

// ---- 被覆チェック(zone_map の出現ゼロピクセル検査 & 近傍zone塗替) ----
// 海(被覆対象外=roam無し)の上に取り残されたレイヤー2の塗りを未塗りへ戻す。
// 棚氷ISHなど roam>0 の水域は陸として塗りが必要なので対象外。
function clearZoneOnOceanCells() {
  ensureZoneGrid();
  let cleared = 0;
  for (let y = 0; y < state.height; y++) {
    for (let x = 0; x < state.width; x++) {
      const b = state.grid[y]?.[x];
      if (state.zoneGrid[y][x] === ZONE_UNPAINTED) continue;
      if (isZoneWaterCode(b)) {
        state.zoneGrid[y][x] = ZONE_UNPAINTED;
        cleared++;
      }
    }
  }
  return cleared;
}

function runCoverageCheck() {
  ensureZoneGrid();
  // 被覆チェック前に海上の取り残し塗りを掃除(px 集計とデータ整合のため)
  const snapshotBefore = zoneSnapshotString();
  const cleared = clearZoneOnOceanCells();
  if (cleared > 0) {
    state.undoStack.push({ layer: "zone", snapshot: snapshotBefore });
    if (state.undoStack.length > 80) state.undoStack.shift();
    state.redoStack.length = 0;
  }
  const r = findDead(state.grid, state.zoneGrid, state.width, state.height, HABITAT.roam, COV.alive, COVERAGE_EXEMPT_ZONES);
  state.coverage.dead = r.dead;
  state.coverage.unpainted = r.unpainted;
  state.coverage.checked = r.checked;
  state.coverage.byPair = r.byPair;
  state.coordMarker = null; // 再チェックで古いマーカーを消す
  renderCoverageResult(r);
  render();
  if (cleared > 0) setMessage(`海上の取り残し地理圏 ${cleared} マスを未塗りへ戻しました`);
}

function renderCoverageResult(r) {
  const el = els.coverageResult;
  if (!el) return;
  const deadN = r.dead.length;
  const unpN = r.unpainted.length;
  const parts = [];
  if (unpN > 0) {
    parts.push(`<div class="cov-warn cov-clickable" data-coord="unpainted">◦ 未塗り ${unpN} px(地理圏を塗ってください。デッドとは別)｜座標を見る</div>`);
  }
  if (deadN === 0) {
    parts.push(`<div class="cov-ok">✓ デッドなし${unpN ? "(塗り済みの陸は全て動物が出現)" : `(陸 ${r.checked} px すべてに動物が出現)`}</div>`);
  } else {
    const byPair = r.byPair || {};
    const pairs = Object.entries(byPair).sort((a, b) => b[1] - a[1]).slice(0, 8);
    const rows = pairs.map(([k, n]) => `<div class="cov-row"><span>${k}</span><span>${n}</span></div>`).join("");
    parts.push(
      `<div class="cov-bad cov-clickable" data-coord="dead">⚠ デッド ${deadN} px(塗り済みだが動物なし)｜座標を見る</div>` +
      `<div class="cov-sub">出現しない (biome×zone):</div>${rows}` +
      (pairs.length < Object.keys(byPair).length ? `<div class="cov-sub">…他 ${Object.keys(byPair).length - pairs.length} 組</div>` : ""),
    );
  }
  el.innerHTML = parts.join("");
  if (els.coverageFixBtn) els.coverageFixBtn.disabled = deadN === 0;
  if (els.coverageFillBtn) els.coverageFillBtn.disabled = unpN === 0;
}

// 未塗り陸セルを、最寄りの「その biome を出現させられる zone」で埋める(デッド修正と分離)。
function fillUnpaintedCoverage() {
  if (!state.coverage.unpainted.length) return;
  const { changes, unfixable } = repaintCoverage(
    state.grid, state.zoneGrid, state.width, state.height, state.coverage.unpainted, COV.zok,
  );
  if (changes.length) {
    pushUndo();
    for (const [x, y, nz] of changes) state.zoneGrid[y][x] = nz;
  }
  const remaining = state.coverage.unpainted.length - changes.length;
  runCoverageCheck();
  const unfixN = Object.keys(unfixable).length;
  const msg = `未塗り ${changes.length} px を近傍zoneで埋めました`
    + (remaining > 0 ? `／埋められない ${remaining} px(近傍に出現可能zoneなし＝手塗りが必要)` : "")
    + (unfixN ? ` / 生息域表の穴 ${unfixN} biome: ${Object.keys(unfixable).join(", ")}` : "");
  setMessage(msg);
}

// 座標一覧ポップアップ。クリックでその座標へ移動+マーカー表示。
function showCoordList(kind) {
  const cells = kind === "dead" ? state.coverage.dead : state.coverage.unpainted;
  if (!els.coordModal || !cells) return;
  els.coordModalTitle.textContent =
    (kind === "dead" ? "デッド" : "未塗り") + ` 座標一覧（${cells.length} px）`;
  els.coordModalList.innerHTML = cells
    .map(([x, y]) => `<button type="button" class="coord-chip" data-x="${x}" data-y="${y}">${x}, ${y}</button>`)
    .join("");
  els.coordModal.hidden = false;
}

function hideCoordList() {
  if (els.coordModal) els.coordModal.hidden = true;
}

// 指定セルを画面中央へスクロールし、目立つマーカーを置く。
function focusCell(x, y) {
  const step = state.zoom;
  const targetX = CANVAS_INSET + (x + 0.5) * step;
  const targetY = CANVAS_INSET + (y + 0.5) * step;
  wrap.scrollLeft = Math.max(0, targetX - wrap.clientWidth / 2);
  wrap.scrollTop = Math.max(0, targetY - wrap.clientHeight / 2);
  state.coordMarker = { x, y };
  renderGuide();
}

function autoFixCoverage() {
  if (!state.coverage.dead.length) return;
  const { changes, unfixable } = repaintCoverage(
    state.grid, state.zoneGrid, state.width, state.height, state.coverage.dead, COV.zok,
  );
  if (changes.length) {
    pushUndo();
    for (const [x, y, nz] of changes) state.zoneGrid[y][x] = nz;
  }
  runCoverageCheck();
  const unfixN = Object.keys(unfixable).length;
  const msg = `${changes.length} px を近傍zoneへ塗替え`
    + (unfixN ? ` / 修正不能 ${unfixN} biome(生息域表の穴): ${Object.keys(unfixable).join(", ")}` : "");
  setMessage(msg);
}

function toggleDeadOverlay(on) {
  state.coverage.showDead = on;
  render();
}

// デッド=赤 / 未塗り=橙 を重ねる(guideキャンバス)。
function renderDeadOverlay() {
  if (!state.coverage.showDead || !isZoneLayer()) return;
  const cov = state.coverage;
  if (!cov.dead.length && !cov.unpainted.length) return;
  const step = state.zoom;
  guideCtx.save();
  guideCtx.fillStyle = "rgba(240, 160, 30, 0.55)"; // 未塗り=橙
  for (const [x, y] of cov.unpainted) guideCtx.fillRect(x * step, y * step, step, step);
  guideCtx.fillStyle = "rgba(230, 30, 40, 0.72)"; // デッド=赤
  for (const [x, y] of cov.dead) guideCtx.fillRect(x * step, y * step, step, step);
  guideCtx.restore();
}

// 座標一覧から選んだセルの明滅マーカー(周囲と同化しないよう白+マゼンタの十字/枠)。
function renderCoordMarker() {
  const m = state.coordMarker;
  if (!m) return;
  const step = state.zoom;
  const cx = (m.x + 0.5) * step;
  const cy = (m.y + 0.5) * step;
  guideCtx.save();
  guideCtx.lineWidth = 2;
  guideCtx.strokeStyle = "rgba(255, 0, 220, 0.95)";
  guideCtx.strokeRect(m.x * step + 1, m.y * step + 1, step - 2, step - 2);
  guideCtx.beginPath();
  const arm = Math.max(step * 1.5, 14);
  guideCtx.moveTo(cx - arm, cy); guideCtx.lineTo(cx + arm, cy);
  guideCtx.moveTo(cx, cy - arm); guideCtx.lineTo(cx, cy + arm);
  guideCtx.stroke();
  guideCtx.strokeStyle = "rgba(255, 255, 255, 0.9)";
  guideCtx.lineWidth = 1;
  guideCtx.strokeRect(m.x * step + 0.5, m.y * step + 0.5, step - 1, step - 1);
  guideCtx.restore();
}

// レイヤー3(区画ティア)のQA用オーバーレイ: CSVから読み込んだ都市名をpx上に重ねて表示する。
// tierGrid/blmap の一部にはならない(表示専用。保存・出力の対象外)。
function renderCityLabels() {
  if (!isTierLayer() || !state.showCityLabels || !state.cityLabels.length) return;
  const step = state.zoom;
  guideCtx.save();
  guideCtx.textBaseline = "middle";
  guideCtx.font = `${Math.max(10, Math.min(13, step))}px sans-serif`;
  const draggingIndex = state.draggingLabel?.index ?? -1;
  state.cityLabels.forEach((label, i) => {
    if (label.x < 0 || label.z < 0 || label.x >= state.width || label.z >= state.height) return;
    const cx = (label.x + 0.5) * step;
    const cy = (label.z + 0.5) * step;
    const active = i === draggingIndex;
    // 移動済みのタグは元位置から線を引き、どれを動かしたか一目で分かるようにする
    if (label.movedFrom) {
      const ox = (label.movedFrom.x + 0.5) * step;
      const oy = (label.movedFrom.z + 0.5) * step;
      guideCtx.save();
      guideCtx.setLineDash([4, 3]);
      guideCtx.lineWidth = 1;
      guideCtx.strokeStyle = "rgba(120, 220, 255, 0.85)";
      guideCtx.beginPath();
      guideCtx.moveTo(ox, oy);
      guideCtx.lineTo(cx, cy);
      guideCtx.stroke();
      guideCtx.beginPath();
      guideCtx.arc(ox, oy, Math.max(2, step * 0.16), 0, Math.PI * 2);
      guideCtx.stroke();
      guideCtx.restore();
    }

    guideCtx.beginPath();
    guideCtx.arc(cx, cy, Math.max(2, step * (active ? 0.3 : 0.2)), 0, Math.PI * 2);
    guideCtx.fillStyle = active ? "#7ce0ff" : label.movedFrom ? "#7ce0ff" : "rgba(255, 255, 255, 0.95)";
    guideCtx.fill();
    guideCtx.lineWidth = 1;
    guideCtx.strokeStyle = "rgba(15, 15, 15, 0.9)";
    guideCtx.stroke();

    const tx = cx + Math.max(5, step * 0.45);
    const ty = cy;
    guideCtx.lineWidth = 3;
    guideCtx.lineJoin = "round";
    guideCtx.strokeStyle = "rgba(8, 8, 8, 0.85)";
    guideCtx.strokeText(label.name, tx, ty);
    guideCtx.fillStyle = active || label.movedFrom ? "#7ce0ff" : "#ffffff";
    guideCtx.fillText(label.name, tx, ty);
  });
  guideCtx.restore();
}

// クリック位置に最も近いタグを返す(ドラッグ掴み判定)。半径はズームに応じて調整する。
function findCityLabelAt(point) {
  if (!isTierLayer() || !state.showCityLabels || !state.cityLabels.length) return -1;
  const grabCells = Math.max(1, Math.round(8 / state.zoom));
  let best = -1;
  let bestDist = Infinity;
  state.cityLabels.forEach((label, i) => {
    const dx = label.x - point.x;
    const dz = label.z - point.y;
    const dist = Math.hypot(dx, dz);
    if (dist <= grabCells && dist < bestDist) {
      best = i;
      bestDist = dist;
    }
  });
  return best;
}

// RFC4180寄りの簡易CSVパーサ(引用符内のカンマ・改行・""エスケープに対応)。
// "United States, Washington, D.C." のような引用符内カンマを含む列を扱うために必要。
function parseCsvText(text) {
  const rows = [];
  let row = [];
  let field = "";
  let inQuotes = false;
  const pushField = () => { row.push(field); field = ""; };
  const pushRow = () => { pushField(); rows.push(row); row = []; };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; }
        else inQuotes = false;
      } else field += c;
    } else if (c === '"') {
      inQuotes = true;
    } else if (c === ",") {
      pushField();
    } else if (c === "\n") {
      pushRow();
    } else if (c === "\r") {
      // \r\n は次の \n 側で改行処理するため無視
    } else {
      field += c;
    }
  }
  if (field.length > 0 || row.length > 0) pushRow();
  return rows.filter((r) => !(r.length === 1 && r[0] === ""));
}

// docs/parcel_tier_layer3_coordinates.csv をそのまま読み込み、pxへ都市名タグを重ねる。
// 列順に依存しないようヘッダー名で解決する(CityOrMetro/MapX/MapZ が必須、他は任意)。
function importCityLabelsCsv(text) {
  const rows = parseCsvText(text);
  if (!rows.length) {
    setMessage("CSVが空です。");
    return;
  }
  const header = rows[0].map((h) => h.trim());
  const idx = {
    country: header.indexOf("Country"),
    name: header.indexOf("CityOrMetro"),
    tier: header.indexOf("Tier"),
    category: header.indexOf("Category"),
    x: header.indexOf("MapX"),
    z: header.indexOf("MapZ"),
  };
  if (idx.name < 0 || idx.x < 0 || idx.z < 0) {
    setMessage("CSVの列が想定と異なります(CityOrMetro / MapX / MapZ が必要)。docs/parcel_tier_layer3_coordinates.csv をそのまま指定してください。");
    return;
  }
  const labels = [];
  let outOfRange = 0;
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    if (!r || r.length < 2) continue;
    const name = (r[idx.name] ?? "").trim();
    const x = Number(r[idx.x]);
    const z = Number(r[idx.z]);
    if (!name || !Number.isFinite(x) || !Number.isFinite(z)) continue;
    if (x < 0 || z < 0 || x >= state.width || z >= state.height) { outOfRange++; continue; }
    labels.push({
      x,
      z,
      name,
      country: idx.country >= 0 ? (r[idx.country] ?? "").trim() : "",
      tier: idx.tier >= 0 ? (r[idx.tier] ?? "").trim() : "",
      category: idx.category >= 0 ? (r[idx.category] ?? "").trim() : "",
      manual: false,
      // 書き出し時に元CSVの列(Latitude/Longitude/Zone/SourceCities等)を欠落させないため丸ごと保持する
      source: r.slice(),
    });
  }
  // ヘッダーを覚えておき、エクスポートで同じ列構成のCSVを復元できるようにする
  state.cityLabelCsvHeader = header.slice();
  state.cityLabelCsvIdx = idx;
  state.cityLabels = labels;
  state.showCityLabels = true;
  if (els.cityLabelToggle) els.cityLabelToggle.checked = true;
  renderCityLabelList();
  updateCityLabelSummary(outOfRange ? `現在のマップ範囲外 ${outOfRange}件は除外しました。` : "");
  renderGuide();
}

// CSV1セルのエスケープ(カンマ・引用符・改行を含む場合のみ引用符で括る)。
function csvCell(value) {
  const s = String(value ?? "");
  return /[",\n\r]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}

// 現在のタグを座標CSVとして書き出す。読み込んだCSVがあればその列構成を保ち、
// MapX/MapZ だけをドラッグ後の値へ差し替える(Latitude/Longitude 等は元の値のまま残す)。
function exportCityLabelsCsv() {
  if (!state.cityLabels.length) {
    setMessage("書き出すタグがありません。");
    return;
  }
  const header = state.cityLabelCsvHeader ?? ["Country", "CityOrMetro", "Tier", "Category", "MapX", "MapZ"];
  const idx = state.cityLabelCsvHeader
    ? state.cityLabelCsvIdx
    : { country: 0, name: 1, tier: 2, category: 3, x: 4, z: 5 };
  const lines = [header.map(csvCell).join(",")];
  for (const label of state.cityLabels) {
    const row = label.source ? label.source.slice() : new Array(header.length).fill("");
    while (row.length < header.length) row.push("");
    if (idx.name >= 0) row[idx.name] = label.name;
    if (idx.country >= 0 && !label.source) row[idx.country] = label.country ?? "";
    if (idx.tier >= 0 && !label.source) row[idx.tier] = label.tier ?? "";
    if (idx.category >= 0 && !label.source) row[idx.category] = label.category ?? "";
    row[idx.x] = String(label.x);
    row[idx.z] = String(label.z);
    lines.push(row.map(csvCell).join(","));
  }
  const blob = new Blob([lines.join("\n") + "\n"], { type: "text/csv;charset=utf-8" });
  downloadUrl(URL.createObjectURL(blob), "parcel_tier_layer3_coordinates.csv", true);
  const moved = state.cityLabels.filter((l) => l.movedFrom).length;
  setMessage(
    moved
      ? `${state.cityLabels.length}件をCSVへ書き出しました(うち移動 ${moved}件)。`
      : `${state.cityLabels.length}件をCSVへ書き出しました。`,
  );
}

function clearCityLabels() {
  state.cityLabels = [];
  state.cityLabelCsvHeader = null;
  state.cityLabelCsvIdx = null;
  state.draggingLabel = null;
  state.showCityLabels = false;
  state.pickingLabelPoint = false;
  if (els.cityLabelToggle) els.cityLabelToggle.checked = false;
  if (els.cityLabelPickBtn) {
    els.cityLabelPickBtn.textContent = "地図で選択";
    els.cityLabelPickBtn.classList.remove("active");
  }
  renderCityLabelList();
  updateCityLabelSummary();
  renderGuide();
}

// 常時表示のサマリー行(件数)。extraNote があれば末尾に添える(CSV読込時の範囲外件数など)。
function updateCityLabelSummary(extraNote) {
  if (!els.cityLabelCount) return;
  const total = state.cityLabels.length;
  if (total === 0) {
    els.cityLabelCount.textContent =
      "docs/parcel_tier_layer3_coordinates.csv をそのまま読み込めます(CityOrMetro/MapX/MapZ列を使用)。下のフォームで1件ずつ手入力もできます。表示専用でエクスポートには含まれません。";
    return;
  }
  const manual = state.cityLabels.filter((l) => l.manual).length;
  const moved = state.cityLabels.filter((l) => l.movedFrom).length;
  const notes = [];
  if (manual) notes.push(`手入力 ${manual}件`);
  if (moved) notes.push(`移動 ${moved}件`);
  const base = notes.length ? `${total}件を表示中(${notes.join(" / ")})。` : `${total}件を表示中。`;
  els.cityLabelCount.textContent = extraNote
    ? `${base} ${extraNote}`
    : `${base} タグはドラッグで動かせます。「CSVへ書き出し」で座標を保存。`;
}

// 読み込み済み/手入力済みの都市ラベルを一覧表示する。チップをクリックすると1件削除。
function renderCityLabelList() {
  if (!els.cityLabelList) return;
  els.cityLabelList.innerHTML = "";
  if (!state.cityLabels.length) {
    els.cityLabelList.hidden = true;
    return;
  }
  els.cityLabelList.hidden = false;
  const frag = document.createDocumentFragment();
  state.cityLabels.forEach((label, i) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "city-label-chip";
    btn.dataset.index = String(i);
    btn.title = "クリックでこの1件を削除";
    if (label.movedFrom) btn.classList.add("moved");
    const marks = `${label.manual ? "✎ " : ""}${label.movedFrom ? "➜ " : ""}`;
    const from = label.movedFrom ? ` ← (${label.movedFrom.x}, ${label.movedFrom.z})` : "";
    btn.textContent = `${marks}${label.name} (${label.x}, ${label.z})${from}`;
    frag.appendChild(btn);
  });
  els.cityLabelList.appendChild(frag);
}

function removeCityLabelAt(index) {
  if (!Number.isInteger(index) || index < 0 || index >= state.cityLabels.length) return;
  state.cityLabels.splice(index, 1);
  renderCityLabelList();
  updateCityLabelSummary();
  renderGuide();
}

// フォームの都市名/X/Zから1件を手入力で追加する。CSV読込とマージできる(既存の読込結果は消さない)。
function addManualCityLabel() {
  const name = (els.cityLabelNameInput?.value ?? "").trim();
  const xRaw = els.cityLabelXInput?.value ?? "";
  const zRaw = els.cityLabelZInput?.value ?? "";
  if (!name) {
    setMessage("都市名を入力してください。");
    return;
  }
  const x = Math.round(Number(xRaw));
  const z = Math.round(Number(zRaw));
  if (xRaw === "" || zRaw === "" || !Number.isFinite(x) || !Number.isFinite(z)) {
    setMessage("X/Zに数値を入力してください(「地図で選択」でも取得できます)。");
    return;
  }
  if (x < 0 || z < 0 || x >= state.width || z >= state.height) {
    setMessage(`(${x}, ${z}) は現在のマップ範囲外です(0〜${state.width - 1}, 0〜${state.height - 1})。`);
    return;
  }
  state.cityLabels.push({ x, z, name, country: "", tier: "", category: "", manual: true });
  state.showCityLabels = true;
  if (els.cityLabelToggle) els.cityLabelToggle.checked = true;
  if (els.cityLabelNameInput) els.cityLabelNameInput.value = "";
  if (els.cityLabelXInput) els.cityLabelXInput.value = "";
  if (els.cityLabelZInput) els.cityLabelZInput.value = "";
  renderCityLabelList();
  updateCityLabelSummary();
  setMessage(`「${name}」を (${x}, ${z}) へ追加しました。`);
  renderGuide();
}

// 「地図で選択」モード: 次のcanvasクリックをタグ追加フォームのX/Zへ流用し、塗りは実行しない。
function startPickingLabelPoint() {
  state.pickingLabelPoint = true;
  if (els.cityLabelPickBtn) {
    els.cityLabelPickBtn.textContent = "地図をクリック…(Escで取消)";
    els.cityLabelPickBtn.classList.add("active");
  }
  setMessage("地図上をクリックして座標を取得してください。");
}

function stopPickingLabelPoint() {
  state.pickingLabelPoint = false;
  if (els.cityLabelPickBtn) {
    els.cityLabelPickBtn.textContent = "地図で選択";
    els.cityLabelPickBtn.classList.remove("active");
  }
}

function renderReplaceRules() {
  els.replaceRulesList.innerHTML = "";
  if (!state.replaceRules.length) {
    const empty = document.createElement("p");
    empty.className = "hint replace-rules-empty";
    empty.textContent = "ルールがありません。「ルール追加」で作成してください。";
    els.replaceRulesList.appendChild(empty);
    return;
  }

  state.replaceRules.forEach((rule, index) => {
    const card = document.createElement("div");
    card.className = "replace-rule";
    card.innerHTML = `
      <div class="replace-rule-head">
        <strong>ルール ${index + 1}</strong>
        <button class="replace-rule-remove" type="button" title="削除">×</button>
      </div>
      <div class="field">
        <label>条件</label>
        <select class="replace-mode">
          ${REPLACE_MODES.map(
            (item) => `<option value="${item.value}"${item.value === rule.mode ? " selected" : ""}>${item.label}</option>`,
          ).join("")}
        </select>
      </div>
      <div class="field replace-adjacent-field"${rule.mode === "always" ? " hidden" : ""}>
        <label>条件バイオーム（〇〇）</label>
        <select class="replace-adjacent">${replaceSelectorOptions(rule.adjacent)}</select>
      </div>
      <div class="field">
        <label>対象（◇◇）</label>
        <select class="replace-from">${replaceSelectorOptions(rule.from)}</select>
      </div>
      <div class="field">
        <label>置換先（△△）</label>
        <select class="replace-to">${replaceTargetOptions(rule.to)}</select>
      </div>
      <p class="hint replace-rule-summary"></p>
    `;

    const modeSelect = card.querySelector(".replace-mode");
    const adjacentField = card.querySelector(".replace-adjacent-field");
    const adjacentSelect = card.querySelector(".replace-adjacent");
    const fromSelect = card.querySelector(".replace-from");
    const toSelect = card.querySelector(".replace-to");
    const summary = card.querySelector(".replace-rule-summary");

    function syncRuleFromUi() {
      rule.mode = modeSelect.value;
      rule.adjacent = adjacentSelect.value;
      rule.from = fromSelect.value;
      rule.to = toSelect.value;
      adjacentField.hidden = rule.mode === "always";
      summary.textContent = describeReplaceRule(rule);
      scheduleAutosave();
      refreshReplacePreviewIfActive();
    }

    modeSelect.addEventListener("change", syncRuleFromUi);
    adjacentSelect.addEventListener("change", syncRuleFromUi);
    fromSelect.addEventListener("change", syncRuleFromUi);
    toSelect.addEventListener("change", syncRuleFromUi);
    card.querySelector(".replace-rule-remove").addEventListener("click", () => {
      state.replaceRules.splice(index, 1);
      renderReplaceRules();
      scheduleAutosave();
      refreshReplacePreviewIfActive();
    });

    adjacentField.hidden = rule.mode === "always";
    summary.textContent = describeReplaceRule(rule);
    els.replaceRulesList.appendChild(card);
  });
}

function describeReplaceRule(rule) {
  const fromLabel = labelForReplaceSelector(rule.from);
  const to = rule.to === ADJACENT_REPLACE_TARGET ? null : biomeByCode.get(rule.to);
  const toLabel = to ? to.jp : "面したバイオームのどれか";
  const adjacentLabel = labelForReplaceSelector(rule.adjacent);
  if (rule.mode === "always") {
    return `${fromLabel} を ${toLabel} に置換`;
  }
  if (rule.mode === "touching") {
    return `${adjacentLabel} に面した ${fromLabel} を ${toLabel} に置換`;
  }
  return `${adjacentLabel} に面していない ${fromLabel} を ${toLabel} に置換`;
}

function hasAdjacentBiome(x, y, code, grid) {
  return hasAdjacentBiomeAt(x, y, code, grid, mapDims());
}

function cellMatchesReplaceRule(x, y, rule, grid) {
  return cellMatchesReplaceRuleAt(x, y, rule, grid, mapDims(), getReplaceMatchContext());
}

function applyReplaceRules() {
  if (!state.replaceRules.length) {
    setMessage("置換ルールがありません");
    return;
  }

  pushUndo();
  let total = 0;
  for (const rule of state.replaceRules) {
    for (const { x, y } of getReplaceTargetsForRule(rule)) {
      if (!canPaint(x, y)) continue;
      const replacement = rule.to === ADJACENT_REPLACE_TARGET
        ? chooseAdjacentReplacement(x, y, state.grid, mapDims())
        : rule.to;
      if (!replacement) continue;
      state.grid[y][x] = replacement;
      total++;
    }
  }

  state.replacePreviewActive = false;
  render();
  setMessage(total > 0 ? `置換完了: ${total} マス` : "置換対象はありませんでした");
}

function fitToView() {
  const raw = Math.min(
    (wrap.clientWidth - 48) / state.width,
    (wrap.clientHeight - 48) / state.height,
  );
  // はみ出さないよう下方向へスナップ(1未満は0.25刻み)
  const snapped = raw >= 1 ? Math.floor(raw) : Math.floor(raw * 4) / 4;
  state.zoom = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, snapped));
  syncZoomUi();
  resizeCanvases();
}

function newMap(width, height = width) {
  openDocumentTab(`新規 ${width}×${height}`, createBlankDocumentState(width, height));
  fitToView();
  render();
  setMessage(`${width}×${height} の海マップを新しいタブに作成（ズーム ${state.zoom}x）`);
}

function clearCurrentMap() {
  const ok = window.confirm(
    `現在のマップ（${state.width}×${state.height}）をすべて海でクリアします。\nこの操作はアンドゥで戻せますが、よろしいですか？`,
  );
  if (!ok) return;
  pushUndo();
  state.grid = createGrid(state.width, state.height, "OCN");
  state.zoneGrid = [];
  ensureZoneGrid();
  state.tierGrid = [];
  ensureTierGrid();
  state.storyGrid = [];
  ensureStoryGrid();
  state.guidePoints = [];
  clearSelection();
  render();
  setMessage(`${state.width}×${state.height} をクリアしました`);
}

// レイヤー2(地理圏)の塗りだけを未塗りへ戻す。レイヤー1(バイオーム)は変更しない。
function clearZoneMap() {
  ensureZoneGrid();
  const painted = state.zoneGrid.reduce(
    (sum, row) => sum + row.reduce((n, code) => n + (code !== ZONE_UNPAINTED ? 1 : 0), 0),
    0,
  );
  if (painted === 0) {
    setMessage("レイヤー2はすでに未塗りです");
    return;
  }
  const ok = window.confirm(
    `レイヤー2(地理圏)の塗り ${painted} マスをすべて未塗りに戻します。\nレイヤー1(バイオーム)は変更しません。この操作はアンドゥで戻せます。よろしいですか？`,
  );
  if (!ok) return;
  // レイヤー2のみの変更なので zone レイヤーのスナップショットを積む
  state.undoStack.push({ layer: "zone", snapshot: zoneSnapshotString() });
  if (state.undoStack.length > 80) state.undoStack.shift();
  state.redoStack.length = 0;
  state.zoneGrid = createGrid(state.width, state.height, ZONE_UNPAINTED);
  invalidateCoverageIfShown();
  render();
  setMessage(`レイヤー2の塗り ${painted} マスをクリアしました`);
  flushAutosave();
}

// レイヤー4(ストーリー)の塗りだけを未塗りへ戻す。レイヤー1(バイオーム)は変更しない。
function clearStoryMap() {
  ensureStoryGrid();
  const painted = state.storyGrid.reduce(
    (sum, row) => sum + row.reduce((n, code) => n + (code !== STORY_UNPAINTED ? 1 : 0), 0),
    0,
  );
  if (painted === 0) {
    setMessage("レイヤー4はすでに未塗りです");
    return;
  }
  const ok = window.confirm(
    `レイヤー4(ストーリー)の塗り ${painted} マスをすべて未塗りに戻します。\nレイヤー1(バイオーム)は変更しません。この操作はアンドゥで戻せます。よろしいですか？`,
  );
  if (!ok) return;
  state.undoStack.push({ layer: "story", snapshot: snapshotOfLayer("story") });
  if (state.undoStack.length > 80) state.undoStack.shift();
  state.redoStack.length = 0;
  state.storyGrid = createGrid(state.width, state.height, STORY_UNPAINTED);
  render();
  setMessage(`レイヤー4の塗り ${painted} マスをクリアしました`);
  flushAutosave();
}

function importJson(text, scaleMode = els.importScale.value, title = "JSONマップ") {
  const data = JSON.parse(text);
  const rows = data.rows;
  if (!Array.isArray(rows) || rows.length === 0) throw new Error("rows がありません");
  let geometry = detectMapGeometry(rows);
  if (
    Number.isFinite(data.width) &&
    Number.isFinite(data.height) &&
    data.width > 0 &&
    data.height > 0 &&
    data.height === rows.length &&
    geometry &&
    rows.every((row) => typeof row === "string" && row.length === rows[0].length)
  ) {
    const cellWidth = rows[0].length / data.width;
    if (Number.isInteger(cellWidth) && (cellWidth === 1 || cellWidth === 3)) {
      geometry = { cellWidth, width: data.width, height: data.height };
    }
  }
  const importOptions = {
    legacyJungleIsle: isLegacyJungleIsleLegend(data.legend),
    legacyVolcanoIsle: isLegacyVolcanoIsleLegend(data.legend),
    geometry,
  };
  let normalizedRows = geometry ? normalizeRows(rows, importOptions) : null;
  let recoveredMixed = false;
  if (!normalizedRows) {
    const recovered = tryRecoverMixedRows(rows, data, importOptions);
    if (!recovered) {
      if (!geometry) {
        throw new Error("rows の寸法が不正です（各行の長さが揃った文字列配列が必要です）");
      }
      const { cellWidth } = geometry;
      const unknownCodes = new Set();
      for (const row of rows) {
        const rawCodes = cellWidth === 1 ? row.split("") : chunkString(row, 3);
        for (const code of rawCodes) {
          const normalizedCode = migrateLegacyCode(code, importOptions);
          if (!biomeByCode.has(normalizedCode)) unknownCodes.add(code);
        }
      }
      throw new Error(`未知のバイオームコード: ${[...unknownCodes].join(", ")}`);
    }
    geometry = recovered.geometry;
    normalizedRows = recovered.rows;
    recoveredMixed = true;
  }
  const { width: sourceWidth, height: sourceHeight } = geometry;
  const { grid, width, height } = applyImportScale(rowsToGrid(normalizedRows), scaleMode);
  const documentState = createBlankDocumentState(width, height);
  documentState.grid = grid;
  openDocumentTab(title, documentState);
  sanitizeStateGrid();
  render();
  const scaleLabel = scaleMode === "2" ? "・2倍拡大" : scaleMode === "half" ? "・半分" : "";
  const recoverLabel = recoveredMixed ? "・旧コード混在を修復" : "";
  setMessage(`JSON読込: ${sourceWidth}×${sourceHeight} → ${width}×${height}${scaleLabel}${recoverLabel}`);
}

function importImage(file, scaleMode = els.importScale.value) {
  const url = URL.createObjectURL(file);
  const image = new Image();
  image.onload = () => {
    try {
      const sourceWidth = image.width;
      const sourceHeight = image.height;
      if (sourceWidth < 1 || sourceHeight < 1) {
        throw new Error("画像サイズが不正です");
      }
      if (scaleMode === "half" && (sourceWidth % 2 !== 0 || sourceHeight % 2 !== 0)) {
        throw new Error("半分に縮小するには幅・高さが偶数である必要があります");
      }

      const off = document.createElement("canvas");
      off.width = sourceWidth;
      off.height = sourceHeight;
      const offCtx = off.getContext("2d");
      offCtx.imageSmoothingEnabled = false;
      offCtx.drawImage(image, 0, 0, sourceWidth, sourceHeight);
      const data = offCtx.getImageData(0, 0, sourceWidth, sourceHeight).data;
      const source = createGrid(sourceWidth, sourceHeight);
      for (let y = 0; y < sourceHeight; y++) {
        for (let x = 0; x < sourceWidth; x++) {
          const offset = (y * sourceWidth + x) * 4;
          const biome = nearestBiome(data[offset], data[offset + 1], data[offset + 2]);
          source[y][x] = biome.code;
        }
      }
      const { grid, width, height } = applyImportScale(source, scaleMode);
      const documentState = createBlankDocumentState(width, height);
      documentState.grid = grid;
      openDocumentTab(file.name || "画像マップ", documentState);
      render();
      const scaleLabel = scaleMode === "2" ? "・2倍拡大" : scaleMode === "half" ? "・半分" : "";
      setMessage(`画像読込: ${sourceWidth}×${sourceHeight} → ${width}×${height}${scaleLabel}`);
    } catch (error) {
      setMessage(error.message || "画像読込に失敗しました");
    } finally {
      URL.revokeObjectURL(url);
    }
  };
  image.src = url;
}

function exportPng() {
  const out = document.createElement("canvas");
  out.width = state.width;
  out.height = state.height;
  const outCtx = out.getContext("2d");
  const image = outCtx.createImageData(state.width, state.height);
  for (let y = 0; y < state.height; y++) {
    for (let x = 0; x < state.width; x++) {
      const rgb = hexToRgb(biomeByCode.get(state.grid[y][x]).color);
      const offset = (y * state.width + x) * 4;
      image.data[offset] = rgb.r;
      image.data[offset + 1] = rgb.g;
      image.data[offset + 2] = rgb.b;
      image.data[offset + 3] = 255;
    }
  }
  outCtx.putImageData(image, 0, 0);
  downloadUrl(out.toDataURL("image/png"), `biome_map_${state.width}x${state.height}.png`);
}

function exportJson() {
  sanitizeStateGrid();
  const legend = {};
  for (const biome of BIOMES) {
    const terrainProfile = terrainProfileForBiome(biome);
    legend[biome.code] = {
      name: biome.name,
      jp: biome.jp,
      color: biome.color,
      category: biome.category,
      elevation: biome.elevation,
      ...terrainProfile,
      temp: biome.temp,
      humidity: biome.humidity,
      relief: biome.relief,
      ...(Array.isArray(biome.inherit) ? { inherit: biome.inherit } : {}),
      ...(biome.elevationMode ? { elevation_mode: biome.elevationMode } : {}),
      ...(Number.isFinite(biome.prominence) ? { prominence: biome.prominence } : {}),
    };
  }
  const data = {
    width: state.width,
    height: state.height,
    ...(state.width === state.height ? { size: state.width } : {}),
    seed: null,
    scheme: "map-maker-v2",
    layer: "public",
    source: "Blockland Map Maker",
    px_means: "1px = 1 region",
    region_blocks: 64,
    world_width_blocks: state.width * 64,
    world_height_blocks: state.height * 64,
    world_blocks: state.width === state.height ? state.width * 64 : undefined,
    legend,
    rows: state.grid.map((row) => row.join("")),
    structures: [],
  };
  const blob = new Blob([JSON.stringify(data, null, 1)], { type: "application/json" });
  downloadUrl(URL.createObjectURL(blob), `biome_map_${state.width}x${state.height}.json`, true);
}

// 塗り済み陸を種に、水域/未塗りへ最近傍の地理圏をBFS(FIFO・種は行優先)で割り当てる決定論的処理。
function fillZoneSeaByBfs() {
  const w = state.width;
  const h = state.height;
  const out = state.zoneGrid.map((row) => row.slice());
  const queue = [];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (zoneByCode.has(out[y][x])) queue.push({ x, y });
    }
  }
  const seeds = queue.length;
  let head = 0;
  while (head < queue.length) {
    const { x, y } = queue[head++];
    const code = out[y][x];
    const nbrs = [{ x: x + 1, y }, { x: x - 1, y }, { x, y: y + 1 }, { x, y: y - 1 }];
    for (const n of nbrs) {
      if (n.x < 0 || n.y < 0 || n.x >= w || n.y >= h) continue;
      if (!zoneByCode.has(out[n.y][n.x])) {
        out[n.y][n.x] = code;
        queue.push(n);
      }
    }
  }
  return { grid: out, seeds };
}

function exportZoneJson() {
  ensureZoneGrid();
  const w = state.width;
  const h = state.height;
  let unpainted = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (isZoneWaterCode(state.grid[y][x])) continue; // 海は塗らなくてよい(棚氷ISHなど陸は要塗り)
      if (!zoneByCode.has(state.zoneGrid[y][x])) unpainted++;
    }
  }
  if (unpainted > 0) {
    setMessage(`地理圏の未塗り陸セルが ${unpainted} 個あります。全陸を塗ってから出力してください。`);
    return;
  }
  const { grid: filled, seeds } = fillZoneSeaByBfs();
  if (seeds === 0) {
    setMessage("地理圏が1つも塗られていません。");
    return;
  }
  const legend = {};
  for (const zone of ZONES) {
    legend[zone.code] = { jp: zone.jp, color: zone.color };
  }
  const data = {
    width: w,
    height: h,
    ...(w === h ? { size: w } : {}),
    seed: null,
    scheme: "zone-map-v1",
    layer: "zone",
    source: "Blockland Map Maker",
    px_means: "1px = 1 region",
    region_blocks: 64,
    note: "海セルは最寄り陸圏をBFSで自動割当済み(zone-layer-spec.md §4)",
    legend,
    rows: filled.map((row) => row.join("")),
  };
  const blob = new Blob([JSON.stringify(data, null, 1)], { type: "application/json" });
  downloadUrl(URL.createObjectURL(blob), `zone_map_${w}x${h}.json`, true);
  setMessage("zone_map.json を出力しました。");
}

// ---- レイヤー3(区画ティア)の入出力。docs/parcel-tier-layer-spec.md §6 ----
function exportTierJson() {
  ensureTierGrid();
  const w = state.width;
  const h = state.height;
  const legend = {};
  for (const tier of PARCEL_TIERS) {
    legend[tier.code] = { jp: tier.jp, color: tier.color };
  }
  const data = {
    width: w,
    height: h,
    ...(w === h ? { size: w } : {}),
    scheme: TIER_SCHEME,
    layer: "parcel_tier",
    source: "Blockland Map Maker",
    px_means: "1px = 1 region",
    region_blocks: 64,
    note: "大都市中心部の大区画帯。実際の区画割りは blockland/tools/gen_parcels.py が生成する",
    legend,
    rows: state.tierGrid.map((row) => row.join("")),
  };
  const blob = new Blob([JSON.stringify(data, null, 1)], { type: "application/json" });
  downloadUrl(URL.createObjectURL(blob), `parcel_tier_map_${w}x${h}.json`, true);
  const painted = state.tierGrid.reduce(
    (sum, row) => sum + row.reduce((n, code) => n + (code !== TIER_UNPAINTED ? 1 : 0), 0),
    0,
  );
  setMessage(`parcel_tier_map.json を出力しました(塗り ${painted} マス)。`);
}

function importTierJson(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    setMessage("区画ティアJSONの解析に失敗しました。");
    return;
  }
  const rows = data.rows;
  if (!Array.isArray(rows) || rows.length !== state.height || (rows[0]?.length ?? 0) !== state.width * 3) {
    setMessage("区画ティアJSONの寸法が現在のマップと一致しません。先にバイオームマップを合わせてください。");
    return;
  }
  ensureTierGrid();
  for (let y = 0; y < state.height; y++) {
    const row = rows[y];
    for (let x = 0; x < state.width; x++) {
      const code = row.slice(x * 3, x * 3 + 3);
      state.tierGrid[y][x] = tierByCode.has(code) ? code : TIER_UNPAINTED;
    }
  }
  setActiveLayer("tier");
  setMessage("区画ティアレイヤーを読み込みました。");
}

// ---- レイヤー4(ストーリー)の入出力。docs/story-layer-spec.md §4 ----
// 出力は region_control.json(blockland design.md §7.1)の STORY エントリ相当。
// CITY/ANARCHY 等の他 type は map_maker では管理しない(story-layer-spec.md §0)ため、
// region_control.json そのものではなく、そこへマージ可能な部分JSONとして出す。
function buildStoryRegionsPayload() {
  ensureStoryGrid();
  const w = state.width;
  const h = state.height;
  const regions = {};
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const code = state.storyGrid[y][x];
      const story = storyByCode.get(code);
      if (!story) continue;
      regions[`${x},${y}`] = { type: "STORY", story_chapter: story.chapter };
    }
  }
  return {
    scheme: STORY_SCHEME,
    layer: "story",
    source: "Blockland Map Maker",
    px_means: "1px = 1 region",
    region_blocks: 64,
    width: w,
    height: h,
    ...(w === h ? { size: w } : {}),
    note: "region_control.json (design.md §7.1) の STORY エントリ相当。CITY/ANARCHY 等の他 type は含まない。",
    regions,
  };
}

function exportStoryJson() {
  const data = buildStoryRegionsPayload();
  const blob = new Blob([JSON.stringify(data, null, 1)], { type: "application/json" });
  downloadUrl(URL.createObjectURL(blob), `story_regions_${data.width}x${data.height}.json`, true);
  const painted = Object.keys(data.regions).length;
  setMessage(`story_regions.json を出力しました(STORYリージョン ${painted} 件)。`);
}

function importStoryJson(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    setMessage("ストーリーJSONの解析に失敗しました。");
    return;
  }
  const regions = data.regions;
  if (!regions || typeof regions !== "object") {
    setMessage("ストーリーJSONに regions がありません。");
    return;
  }
  if (Number.isFinite(data.width) && Number.isFinite(data.height)
    && (data.width !== state.width || data.height !== state.height)) {
    setMessage("ストーリーJSONの寸法が現在のマップと一致しません。先にバイオームマップを合わせてください。");
    return;
  }
  state.storyGrid = [];
  ensureStoryGrid();
  let maxChapter = STORY_CHAPTERS.length;
  let imported = 0;
  for (const [key, entry] of Object.entries(regions)) {
    if (!entry || entry.type !== "STORY") continue;
    const m = /^(-?\d+),(-?\d+)$/.exec(key);
    if (!m) continue;
    const x = Number(m[1]);
    const y = Number(m[2]);
    if (x < 0 || y < 0 || x >= state.width || y >= state.height) continue;
    const chapter = Number(entry.story_chapter);
    if (!Number.isInteger(chapter) || chapter < 1) continue;
    if (isZoneWaterCode(state.grid[y][x])) continue; // 海は塗れない(壊れた入力の防御)
    maxChapter = Math.max(maxChapter, chapter);
    state.storyGrid[y][x] = storyChapterCode(chapter);
    imported++;
  }
  if (maxChapter > STORY_CHAPTERS.length) setStoryChapterCount(maxChapter);
  setActiveLayer("story");
  setMessage(`ストーリーレイヤーを読み込みました(STORYリージョン ${imported} 件)。`);
}

function importZoneJson(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    setMessage("地理圏JSONの解析に失敗しました。");
    return;
  }
  const rows = data.rows;
  if (!Array.isArray(rows) || rows.length !== state.height || (rows[0]?.length ?? 0) !== state.width * 3) {
    setMessage("地理圏JSONの寸法が現在のマップと一致しません。先にバイオームマップを合わせてください。");
    return;
  }
  ensureZoneGrid();
  for (let y = 0; y < state.height; y++) {
    const row = rows[y];
    for (let x = 0; x < state.width; x++) {
      if (isZoneWaterCode(state.grid[y][x])) {
        state.zoneGrid[y][x] = ZONE_UNPAINTED; // 海は未塗り扱い(出力時にBFSで再割当)。棚氷ISHなど陸は保持
        continue;
      }
      const code = row.slice(x * 3, x * 3 + 3);
      state.zoneGrid[y][x] = zoneByCode.has(code) ? code : ZONE_UNPAINTED;
    }
  }
  setActiveLayer("zone");
  setMessage("地理圏レイヤーを読み込みました。");
}

// ---- .blmap パス記憶（File System Access API + IndexedDB）----
const BLMAP_HANDLE_KEY = "blmap";
const BLMAP_PICKER_TYPES = [
  {
    description: "Blockland map set",
    accept: { "application/json": [".blmap", ".json"] },
  },
];

let blmapFileHandle = null;

function supportsBlmapFilePicker() {
  return typeof window.showOpenFilePicker === "function"
    && typeof window.showSaveFilePicker === "function";
}

function defaultBlmapFilename() {
  return `map_${state.width}x${state.height}.blmap`;
}

async function idbGetHandle(key) {
  return idbGet(BLMAP_IDB_STORE, key);
}

async function idbSetHandle(key, value) {
  return idbPut(BLMAP_IDB_STORE, key, value);
}

async function idbDeleteHandle(key) {
  return idbDelete(BLMAP_IDB_STORE, key);
}

async function ensureFileHandlePermission(handle, mode = "readwrite") {
  if (!handle?.queryPermission || !handle?.requestPermission) return false;
  const opts = { mode };
  if ((await handle.queryPermission(opts)) === "granted") return true;
  if ((await handle.requestPermission(opts)) === "granted") return true;
  return false;
}

function syncBlmapPathUi() {
  const documentRecord = getActiveDocument();
  const name = blmapFileHandle?.name
    || documentRecord?.fileName
    || null;
  if (els.blmapPathInfo) {
    els.blmapPathInfo.textContent = name || "未設定";
  }
  if (els.exportMapSetBtn) {
    els.exportMapSetBtn.textContent = blmapFileHandle ? "上書き保存" : ".blmap で保存";
  }
  if (els.reloadMapSetBtn) {
    els.reloadMapSetBtn.disabled = !blmapFileHandle || !supportsBlmapFilePicker();
    els.reloadMapSetBtn.title = blmapFileHandle
      ? "現在のタブを同じ .blmap ファイルの内容で上書き"
      : "先に File System Access API 対応ブラウザで .blmap を読み込んでください";
  }
}

async function rememberBlmapHandle(handle) {
  blmapFileHandle = handle || null;
  const documentRecord = getActiveDocument();
  if (documentRecord) {
    documentRecord.fileHandle = blmapFileHandle;
    documentRecord.fileName = handle?.name || (handle ? defaultBlmapFilename() : null);
  }
  if (handle) {
    try {
      await idbSetHandle(`${BLMAP_HANDLE_KEY}:${activeDocumentId}`, handle);
    } catch (error) {
      console.warn("blmap handle persist failed", error);
    }
  } else {
    try {
      await idbDeleteHandle(`${BLMAP_HANDLE_KEY}:${activeDocumentId}`);
    } catch (error) {
      console.warn("blmap handle clear failed", error);
    }
  }
  syncBlmapPathUi();
}

async function restoreBlmapHandle() {
  if (!supportsBlmapFilePicker()) {
    syncBlmapPathUi();
    return;
  }
  try {
    for (const documentRecord of documents.values()) {
      let handle = await idbGetHandle(`${BLMAP_HANDLE_KEY}:${documentRecord.id}`);
      if (!handle && documentRecord.id === activeDocumentId) {
        handle = await idbGetHandle(BLMAP_HANDLE_KEY);
      }
      if (handle) {
        documentRecord.fileHandle = handle;
        documentRecord.fileName = handle.name || documentRecord.fileName;
      }
    }
    blmapFileHandle = getActiveDocument()?.fileHandle || null;
  } catch (error) {
    console.warn("blmap handle restore failed", error);
  }
  syncBlmapPathUi();
}

function buildMapSetPayload() {
  sanitizeStateGrid();
  ensureZoneGrid();
  ensureTierGrid();
  ensureStoryGrid();
  return {
    format: "blockland-map-set",
    version: 1,
    width: state.width,
    height: state.height,
    ...(state.width === state.height ? { size: state.width } : {}),
    biome: { scheme: "geo-v1", rows: state.grid.map((row) => row.join("")) },
    zone: { scheme: "zone-map-v1", rows: state.zoneGrid.map((row) => row.join("")) },
    tier: { scheme: TIER_SCHEME, rows: state.tierGrid.map((row) => row.join("")) },
    story: { scheme: STORY_SCHEME, rows: state.storyGrid.map((row) => row.join("")) },
  };
}

async function writeBlmapHandle(handle, payload) {
  const writable = await handle.createWritable();
  await writable.write(JSON.stringify(payload));
  await writable.close();
}

async function saveMapSetToHandle(handle, { asNew = false } = {}) {
  const payload = buildMapSetPayload();
  await writeBlmapHandle(handle, payload);
  await rememberBlmapHandle(handle);
  setMessage(
    asNew
      ? `プロジェクトを保存しました（${handle.name}）`
      : `上書き保存しました（${handle.name}）`,
  );
}

// レイヤー1〜4 を .blmap に保存。記憶済みハンドルがあれば上書き。
async function exportMapSet() {
  const payload = buildMapSetPayload();
  try {
    if (blmapFileHandle && supportsBlmapFilePicker()) {
      if (await ensureFileHandlePermission(blmapFileHandle, "readwrite")) {
        await saveMapSetToHandle(blmapFileHandle);
        return;
      }
      // 権限失効時はハンドルを捨てて別名保存へ
      await rememberBlmapHandle(null);
    }
    if (supportsBlmapFilePicker()) {
      const handle = await window.showSaveFilePicker({
        suggestedName: getActiveDocument()?.fileName || defaultBlmapFilename(),
        types: BLMAP_PICKER_TYPES,
      });
      await saveMapSetToHandle(handle, { asNew: true });
      return;
    }
  } catch (error) {
    if (error?.name === "AbortError") {
      setMessage("保存をキャンセルしました");
      return;
    }
    console.warn("blmap save failed, falling back to download", error);
  }
  const name = getActiveDocument()?.fileName || defaultBlmapFilename();
  const blob = new Blob([JSON.stringify(payload)], { type: "application/json" });
  downloadUrl(URL.createObjectURL(blob), name, true);
  if (getActiveDocument()) getActiveDocument().fileName = name;
  syncBlmapPathUi();
  setMessage(`プロジェクトをダウンロードしました（${name}）。対応ブラウザでは上書き保存が使えます。`);
}

// 常に新しい保存先を選ぶ
async function exportMapSetAs() {
  const payload = buildMapSetPayload();
  try {
    if (supportsBlmapFilePicker()) {
      const handle = await window.showSaveFilePicker({
        suggestedName: blmapFileHandle?.name || getActiveDocument()?.fileName || defaultBlmapFilename(),
        types: BLMAP_PICKER_TYPES,
      });
      await saveMapSetToHandle(handle, { asNew: true });
      return;
    }
  } catch (error) {
    if (error?.name === "AbortError") {
      setMessage("保存をキャンセルしました");
      return;
    }
    console.warn("blmap save-as failed, falling back to download", error);
  }
  const name = defaultBlmapFilename();
  const blob = new Blob([JSON.stringify(payload)], { type: "application/json" });
  downloadUrl(URL.createObjectURL(blob), name, true);
  if (getActiveDocument()) getActiveDocument().fileName = name;
  syncBlmapPathUi();
  setMessage(`プロジェクトをダウンロードしました（${name}）`);
}

function parseMapSet(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    setMessage(".blmap の解析に失敗しました。");
    return null;
  }
  const brows = data.biome?.rows;
  if (!Array.isArray(brows) || brows.length === 0) {
    setMessage(".blmap にバイオームデータがありません。");
    return null;
  }
  const geometry = detectMapGeometry(brows);
  const normalized = geometry ? normalizeRows(brows, { geometry }) : null;
  if (!geometry || !normalized) {
    setMessage(".blmap のバイオーム形式を認識できません。");
    return null;
  }
  return { data, geometry, normalized };
}

function applyMapSetLayers(documentState, data) {
  const zrows = data.zone?.rows;
  const trows = data.tier?.rows; // レイヤー3は任意(旧 .blmap は持たない)
  const srows = data.story?.rows; // レイヤー4も任意(旧 .blmap は持たない)

  documentState.zoneGrid = createGrid(documentState.width, documentState.height, ZONE_UNPAINTED);
  if (Array.isArray(zrows)) {
    for (let y = 0; y < documentState.height; y++) {
      const row = zrows[y];
      if (typeof row !== "string") continue;
      for (let x = 0; x < documentState.width; x++) {
        const code = row.slice(x * 3, x * 3 + 3);
        if (zoneByCode.has(code)) documentState.zoneGrid[y][x] = code;
      }
    }
  }

  documentState.tierGrid = createGrid(documentState.width, documentState.height, TIER_UNPAINTED);
  if (Array.isArray(trows)) {
    for (let y = 0; y < documentState.height; y++) {
      const row = trows[y];
      if (typeof row !== "string") continue;
      for (let x = 0; x < documentState.width; x++) {
        const code = row.slice(x * 3, x * 3 + 3);
        if (tierByCode.has(code)) documentState.tierGrid[y][x] = code;
      }
    }
  }

  documentState.storyGrid = createGrid(documentState.width, documentState.height, STORY_UNPAINTED);
  if (Array.isArray(srows)) {
    for (let y = 0; y < documentState.height; y++) {
      const row = srows[y];
      if (typeof row !== "string") continue;
      for (let x = 0; x < documentState.width; x++) {
        const code = row.slice(x * 3, x * 3 + 3);
        if (storyByCode.has(code)) documentState.storyGrid[y][x] = code;
      }
    }
  }
}

function buildMapSetDocumentState(parsed) {
  const { data, geometry, normalized } = parsed;
  const documentState = createBlankDocumentState(geometry.width, geometry.height);
  documentState.grid = rowsToGrid(normalized);
  applyMapSetLayers(documentState, data);
  return documentState;
}

// .blmap を読み込み、レイヤー1〜4を同時に復元(3・4は任意キーで後方互換)。成功時 true。
function importMapSet(text, title = "プロジェクト") {
  const parsed = parseMapSet(text);
  if (!parsed) return false;
  const documentState = buildMapSetDocumentState(parsed);
  openDocumentTab(title, documentState, { fileName: title });
  sanitizeStateGrid();
  growStoryChaptersToFit(state.storyGrid);
  clearSelection();
  invalidateCoverageIfShown();
  resizeCanvases();
  render();
  setMessage(`プロジェクトを読み込みました(${state.width}×${state.height})。`);
  return true;
}

function reloadCurrentMapSet(text, title = "プロジェクト") {
  const parsed = parseMapSet(text);
  if (!parsed) return false;
  const nextState = buildMapSetDocumentState(parsed);
  const preservedActiveLayer = state.activeLayer;
  const preservedZoom = state.zoom;
  const preservedShowGrid = state.showGrid;
  state.width = nextState.width;
  state.height = nextState.height;
  state.grid = nextState.grid;
  state.zoneGrid = nextState.zoneGrid;
  state.tierGrid = nextState.tierGrid;
  state.storyGrid = nextState.storyGrid;
  state.aspectRatio = nextState.aspectRatio;
  state.activeLayer = preservedActiveLayer;
  state.zoom = preservedZoom;
  state.showGrid = preservedShowGrid;
  state.coverage = { dead: [], unpainted: [], showDead: false, checked: 0, byPair: {} };
  state.undoStack = [];
  state.redoStack = [];
  state.selection = null;
  state.selectInteraction = null;
  state.pendingSelectionEdit = null;
  state.cropInteraction = null;
  state.pendingCrop = null;
  state.coordMarker = null;
  state.draggingLabel = null;
  state.pickingLabelPoint = false;
  growStoryChaptersToFit(state.storyGrid);
  sanitizeStateGrid();
  ensureZoneGrid();
  ensureTierGrid();
  ensureStoryGrid();
  clearSelection();
  invalidateCoverageIfShown();
  normalizeToolForActiveLayer();
  updateLayerUi();
  buildPalette();
  renderReplaceRules();
  syncPaletteState();
  syncToolUi();
  syncBrushSizeUi();
  syncAspectLockButton();
  syncSelectionConfirmUi();
  syncCoverageUi();
  resizeCanvases();
  render();
  const documentRecord = getActiveDocument();
  if (documentRecord) {
    documentRecord.title = title || documentRecord.title;
    documentRecord.fileName = title || documentRecord.fileName;
    saveActiveDocumentState();
    renderDocumentTabs();
  }
  scheduleAutosave();
  setMessage(`現在のタブを再読み込みしました(${state.width}×${state.height})。`);
  return true;
}

async function importMapSetFromHandle(handle) {
  if (!(await ensureFileHandlePermission(handle, "read"))) {
    setMessage("ファイルへのアクセスが許可されませんでした");
    return;
  }
  const file = await handle.getFile();
  const ok = importMapSet(await file.text(), file.name || "プロジェクト.blmap");
  if (ok) await rememberBlmapHandle(handle);
}

async function openMapSet() {
  try {
    if (supportsBlmapFilePicker()) {
      const [handle] = await window.showOpenFilePicker({
        multiple: false,
        types: BLMAP_PICKER_TYPES,
      });
      await importMapSetFromHandle(handle);
      return;
    }
  } catch (error) {
    if (error?.name === "AbortError") {
      setMessage("読込をキャンセルしました");
      return;
    }
    console.warn("blmap open picker failed, falling back to input", error);
  }
  els.importMapSetInput?.click();
}

async function reloadMapSet() {
  const handle = blmapFileHandle || getActiveDocument()?.fileHandle || null;
  if (!handle || !supportsBlmapFilePicker()) {
    setMessage("再読み込みできる .blmap ファイルがありません。先に .blmap を読み込んでください。");
    syncBlmapPathUi();
    return;
  }
  if (!(await ensureFileHandlePermission(handle, "read"))) {
    setMessage("ファイルへのアクセスが許可されませんでした");
    return;
  }
  const file = await handle.getFile();
  const ok = reloadCurrentMapSet(
    await file.text(),
    file.name || getActiveDocument()?.fileName || "プロジェクト.blmap",
  );
  if (ok) await rememberBlmapHandle(handle);
}

function downloadUrl(url, filename, revoke = false) {
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  if (revoke) URL.revokeObjectURL(url);
}

function applyNoise() {
  if (!state.guidePoints.length) {
    setMessage("ノイズガイドがありません");
    return;
  }
  pushUndo();
  const radius = Number(els.noiseRadius.value);
  const density = Number(els.noiseDensity.value) / 100;
  const jitter = Number(els.noiseJitter.value);
  const code = state.selectedCode;
  for (const point of state.guidePoints) {
    const repeats = Math.max(1, Math.round(radius * density * 2));
    for (let i = 0; i < repeats; i++) {
      const angle = Math.random() * Math.PI * 2;
      const distance = Math.random() * radius;
      const jx = Math.round((Math.random() - 0.5) * jitter);
      const jy = Math.round((Math.random() - 0.5) * jitter);
      const cx = Math.round(point.x + Math.cos(angle) * distance + jx);
      const cy = Math.round(point.y + Math.sin(angle) * distance + jy);
      const oldBrush = state.brushSize;
      state.brushSize = Math.max(1, Math.round(Math.random() * radius));
      paintCell(cx, cy, code);
      state.brushSize = oldBrush;
    }
  }
  render();
  setMessage(`ノイズ適用: ${biomeByCode.get(code).jp}`);
}

function bindEvents() {
  document.querySelectorAll(".sidebar .tab").forEach((tab) => {
    tab.addEventListener("click", () => {
      document.querySelectorAll(".sidebar .tab").forEach((item) => item.classList.remove("active"));
      document.querySelectorAll(".sidebar .panel").forEach((item) => item.classList.remove("active"));
      tab.classList.add("active");
      document.getElementById(`${tab.dataset.tab}Tab`).classList.add("active");
      scheduleAutosave();
    });
  });

  els.addDocumentTabBtn?.addEventListener("click", () => newMap(256, 256));

  document.querySelectorAll("[data-new-width]").forEach((button) => {
    button.addEventListener("click", () => {
      newMap(Number(button.dataset.newWidth), Number(button.dataset.newHeight));
    });
  });
  document.getElementById("importInput").addEventListener("change", async (event) => {
    const file = event.target.files[0];
    if (!file) return;
    try {
      if (file.name.toLowerCase().endsWith(".json") || file.type.includes("json")) {
        importJson(await file.text(), els.importScale.value, file.name);
      } else {
        importImage(file);
      }
    } catch (error) {
      setMessage(error.message || "読込に失敗しました");
    }
    event.target.value = "";
  });
  document.getElementById("exportPngBtn").addEventListener("click", exportPng);
  document.getElementById("exportJsonBtn").addEventListener("click", exportJson);
  if (els.layerBiomeBtn) els.layerBiomeBtn.addEventListener("click", () => setActiveLayer("biome"));
  if (els.layerZoneBtn) els.layerZoneBtn.addEventListener("click", () => setActiveLayer("zone"));
  if (els.layerTierBtn) els.layerTierBtn.addEventListener("click", () => setActiveLayer("tier"));
  if (els.layerStoryBtn) els.layerStoryBtn.addEventListener("click", () => setActiveLayer("story"));
  if (els.zoneTransToggle) els.zoneTransToggle.addEventListener("change", (e) => { state.zoneTransparent = e.target.checked; render(); });
  if (els.zoneBiomeFilter) els.zoneBiomeFilter.addEventListener("change", (e) => { state.zoneBiomeFilter = e.target.value; });
  if (els.exportZoneJsonBtn) els.exportZoneJsonBtn.addEventListener("click", exportZoneJson);
  if (els.exportTierJsonBtn) els.exportTierJsonBtn.addEventListener("click", exportTierJson);
  if (els.exportStoryJsonBtn) els.exportStoryJsonBtn.addEventListener("click", exportStoryJson);
  if (els.storyChapterAddBtn) {
    els.storyChapterAddBtn.addEventListener("click", () => {
      setStoryChapterCount(STORY_CHAPTERS.length + 1);
      updateLayerUi();
      buildPalette();
      scheduleAutosave();
    });
  }
  if (els.storyChapterRemoveBtn) {
    els.storyChapterRemoveBtn.addEventListener("click", () => {
      if (STORY_CHAPTERS.length <= 1) return;
      const removedCode = storyChapterCode(STORY_CHAPTERS.length);
      const inUse = state.storyGrid.some((row) => row.includes(removedCode));
      if (inUse && !window.confirm(
        `第${STORY_CHAPTERS.length}章は塗られているセルがあります。パレットから外すと選べなくなります(塗り自体は残ります)。よろしいですか？`,
      )) return;
      setStoryChapterCount(STORY_CHAPTERS.length - 1);
      updateLayerUi();
      buildPalette();
      scheduleAutosave();
    });
  }
  if (els.coverageCheckBtn) els.coverageCheckBtn.addEventListener("click", runCoverageCheck);
  if (els.coverageFixBtn) els.coverageFixBtn.addEventListener("click", autoFixCoverage);
  if (els.coverageFillBtn) els.coverageFillBtn.addEventListener("click", fillUnpaintedCoverage);
  if (els.coverageShowToggle) els.coverageShowToggle.addEventListener("change", (e) => toggleDeadOverlay(e.target.checked));
  if (els.coverageResult) {
    els.coverageResult.addEventListener("click", (event) => {
      const line = event.target.closest(".cov-clickable");
      if (line?.dataset.coord) showCoordList(line.dataset.coord);
    });
  }
  if (els.coordModalList) {
    els.coordModalList.addEventListener("click", (event) => {
      const chip = event.target.closest(".coord-chip");
      if (chip) focusCell(Number(chip.dataset.x), Number(chip.dataset.y));
    });
  }
  if (els.coordModalClose) els.coordModalClose.addEventListener("click", hideCoordList);
  if (els.coordModal) {
    els.coordModal.addEventListener("click", (event) => {
      if (event.target === els.coordModal) hideCoordList(); // 背景クリックで閉じる
    });
  }
  if (els.importZoneInput) {
    els.importZoneInput.addEventListener("change", async (event) => {
      const file = event.target.files[0];
      if (!file) return;
      try {
        importZoneJson(await file.text());
      } catch (error) {
        setMessage(error.message || "地理圏JSONの読込に失敗しました");
      }
      event.target.value = "";
    });
  }
  if (els.importTierInput) {
    els.importTierInput.addEventListener("change", async (event) => {
      const file = event.target.files[0];
      if (!file) return;
      try {
        importTierJson(await file.text());
      } catch (error) {
        setMessage(error.message || "区画ティアJSONの読込に失敗しました");
      }
      event.target.value = "";
    });
  }
  if (els.cityLabelToggle) {
    els.cityLabelToggle.addEventListener("change", (event) => {
      state.showCityLabels = event.target.checked;
      renderGuide();
    });
  }
  if (els.clearCityLabelsBtn) els.clearCityLabelsBtn.addEventListener("click", clearCityLabels);
  if (els.importCityLabelsInput) {
    els.importCityLabelsInput.addEventListener("change", async (event) => {
      const file = event.target.files[0];
      if (!file) return;
      try {
        importCityLabelsCsv(await file.text());
      } catch (error) {
        setMessage(error.message || "都市ラベルCSVの読込に失敗しました");
      }
      event.target.value = "";
    });
  }
  if (els.cityLabelAddBtn) els.cityLabelAddBtn.addEventListener("click", addManualCityLabel);
  if (els.cityLabelPickBtn) {
    els.cityLabelPickBtn.addEventListener("click", () => {
      if (state.pickingLabelPoint) stopPickingLabelPoint();
      else startPickingLabelPoint();
    });
  }
  for (const input of [els.cityLabelNameInput, els.cityLabelXInput, els.cityLabelZInput]) {
    if (!input) continue;
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        addManualCityLabel();
      }
    });
  }
  if (els.cityLabelList) {
    els.cityLabelList.addEventListener("click", (event) => {
      const chip = event.target.closest(".city-label-chip");
      if (!chip) return;
      removeCityLabelAt(Number(chip.dataset.index));
    });
  }
  // 「地図で選択」モード中は次のcanvasクリックを座標取得に使い、通常の塗り操作へ渡さない。
  // ペイントのpointerdownより先に処理させるため capture フェーズで登録する。
  canvas.addEventListener(
    "pointerdown",
    (event) => {
      if (!state.pickingLabelPoint || !isTierLayer()) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      const point = canvasPoint(event);
      if (els.cityLabelXInput) els.cityLabelXInput.value = String(point.x);
      if (els.cityLabelZInput) els.cityLabelZInput.value = String(point.y);
      stopPickingLabelPoint();
      setMessage(`(${point.x}, ${point.y}) を選択しました。都市名を入力して追加してください。`);
      if (els.cityLabelNameInput) els.cityLabelNameInput.focus();
    },
    true,
  );
  if (els.exportCityLabelsBtn) els.exportCityLabelsBtn.addEventListener("click", exportCityLabelsCsv);
  // タグのドラッグ移動。タグを掴んだときだけ塗りへ渡さず、掴めなければ通常操作を素通しする。
  canvas.addEventListener(
    "pointerdown",
    (event) => {
      if (state.pickingLabelPoint) return; // 座標取得モードが優先
      if (!isTierLayer() || !state.showCityLabels || !state.cityLabels.length) return;
      if (event.button !== 0 || event.altKey) return;
      const index = findCityLabelAt(canvasPoint(event));
      if (index < 0) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      // 状態を先に立てる。setPointerCapture は未知のpointerIdで例外を投げうるので後段かつ try で包む
      state.draggingLabel = { index, moved: false, pointerId: event.pointerId };
      try {
        canvas.setPointerCapture?.(event.pointerId);
      } catch {
        /* ポインタキャプチャが取れなくてもドラッグ自体は成立する */
      }
      syncCanvasCursor();
      renderGuide();
    },
    true,
  );
  canvas.addEventListener(
    "pointermove",
    (event) => {
      const drag = state.draggingLabel;
      if (!drag) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      const point = canvasPoint(event);
      const label = state.cityLabels[drag.index];
      if (!label) return;
      const x = Math.max(0, Math.min(state.width - 1, point.x));
      const z = Math.max(0, Math.min(state.height - 1, point.y));
      if (label.x === x && label.z === z) return;
      if (!label.movedFrom) label.movedFrom = { x: label.x, z: label.z };
      label.x = x;
      label.z = z;
      drag.moved = true;
      els.cursorInfo.textContent = `x:${x} y:${z}`;
      renderGuide();
    },
    true,
  );
  const endLabelDrag = (event) => {
    const drag = state.draggingLabel;
    if (!drag) return;
    event.stopImmediatePropagation();
    state.draggingLabel = null;
    try {
      canvas.releasePointerCapture?.(drag.pointerId);
    } catch {
      /* キャプチャを取れていない場合は解放も不要 */
    }
    const label = state.cityLabels[drag.index];
    if (drag.moved && label) {
      // 元位置へ戻したら移動マークを消す
      if (label.movedFrom && label.movedFrom.x === label.x && label.movedFrom.z === label.z) {
        delete label.movedFrom;
      }
      renderCityLabelList();
      updateCityLabelSummary();
      setMessage(`「${label.name}」を (${label.x}, ${label.z}) へ移動しました。`);
    }
    renderGuide();
  };
  canvas.addEventListener("pointerup", endLabelDrag, true);
  canvas.addEventListener("pointercancel", endLabelDrag, true);
  if (els.importStoryInput) {
    els.importStoryInput.addEventListener("change", async (event) => {
      const file = event.target.files[0];
      if (!file) return;
      try {
        importStoryJson(await file.text());
      } catch (error) {
        setMessage(error.message || "ストーリーJSONの読込に失敗しました");
      }
      event.target.value = "";
    });
  }
  if (els.exportMapSetBtn) {
    els.exportMapSetBtn.addEventListener("click", () => {
      exportMapSet().catch((error) => setMessage(error.message || ".blmap の保存に失敗しました"));
    });
  }
  if (els.exportMapSetAsBtn) {
    els.exportMapSetAsBtn.addEventListener("click", () => {
      exportMapSetAs().catch((error) => setMessage(error.message || ".blmap の保存に失敗しました"));
    });
  }
  if (els.importMapSetBtn) {
    els.importMapSetBtn.addEventListener("click", () => {
      openMapSet().catch((error) => setMessage(error.message || ".blmap の読込に失敗しました"));
    });
  }
  if (els.reloadMapSetBtn) {
    els.reloadMapSetBtn.addEventListener("click", () => {
      reloadMapSet().catch((error) => setMessage(error.message || ".blmap の再読み込みに失敗しました"));
    });
  }
  if (els.importMapSetInput) {
    els.importMapSetInput.addEventListener("change", async (event) => {
      const file = event.target.files[0];
      if (!file) return;
      try {
        const ok = importMapSet(await file.text(), file.name || "プロジェクト.blmap");
        if (ok) {
          // input 経由では上書きハンドルは取れないが、ファイル名はタブごとに覚えておく
          if (getActiveDocument()) getActiveDocument().fileName = file.name || defaultBlmapFilename();
          syncBlmapPathUi();
        }
      } catch (error) {
        setMessage(error.message || ".blmap の読込に失敗しました");
      }
      event.target.value = "";
    });
  }
  document.getElementById("clearMapBtn").addEventListener("click", clearCurrentMap);
  document.getElementById("clearZoneMapBtn").addEventListener("click", clearZoneMap);
  document.getElementById("clearStoryMapBtn")?.addEventListener("click", clearStoryMap);
  document.getElementById("applyCanvasSizeBtn").addEventListener("click", () => {
    applyCanvasSize(els.canvasWidthInput.value, els.canvasHeightInput.value);
  });
  document.querySelectorAll('input[name="canvasSizeMode"]').forEach((input) => {
    input.addEventListener("change", syncCanvasAnchorUi);
  });
  syncCanvasAnchorUi();
  const applySizeOnEnter = (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      applyCanvasSize(els.canvasWidthInput.value, els.canvasHeightInput.value);
    }
  };
  els.canvasWidthInput.addEventListener("keydown", applySizeOnEnter);
  els.canvasHeightInput.addEventListener("keydown", applySizeOnEnter);
  els.canvasWidthInput.addEventListener("input", () => syncLinkedSizeInput("width"));
  els.canvasHeightInput.addEventListener("input", () => syncLinkedSizeInput("height"));
  els.aspectLockBtn.addEventListener("click", () => {
    setAspectRatioLocked(!state.aspectRatioLocked);
    setMessage(state.aspectRatioLocked ? "縦横比を固定しました" : "縦横比ロックを解除しました");
  });
  syncAspectLockButton();
  document.getElementById("undoBtn").addEventListener("click", undo);
  document.getElementById("redoBtn").addEventListener("click", redo);
  els.selectionConfirmBtn?.addEventListener("click", () => confirmPendingAction());
  els.selectionCancelBtn?.addEventListener("click", () => cancelPendingAction());

  document.addEventListener("keydown", (event) => {
    if (event.key === "Alt") {
      state.optionKeyHeld = true;
      syncCanvasCursor();
    }
    // スケール中の Shift 押下は即座に縦横比固定を反映する
    if (event.key === "Shift" && state.isDrawing && state.selectInteraction?.type === "scale") {
      updateScaleInteractionFromPointer(true);
    }
    if (event.key === "Escape") {
      if (state.pickingLabelPoint) {
        stopPickingLabelPoint();
        setMessage("座標取得をキャンセルしました。");
        return;
      }
      if (els.coordModal && !els.coordModal.hidden) {
        hideCoordList();
        return;
      }
      if (state.pendingCrop || state.cropInteraction) {
        cancelPendingCrop();
        return;
      }
      if (state.pendingSelectionEdit) {
        cancelPendingSelectionEdit();
        return;
      }
      if (state.selection || state.selectInteraction) {
        clearSelection();
        renderGuide();
        setMessage("選択を解除しました");
      }
      return;
    }
    if (!(event.metaKey || event.ctrlKey) || event.altKey) return;
    const target = event.target;
    if (
      target instanceof HTMLTextAreaElement ||
      (target instanceof HTMLElement && target.isContentEditable) ||
      (target instanceof HTMLInputElement && !["range", "file", "button", "checkbox", "radio"].includes(target.type))
    ) {
      return;
    }
    const key = event.key.toLowerCase();
    if (key === "z" && event.shiftKey) {
      event.preventDefault();
      redo();
    } else if (key === "z") {
      event.preventDefault();
      undo();
    }
  });
  document.addEventListener("keyup", (event) => {
    if (event.key === "Alt") {
      state.optionKeyHeld = false;
      syncCanvasCursor();
    }
    if (event.key === "Shift" && state.isDrawing && state.selectInteraction?.type === "scale") {
      updateScaleInteractionFromPointer(false);
    }
  });
  window.addEventListener("blur", () => {
    state.optionKeyHeld = false;
    syncCanvasCursor();
  });
  document.getElementById("fitBtn").addEventListener("click", () => {
    fitToView();
    render();
  });
  document.getElementById("clearHighlightBtn").addEventListener("click", () => {
    state.highlight.clear();
    syncPaletteState();
    render();
  });
  document.getElementById("clearMaskBtn").addEventListener("click", () => {
    activeMaskSet().clear();
    syncPaletteState();
    scheduleAutosave();
  });
  document.getElementById("maskAllBtn").addEventListener("click", () => {
    if (isOverlayLayer()) for (const item of activePalette()) activeMaskSet().add(item.code);
    else for (const biome of BIOMES) state.mask.add(biome.code);
    syncPaletteState();
    scheduleAutosave();
  });
  document.getElementById("applyNoiseBtn").addEventListener("click", applyNoise);
  document.getElementById("clearGuideBtn").addEventListener("click", () => {
    state.guidePoints = [];
    renderGuide();
    scheduleAutosave();
  });
  document.getElementById("addReplaceRuleBtn").addEventListener("click", () => {
    state.replaceRules.push(createReplaceRule());
    renderReplaceRules();
    scheduleAutosave();
    refreshReplacePreviewIfActive();
  });
  document.getElementById("previewReplaceRulesBtn").addEventListener("click", previewReplaceRules);
  document.getElementById("clearReplacePreviewBtn").addEventListener("click", clearReplacePreview);
  document.getElementById("runReplaceRulesBtn").addEventListener("click", applyReplaceRules);

  els.toolField.addEventListener("change", (event) => {
    const input = event.target;
    if (!(input instanceof HTMLInputElement) || input.name !== "tool") return;
    state.tool = input.value;
    syncToolUi();
    scheduleAutosave();
  });
  els.brushSizeField.querySelectorAll("[data-brush-size]").forEach((button) => {
    button.addEventListener("click", () => {
      state.brushSize = Number(button.dataset.brushSize);
      syncBrushSizeUi();
      scheduleAutosave();
    });
  });
  els.zoomRange.addEventListener("input", () => {
    const wrapRect = wrap.getBoundingClientRect();
    const level = ZOOM_LEVELS[Number(els.zoomRange.value)] ?? 4;
    applyZoom(level, wrapRect.left + wrap.clientWidth / 2, wrapRect.top + wrap.clientHeight / 2);
    render();
  });
  els.showGridToggle.addEventListener("change", () => {
    state.showGrid = els.showGridToggle.checked;
    renderGuide();
    scheduleAutosave();
  });
  [els.noiseRadius, els.noiseDensity, els.noiseJitter].forEach((input) => {
    input.addEventListener("input", () => {
      updateInfo();
      scheduleAutosave();
    });
  });

  window.addEventListener("beforeunload", flushAutosave);

  bindPinchZoom();

  canvas.addEventListener("pointerdown", (event) => {
    if (state.isPinching || pinchZoomActivePointers.size > 1) return;
    const point = canvasPoint(event);
    if (isOptionPickActive(event)) {
      pickBiomeAt(point.x, point.y);
      return;
    }
    state.isDrawing = true;
    state.lastCell = point;
    canvas.setPointerCapture(event.pointerId);
    if (state.tool === "pan") {
      state.panStart = { x: event.clientX, y: event.clientY };
      state.wrapScrollStart = { x: wrap.scrollLeft, y: wrap.scrollTop };
      return;
    }
    if (state.tool === "picker") {
      pickBiomeAt(point.x, point.y);
      return;
    }
    if (state.tool === "fill") {
      floodFill(point.x, point.y);
      return;
    }
    if (isOverlayLayer() && state.tool === "zone-magic-erase") {
      if (activeGrid()[point.y]?.[point.x] !== activeUnpaintedCode() && canPaint(point.x, point.y)) {
        pushUndo();
        magicEraseZone(point.x, point.y);
      }
      state.isDrawing = false;
      return;
    }
    if (state.tool === "guide") {
      state.guidePoints.push(point);
      renderGuide();
      return;
    }
    if (state.tool === "crop") {
      if (state.pendingSelectionEdit) {
        setMessage("先に○または×で変形を確定/キャンセルしてください");
        state.isDrawing = false;
        return;
      }
      const clamped = {
        x: Math.max(0, Math.min(state.width - 1, point.x)),
        y: Math.max(0, Math.min(state.height - 1, point.y)),
      };
      state.pendingCrop = null;
      syncSelectionConfirmUi();
      state.cropInteraction = { start: clamped, current: { ...clamped } };
      renderGuide();
      return;
    }
    if (state.tool === "select") {
      if (state.pendingCrop) {
        setMessage("先に○または×で切り取りを確定/キャンセルしてください");
        state.isDrawing = false;
        return;
      }
      const pointF = canvasPointFloat(event);
      const handle = hitSelectionHandle(pointF);
      const working = getWorkingSelection();
      if (state.selection && handle?.type === "rotate") {
        const bounds = selectionBounds(working.cells);
        state.selectInteraction = {
          type: "rotate",
          handle: handle.id,
          baseEntries: working.entries.map((entry) => ({ ...entry })),
          center: { cx: bounds.cx, cy: bounds.cy },
          startAngle: Math.atan2(pointF.y - bounds.cy, pointF.x - bounds.cx),
          angle: 0,
        };
        renderGuide();
        return;
      }
      if (state.selection && (handle?.type === "scale-corner" || handle?.type === "scale-edge")) {
        const bounds = selectionBounds(working.cells);
        // 直前も同じ選択に対するスケールなら、元エントリと累積変換を引き継いで
        // 縮小→拡大でも原データから生成する（再サンプリングによる浸食を防ぐ）
        const prior = state.pendingSelectionEdit?.scaleTransform;
        state.selectInteraction = {
          type: "scale",
          mode: handle.type,
          handle: handle.id,
          sourceEntries: (prior ? prior.sourceEntries : working.entries).map((entry) => ({ ...entry })),
          baseTransform: prior
            ? { sx: prior.sx, sy: prior.sy, tx: prior.tx, ty: prior.ty }
            : { sx: 1, sy: 1, tx: 0, ty: 0 },
          baseBounds: bounds,
          scale: { anchorX: bounds.cx, anchorY: bounds.cy, scaleX: 1, scaleY: 1 },
        };
        renderGuide();
        return;
      }
      if (state.selection && isDisplayedCellSelected(point.x, point.y)) {
        state.selectInteraction = {
          type: "move",
          grab: point,
          offset: { dx: 0, dy: 0 },
          baseCells: new Map(working.cells),
          baseEntries: working.entries.map((entry) => ({ ...entry })),
        };
      } else {
        if (state.pendingSelectionEdit) {
          setMessage("先に○または×で変形を確定/キャンセルしてください");
          state.isDrawing = false;
          return;
        }
        clearSelection();
        state.selectInteraction = { type: "lasso", points: [point] };
      }
      renderGuide();
      return;
    }
    pushUndo();
    if (isOverlayLayer() && state.tool === "zone-erase") eraseZoneBrush(point.x, point.y);
    else paintCell(point.x, point.y);
  });

  canvas.addEventListener("pointermove", (event) => {
    if (state.draggingLabel) return; // タグのドラッグ中は塗り/選択の追従を止める
    const point = canvasPoint(event);
    state.lastCanvasPoint = point;
    state.lastCanvasPointFloat = canvasPointFloat(event);
    els.cursorInfo.textContent = `x:${point.x} y:${point.y}`;
    syncCanvasCursor();
    updateSelectionTabHover(event);
    if (state.isPinching) return;
    if (!state.isDrawing || isOptionPickActive(event)) return;
    if (state.tool === "pan") {
      wrap.scrollLeft = state.wrapScrollStart.x - (event.clientX - state.panStart.x);
      wrap.scrollTop = state.wrapScrollStart.y - (event.clientY - state.panStart.y);
      return;
    }
    if (state.tool === "guide") {
      state.guidePoints.push(point);
      renderGuide();
      return;
    }
    if (state.tool === "crop" && state.cropInteraction) {
      state.cropInteraction.current = {
        x: Math.max(0, Math.min(state.width - 1, point.x)),
        y: Math.max(0, Math.min(state.height - 1, point.y)),
      };
      renderGuide();
      return;
    }
    if (state.tool === "select" && state.selectInteraction?.type === "lasso") {
      const last = state.selectInteraction.points.at(-1);
      if (!last || last.x !== point.x || last.y !== point.y) {
        state.selectInteraction.points.push(point);
      }
      renderGuide();
      return;
    }
    if (state.tool === "select" && state.selectInteraction?.type === "move") {
      state.selectInteraction.offset = {
        dx: point.x - state.selectInteraction.grab.x,
        dy: point.y - state.selectInteraction.grab.y,
      };
      renderGuide();
      return;
    }
    if (state.tool === "select" && state.selectInteraction?.type === "rotate") {
      const { center, startAngle } = state.selectInteraction;
      const pointF = state.lastCanvasPointFloat;
      const currentAngle = Math.atan2(pointF.y - center.cy, pointF.x - center.cx);
      state.selectInteraction.angle = currentAngle - startAngle;
      renderGuide();
      return;
    }
    if (state.tool === "select" && state.selectInteraction?.type === "scale") {
      updateScaleInteractionFromPointer(event.shiftKey);
      return;
    }
    if (isOverlayLayer() && state.tool === "zone-erase") lineEraseZone(state.lastCell, point);
    else if (state.tool === "paint") linePaint(state.lastCell, point);
    else return;
    state.lastCell = point;
  });

  canvas.addEventListener("pointerup", (event) => {
    clearSelectionTabHover();
    if (finishCrossTabSelectionDrag()) return;
    if (state.cropInteraction) {
      const rect = normalizeCropRect(state.cropInteraction.start, state.cropInteraction.current);
      state.cropInteraction = null;
      state.isDrawing = false;
      state.lastCell = null;
      if (rect.width < 1 || rect.height < 1) {
        clearPendingCrop({ silent: true });
        renderGuide();
        return;
      }
      setPendingCrop(rect);
      renderGuide();
      return;
    }
    if (state.selectInteraction?.type === "lasso") {
      finalizeLasso(state.selectInteraction.points);
      state.selectInteraction = null;
      state.isDrawing = false;
      state.lastCell = null;
      renderGuide();
      return;
    }
    if (state.selectInteraction?.type === "move") {
      const rect = canvas.getBoundingClientRect();
      const insideCanvas = event.clientX >= rect.left && event.clientX <= rect.right
        && event.clientY >= rect.top && event.clientY <= rect.bottom;
      if (!insideCanvas) {
        state.selectInteraction = null;
        state.isDrawing = false;
        state.lastCell = null;
        renderGuide();
        return;
      }
      bakePendingFromDisplayed();
      state.selectInteraction = null;
      state.isDrawing = false;
      state.lastCell = null;
      renderGuide();
      return;
    }
    if (state.selectInteraction?.type === "rotate") {
      bakePendingFromDisplayed();
      state.selectInteraction = null;
      state.isDrawing = false;
      state.lastCell = null;
      renderGuide();
      return;
    }
    if (state.selectInteraction?.type === "scale") {
      bakePendingFromDisplayed();
      state.selectInteraction = null;
      state.isDrawing = false;
      state.lastCell = null;
      renderGuide();
      return;
    }
    const wasDrawing = state.isDrawing;
    state.isDrawing = false;
    state.lastCell = null;
    if (wasDrawing) {
      flushDirtyMapRender();
      flushAutosave();
    }
  });
  canvas.addEventListener("pointerenter", () => {
    if (state.optionKeyHeld) syncCanvasCursor();
  });
  canvas.addEventListener("pointerleave", () => {
    if (state.tool === "select" && state.selectInteraction?.type === "move" && state.isDrawing) return;
    const wasDrawing = state.isDrawing;
    state.isDrawing = false;
    state.lastCell = null;
    state.lastCanvasPoint = null;
    state.lastCanvasPointFloat = null;
    hideBrushCursor();
    if (wasDrawing) {
      flushDirtyMapRender();
      flushAutosave();
    }
  });
  canvas.addEventListener("pointercancel", () => {
    clearSelectionTabHover();
    crossTabSelectionDrag = null;
  });
}

async function init() {
  buildPalette();
  bindEvents();
  const restored = await loadAutosave();
  if (!restored) {
    state.grid = createGrid(state.width, state.height, "OCN");
  }
  ensureZoneGrid();
  ensureTierGrid();
  ensureStoryGrid();
  if (!documents.size) {
    const id = nextDocumentId();
    documents.set(id, {
      id,
      title: restored ? "復元したマップ" : "新規マップ",
      state: captureDocumentState(),
      panelState: capturePanelState(),
      scrollLeft: 0,
      scrollTop: 0,
      fileHandle: null,
      fileName: null,
    });
    activeDocumentId = id;
  }
  updateLayerUi();
  buildPalette();
  buildZoneBiomeFilter();
  renderReplaceRules();
  syncPaletteState();
  syncToolUi();
  syncBrushSizeUi();
  resizeCanvases();
  render();
  renderDocumentTabs();
  restoreBlmapHandle().catch((error) => console.warn("blmap path restore failed", error));
  setMessage(restored ? "前回の作業を復元しました" : "準備完了");
  if (new URLSearchParams(location.search).has("test")) {
    window.__mapMakerTest = {
      ready: true,
      getCell: (x, y) => state.grid[y]?.[x] ?? null,
      getZoneCell: (x, y) => state.zoneGrid[y]?.[x] ?? null,
      getTierCell: (x, y) => state.tierGrid[y]?.[x] ?? null,
      getStoryCell: (x, y) => state.storyGrid[y]?.[x] ?? null,
      getStoryChapterCount: () => STORY_CHAPTERS.length,
      mapSetJson: () => JSON.stringify(buildMapSetPayload()),
      loadMapSetJson: (text) => importMapSet(text, "test.blmap"),
      reloadMapSetJson: (text, title = "test.blmap") => reloadCurrentMapSet(text, title),
      storyRegionsJson: () => JSON.stringify(buildStoryRegionsPayload()),
      loadStoryRegionsJson: (text) => importStoryJson(text),
      getLayer: () => state.activeLayer,
      setGrids: (brows, zrows) => {
        state.height = brows.length;
        state.width = brows[0].length / 3;
        state.grid = brows.map((r) => { const c = []; for (let i = 0; i < r.length; i += 3) c.push(r.slice(i, i + 3)); return c; });
        state.zoneGrid = zrows.map((r) => { const c = []; for (let i = 0; i < r.length; i += 3) c.push(r.slice(i, i + 3)); return c; });
        ensureTierGrid();
        // ensureStoryGrid() は寸法が変わらなければ既存の塗りを保持してしまう(zoneGrid は
        // 上で明示的に丸ごと差し替えている)。setGrids はテスト用に「まっさらな状態」を
        // 期待する呼び出しのため、storyGrid も明示的に空へ差し替える。
        state.storyGrid = createGrid(state.width, state.height, STORY_UNPAINTED);
        setActiveLayer("zone");
        resizeCanvases();
        render();
      },
      covResultText: () => els.coverageResult?.textContent ?? "",
      getCursor: () => (state.lastCanvasPoint ? { ...state.lastCanvasPoint } : null),
      getTool: () => state.tool,
      getBrushSize: () => state.brushSize,
      getZoom: () => state.zoom,
      setZoom: (zoom) => {
        state.zoom = normalizeZoom(zoom);
        syncZoomUi();
        resizeCanvases(false);
        render();
      },
      setBiomeRows: (rows) => {
        state.height = rows.length;
        state.width = rows[0].length / 3;
        state.grid = rows.map((row) => chunkString(row, 3));
        state.zoneGrid = createGrid(state.width, state.height, ZONE_UNPAINTED);
        state.tierGrid = createGrid(state.width, state.height, TIER_UNPAINTED);
        state.storyGrid = createGrid(state.width, state.height, STORY_UNPAINTED);
        state.activeLayer = "biome";
        state.selection = null;
        state.pendingSelectionEdit = null;
        updateLayerUi();
        buildPalette();
        resizeCanvases();
        render();
      },
      selectCells: (points) => {
        const keys = points.map(({ x, y }) => `${x},${y}`);
        const cells = buildSelectionCells(keys, state.grid);
        state.selection = { cells, entries: entriesFromCells(cells) };
        state.pendingSelectionEdit = null;
        state.tool = "select";
        syncToolUi();
        renderGuide();
      },
      getTabs: () => [...documents.values()].map((documentRecord) => ({
        id: documentRecord.id,
        title: documentRecord.title,
        active: documentRecord.id === activeDocumentId,
      })),
      activateTab: (id) => activateDocument(id),
    };
  }
}

init().catch((error) => console.error("init failed", error));
