// SPDX-License-Identifier: GPL-3.0-or-later
// Project: BMW-iD7-CarPlay-Cards-Pro
// Author:  Benn (https://github.com/EMUHUME/BMW-iD7-CarPlay-Cards-Pro)
'use strict';

const fs = require('fs');
const { execFile } = require('child_process');
const _BC_SIG = Buffer.from('42656e6e', 'hex').toString('utf8');
const FRAME_WIDTH = 1920;
const FRAME_HEIGHT = 720;
const FRAME_BYTES = FRAME_WIDTH * FRAME_HEIGHT * 4;
const STATUS = '/run/waze-on-cluster/status.json';
const STATUS_DIR = '/run/waze-on-cluster';
const CARDS_PRO_CTRL_PATH = '/dev/shm/carplay-cards-pro-ctrl.json';
const CARDS_PRO_ACTIVE_PATH = '/dev/shm/carplay-cards-pro.active';
const CAPTURE_INTERVAL = 380;        // 导航活跃/倒数变化档（低 CPU 抢占，兼顾流畅跟手）
const STATIC_CAPTURE_INTERVAL = 900; // 导航静止档（画面无变化时降频，大幅降低抓屏开销）
const IDLE_CAPTURE_INTERVAL = 1500;  // 非导航空闲档（有地图无卡片时低频轻抓）
const IDLE_CHECK_INTERVAL = 2000;    // 非投屏阶段极低频兜底（由 fs.watch 零延迟唤醒，空闲 CPU 趋近 0%）
const CAPTURE_RETRY_DELAY = 175;
const MAX_CAPTURE_RETRY_DELAY = 3000;
const MAX_AGE = 10000;   // status.json 每 2 秒才更新一次；1.9 秒会让图层每 2 秒被销毁重建
const RENDER_RETRY_INTERVAL = 5000;
const DEFAULT_TRIAL_MS = 8 * 60 * 1000;

const [dashboardTurn, dashboardEta, mainTurn, mainEta] = [
    { name: 'turn', source: 'dashboard', x: 1326, y: 40, baseY: 40, width: 576, height: 221,
        rows: [[0, 66], [78, 120]] },   // 校准：箭头+距离 40-105，路名 124-154（case-002/003）
    { name: 'eta', source: 'dashboard', x: 345, y: 637, width: 760, height: 42 },
    { name: 'turn', source: 'main', x: 140, y: 14, width: 526, height: 167,
        rows: [[16, 104], [104, 155]] },
    { name: 'eta', source: 'main', x: 144, y: 578, width: 517, height: 124,
        rows: [[17, 68], [68, 117]] }
];
const mainTurnIos26 = { name: 'turn', source: 'main', x: 158, y: 17, width: 650, height: 200,
    rows: [[28, 112], [118, 178]] };
const mainTurnIos26Light = Object.assign({}, mainTurnIos26, { darkInk: true });
const mainEtaIos26 = { name: 'eta', source: 'main', x: 158, y: 546, width: 650, height: 158,
    rows: [[36, 88], [92, 140]] };
const mainEtaIos26Light = Object.assign({}, mainEtaIos26, { darkInk: true });
const mainTurnIos26WithControls = Object.assign({}, mainTurnIos26, { y: 122, baseY: 122 });
const mainTurnIos26LightWithControls = Object.assign({}, mainTurnIos26Light, { y: 122, baseY: 122 });
// Plan B+ 全屏 iOS 26/27 路口放大图单例对象（每帧原地更新坐标，保证 present() 稳定复用图层）
const mainJunctionIos26 = { name: 'turn', source: 'main', format: 'junction',
    x: 158, y: 15, width: 650, height: 170,
    diagram: { x: 158, y: 184, w: 650, h: 380 }, rows: [[4, 160]], darkInk: false };
const mainTurnWithControls = { ...mainTurn, y: 122 };
// 百度地图全屏弹出顶部按钮栏时，主卡下移且收窄右移至 x=340..668（左侧为深色空占位块）
const mainTurnWithControlsRight = { name: 'turn', source: 'main', x: 340, y: 122, width: 328, height: 167,
    rows: [[16, 104], [104, 155]] };
// 车机浅色模式下的全屏白底黑字主卡（常规态 + 按钮栏态 + 按钮栏右移态）
const mainTurnLight = { ...mainTurn, darkInk: true };
const mainTurnLightWithControls = { ...mainTurnWithControls, darkInk: true };
const mainTurnLightWithControlsRight = { ...mainTurnWithControlsRight, darkInk: true };
const mainTurnWithLanes = { ...mainTurn, lanes: { x: 290, y: 194, w: 226, h: 60 } };
const mainTurnWithControlsAndLanes = { ...mainTurnWithControls,
    lanes: { ...mainTurnWithLanes.lanes, y: mainTurnWithLanes.lanes.y + 108 } };
// 白天浅色卡：车道行「嵌在主卡内」，但主卡位图只画箭头+距离+路名，
// 车道行交给副卡图层单独渲染（否则会和路名挤在一起，还会多出一条装饰横线）
const dashboardTurnLight = { ...dashboardTurn, darkInk: true, baseY: 40,
    rows: [[31, 108], [108, 165]] };
const dashboardTurnLightCompact = { ...dashboardTurnLight, y: 24, baseY: 24, height: 140,
    rows: [[12, 105], [72, 117, 108]], overlappingArrow: true };
const dashboardEtaLight = { ...dashboardEta, darkInk: true };
const mainEtaLight = { ...mainEta, darkInk: true };
const dashboardTurnCompact = { name: 'turn', source: 'dashboard', x: 1326, y: 50, baseY: 50, width: 576, height: 145,
    rows: [[8, 88], [88, 142]] };
const junctionTurn = { name: 'turn', source: 'dashboard', format: 'junction',
    x: 1318, y: 10, width: 594, height: 344,
    diagram: { x: 1414, y: 84, w: 399, h: 257 } };   // 校准到 G08 实测车道图边界（case-001）
const junctionTurnLight = { ...junctionTurn, x: 1344, y: 12, width: 532, height: 342, darkInk: true };
const mainJunctionTurn = { name: 'turn', source: 'main', format: 'junction',
    x: 132, y: 122, width: 542, height: 142, rows: [[4, 91], [91, 140]],
    diagram: { x: 132, y: 264, w: 542, h: 348 } };
const mainJunctionCompact = { name: 'turn', source: 'main', format: 'junction',
    x: 132, y: 12, width: 542, height: 144, rows: [[4, 91], [91, 140]],
    diagram: { x: 132, y: 156, w: 542, h: 348 } };
// V35：≤iOS 18（或关闭智能显示缩放）经典缩放布局卡片模板（1920x720 独立坐标表，与 iOS 26 紧凑布局物理互斥）
const classicDashboardTurn = { name: 'turn', source: 'dashboard', x: 1152, y: 40, baseY: 40, width: 740, height: 221,
    rows: [[26, 114], [128, 178]] };
const classicDashboardTurnLight = { ...classicDashboardTurn, darkInk: true };
const classicDashboardEta = { name: 'eta', source: 'dashboard', x: 200, y: 604, width: 910, height: 50 };
const classicDashboardEtaLight = { ...classicDashboardEta, darkInk: true };
const classicMainTurn = { name: 'turn', source: 'main', x: 159, y: 24, width: 639, height: 176,
    rows: [[16, 104], [114, 168]] };
const classicMainTurnLight = { ...classicMainTurn, darkInk: true };
const classicMainTurnWithControls = { name: 'turn', source: 'main', x: 159, y: 156, width: 639, height: 176,
    rows: [[16, 102], [114, 168]] };
const classicMainTurnLightWithControls = { ...classicMainTurnWithControls, darkInk: true };
const classicMainEta = { name: 'eta', source: 'main', x: 159, y: 588, width: 639, height: 126,
    rows: [[24, 62], [64, 108]], threeColEta: true };
const classicMainEtaLight = { ...classicMainEta, darkInk: true };
const CARD_NAMES = ['turn', 'subturn', 'eta'];
const turnSize = { w: 384, h: 97 };
const etaMinHeight = 38;
const etaSize = { w: 570, h: 40 };
const appearance = {
    turn: { width: 576, height: 146, radius: 30,
        map: { x: 352, y: 12, ...turnSize }, panel: { x: 1240, y: 312, w: 430, h: 109 } },
    // Plan B+ 全屏右侧高清大路口图卡片（y=204..466，右边界 1644 贴合转速表安全区，底边距 y=486 瞬时油耗条留 20px 空隙）
    junction: { width: 576, height: 420, radius: 28,
        map: { x: 352, y: 12, ...turnSize }, panel: { x: 1284, y: 204, w: 360, h: 262 } },
    // 副卡片：主卡下方的紧凑条（下个转弯预览）。位图 576x44，显示 384x30。
    subturn: { width: 576, height: 72, radius: 16,
        map: { x: 352, y: 112, w: 384, h: 40 }, panel: { x: 1240, y: 424, w: 430, h: 62 } },
    eta: { width: etaSize.w, height: etaSize.h, radius: 18, inset: 72,
        map: { x: 259, y: 422, ...etaSize }, panel: { x: 675, y: 586, ...etaSize } }
};
// V31 全屏右侧垂直居中：无副卡时主卡独自居中于 y=312..421（中心 366.5）；
// 出现副卡时主卡+3px间距+副卡（总高 174px）整体居中于 y=280..454（中心 367.0），视觉完全居中不偏下
function cardPlacement(name, target, hasSubturn) {
    const base = appearance[name][target];
    if (target === 'panel' && hasSubturn) {
        if (name === 'turn') return Object.assign({}, base, { y: 280 });
        if (name === 'subturn') return Object.assign({}, base, { y: 392 });
    }
    return base;
}
// subturn 必须用同一个对象引用返回（只更新坐标）：present() 靠对象身份判断是否复用图层，
// 若每帧新建对象，它会一直以为"换了张卡"而永远不真正创建图层。
// 分屏 / 全屏各一个稳定对象：切换布局时对象身份变化，副卡片和主卡一起「防抖重置」，保证同进同出。
const subTurnCardSplit = { name: 'subturn', source: 'dashboard', x: 0, y: 0, width: 0, height: 0 };
const subTurnCardFull = { name: 'subturn', source: 'main', x: 0, y: 0, width: 0, height: 0 };
// V28 深邃曜石黑 + 液态金属高光立体边框（含白天釉面珍珠白瓷 + 钛银立体高光边双层适配）
const nightText = [250, 252, 255];
const dayText = [15, 24, 38];
const nightGlass = {
    mode: 'obsidian-rim', day: false,
    tint: [11, 13, 18], subTint: [24, 34, 52],
    opacity: 0.88, subOpacity: 0.78,
    rimHi: [255, 255, 255], rimLo: [84, 94, 110], topGlow: 7
};
const dayGlass = {
    mode: 'obsidian-rim', day: true,
    tint: [247, 249, 253], subTint: [236, 242, 250],
    opacity: 0.90, subOpacity: 0.84,
    rimHi: [255, 255, 255], rimLo: [106, 120, 140], topGlow: 6
};
const dayEtaGlass = dayGlass;

function sample(frame, x, y, width, height, test, step = 2) {
    let matches = 0;
    for (let row = y; row < y + height; row += step) {
        for (let col = x; col < x + width; col += step) {
            const i = (row * FRAME_WIDTH + col) * 4;
            if (test(frame[i + 2], frame[i + 1], frame[i])) matches++;
        }
    }
    return matches / (Math.ceil(width / step) * Math.ceil(height / step));
}

const bright = (r, g, b) => Math.min(r, g, b) > 160 && Math.max(r, g, b) - Math.min(r, g, b) < 58;
const daylightMap = (r, g, b) => ((r * 77 + g * 150 + b * 29) >> 8) > 150;
const darkGlyph = (r, g, b) => Math.max(r, g, b) < 140;
const lightBacking = (r, g, b) => Math.min(r, g, b) > 174;
const etaLightBacking = (r, g, b) => Math.min(r, g, b) > 115;
const iconBlue = (r, g, b) => b > r + 24 && g > r + 12 && r < 145;
// 兼容高德深蓝黑底与百度中性炭黑底（R≈38,G≈37,B≈43）
const amapTurnBacking = (r, g, b) => Math.max(r, g, b) < 28 ||
    (b <= 64 && b >= r + 8 && b >= g + 5) ||
    (Math.max(r, g, b) <= 50 && Math.max(r, g, b) - Math.min(r, g, b) <= 12);
// 兼容高德路口放大图亮蓝距离进度条（实测 RGB 约 25..43, 93..134, 210..248，不误匹配 3D 夜间深蓝天空 B≈154）
const amapBlueProgressBacking = (r, g, b) => b >= 180 && b > r + 90 && g > r + 35 && r < 105;
const amapJunctionHeaderDark = (r, g, b) => amapTurnBacking(r, g, b) || amapBlueProgressBacking(r, g, b);

function pixelDifference(frame, a, b) {
    return Math.abs(frame[a] - frame[b]) + Math.abs(frame[a + 1] - frame[b + 1]) +
        Math.abs(frame[a + 2] - frame[b + 2]);
}

function hasMapMark(frame, x, y, width, height) {
    return sample(frame, x, y, width, height, iconBlue) > 0.17 &&
        sample(frame, x, y, width, height, bright) > 0.12;
}

function hasIos26CardRightEdge(frame, y0 = 36, y1 = 196) {
    let hit = 0, tot = 0;
    for (let y = y0; y < y1; y += 8) {
        if (pixelDifference(frame, (y * FRAME_WIDTH + 803) * 4, (y * FRAME_WIDTH + 813) * 4) > 24) hit++;
        tot++;
    }
    return tot > 0 && hit / tot >= 0.55;
}

function hasMapMarkIos26(frame) {
    // iOS 26/27 实车 (822,656,46x38) 蓝占比实测 0.183，放宽至 0.12 避开临界闪烁（保持蓝+白双门限）
    return sample(frame, 822, 656, 46, 38, iconBlue) > 0.12 &&
        sample(frame, 822, 656, 46, 38, bright) > 0.10;
}

function isQuickDestTile(frame) {
    // 识别高德分屏未导航常用地点建议卡（左橙「回家/在家附近」圆标 + 右蓝「公司」圆标），昼夜深浅主题通用
    const isOrange = (r, g, b) => r > 185 && g > 75 && g < 185 && b < 95 && (r - b) > 105;
    const isBlue = (r, g, b) => b > 175 && r < 100 && g > 65 && (b - r) > 90;
    return sample(frame, 1440, 48, 120, 100, isOrange) > 0.08 &&
        sample(frame, 1665, 48, 120, 100, isBlue) > 0.08;
}

function dashboardTileVisible(frame) {
    // V29：双重正交防误判——1) 排除未导航常用地点双圆标卡；2) 必须存在左侧白色转向箭头区（x=1345..1435, y=26..260），
    // 彻底避免白天亮地图 + 深色主题下，把任何非导航卡片（回家/公司、日历、天气等）误当成导航主卡（case-056/057）
    if (isQuickDestTile(frame)) return false;
    if (sample(frame, 1345, 26, 90, 234, bright) < 0.025) return false;

    // The card starts immediately to the right of the map gutter. Read its
    // edge only, so an image in the card is not interpreted as text.
    let edges = 0;
    for (const y of [48, 104, 168, 232, 302]) {
        const p = (y * FRAME_WIDTH + 1308) * 4;
        const q = (y * FRAME_WIDTH + 1319) * 4;
        if (pixelDifference(frame, p, q) > 38) edges++;
    }
    if (edges < 3) return false;

    // Reject an empty tile. Both glyph edges and picture detail satisfy this
    // check, regardless of the color or position of the card's contents.
    let detail = 0;
    for (let y = 34; y < 333; y += 4) {
        for (let x = 1345; x < 1879; x += 4) {
            const p = (y * FRAME_WIDTH + x) * 4;
            if (pixelDifference(frame, p, p + 12) > 90 && ++detail >= 80) return true;
        }
    }
    return false;
}

function isJunctionDiagramColor(r, g, b) {
    // 排除白天浅色地图的粉绿公园(R≈173)与粉蓝水域(R≈170)，只认路口示意图深绿/深蓝底色(R<140)
    return r < 140 && ((g > 95 && g > r + 15 && g > b + 8) || (b > 120 && b > r + 25 && g > r + 15));
}

function junctionVisible(frame, card) {
    const { diagram } = card;
    // 1. 顶栏与示意图交界边（不依赖卡片外侧地图亮度，深/浅地图与深/浅车机均稳定）
    let top = 0;
    for (let i = 0; i < 12; i++) {
        const x = diagram.x + 16 + Math.floor(i * (diagram.w - 32) / 11);
        if (pixelDifference(frame, ((diagram.y - 5) * FRAME_WIDTH + x) * 4,
            ((diagram.y + 5) * FRAME_WIDTH + x) * 4) > 75) top++;
    }
    if (top < 7) return false;
    // 2. 示意区域顶部带与整区均须存在大面积绿/蓝路口图（排除普通卡下方白天浅色水域/绿地误判）
    const topBandColor = sample(frame, diagram.x + 16, diagram.y + 8, diagram.w - 32, 64, isJunctionDiagramColor, 4);
    const diagColor = sample(frame, diagram.x + 12, diagram.y + 8, diagram.w - 24, diagram.h - 16, isJunctionDiagramColor, 4);
    if (topBandColor < 0.25 || diagColor < 0.25) {
        // 兼容极少数非绿蓝示意图：仍需左右边界均清晰
        let left = 0, right = 0;
        for (let i = 0; i < 12; i++) {
            const y = (diagram.y + 21 + i * 19) * FRAME_WIDTH;
            const farEdge = diagram.x + diagram.w;
            if (pixelDifference(frame, (y + diagram.x - 4) * 4, (y + diagram.x + 4) * 4) > 75) left++;
            if (pixelDifference(frame, (y + farEdge - 4) * 4, (y + farEdge + 4) * 4) > 75) right++;
        }
        if (left < 8 || right < 8) return false;
    }
    // 3. 顶栏自身必须具备卡片底板（深底、亮蓝进度条或浅底），杜绝在示意图内部水平道路边误触发下移态 mainJunctionTurn
    const darkHeader = sample(frame, card.x + 30, card.y + 12, card.width - 60, card.height - 24, amapJunctionHeaderDark, 4) > 0.48;
    const lightHeader = sample(frame, card.x + 30, card.y + 12, card.width - 60, card.height - 24, lightBacking, 4) > 0.50;
    return darkHeader || lightHeader;
}

function mainEtaVisible(frame) {
    let right = 0, top = 0;
    for (const y of [602, 620, 638, 656, 674, 691]) {
        const start = y * FRAME_WIDTH;
        if (pixelDifference(frame, (start + 657) * 4, (start + 676) * 4) > 29) right++;
    }
    if (right < 4) return false;
    for (const x of [175, 230, 292, 355, 430, 490, 555, 610]) {
        if (pixelDifference(frame, (569 * FRAME_WIDTH + x) * 4, (583 * FRAME_WIDTH + x) * 4) > 28) top++;
    }
    return top >= 5;
}

function dashboardTextBands(frame, from, to, inkPredicate, x0 = 1434, x1 = 1834) {
    // Measure the two text bands to the right of the arrow, so its stem does
    // not merge the distance and road-name rows.
    const bands = [];
    for (let y = from; y < to; y++) {
        let ink = 0;
        for (let x = x0; x < x1; x += 3) {
            const i = (y * FRAME_WIDTH + x) * 4;
            if (inkPredicate(frame[i + 2], frame[i + 1], frame[i])) ink++;
        }
        if (ink < 3) continue;
        const last = bands[bands.length - 1];
        if (last && y - last.bottom <= 4) last.bottom = y;
        else bands.push({ top: y, bottom: y });
    }
    return bands.filter(band => band.bottom - band.top >= 13);
}

function fitDashboardRows(frame, card) {
    const rows = card.rows;
    if (!rows || rows.length !== 2 || card.overlappingArrow || card.source !== 'dashboard') return rows;
    const origin = card.y;
    const end = Math.min(origin + card.height, card.lanes ? card.lanes.y - 4 : 266);
    const inkPred = card.darkInk ? darkGlyph : bright;
    const tx0 = card.x + 108;
    const tx1 = Math.min(FRAME_WIDTH - 20, card.x + card.width - 68);
    const [distance, road] = dashboardTextBands(frame, origin + 6, end, inkPred, tx0, tx1);
    if (!distance || !road || road.top - distance.bottom < 9) return rows;
    const start = Math.min(rows[0][0], Math.max(4, distance.top - origin - 25));
    // V26：若路名行左侧含绿色高速出口标牌（顶部比文字高 ~5px、底部低 ~4px），split 必须避开绿标顶边，防止切出异常横线
    let row2Top = road.top, row2Bot = road.bottom;
    const gx0 = card.x + 10, gx1 = Math.min(card.x + 220, FRAME_WIDTH - 1);
    const gy0 = Math.max(distance.bottom + 4, road.top - 14);
    const gy1 = Math.min(end, road.bottom + 10);
    for (let y = gy0; y <= gy1; y++) {
        let gHits = 0;
        for (let x = gx0; x < gx1; x += 3) {
            const o = (y * FRAME_WIDTH + x) * 4;
            if (frame[o + 1] > 110 && frame[o + 1] > frame[o + 2] + 35 && frame[o + 1] > frame[o] + 20) gHits++;
        }
        if (gHits >= 4) {
            if (y < row2Top) row2Top = y;
            if (y > row2Bot) row2Bot = y;
        }
    }
    const split = Math.max(distance.bottom - origin + 2, row2Top - origin - 3);
    const bottom = Math.min(card.height, row2Bot - origin + 5);
    // 紧凑左右排（如掉头/紧凑双行）：左侧箭头贯通伸入路名行，且箭头与路名间存在清晰空白走廊
    const gapY = road.top - distance.bottom;
    if (gapY <= 28) {
        let bridgeRows = 0;
        const totalGap = Math.max(1, gapY + 1);
        for (let y = distance.bottom; y <= road.top; y++) {
            let n = 0;
            for (let x = card.x + 19; x < card.x + 102; x++) {
                const i = (y * FRAME_WIDTH + x) * 4;
                if (inkPred(frame[i + 2], frame[i + 1], frame[i])) n++;
            }
            if (n >= 4) bridgeRows++;
        }
        if (bridgeRows / totalGap >= 0.7) {
            let bestStart = -1, bestW = 0, curS = -1;
            const scanA = card.x + 74, scanB = card.x + 140;
            for (let x = scanA; x <= scanB; x++) {
                let has = false;
                for (let y = road.top; y <= road.bottom; y++) {
                    const i = (y * FRAME_WIDTH + x) * 4;
                    if (inkPred(frame[i + 2], frame[i + 1], frame[i])) { has = true; break; }
                }
                if (!has) { if (curS < 0) curS = x; }
                else { if (curS >= 0 && x - curS > bestW) { bestW = x - curS; bestStart = curS; } curS = -1; }
            }
            if (curS >= 0 && (scanB + 1 - curS) > bestW) { bestW = scanB + 1 - curS; bestStart = curS; }
            if (bestW >= 10) {
                const splitX = bestStart + Math.floor(bestW / 2);
                const row1Clip = { x: splitX, y: road.top - 2 };
                return [
                    [start, bottom, 8, row1Clip],
                    [split, bottom, Math.max(8, splitX - card.x)]
                ];
            }
        }
    }
    return [[start, split], [split, bottom]];
}

function mainEtaIos26Card(frame, regular, light) {
    const isLight = sample(frame, 540, 585, 180, 70, etaLightBacking) > 0.72;
    if (!isLight && sample(frame, 540, 585, 180, 70, lightBacking) > 0.72) return null;
    const pred = isLight ? darkGlyph : bright;
    const row1 = sample(frame, 180, 580, 320, 52, pred);
    const row2 = sample(frame, 180, 636, 400, 50, pred);
    if (row1 > 0.045 && row1 < 0.50 && row2 > 0.020 && row2 < 0.50) {
        return isLight ? light : regular;
    }
    return null;
}

function mainEtaCard(frame, regular, light) {
    const darkInk = sample(frame, 480, 608, 122, 63, etaLightBacking) > 0.78;
    // Nearby labels can break the plate's top edge, so also accept three
    // distinct groups of dark text on the brighter plate.
    const arrival = sample(frame, 155, 602, 223, 43, darkGlyph);
    if (darkInk && arrival > 0.085 && arrival < 0.45 &&
        sample(frame, 151, 648, 132, 52, darkGlyph) > 0.040 &&
        sample(frame, 291, 648, 160, 52, darkGlyph) > 0.035) return light;
    if (sample(frame, 480, 608, 122, 63, lightBacking) <= 0.78 && mainEtaVisible(frame) &&
        sample(frame, 155, 602, 223, 43, bright) > 0.075 &&
        sample(frame, 151, 648, 132, 52, bright) > 0.030 &&
        sample(frame, 291, 648, 160, 52, bright) > 0.025) return regular;
    return null;
}

function dashboardEtaCard(frame, regular, light) {
    const regions = [[468, 635, 175, 51, 0.042], [645, 635, 105, 51, 0.030], [752, 635, 210, 51, 0.039]];
    if (sample(frame, 940, 641, 140, 30, etaLightBacking) > 0.78 &&
        regions.every(([x, y, width, height, minimum]) => {
            const ratio = sample(frame, x, y, width, height, darkGlyph);
            return ratio > minimum && ratio < 0.45;
        })) return light;
    if (sample(frame, 940, 641, 140, 30, lightBacking) <= 0.78 &&
        regions.every(([x, y, width, height, minimum]) =>
            sample(frame, x, y, width, height, bright) > minimum)) return regular;
    return null;
}

function lightDashboardTurnVisible(frame) {
    // V26：浅底采样移至右上纯净区 (1730,54)，避免长路名换行时压到 (1730,115) 导致浅底占比跌到 0.84 漏判；
    // 同时放宽箭头/距离/路名纵向窗口以统一覆盖常规态与换行上移 20px 态（case-029/030/051~054）
    return sample(frame, 1730, 54, 110, 69, lightBacking) > 0.85 &&
        sample(frame, 1350, 58, 80, 100, darkGlyph) > 0.055 &&
        sample(frame, 1442, 68, 225, 86, darkGlyph) > 0.035 &&
        sample(frame, 1340, 145, 310, 62, darkGlyph) > 0.035;
}

function compactLightDashboardTurnVisible(frame) {
    return sample(frame, 1730, 54, 110, 69, lightBacking) > 0.85 &&
        sample(frame, 1350, 50, 76, 72, darkGlyph) > 0.055 &&
        sample(frame, 1433, 38, 153, 52, darkGlyph) > 0.055 &&
        sample(frame, 1436, 97, 230, 40, darkGlyph) > 0.060;
}

function shiftedLightDashboardTurnVisible(frame) {
    if (sample(frame, 1730, 115, 110, 65, lightBacking) <= 0.85) return false;
    const [distance, road] = dashboardTextBands(frame, 84, 258, darkGlyph);
    if (!distance || !road || distance.top > 174 || road.top - distance.bottom < 9) return false;
    return sample(frame, 1350, distance.top - 26, 80, 68, darkGlyph) > 0.06;
}

function amapMainTurnVisible(frame, card) {
    const { x, y, width, darkInk } = card;
    const backX = Math.max(x + 120, Math.min(545, x + width - 108));
    const backW = Math.max(48, Math.min(92, x + width - backX - 12));
    const roadW = Math.min(355, Math.max(160, width - 30));
    const backPred = darkInk ? lightBacking : amapTurnBacking;
    const inkPred = darkInk ? darkGlyph : bright;
    return sample(frame, backX, y + 14, backW, 126, backPred) > 0.72 &&
        sample(frame, x + 15, y + 22, 100, 77, inkPred) > 0.055 &&
        sample(frame, x + 20, y + 105, roadW, 48, inkPred) > 0.035;
}

function mainTurnWithVisibleLanes(frame, regular, extended) {
    const { y } = extended.lanes;
    if (sample(frame, 540, y + 3, 88, 43, amapTurnBacking) > 0.90 &&
        sample(frame, 318, y + 3, 43, 43, bright) > 0.13) return extended;
    return regular;
}

// V30 兜底检测分屏「实景车道级大图」（真实街景照片非大面积绿/蓝卡通底，按顶栏转向箭头 + 相对左右卡片底色留白的居中致密纹理矩形定位，兼顾深浅双主题）
function findRealViewDiagram(frame) {
    // V35：必须存在分屏卡片左边界（x=1308 vs 1319），彻底防止白天全屏 3D 地图右上角亮白天空+建筑误判为分屏实景路口图
    let splitEdges = 0;
    for (const y of [48, 104, 168, 232, 302]) {
        if (pixelDifference(frame, (y * FRAME_WIDTH + 1308) * 4, (y * FRAME_WIDTH + 1319) * 4) > 24) splitEdges++;
    }
    if (splitEdges < 3) return null;
    const lightHdr = sample(frame, 1730, 20, 110, 56, lightBacking) > 0.60;
    let bHit = 0, dHit = 0, tot = 0;
    for (let y = 14; y < 86; y += 2) {
        for (let x = 1345; x < 1435; x += 2) {
            const o = (y * FRAME_WIDTH + x) * 4;
            const r = frame[o + 2], g = frame[o + 1], b = frame[o];
            if (bright(r, g, b)) bHit++;
            if (darkGlyph(r, g, b)) dHit++;
            tot++;
        }
    }
    const inkRatio = lightHdr ? (dHit / tot) : (bHit / tot);
    if (inkRatio < 0.045 || inkRatio > 0.65) return null;

    const rowL = new Int16Array(370);
    const rowR = new Int16Array(370);
    rowL.fill(-1); rowR.fill(-1);
    for (let y = 80; y <= 360; y++) {
        const oL = (y * FRAME_WIDTH + 1356) * 4, oR = (y * FRAME_WIDTH + 1872) * 4;
        if (pixelDifference(frame, oL, oR) > 45) continue;
        const mb = (frame[oL] + frame[oR]) >> 1;
        const mg = (frame[oL + 1] + frame[oR + 1]) >> 1;
        const mr = (frame[oL + 2] + frame[oR + 2]) >> 1;
        let lx = -1, rx = -1, hits = 0;
        for (let x = 1390; x <= 1838; x += 2) {
            const o = (y * FRAME_WIDTH + x) * 4;
            const d = Math.abs(frame[o] - mb) + Math.abs(frame[o + 1] - mg) + Math.abs(frame[o + 2] - mr);
            if (d > 42) {
                if (lx < 0) lx = x;
                rx = x;
                hits++;
            }
        }
        const span = rx >= lx ? (rx - lx + 1) : 0;
        if (span >= 220 && span <= 440 && (hits * 2) / span >= 0.68 && Math.abs((lx + rx) / 2 - 1614) <= 32) {
            rowL[y] = lx; rowR[y] = rx;
        }
    }
    let bestS = -1, bestE = -1, curS = -1, curE = -1;
    for (let y = 80; y <= 360; y++) {
        if (rowL[y] >= 0) {
            if (curS < 0) curS = y;
            else if (y - curE > 4) {
                if (curE - curS > bestE - bestS) { bestS = curS; bestE = curE; }
                curS = y;
            }
            curE = y;
        }
    }
    if (curS >= 0 && curE - curS > bestE - bestS) { bestS = curS; bestE = curE; }
    if (bestS < 0 || bestE - bestS + 1 < 140) return null;
    const ls = [], rs = [];
    for (let y = bestS; y <= bestE; y++) { if (rowL[y] >= 0) { ls.push(rowL[y]); rs.push(rowR[y]); } }
    ls.sort((a, b) => a - b); rs.sort((a, b) => a - b);
    const x0 = ls[Math.floor(ls.length / 2)], x1 = rs[Math.floor(rs.length / 2)];
    // 校验内部具备真实照片纹理梯度（排除纯色色块误判）
    let texHits = 0, texTot = 0;
    for (let y = bestS + 8; y <= bestE - 8; y += 6) {
        for (let x = x0 + 8; x <= x1 - 12; x += 6) {
            if (pixelDifference(frame, (y * FRAME_WIDTH + x) * 4, (y * FRAME_WIDTH + x + 4) * 4) > 20) texHits++;
            texTot++;
        }
    }
    if (!texTot || texHits / texTot < 0.12) return null;
    return { x: x0, y: bestS, w: x1 - x0 + 1, h: bestE - bestS + 1 };
}

// 自适应检测路口示意图（绿/蓝区域 bbox，未命中时兜底识别实景车道级大图）。有则返回 {x,y,w,h}，无则 null。
function findDiagram(frame, card) {
    // 只在卡片内找示意图；按「连续绿/蓝块」取完整 bbox（允许中间有道路的暗色间隙）
    const xs = Math.max(card ? card.x + 4 : 1300, 1300);
    const xe = card ? Math.min(card.x + card.width - 4, 1919) : 1919;
    const ys = Math.max(card ? card.y + 2 : 0, 0);
    const ye = Math.min((card ? card.y : 0) + 520, 700);
    // 帧像素为 BGRA：frame[o]=B, frame[o+1]=G, frame[o+2]=R
    const isD = (o) => {
        const b = frame[o], g = frame[o + 1], r = frame[o + 2];
        return (g > 95 && g > r + 12 && g > b + 8) || (b > 120 && b > r + 25 && g > r + 15);
    };
    const rowN = new Uint16Array(ye);
    let cnt = 0;
    // 步长 2 粗扫（像素量减为 1/4），随后再精细校准边缘
    for (let y = ys; y < ye; y += 2) {
        const rowOff = y * FRAME_WIDTH;
        let rn = 0;
        for (let x = xs; x < xe; x += 2) {
            if (isD((rowOff + x) * 4)) { rn++; cnt++; }
        }
        rowN[y] = rn;
    }
    if (cnt <= 10000) return findRealViewDiagram(frame);
    // 竖直方向：取最大的一块连续绿/蓝（允许 ≤38 行间隙，覆盖横穿路口图的黑灰路面与黄色引导线）
    const blocks = [];
    let start = -1, last = -1;
    for (let y = ys; y < ye; y += 2) {
        if (rowN[y] > 4) {
            if (start < 0) start = y;
            else if (y - last > 38) { blocks.push([start, last]); start = y; }
            last = y;
        }
    }
    if (start >= 0) blocks.push([start, last]);
    if (!blocks.length) return null;
    blocks.sort((a, b) => (b[1] - b[0]) - (a[1] - a[0]));
    let miny = blocks[0][0], maxy = Math.min(ye - 1, blocks[0][1] + 1);
    if (miny > ys) {
        let rn = 0;
        for (let x = xs; x < xe; x += 2) if (isD(((miny - 1) * FRAME_WIDTH + x) * 4)) rn++;
        if (rn > 4) miny--;
    }
    // 水平方向：只在该示意图的竖直范围内统计（步长 2 扫，再逐像素精校左右边）
    const span = maxy - miny + 1;
    const minColHits = span * 0.125;
    let minx = 9999, maxx = 0;
    for (let x = xs; x < xe; x += 2) {
        let n = 0;
        for (let y = miny; y <= maxy; y += 2) {
            if (isD((y * FRAME_WIDTH + x) * 4)) n++;
        }
        if (n > minColHits) { if (x < minx) minx = x; if (x > maxx) maxx = x; }
    }
    if (maxx <= minx) return null;
    if (minx > xs) {
        let n = 0;
        for (let y = miny; y <= maxy; y += 2) if (isD((y * FRAME_WIDTH + (minx - 1)) * 4)) n++;
        if (n > minColHits) minx--;
    }
    if (maxx + 1 < xe) {
        let n = 0;
        for (let y = miny; y <= maxy; y += 2) if (isD((y * FRAME_WIDTH + (maxx + 1)) * 4)) n++;
        if (n > minColHits) maxx++;
    }
    return { x: minx, y: miny, w: maxx - minx + 1, h: maxy - miny + 1 };
}

// 路口图卡片：稳定对象（每帧只改坐标，保证 present 复用图层）
const junctionCard = { name: 'turn', source: 'dashboard', format: 'junction', x: 1324, y: 12, width: 576, height: 300, diagram: { x: 0, y: 0, w: 1, h: 1 }, rows: [[0, 100]], darkInk: false };

function isMainDiagramColor(r, g, b) {
    // 兼容白天草绿路口图与夜间青/蓝底 2D/2.5D 路口图，同时排除白天浅粉绿公园(R≈173)与浅蓝水域(R≈170)
    return r < 145 && (
        (g > 95 && g > r + 15 && g > b + 8) ||
        (b > 95 && b > r + 20 && g > r + 15)
    );
}

function isSchematicArrowAccent(r, g, b) {
    return (r > 190 && g > 155 && b < 105) || (r > 215 && g > 215 && b > 215);
}

// 定位 iOS 26/27 全屏导航主卡顶边（用于顶部弹出「退出导航 / 播报模式」控制栏后的下移态）
function findIos26TurnTopY(frame, x, width, yMin, yMax, darkInk) {
    const backPred = darkInk ? lightBacking : amapTurnBacking;
    const x0 = x + 48, x1 = x + width - 48;
    const rowOk = (yy) => {
        if (yy < 0 || yy >= FRAME_HEIGHT) return false;
        let hit = 0, tot = 0;
        const rowOff = yy * FRAME_WIDTH;
        for (let xx = x0; xx < x1; xx += 8) {
            const o = (rowOff + xx) * 4;
            if (backPred(frame[o + 2], frame[o + 1], frame[o])) hit++;
            tot++;
        }
        return tot > 0 && hit / tot >= 0.65;
    };
    for (let y = yMin; y <= yMax; y += 2) {
        if (rowOk(y) && rowOk(y + 2) && rowOk(y + 6) && rowOk(y + 12)) {
            return Math.max(0, y - 2);
        }
    }
    return -1;
}

// Plan B+ 全屏 iOS 26/27 自适应 2D/3D/实景路口放大图检测（支持深海蓝顶栏、亮蓝进度条顶栏、浅底顶栏及顶部按钮栏下移态）
function findMainJunctionIos26(frame) {
    const cardX = 158, cardW = 650, cardX1 = cardX + cardW; // 158..808 精确对齐 iOS 26/27 实车宽卡
    const bands = [[14, 48], [102, 165]];
    // 优先尝试深海蓝/亮蓝进度条顶栏，再尝试浅色白底顶栏（彻底避免白天亮白地图顶边劫持深色卡片顶栏）
    const polarities = [false, true];

    for (let bi = 0; bi < bands.length; bi++) {
        const yMin = bands[bi][0], yMax = bands[bi][1];
        for (let pi = 0; pi < polarities.length; pi++) {
        const isLight = polarities[pi];
        const hdrPred = isLight ? lightBacking : amapJunctionHeaderDark;
        const inkPred = isLight ? darkGlyph : bright;
        let hdrTop = -1;
        for (let y = yMin; y <= yMax; y += 2) {
            let hit = 0, tot = 0;
            const rowOff = y * FRAME_WIDTH;
            for (let x = cardX + 44; x < cardX1 - 44; x += 6) {
                const o = (rowOff + x) * 4;
                if (hdrPred(frame[o + 2], frame[o + 1], frame[o])) hit++;
                tot++;
            }
            if (tot >= 16 && hit / tot >= (isLight ? 0.62 : 0.55)) {
                // 浅色模式须同时校验该位置下方确为浅底卡片含黑字（跳过卡片上方空白地图带）
                if (isLight) {
                    const ch = Math.min(62, FRAME_HEIGHT - y - 12);
                    if (ch < 44) continue;
                    if (sample(frame, cardX + 32, y + 8, cardW - 64, ch, lightBacking, 4) < 0.55) continue;
                    const ik = sample(frame, cardX + 18, y + 10, cardW - 56, ch, darkGlyph, 3);
                    if (ik < 0.025 || ik > 0.55) continue;
                }
                hdrTop = y;
                break;
            }
        }
        if (hdrTop < 0) continue;

        const hdrCheckH = Math.min(62, FRAME_HEIGHT - hdrTop - 12);
        if (hdrCheckH < 44) continue;
        const hdrBgRatio = sample(frame, cardX + 32, hdrTop + 8, cardW - 64, hdrCheckH, hdrPred, 4);
        if (hdrBgRatio < 0.46) continue;
        const hdrInkRatio = sample(frame, cardX + 18, hdrTop + 10, cardW - 56, hdrCheckH, inkPred, 3);
        if (hdrInkRatio < 0.020 || hdrInkRatio > 0.62) continue;

        // 若顶栏本身不含亮蓝进度条，定位 hdrBot 时只追踪纯深海蓝底，杜绝跨入下方 3D 路口图的亮蓝天空
        const hasBlueProg = !isLight && sample(frame, cardX + 32, hdrTop + 8, cardW - 64, Math.min(48, hdrCheckH), amapBlueProgressBacking, 4) >= 0.15;
        const hdrContPred = isLight ? lightBacking : (hasBlueProg ? amapJunctionHeaderDark : amapTurnBacking);

        // 定位顶栏真实底边 hdrBot（允许单行 78~105px 或双行 140~208px 顶栏；支持超长粗体路名行，不提前截断）
        let hdrBot = hdrTop + 56;
        let hdrMiss = 0;
        const hdrMaxBot = Math.min(FRAME_HEIGHT - 160, hdrTop + 216);
        for (let y = hdrTop + 56; y < hdrMaxBot; y += 2) {
            let hit = 0, inkH = 0, tot = 0, mHit = 0, mTot = 0;
            const rowOff = y * FRAME_WIDTH;
            for (let x = cardX + 12; x < cardX + 26; x += 2) {
                const o = (rowOff + x) * 4;
                if (hdrContPred(frame[o + 2], frame[o + 1], frame[o])) mHit++;
                mTot++;
            }
            for (let x = cardX1 - 26; x < cardX1 - 12; x += 2) {
                const o = (rowOff + x) * 4;
                if (hdrContPred(frame[o + 2], frame[o + 1], frame[o])) mHit++;
                mTot++;
            }
            for (let x = cardX + 36; x < cardX1 - 36; x += 6) {
                const o = (rowOff + x) * 4;
                const b = frame[o], g = frame[o + 1], r = frame[o + 2];
                if (hdrContPred(r, g, b)) hit++;
                else if (inkPred(r, g, b)) inkH++;
                tot++;
            }
            const isHdrRow = (mTot >= 8 && mHit / mTot >= 0.65 && tot > 0 && (hit + inkH) / tot >= 0.55) ||
                (tot > 0 && hit / tot >= 0.42);
            if (isHdrRow) {
                hdrBot = y + 2;
                hdrMiss = 0;
            } else if (++hdrMiss >= 2) {
                break;
            }
        }

        // 估算顶栏代表底色（用于全宽菜单防误判及后续区分非背景的 3D/实景行）
        let sumR = 0, sumG = 0, sumB = 0, bgN = 0;
        for (let y = hdrTop + 10; y < Math.min(hdrBot - 4, hdrTop + 72); y += 4) {
            const rowOff = y * FRAME_WIDTH;
            for (let x = cardX + 36; x < cardX1 - 36; x += 8) {
                const o = (rowOff + x) * 4;
                const b = frame[o], g = frame[o + 1], r = frame[o + 2];
                if (hdrPred(r, g, b)) { sumR += r; sumG += g; sumB += b; bgN++; }
            }
        }
        if (bgN < 12) continue;
        const hdrR = Math.round(sumR / bgN), hdrG = Math.round(sumG / bgN), hdrB = Math.round(sumB / bgN);

        // 全宽菜单防误判：若屏幕中央 [864..1056] 延续着完全相同的纯色顶栏背景，直接拒绝（不误伤夜间深色地图）
        let midSame = 0, midTot = 0;
        for (let y = hdrTop + 12; y < Math.min(hdrBot - 4, hdrTop + 72); y += 6) {
            const rowOff = y * FRAME_WIDTH;
            for (let x = 864; x < 1056; x += 12) {
                const o = (rowOff + x) * 4;
                if (Math.abs(frame[o + 2] - hdrR) + Math.abs(frame[o + 1] - hdrG) + Math.abs(frame[o] - hdrB) <= 14) midSame++;
                midTot++;
            }
        }
        if (midTot >= 12 && midSame / midTot >= 0.70) continue;

        // 在顶栏下方 [cardX+6 .. cardX1-6] 自适应扫描路口图垂直带（紧贴 hdrBot 开始，避免卷入顶栏底边 2~3px 蓝/黑线）
        const scanY0 = Math.max(hdrTop + 58, hdrBot);
        const scanY1 = Math.min(FRAME_HEIGHT - 10, 678);
        if (scanY1 - scanY0 < 145) continue;
        const spanH = scanY1 - scanY0;
        const rowActive = new Uint8Array(spanH);
        const rowDarkLane = new Uint8Array(spanH);
        for (let y = scanY0; y < scanY1; y += 2) {
            const rowOff = y * FRAME_WIDTH;
            let diagPx = 0, hiChPx = 0, nonBgPx = 0, navyPx = 0, texPx = 0, texTot = 0, tot = 0;
            let pR = 0, pG = 0, pB = 0, hasP = false;
            for (let x = cardX + 6; x < cardX1 - 6; x += 4) {
                const o = (rowOff + x) * 4;
                const b = frame[o], g = frame[o + 1], r = frame[o + 2];
                const isNavy = amapTurnBacking(r, g, b);
                if (isMainDiagramColor(r, g, b)) diagPx++;
                const mx = r > g ? (r > b ? r : b) : (g > b ? g : b);
                const mn = r < g ? (r < b ? r : b) : (g < b ? g : b);
                if (!isNavy && mx - mn >= 28) hiChPx++;
                if (isNavy) navyPx++;
                const dHdr = Math.abs(r - hdrR) + Math.abs(g - hdrG) + Math.abs(b - hdrB);
                const dNavy = Math.abs(r - 17) + Math.abs(g - 28) + Math.abs(b - 47);
                if (dHdr > 46 && (isLight || dNavy > 42)) nonBgPx++;
                if (hasP) {
                    if (Math.abs(r - pR) + Math.abs(g - pG) + Math.abs(b - pB) > 24) texPx++;
                    texTot++;
                }
                pR = r; pG = g; pB = b; hasP = true;
                tot++;
            }
            if (tot < 16) continue;
            const diagR = diagPx / tot;
            const hiChR = hiChPx / tot;
            const nonBgR = nonBgPx / tot;
            const navyR = navyPx / tot;
            const texR = texTot ? texPx / texTot : 0;
            const idx = y - scanY0;
            // 识别底部深海蓝车道条行（深海蓝本身 B-R≈31，不以 hiChR 排除，防止跨越车道条并入外部地图）
            const isLaneStrip = navyR >= 0.64 && diagR < 0.08;
            if (isLaneStrip) {
                rowDarkLane[idx] = 1;
                if (idx + 1 < spanH) rowDarkLane[idx + 1] = 1;
            } else if (diagR >= 0.22 || (hiChR >= 0.22 && nonBgR >= 0.50) || (nonBgR >= 0.54 && texR >= 0.14)) {
                rowActive[idx] = 1;
                if (idx + 1 < spanH) rowActive[idx + 1] = 1;
            }
        }

        // 合并连续激活行（允许内部黑灰沥青/标线间隙 ≤112px，但遇到底部连续深蓝车道条时立即断开）
        const maxGap = 112;
        let bestY0 = -1, bestY1 = -1, curY0 = -1, lastAct = -1, laneStreak = 0;
        for (let i = 0; i < spanH; i++) {
            if (rowDarkLane[i]) {
                laneStreak++;
                if (curY0 >= 0 && laneStreak >= 8) {
                    if (lastAct - curY0 > bestY1 - bestY0) { bestY0 = curY0; bestY1 = lastAct; }
                    curY0 = -1; lastAct = -1;
                }
                continue;
            }
            laneStreak = 0;
            if (rowActive[i]) {
                if (curY0 < 0) curY0 = i;
                lastAct = i;
            } else if (curY0 >= 0 && (i - lastAct) > maxGap) {
                if (lastAct - curY0 > bestY1 - bestY0) { bestY0 = curY0; bestY1 = lastAct; }
                curY0 = -1; lastAct = -1;
            }
        }
        if (curY0 >= 0 && (lastAct - curY0 > bestY1 - bestY0)) { bestY0 = curY0; bestY1 = lastAct; }
        if (bestY0 < 0 || (bestY1 - bestY0 + 1) < 145) continue;

        let jy0 = scanY0 + bestY0;
        let jy1 = scanY0 + bestY1 + 1;
        // 微调上下边缘（包含天空/路面边缘行，但绝不吞并顶栏或底部深蓝车道条）
        const rowIsDiagramEdge = (yy) => {
            if (yy < hdrTop + 52 || yy >= scanY1) return false;
            let nb = 0, hdrHits = 0, navyHits = 0, tot = 0;
            const rowOff = yy * FRAME_WIDTH;
            for (let x = cardX + 10; x < cardX1 - 10; x += 6) {
                const o = (rowOff + x) * 4;
                const b = frame[o], g = frame[o + 1], r = frame[o + 2];
                if (hdrPred(r, g, b)) hdrHits++;
                if (amapTurnBacking(r, g, b)) navyHits++;
                const dHdr = Math.abs(r - hdrR) + Math.abs(g - hdrG) + Math.abs(b - hdrB);
                if (isMainDiagramColor(r, g, b) || dHdr > 56) nb++;
                tot++;
            }
            if (!tot || hdrHits / tot >= 0.42 || navyHits / tot >= 0.62) return false;
            return nb / tot >= 0.48;
        };
        while (jy0 > hdrBot && rowIsDiagramEdge(jy0 - 1)) jy0--;
        while (jy1 < scanY1 && rowIsDiagramEdge(jy1)) jy1++;
        // 剔除顶部残留的 1~3px 顶栏过渡混合边，保证路口图顶边纯净无蓝/黑杂线
        while (jy0 + 145 < jy1) {
            let hdrMix = 0, tot = 0;
            const rowOff = jy0 * FRAME_WIDTH;
            for (let x = cardX + 20; x < cardX1 - 20; x += 8) {
                const o = (rowOff + x) * 4;
                if (hdrContPred(frame[o + 2], frame[o + 1], frame[o])) hdrMix++;
                tot++;
            }
            if (tot > 0 && hdrMix / tot >= 0.25) jy0++;
            else break;
        }

        // 路口图必须紧接顶栏下方（间隙 ≤26px）
        if (jy0 - hdrBot > 26 || jy0 < hdrTop + 50) continue;

        // 水平方向收紧到真实图示列边界 [jx0..jx1]
        let jx0 = cardX + 2, jx1 = cardX1 - 2;
        const colIsDiagram = (xx) => {
            let hits = 0, tot = 0;
            for (let y = jy0 + 8; y < jy1 - 8; y += 6) {
                const o = (y * FRAME_WIDTH + xx) * 4;
                const b = frame[o], g = frame[o + 1], r = frame[o + 2];
                const dHdr = Math.abs(r - hdrR) + Math.abs(g - hdrG) + Math.abs(b - hdrB);
                if (isMainDiagramColor(r, g, b) || dHdr > 46) hits++;
                tot++;
            }
            return tot > 0 && hits / tot >= 0.35;
        };
        while (jx0 + 420 < jx1 && !colIsDiagram(jx0)) jx0 += 2;
        while (jx1 - 420 > jx0 && !colIsDiagram(jx1 - 1)) jx1 -= 2;
        const dw = jx1 - jx0, dh = jy1 - jy0;
        if (dw < 400 || dh < 145) continue;

        // 四重反误判闸门：必须具备清晰左右卡片垂直边 + 上下水平接缝 + 真实路口图内部纹理/色域特征
        const vBorderRatio = (ex) => {
            if (ex - 5 < 0 || ex + 5 >= FRAME_WIDTH) return 0;
            let hits = 0, tot = 0;
            for (let y = jy0 + 12; y < jy1 - 12; y += 6) {
                const oA = (y * FRAME_WIDTH + ex - 5) * 4;
                const oB = (y * FRAME_WIDTH + ex + 5) * 4;
                const lA = (frame[oA + 2] * 77 + frame[oA + 1] * 150 + frame[oA] * 29) >> 8;
                const lB = (frame[oB + 2] * 77 + frame[oB + 1] * 150 + frame[oB] * 29) >> 8;
                if (Math.abs(lA - lB) > 20 || pixelDifference(frame, oA, oB) >= 36) hits++;
                tot++;
            }
            return tot ? hits / tot : 0;
        };
        const hBorderRatio = (ey) => {
            if (ey - 4 < 0 || ey + 4 >= FRAME_HEIGHT) return 0;
            let hits = 0, tot = 0;
            for (let x = jx0 + 10; x < jx1 - 10; x += 8) {
                const oA = ((ey - 4) * FRAME_WIDTH + x) * 4;
                const oB = ((ey + 4) * FRAME_WIDTH + x) * 4;
                const lA = (frame[oA + 2] * 77 + frame[oA + 1] * 150 + frame[oA] * 29) >> 8;
                const lB = (frame[oB + 2] * 77 + frame[oB + 1] * 150 + frame[oB] * 29) >> 8;
                if (Math.abs(lA - lB) > 20 || pixelDifference(frame, oA, oB) >= 36) hits++;
                tot++;
            }
            return tot ? hits / tot : 0;
        };
        const leftBorder = vBorderRatio(jx0);
        const rightBorder = vBorderRatio(jx1);
        if (rightBorder < 0.48 || leftBorder < 0.28) continue;

        let topSeam = 0, botSeam = 0;
        for (let d = -6; d <= 6; d += 2) {
            const tR = hBorderRatio(jy0 + d);
            const bR = hBorderRatio(jy1 + d);
            if (tR > topSeam) topSeam = tR;
            if (bR > botSeam) botSeam = bR;
        }
        if (topSeam < 0.36 || botSeam < 0.32) continue;

        // 4x4 网格内容校验（Path A: 2D/2.5D 矢量路口图；Path B: 3D 高速龙门架/天空路面；Path C: 实景照片）
        const cellW = Math.floor(dw / 4), cellH = Math.floor(dh / 4);
        let richCells = 0, sumChroma = 0, deepAccent = 0, darkRoad = 0, arrowAccent = 0;
        let totS = 0, upL = 0, upN = 0, loL = 0, loN = 0, texE = 0, texT = 0;
        for (let gy = 0; gy < 4; gy++) {
            for (let gx = 0; gx < 4; gx++) {
                const cx0 = jx0 + gx * cellW, cy0 = jy0 + gy * cellH;
                let minL = 255, maxL = 0, cS = 0, gradSum = 0;
                for (let y = cy0; y < cy0 + cellH; y += 4) {
                    const rowOff = y * FRAME_WIDTH;
                    let prevL = -1, pR = 0, pG = 0, pB = 0, hasP = false;
                    for (let x = cx0; x < cx0 + cellW; x += 4) {
                        const o = (rowOff + x) * 4;
                        const b = frame[o], g = frame[o + 1], r = frame[o + 2];
                        const l = (r * 77 + g * 150 + b * 29) >> 8;
                        const mx = r > g ? (r > b ? r : b) : (g > b ? g : b);
                        const mn = r < g ? (r < b ? r : b) : (g < b ? g : b);
                        const ch = mx - mn;
                        if (l < minL) minL = l;
                        if (l > maxL) maxL = l;
                        if (prevL >= 0) gradSum += Math.abs(l - prevL);
                        if (hasP) {
                            if (Math.abs(r - pR) + Math.abs(g - pG) + Math.abs(b - pB) > 22) texE++;
                            texT++;
                        }
                        prevL = l; pR = r; pG = g; pB = b; hasP = true;
                        sumChroma += ch;
                        if (isMainDiagramColor(r, g, b)) deepAccent++;
                        if (l < 75 && ch < 35) darkRoad++;
                        if (isSchematicArrowAccent(r, g, b)) arrowAccent++;
                        if (gy < 2) { upL += l; upN++; } else { loL += l; loN++; }
                        cS++; totS++;
                    }
                }
                if (cS > 0 && (maxL - minL) >= 38 && (gradSum / cS) >= 5.5) richCells++;
            }
        }
        if (totS < 100) continue;
        const meanChroma = sumChroma / totS;
        const deepR = deepAccent / totS;
        const roadR = darkRoad / totS;
        const arrowR = arrowAccent / totS;
        const texR = texT ? texE / texT : 0;
        const upMean = upN ? upL / upN : 0;
        const loMean = loN ? loL / loN : 0;

        const isSchematic = deepR >= 0.14 && roadR >= 0.08 && arrowR >= 0.008;
        const isChromatic3d = richCells >= 6 && meanChroma >= 20 &&
            (deepR >= 0.06 || (Math.abs(upMean - loMean) >= 22 && deepR >= 0.02));
        const isRealView = richCells >= 6 && texR >= 0.12 && rightBorder >= 0.55 && leftBorder >= 0.40 &&
            topSeam >= 0.42 && botSeam >= 0.38 &&
            (roadR >= 0.04 || Math.abs(upMean - loMean) >= 14 || meanChroma >= 12);
        if (!isSchematic && !isChromatic3d && !isRealView) continue;

        mainJunctionIos26.x = cardX;
        mainJunctionIos26.y = hdrTop;
        mainJunctionIos26.width = cardW;
        mainJunctionIos26.height = Math.max(52, jy0 - hdrTop);
        mainJunctionIos26.diagram = { x: jx0, y: jy0, w: dw, h: dh };
        mainJunctionIos26.rows = [[4, Math.max(24, jy0 - hdrTop - 4)]];
        mainJunctionIos26.darkInk = isLight;
        return mainJunctionIos26;
        }
    }
    return null;
}

// 静态复用暂存缓冲：消除 findSubArrow / renderSubTurn 逐行临时数组与 subarray 视图带来的 GC 峰值
const scratchMedRow = new Float32Array(2048);
const scratchMedList = new Float32Array(1024);
const scratchSubSample = new Float32Array(32768);
const scratchSubRow = new Float32Array(2048);
const scratchSubRowBg = new Float32Array(256);
const scratchSubOk = new Uint8Array(256);
const scratchSubInk = new Float32Array(65536);

// 零分配原地快速排序（供 Float32Array 静态缓冲取中位数，避免每行 .subarray() 创建新对象）
function sortRange(a, len) {
    if (len <= 1) return;
    const stack = sortStack;
    let sp = 0;
    stack[sp++] = 0;
    stack[sp++] = len - 1;
    while (sp > 0) {
        const hi = stack[--sp], lo = stack[--sp];
        if (hi - lo <= 16) {
            for (let i = lo + 1; i <= hi; i++) {
                const v = a[i];
                let j = i - 1;
                while (j >= lo && a[j] > v) { a[j + 1] = a[j]; j--; }
                a[j + 1] = v;
            }
            continue;
        }
        const mid = (lo + hi) >> 1;
        const pivot = a[mid];
        let i = lo, j = hi;
        while (i <= j) {
            while (a[i] < pivot) i++;
            while (a[j] > pivot) j--;
            if (i <= j) {
                const t = a[i]; a[i] = a[j]; a[j] = t;
                i++; j--;
            }
        }
        if (lo < j) { stack[sp++] = lo; stack[sp++] = j; }
        if (i < hi) { stack[sp++] = i; stack[sp++] = hi; }
    }
}
const sortStack = new Int32Array(128);

function cubic1D(p0, p1, p2, p3, t) {
    const t2 = t * t, t3 = t2 * t;
    return p1 + 0.5 * t * (p2 - p0 + t * (2 * p0 - 5 * p1 + 4 * p2 - p3 + t * (3 * (p1 - p2) + p3 - p0)));
}

function findSubArrow(frame, xa, xb, ys, ye, minTop, useBandCheck, darkInk, refRows, maxW = 260, minBrightOverride = null) {
    // 副卡：卡片里「一条窄墨迹带」，且该行底色与卡片主体差一档（路名/媒体卡不满足）
    // darkInk=true（白天浅色卡）：墨迹是「比行底色暗」的箭头，玻璃条底色比卡身暗一档
    // darkInk=false（夜间深色卡）：墨迹是「比行底色亮」的箭头，玻璃条底色比卡身亮一档
    const BR = (o) => (frame[o] + frame[o + 1] + frame[o + 2]) / 3;
    const minBright = minBrightOverride != null ? minBrightOverride : (useBandCheck ? 110 : 58);
    const isBright = (r, g, b) => Math.min(r, g, b) > minBright && Math.max(r, g, b) - Math.min(r, g, b) < 70;
    const W = FRAME_WIDTH;
    const rowMedAt = (y) => {
        let len = 0;
        for (let x = xa; x < xb && len < scratchMedRow.length; x += 3) scratchMedRow[len++] = BR((y * W + x) * 4);
        if (!len) return 0;
        sortRange(scratchMedRow, len);
        return scratchMedRow[Math.floor(len * 0.5)];
    };
    // 卡身基准底色：用「路名行」或窗口上半部分当参考，昼夜双极性均在跨越卡片底边暗缝/外部区域时立即停扫
    // （防止无副卡时越过导航卡底边进入下方媒体卡把歌词误判为副卡，如 case-038/039/040）
    let refBg = null;
    if (darkInk || useBandCheck) {
        let rrLen = 0;
        const a2 = refRows ? refRows[0] : ys, b2 = refRows ? refRows[1] : Math.min(ys + 80, ye || 520);
        for (let y = a2; y < b2 && rrLen < scratchMedList.length; y += 2) scratchMedList[rrLen++] = rowMedAt(y);
        if (rrLen) {
            sortRange(scratchMedList, rrLen);
            refBg = scratchMedList[Math.floor(rrLen * (darkInk ? 0.75 : 0.35))];
        }
    }
    const bands = [];
    let cur = null;
    let off = 0;            // 连续「离开卡片」的行数（跨越导航卡底边暗缝后立即停止，绝不进入媒体卡）
    for (let y = ys; y < (ye || 520); y++) {
        const med = (darkInk || useBandCheck) ? rowMedAt(y) : 0;
        if (refBg != null) {
            const leftCard = darkInk ? (med < refBg - 65 || med > refBg + 55) : (med < refBg - 18);
            off = leftCard ? off + 1 : 0;
            if (off >= (darkInk ? 6 : 4)) break;
        }
        const lim = med - 14;
        let c = 0, x0 = 9999, x1 = 0;
        for (let x = xa; x < xb; x++) {
            const o = (y * W + x) * 4;
            const hit = darkInk ? (BR(o) < lim) : isBright(frame[o], frame[o + 1], frame[o + 2]);
            if (hit) { c++; if (x < x0) x0 = x; if (x > x1) x1 = x; }
        }
        if (c >= 3) {
            if (!cur) cur = { top: y, bottom: y, x0: x0, x1: x1 };
            else { cur.bottom = y; cur.x0 = Math.min(cur.x0, x0); cur.x1 = Math.max(cur.x1, x1); }
        } else {
            if (cur && cur.bottom - cur.top >= 8) bands.push(cur);
            cur = null;
        }
    }
    if (cur && cur.bottom - cur.top >= 8) bands.push(cur);
    if (!bands.length) return null;
    let bodyBg = 0;
    if (useBandCheck) {
        // 卡身底色只取窗口上半部分（副卡/媒体卡都在下方，混进来会把基准带偏）
        let rowsLen = 0;
        for (let y = ys; y < Math.min(ys + 80, ye || 520) && rowsLen < scratchMedList.length; y += 2) {
            scratchMedList[rowsLen++] = rowMedAt(y);
        }
        if (rowsLen) {
            sortRange(scratchMedList, rowsLen);
            bodyBg = scratchMedList[Math.floor(rowsLen * 0.35)] || 0;
        }
    }
    // 从上往下逐个候选校验（太宽=文字；太靠上=箭头行；底色不变亮=路名/媒体卡）
    // ⚠️ 必须自上而下：媒体卡在导航卡下方，歌词行也是「宽亮带 + 底色比卡片亮」，
    //    自下而上会先命中歌词（实测 y=466「baby one more」被当成副卡渲染到仪表上）
    let pick = null;
    for (let i = 0; i < bands.length; i++) {
        const b = bands[i];
        if ((b.x1 - b.x0) > maxW) continue;
        if (minTop != null && b.top < minTop) continue;
        if (useBandCheck) {
            let bgsLen = 0;
            for (let y = b.top + 2; y <= Math.min(b.bottom - 2, b.top + 50) && bgsLen < scratchMedList.length; y += 2) {
                scratchMedList[bgsLen++] = rowMedAt(y);
            }
            let bandBg = 0;
            if (bgsLen) {
                sortRange(scratchMedList, bgsLen);
                bandBg = scratchMedList[Math.floor(bgsLen * 0.5)] || 0;
            }
            const base2 = (darkInk && refBg != null) ? refBg : bodyBg;
            if (darkInk ? (bandBg > base2 - 12) : (bandBg < base2 + 12)) continue;
        }
        pick = b; break;
    }
    if (!pick) return null;
    // 收紧到真实墨迹
    let medLen = 0;
    for (let x = xa; x < xb && medLen < scratchMedRow.length; x += 3) {
        scratchMedRow[medLen++] = BR((pick.top * W + x) * 4);
    }
    sortRange(scratchMedRow, medLen);
    const base = medLen ? scratchMedRow[Math.floor(medLen * 0.4)] : 0;
    const ink = Math.max(base + (useBandCheck ? 34 : 32), minBright);
    const inkLim = base - 14;   // 白天：比行底色暗 14 以上才算箭头墨迹（灰箭头≈-20）
    let tx0 = 9999, tx1 = 0, ty0 = 9999, ty1 = 0;
    const sy0 = Math.max(ys, pick.top - 12), sy1 = Math.min(ye || 520, pick.bottom + 22);
    const fullW = Math.round((xb - xa) * 0.32);   // 整行高光边（玻璃条上下沿）宽度远大于箭头
    for (let y = sy0; y <= sy1; y++) {
        let n = 0, rx0 = 9999, rx1 = 0;
        for (let x = xa; x < xb; x++) {
            const v = BR((y * W + x) * 4);
            if (darkInk ? (v < inkLim) : (v > ink)) { n++; if (x < rx0) rx0 = x; if (x > rx1) rx1 = x; }
        }
        if (!n) continue;
        if (n > fullW) continue;                  // ⭐ 跳过玻璃条上下沿的整行高光
        if (rx0 < tx0) tx0 = rx0; if (rx1 > tx1) tx1 = rx1;
        if (y < ty0) ty0 = y; if (y > ty1) ty1 = y;
    }
    if (tx1 <= tx0 || ty1 <= ty0) return pick;
    const tightenMaxW = maxW > 260 ? maxW : 230;
    if ((tx1 - tx0) > tightenMaxW) return pick;
    return { top: ty0, bottom: ty1, x0: tx0, x1: tx1 };
}

function cardTopY(frame) {
    // 卡片顶边：中央竖条里第一段「连续很暗」的行（卡片深色玻璃）。稳定态贴顶(y≈12)；
    // 上方有「退出导航/播报模式」按钮时整卡被下推(y≈120)。不受按钮颜色影响，日夜通用。
    for (let y = 0; y < 260; y++) {
        let dark = 0;
        for (let x = 340; x < 470; x += 4) {
            const o = (y * FRAME_WIDTH + x) * 4;
            if (Math.max(frame[o], frame[o + 1], frame[o + 2]) < 48) dark++;
        }
        if (dark >= 28) return y;
    }
    return -1;
}

// 让普通转向卡的 y 跟着实际箭头位置走（部分布局中控会把卡片整体下移）。
// 返回箭头顶部 y；找不到返回 -1。
function arrowTopY(frame, card) {
    if (card.darkInk) {
        // 白天浅色卡：屏幕顶部 y=0..10 为黑边，必须跳过黑边并在浅灰卡底内找深色箭头
        for (let y = 16; y < 320; y++) {
            let darkCnt = 0, lightCnt = 0;
            for (let x = card.x + 16; x < card.x + 250; x += 2) {
                const o = (y * FRAME_WIDTH + x) * 4;
                const b = frame[o], g = frame[o + 1], r = frame[o + 2];
                if (Math.max(r, g, b) < 110) darkCnt++;
                else if (Math.min(r, g, b) > 165) lightCnt++;
            }
            if (darkCnt >= 6 && darkCnt <= 55 && lightCnt >= 40) return y;
        }
        return -1;
    }
    const isB = (r, g, b) => Math.min(r, g, b) > 150 && Math.max(r, g, b) - Math.min(r, g, b) < 70;
    for (let y = 0; y < 320; y++) {
        let c = 0;
        for (let x = card.x + 16; x < card.x + 250; x += 2) {
            const o = (y * FRAME_WIDTH + x) * 4;
            if (isB(frame[o], frame[o + 1], frame[o + 2])) c++;
        }
        if (c >= 6) return y;
    }
    return -1;
}

// V35：自动判别 CarPlay 布局档位——iOS 26 紧凑缩放 Dock 边界在 x≈114..125（竖向边缘能量 ≥8500）；
// ≤iOS 18（或关闭智能显示缩放）经典缩放 Dock 宽至 x≈133..159，同时满足 x=114..125 位于 Dock 内部纯色区（<5000）
// 且 x=130..162 存在真实的经典 Dock 右边界（≥8000），避免把无 Dock 的合成测试帧误路由至经典分支。
function isClassicZoomLayout(frame) {
    let maxE26 = 0;
    for (let x = 114; x < 126; x++) {
        let e = 0;
        for (let y = 80; y < 640; y += 4) {
            const o1 = (y * FRAME_WIDTH + x - 2) * 4;
            const o2 = (y * FRAME_WIDTH + x + 2) * 4;
            e += Math.abs(frame[o1] - frame[o2]) + Math.abs(frame[o1 + 1] - frame[o2 + 1]) +
                Math.abs(frame[o1 + 2] - frame[o2 + 2]);
        }
        if (e > maxE26) maxE26 = e;
        if (maxE26 >= 5000) return false;
    }
    let maxE18 = 0;
    for (let x = 130; x < 163; x += 2) {
        let e = 0;
        for (let y = 80; y < 640; y += 4) {
            const o1 = (y * FRAME_WIDTH + x - 2) * 4;
            const o2 = (y * FRAME_WIDTH + x + 2) * 4;
            e += Math.abs(frame[o1] - frame[o2]) + Math.abs(frame[o1 + 1] - frame[o2 + 1]) +
                Math.abs(frame[o1 + 2] - frame[o2 + 2]);
        }
        if (e > maxE18) maxE18 = e;
        if (maxE18 >= 8000) return true;
    }
    return false;
}

function classicIsQuickDestTile(frame) {
    // 经典缩放分屏右侧未导航常用地点双圆标卡：高德（左橙+右蓝）或百度（左蓝+右蓝，如「未设置家 / 未设置公司」）
    const isOrange = (r, g, b) => r > 185 && g > 75 && g < 185 && b < 95 && (r - b) > 105;
    const isBlue = (r, g, b) => b > 175 && r < 110 && g > 65 && (b - r) > 80;
    const leftOrange = sample(frame, 1290, 56, 130, 100, isOrange) > 0.06;
    const leftBlue = sample(frame, 1290, 56, 130, 100, isBlue) > 0.06;
    const rightBlue = sample(frame, 1580, 56, 130, 100, isBlue) > 0.06;
    return (leftOrange || leftBlue) && rightBlue;
}

function classicSplitPanelVisible(frame) {
    // 经典缩放分屏：右侧独立面板从 x≈1152 开始（左图结束于 x≈1136），右侧卡片边缘在 x≈1892（外侧为壁纸留白），
    // 双竖边同时存在即可 100% 与全屏铺满地图区分，不受中间卡片高度或图标颜色影响
    let vEdges = 0, rEdges = 0;
    for (const y of [60, 120, 180, 240, 300, 440, 540, 620]) {
        if (pixelDifference(frame, (y * FRAME_WIDTH + 1136) * 4, (y * FRAME_WIDTH + 1158) * 4) > 24) vEdges++;
        if (pixelDifference(frame, (y * FRAME_WIDTH + 1882) * 4, (y * FRAME_WIDTH + 1906) * 4) > 20) rEdges++;
    }
    return vEdges >= 6 && rEdges >= 5;
}

function classicMainTurnVisible(frame, card) {
    const { x, y, width, height, darkInk } = card;
    const backPred = darkInk ? lightBacking : amapTurnBacking;
    const inkPred = darkInk ? darkGlyph : bright;
    if (darkInk) {
        // 浅色主卡必须存在清晰的右侧卡片边框（防止白天 3D 巡航亮白天空+黑沥青路面误判为浅色主卡，如 FCC9B19E）
        let rEdge = 0;
        for (let i = 0; i < 6; i++) {
            const py = y + 22 + i * 24;
            if (pixelDifference(frame, (py * FRAME_WIDTH + x + width - 4) * 4,
                (py * FRAME_WIDTH + x + width + 10) * 4) > 22) rEdge++;
        }
        if (rEdge < 4) return false;
    }
    // 同时校验整卡底板覆盖率（防止左深灰巡航条+右亮白天空拼凑成浅色卡，如 case-063）与右侧纯净底板（拦截窄巡航条）
    return sample(frame, x + 16, y + 12, width - 32, height - 24, backPred, 4) > 0.58 &&
        sample(frame, x + width - 148, y + 18, 124, 132, backPred) > 0.72 &&
        sample(frame, x + 22, y + 20, 110, 92, inkPred) > 0.05 &&
        sample(frame, x + 22, y + 114, 340, 52, inkPred) > 0.03;
}

function classicMainEtaCard(frame, regular, light) {
    const isLight = sample(frame, 630, 610, 140, 74, etaLightBacking) > 0.78;
    const inkPred = isLight ? darkGlyph : bright;
    if (!isLight && sample(frame, 630, 610, 140, 74, lightBacking) > 0.78) return null;
    // 经典全屏 ETA 三列（到达 / 分钟 / 公里）各自均须有有效字形
    const c1 = sample(frame, 185, 612, 160, 82, inkPred);
    const c2 = sample(frame, 405, 612, 110, 82, inkPred);
    const c3 = sample(frame, 555, 612, 175, 82, inkPred);
    const maxR = isLight ? 0.45 : 0.60;
    if (c1 > 0.045 && c1 < maxR && c2 > 0.025 && c2 < maxR && c3 > 0.030 && c3 < maxR) {
        return isLight ? light : regular;
    }
    return null;
}

function classicDashboardEtaCard(frame, regular, light) {
    const isLight = sample(frame, 950, 608, 140, 40, etaLightBacking) > 0.78;
    const inkPred = isLight ? darkGlyph : bright;
    if (!isLight && sample(frame, 950, 608, 140, 40, lightBacking) > 0.78) return null;
    const regions = [[360, 606, 220, 46, 0.035], [585, 606, 150, 46, 0.025], [740, 606, 210, 46, 0.028]];
    const ok = regions.every(([rx, ry, rw, rh, minR]) => {
        const ratio = sample(frame, rx, ry, rw, rh, inkPred);
        return ratio > minR && (!isLight || ratio < 0.45);
    });
    return ok ? (isLight ? light : regular) : null;
}

function findClassicCards(frame) {
    const result = { turn: null, eta: null };
    classicDashboardTurn.y = classicDashboardTurn.baseY;
    classicDashboardTurnLight.y = classicDashboardTurnLight.baseY;

    if (classicSplitPanelVisible(frame) && !classicMainTurnVisible(frame, classicMainTurn)) {
        if (classicIsQuickDestTile(frame)) return result;
        const lightCard = sample(frame, 1680, 60, 140, 80, lightBacking) > 0.72;
        if (lightCard) {
            if (sample(frame, 1175, 58, 100, 100, darkGlyph) > 0.05 &&
                sample(frame, 1285, 68, 260, 88, darkGlyph) > 0.035 &&
                sample(frame, 1175, 160, 360, 62, darkGlyph) > 0.03) {
                result.turn = classicDashboardTurnLight;
            }
        } else {
            if (sample(frame, 1175, 58, 100, 100, bright) > 0.05 &&
                sample(frame, 1285, 68, 260, 88, bright) > 0.03 &&
                sample(frame, 1175, 160, 360, 62, bright) > 0.025) {
                result.turn = classicDashboardTurn;
            }
        }
        if (result.turn) {
            const top = arrowTopY(frame, result.turn);
            if (top >= 0) result.turn.y = Math.max(0, top - result.turn.rows[0][0] - 10);
            const subTop = result.turn.y + 80;
            let sub = findSubArrow(frame, 1300, 1740, subTop, 365, subTop, true, result.turn.darkInk,
                [result.turn.y + result.turn.rows[1][0], result.turn.y + result.turn.rows[1][1]]);
            if (sub) {
                const cx = result.turn.x + result.turn.width / 2;
                const sc = (sub.x0 + sub.x1) / 2;
                if (Math.abs(sc - cx) > 105) sub = null;
            }
            if (sub) {
                const padS = (sub.x1 - sub.x0) <= 45 ? 14 : 52;
                const sx = Math.max(0, sub.x0 - padS);
                const sy = Math.max(0, sub.top - 10);
                const sw = Math.min(FRAME_WIDTH - sx, (sub.x1 - sub.x0) + padS * 2);
                const sh = Math.min(FRAME_HEIGHT - sy, Math.min((sub.bottom - sub.top) + 20, 66));
                subTurnCardSplit.band = { x: sub.x0, y: sub.top, w: (sub.x1 - sub.x0 + 1), h: (sub.bottom - sub.top + 1) };
                subTurnCardSplit.darkInk = !!result.turn.darkInk;
                subTurnCardSplit.x = sx; subTurnCardSplit.y = sy;
                subTurnCardSplit.width = sw; subTurnCardSplit.height = sh;
                result.subturn = subTurnCardSplit;
            }
            result.eta = classicDashboardEtaCard(frame, classicDashboardEta, classicDashboardEtaLight);
        }
        return result;
    }

    // 经典缩放全屏模式：先检测常规态（y=24），未命中且顶部存在贯穿宽屏的控制栏底边（y≈118..136）时再检测下移态（y=156）
    let topBarEdges = 0;
    for (let x = 220; x <= 1720; x += 150) {
        if (pixelDifference(frame, (118 * FRAME_WIDTH + x) * 4, (136 * FRAME_WIDTH + x) * 4) > 20) topBarEdges++;
    }
    const hasTopBar = topBarEdges >= 6;
    const classicJunc = findMainJunctionIos26(frame);
    if (classicJunc) {
        result.turn = classicJunc;
    } else if (classicMainTurnVisible(frame, classicMainTurn)) {
        result.turn = classicMainTurn;
    } else if (classicMainTurnVisible(frame, classicMainTurnLight)) {
        result.turn = classicMainTurnLight;
    } else if (hasTopBar && classicMainTurnVisible(frame, classicMainTurnWithControls)) {
        result.turn = classicMainTurnWithControls;
    } else if (hasTopBar && classicMainTurnVisible(frame, classicMainTurnLightWithControls)) {
        result.turn = classicMainTurnLightWithControls;
    }

    if (result.turn) {
        result.eta = classicMainEtaCard(frame, classicMainEta, classicMainEtaLight);
        const isJuncC = result.turn.format === 'junction' && !!result.turn.diagram;
        let fullDark = !!result.turn.darkInk;
        const subStart = isJuncC ? (result.turn.diagram.y + result.turn.diagram.h + 2) : (result.turn.y + result.turn.height + 2);
        const subEnd = Math.min(FRAME_HEIGHT - 1, subStart + 92);
        const classicDarkSubBg = (r, g, b) => amapTurnBacking(r, g, b) ||
            (Math.max(r, g, b) <= 90 && Math.max(r, g, b) - Math.min(r, g, b) <= 18);
        const subSampleH = Math.min(56, FRAME_HEIGHT - subStart - 14);
        let hasSubBacking = false;
        if (subSampleH >= 28 && subStart + 44 < FRAME_HEIGHT) {
            if (isJuncC) {
                const darkSub = sample(frame, result.turn.x + 28, subStart + 10, result.turn.width - 56, subSampleH, classicDarkSubBg) > 0.62;
                const lightSub = !darkSub && sample(frame, result.turn.x + 28, subStart + 10, result.turn.width - 56, subSampleH, lightBacking) > 0.62;
                if (darkSub) { hasSubBacking = true; fullDark = false; }
                else if (lightSub) { hasSubBacking = true; fullDark = true; }
            } else {
                hasSubBacking = sample(frame, result.turn.x + 28, subStart + 14, result.turn.width - 56, subSampleH,
                    fullDark ? lightBacking : classicDarkSubBg) > 0.62;
            }
        }
        if (hasSubBacking) {
            const cand = findSubArrow(frame, result.turn.x + 60, result.turn.x + result.turn.width - 60,
                subStart, subEnd, null, false, fullDark, null, 360, 95);
            if (cand) {
                const ch = cand.bottom - cand.top + 1;
                const cx = (cand.x0 + cand.x1) / 2;
                const cardCx = result.turn.x + result.turn.width / 2;
                if (ch >= 24 && Math.abs(cx - cardCx) <= 85) {
                    const padF = (cand.x1 - cand.x0) <= 45 ? 14 : 52;
                    const sx = Math.max(0, cand.x0 - padF);
                    const sy = Math.max(0, cand.top - 10);
                    const sw = Math.min(FRAME_WIDTH - sx, (cand.x1 - cand.x0) + padF * 2);
                    const sh = Math.min(FRAME_HEIGHT - sy, Math.min((cand.bottom - cand.top) + 20, 66));
                    subTurnCardFull.band = { x: cand.x0, y: cand.top, w: (cand.x1 - cand.x0 + 1), h: (cand.bottom - cand.top + 1) };
                    subTurnCardFull.darkInk = fullDark;
                    subTurnCardFull.x = sx; subTurnCardFull.y = sy;
                    subTurnCardFull.width = sw; subTurnCardFull.height = sh;
                    result.subturn = subTurnCardFull;
                }
            }
        }
    }
    return result;
}

function findCards(frame) {
    const result = { turn: null, eta: null };
    if (frame.length !== FRAME_BYTES) return result;
    // 每帧先还原单例卡片的基准 y，防止上一帧动态偏移污染下一帧
    dashboardTurn.y = dashboardTurn.baseY;
    dashboardTurnLight.y = dashboardTurnLight.baseY;
    dashboardTurnLightCompact.y = dashboardTurnLightCompact.baseY;
    dashboardTurnCompact.y = dashboardTurnCompact.baseY;
    mainTurnIos26WithControls.y = mainTurnIos26WithControls.baseY;
    mainTurnIos26LightWithControls.y = mainTurnIos26LightWithControls.baseY;
    if (isClassicZoomLayout(frame)) return findClassicCards(frame);
    // 先判高德原蓝标（保持存量 44 例路由零变动），再兜底兼容百度/通用 CarPlay 分屏与全屏（不再依赖蓝标碰运气）
    const amapSplit = hasMapMark(frame, 151, 569, 38, 36);
    const amapFull = !amapSplit && hasMapMark(frame, 686, 663, 29, 34);
    const amapFullIos26 = !amapSplit && !amapFull && hasMapMarkIos26(frame);
    // 无水印兜底必须满足「底部存在 iOS 26/27 ETA 卡」或「同时存在 x=808 真实卡片右边线 + 主卡特征」，彻底拦截宝马深色原生菜单误判
    const ios26FallbackFull = !amapSplit && !amapFull && !amapFullIos26 && (
        !!mainEtaIos26Card(frame, mainEtaIos26, mainEtaIos26Light) ||
        (hasIos26CardRightEdge(frame, 36, 196) && (
            amapMainTurnVisible(frame, mainTurnIos26) ||
            amapMainTurnVisible(frame, mainTurnIos26Light)
        )) ||
        (hasIos26CardRightEdge(frame, 140, 300) && (
            amapMainTurnVisible(frame, mainTurnIos26WithControls) ||
            amapMainTurnVisible(frame, mainTurnIos26LightWithControls)
        ))
    );
    const fallbackFull = !amapSplit && !amapFull && !amapFullIos26 && !ios26FallbackFull && (
        !!mainEtaCard(frame, mainEta, mainEtaLight) ||
        (sample(frame, 686, 663, 29, 34, bright) > 0.15 && (
            amapMainTurnVisible(frame, mainTurn) ||
            amapMainTurnVisible(frame, mainTurnWithControls) ||
            amapMainTurnVisible(frame, mainTurnWithControlsRight) ||
            amapMainTurnVisible(frame, mainTurnLight)
        ))
    );
    const fallbackSplit = !amapSplit && !amapFull && !amapFullIos26 && !ios26FallbackFull && !fallbackFull && (
        !!dashboardEtaCard(frame, dashboardEta, dashboardEtaLight) ||
        (dashboardTileVisible(frame) && sample(frame, 151, 569, 38, 36, bright) > 0.12)
    );
    if (amapSplit || fallbackSplit) {
        const dg = findDiagram(frame, junctionTurn);
        if (dg) {
            // 有示意图 → 路口图（自适应坐标，兼容带/不带路名与深浅主题）
            junctionCard.diagram = dg;
            junctionCard.x = 1324;
            junctionCard.width = 576;
            junctionCard.y = Math.max(12, dg.y - 150);
            junctionCard.height = (dg.y - junctionCard.y) + dg.h;
            junctionCard.rows = [[0, Math.max(10, dg.y - junctionCard.y - 6)]];
            // V25：采样顶栏右侧纯净背景（避开左侧箭头与距离文字），用中位亮度阈值 >155 区分浅底(lum≈201)与深底(lum≈52)
            const hdrX = Math.min(1640, dg.x + 220);
            const hdrY = Math.max(14, dg.y - 58);
            const lightHeader = sample(frame, hdrX, hdrY, 220, 44, (r, g, b) => ((r * 77 + g * 150 + b * 29) >> 8) > 155) > 0.65;
            junctionCard.x = lightHeader ? 1344 : 1324;
            junctionCard.width = lightHeader ? 532 : 576;
            junctionCard.darkInk = lightHeader;
            result.turn = junctionCard;
            result.eta = dashboardEtaCard(frame, dashboardEta, dashboardEtaLight);
            return result;
        }
        const lightDashCard = sample(frame, 1730, 54, 110, 69, lightBacking) > 0.60 ||
            sample(frame, 1730, 115, 110, 65, lightBacking) > 0.60;
        if (junctionVisible(frame, junctionTurn)) {
            // The illustration is copied as-is. Only the header's ink polarity changes.
            const lightHeader = sample(frame, 1630, 18, 240, 56, lightBacking) > 0.85 &&
                sample(frame, 1345, 17, 75, 61, darkGlyph) > 0.06 &&
                sample(frame, 1439, 18, 159, 58, darkGlyph) > 0.04;
            result.turn = lightHeader ? junctionTurnLight : junctionTurn;
        }
        else if (lightDashboardTurnVisible(frame)) result.turn = dashboardTurnLight;
        else if (compactLightDashboardTurnVisible(frame)) result.turn = dashboardTurnLightCompact;
        else if (shiftedLightDashboardTurnVisible(frame)) result.turn = dashboardTurnLight;
        // V27：浅色分屏卡片与深色分屏卡片严格互斥（同 dashboardEtaCard / mainEtaCard），
        // 避免白天浅色未导航/常用地点建议卡（case-055）落入深色 bright / dashboardTileVisible 分支把浅色卡底误判为亮字
        else if (!lightDashCard &&
            sample(frame, 1350, 64, 85, 21, bright) > 0.065 &&
            sample(frame, 1443, 73, 165, 34, bright) > 0.048 &&
            sample(frame, 1351, 150, 265, 31, bright) > 0.075) result.turn = dashboardTurnCompact;
        // dashboardTurnLower 暂时禁用：它的行扫描区间(94..266)与实际布局对不上，会把副卡卷进主卡
        // else if (lowerDashboardRows(frame)) result.turn = dashboardTurnLower;
        else if (!lightDashCard && (dashboardTileVisible(frame) ||
            (sample(frame, 1350, 78, 80, 86, bright) > 0.065 &&
             sample(frame, 1442, 80, 225, 86, bright) > 0.028 &&
             sample(frame, 1340, 157, 350, 57, bright) > 0.026))) result.turn = dashboardTurn;
        // 副卡片（下个转弯预览）：中控主卡下方中间的小箭头，位置随布局浮动，自适应找。
        // 普通卡的 y 跟随实际箭头位置（应对卡片整体下移的布局）
        if (result.turn && result.turn.format !== 'junction' && result.turn.rows) {
            const top = arrowTopY(frame, result.turn);
            // 往上留 10px 余量：arrowTopY 的阈值会漏掉箭头顶部几像素，贴着切会截断
            if (top >= 0) result.turn.y = Math.max(0, top - result.turn.rows[0][0] - 10);
        }
        // 不用「路名底部」当起点：文字带常把副卡箭头当成第二带，会把搜索区推到它下面
        const subYs = result.turn ? result.turn.y + 60 : 120;
        // ⚠️ 上限不能用卡片底边：卡片高度不含副卡行，会把箭头下半截截掉
        // ⚠️ 不能用 card.height 当搜索上限：它只覆盖文字区（实测 220），而副卡可能在 y≈430
        //    用固定区间 + 「最靠下的窄亮带 + 底色变亮」判据来定位
        const subTop = result.turn ? result.turn.y + 60 : 100;
        const sx0 = result.turn ? result.turn.x + 8 : 1400;
        const sx1 = result.turn ? Math.min(result.turn.x + result.turn.width - 8, 1918) : 1850;
        let sub = result.turn && result.turn.format !== 'junction'
            ? findSubArrow(frame, 1500, 1800, subTop, 520, subTop, true, result.turn.darkInk,
                (result.turn.rows && result.turn.rows[1]) ? [result.turn.y + result.turn.rows[1][0], result.turn.y + result.turn.rows[1][1]] : null) : null;
        // 副卡必须在卡片水平中心附近（±85，覆盖最右 2/5 激活车道如 case-054，同时拦截左对齐媒体歌词 >150px）
        if (sub) {
            const cx = (result.turn.x + result.turn.width / 2);
            const sc = (sub.x0 + sub.x1) / 2;
            if (Math.abs(sc - cx) > 85) sub = null;
        }
        if (sub) {
            // 边距自适应：单个窄箭头用小边距（否则箭头在宽条里显得很小），车道组用大边距（含灰色部分）
            const padS = (sub.x1 - sub.x0) <= 45 ? 14 : 52;
            const sx = Math.max(0, sub.x0 - padS);
            const sy = Math.max(0, sub.top - 10);
            const sw = Math.min(FRAME_WIDTH - sx, (sub.x1 - sub.x0) + padS * 2);
            const sh = Math.min(FRAME_HEIGHT - sy, Math.min((sub.bottom - sub.top) + 20, 66));
            subTurnCardSplit.band = { x: sub.x0, y: sub.top, w: (sub.x1 - sub.x0 + 1), h: (sub.bottom - sub.top + 1) };
            subTurnCardSplit.darkInk = !!result.turn.darkInk;
            subTurnCardSplit.x = sx; subTurnCardSplit.y = sy;
            subTurnCardSplit.width = sw; subTurnCardSplit.height = sh;
            result.subturn = subTurnCardSplit;
        }
        // V32：无有效主卡（非导航/巡航态）时严禁输出孤立 ETA，拦截百度/高德等巡航底栏（如 case-062「已行驶--米 <1分钟」）
        result.eta = result.turn ? dashboardEtaCard(frame, dashboardEta, dashboardEtaLight) : null;
    } else if (amapFull || amapFullIos26 || ios26FallbackFull || fallbackFull) {
        if (amapFullIos26 || ios26FallbackFull) {
            const junc26 = findMainJunctionIos26(frame);
            if (junc26) {
                result.turn = junc26;
            } else if (amapMainTurnVisible(frame, mainTurnIos26)) {
                result.turn = mainTurnIos26;
            } else if (amapMainTurnVisible(frame, mainTurnIos26Light)) {
                result.turn = mainTurnIos26Light;
            } else {
                // 顶部弹出「退出导航 / 播报模式」按钮栏时主卡下移（实测 y≈118..134）
                const shiftDarkY = findIos26TurnTopY(frame, 158, 650, 102, 165, false);
                if (shiftDarkY >= 0) {
                    mainTurnIos26WithControls.y = shiftDarkY;
                    if (amapMainTurnVisible(frame, mainTurnIos26WithControls)) result.turn = mainTurnIos26WithControls;
                }
                if (!result.turn) {
                    const shiftLightY = findIos26TurnTopY(frame, 158, 650, 102, 165, true);
                    if (shiftLightY >= 0) {
                        mainTurnIos26LightWithControls.y = shiftLightY;
                        if (amapMainTurnVisible(frame, mainTurnIos26LightWithControls)) result.turn = mainTurnIos26LightWithControls;
                    }
                }
            }
            result.eta = result.turn ? (mainEtaIos26Card(frame, mainEtaIos26, mainEtaIos26Light) || mainEtaCard(frame, mainEta, mainEtaLight)) : null;
        } else {
        if (junctionVisible(frame, mainJunctionCompact)) result.turn = mainJunctionCompact;
        else if (junctionVisible(frame, mainJunctionTurn)) result.turn = mainJunctionTurn;
        // Both control labels can be mistaken for guidance in the normal position.
        else if (sample(frame, 156, 35, 165, 41, bright) > 0.14 &&
            sample(frame, 393, 35, 165, 41, bright) > 0.14 &&
            amapMainTurnVisible(frame, mainTurnWithControls)) {
            result.turn = mainTurnWithVisibleLanes(frame, mainTurnWithControls, mainTurnWithControlsAndLanes);
        } else if (sample(frame, 156, 35, 165, 41, bright) > 0.14 &&
            sample(frame, 393, 35, 165, 41, bright) > 0.14 &&
            amapMainTurnVisible(frame, mainTurnWithControlsRight)) {
            result.turn = mainTurnWithControlsRight;
        } else if (sample(frame, 156, 35, 165, 41, darkGlyph) > 0.06 &&
            sample(frame, 393, 35, 165, 41, darkGlyph) > 0.06 &&
            amapMainTurnVisible(frame, mainTurnLightWithControls)) {
            result.turn = mainTurnLightWithControls;
        } else if (sample(frame, 156, 35, 165, 41, darkGlyph) > 0.06 &&
            sample(frame, 393, 35, 165, 41, darkGlyph) > 0.06 &&
            amapMainTurnVisible(frame, mainTurnLightWithControlsRight)) {
            result.turn = mainTurnLightWithControlsRight;
        } else if (amapMainTurnVisible(frame, mainTurn)) {
            result.turn = mainTurn;
        } else if (amapMainTurnVisible(frame, mainTurnLight)) {
            result.turn = mainTurnLight;
        }
        // V32：全屏路径同步绑定主卡与 ETA，杜绝无主卡时的孤立 ETA 误检
        result.eta = result.turn ? mainEtaCard(frame, mainEta, mainEtaLight) : null;
        }
        // 全屏布局的副卡片：无论顶部是否出现「退出导航/播报模式」按钮（主卡下移 108px），
        // 副卡始终紧贴主卡（或路口示意图）底边下方 ~74px 的深色条内，先核验条底色再搜索，
        // 既补齐 case-008/009 按钮态漏识别与 case-032/034 灰白车道，又杜绝 case-035 左对齐换行路名误判。
        let subMain = null;
        let subDarkInk = !!(result.turn && result.turn.darkInk);
        if (result.turn && !result.turn.lanes) {
            const isJunc = result.turn.format === 'junction' && !!result.turn.diagram;
            const subStart = isJunc
                ? (result.turn.diagram.y + result.turn.diagram.h + 2)
                : (result.turn.y + result.turn.height + 2);
            const subEnd = Math.min(FRAME_HEIGHT - 1, subStart + (isJunc ? 82 : 70));
            const subSampleH = Math.min(50, FRAME_HEIGHT - subStart - 14);
            let hasSubBacking = false;
            if (subSampleH >= 28 && subStart + 44 < FRAME_HEIGHT) {
                if (isJunc) {
                    // 高德路口放大图底部的车道条在白天/浅色模式下依然常为深海蓝白箭头，双极性独立判定
                    const darkSub = sample(frame, result.turn.x + 40, subStart + 10, result.turn.width - 80, subSampleH, amapTurnBacking) > 0.65;
                    const lightSub = !darkSub && sample(frame, result.turn.x + 40, subStart + 10, result.turn.width - 80, subSampleH, lightBacking) > 0.65;
                    if (darkSub) { hasSubBacking = true; subDarkInk = false; }
                    else if (lightSub) { hasSubBacking = true; subDarkInk = true; }
                } else {
                    hasSubBacking = sample(frame, result.turn.x + 40, subStart + 12, result.turn.width - 80, subSampleH,
                        subDarkInk ? lightBacking : amapTurnBacking) > 0.70;
                }
            }
            if (hasSubBacking) {
                const subXa = result.turn.x + 60;
                const subXb = result.turn.x + result.turn.width - 60;
                const cand = findSubArrow(frame, subXa, subXb, subStart, subEnd, null, false, subDarkInk);
                if (cand) {
                    const ch = cand.bottom - cand.top + 1;
                    const cx = (cand.x0 + cand.x1) / 2;
                    const cardCx = result.turn.x + result.turn.width / 2;
                    if (ch >= 24 && Math.abs(cx - cardCx) <= 65) subMain = cand;
                }
            }
        }
        if (result.turn === mainTurn && !subMain &&
            sample(frame, 160, result.turn.y + result.turn.height + 1, 480, 26, amapTurnBacking) > 0.70 &&
            sample(frame, 160, result.turn.y + result.turn.height - 12, 120, 28, bright) > 0.03) {
            result.turn = Object.assign({}, mainTurn, {
                height: mainTurn.height + 28,
                rows: [mainTurn.rows[0], [mainTurn.rows[1][0], mainTurn.height + 24]]
            });
        }
        if (subMain) {
            const padF = (subMain.x1 - subMain.x0) <= 45 ? 14 : 52;
            const sx = Math.max(0, subMain.x0 - padF);
            const sy = Math.max(0, subMain.top - 10);
            const sw = Math.min(FRAME_WIDTH - sx, (subMain.x1 - subMain.x0) + padF * 2);
            const sh = Math.min(FRAME_HEIGHT - sy, Math.min((subMain.bottom - subMain.top) + 20, 66));
            subTurnCardFull.band = { x: subMain.x0, y: subMain.top, w: (subMain.x1 - subMain.x0 + 1), h: (subMain.bottom - subMain.top + 1) };
            subTurnCardFull.darkInk = subDarkInk;
            subTurnCardFull.x = sx; subTurnCardFull.y = sy;
            subTurnCardFull.width = sw; subTurnCardFull.height = sh;
            result.subturn = subTurnCardFull;
        }
    }
    // 主副卡严格绑定：主卡没识别到（turn=null）时，副卡一律不显示，保证两者同进同出。
    if (!result.turn) result.subturn = null;
    return result;
}

function inkBrightness(frame, offset, darkInk) {
    const b = frame[offset], g = frame[offset + 1], r = frame[offset + 2];
    return darkInk ? 255 - Math.max(r, g, b) : Math.min(r, g, b);
}

function guidanceInk(frame, offset, darkInk) {
    const light = inkBrightness(frame, offset, darkInk);
    const value = Math.max(0, Math.min(1, (light - 86) / 67));
    return value * value * (3 - 2 * value);
}

function cardSignature(frame, card) {
    // 行/列密集采样：16x8(128 点)间距 36x18px，会漏掉单个数字的变化（"247米"→"147米"），
    // 导致仪表继续显示旧距离。改为 64x32(2048 点)，并把影响外观的元数据一起纳入。
    let sig = card.x + ',' + card.y + ',' + card.width + ',' + card.height +
        '|' + (card.darkInk ? '1' : '0') +
        '|' + (card.rows ? card.rows.map(function (r) { return r.slice(0, 3).join('-'); }).join('_') : '') +
        '|' + (card.band ? [card.band.x, card.band.y, card.band.w, card.band.h].join('-') : '') +
        '|' + (card.diagram ? [card.diagram.x, card.diagram.y, card.diagram.w, card.diagram.h].join('-') : '');
    const GX = 64, GY = 32;
    const sx = card.width / GX, sy = card.height / GY;
    for (let gy = 0; gy < GY; gy++) {
        const y = Math.max(0, Math.min(card.y + Math.floor(gy * sy + sy / 2), 719)) | 0;
        for (let gx = 0; gx < GX; gx++) {
            const x = Math.max(0, Math.min(card.x + Math.floor(gx * sx + sx / 2), 1919)) | 0;
            // 二值墨迹（严格阈值），地图透底噪声天然被排除
            sig += guidanceInk(frame, (y * FRAME_WIDTH + x) * 4, card.darkInk) > 0.6 ? '1' : '0';
        }
    }
    // 路口图额外采样 diagram 内部 16x10 量化 RGB，确保顶栏文字不变而路口画面更新时立刻重绘
    if (card.format === 'junction' && card.diagram && card.diagram.w > 4 && card.diagram.h > 4) {
        const dg = card.diagram;
        sig += '|DG:';
        const dxStep = dg.w / 16, dyStep = dg.h / 10;
        for (let gy = 0; gy < 10; gy++) {
            const y = Math.max(0, Math.min(FRAME_HEIGHT - 1, Math.floor(dg.y + (gy + 0.5) * dyStep)));
            const rowOff = y * FRAME_WIDTH;
            for (let gx = 0; gx < 16; gx++) {
                const x = Math.max(0, Math.min(FRAME_WIDTH - 1, Math.floor(dg.x + (gx + 0.5) * dxStep)));
                const o = (rowOff + x) * 4;
                sig += ((frame[o + 2] >> 4).toString(16)) + ((frame[o + 1] >> 4).toString(16)) + ((frame[o] >> 4).toString(16));
            }
        }
    }
    return sig;
}

function isGreenExitPixel(r, g, b) {
    return g >= 100 && g - r >= 40 && g - b >= 22;
}

function measureArrowRowBg(frame, card, yStart, yEnd) {
    let len = 0;
    const xEnd = Math.min(card.width - 8, Math.round(card.width * 0.36));
    for (let y = yStart; y < yEnd && len < scratchMedList.length; y += 3) {
        const fy = card.y + y;
        if (fy < 0 || fy >= FRAME_HEIGHT) continue;
        for (let x = 12; x < xEnd && len < scratchMedList.length; x += 4) {
            const fx = card.x + x;
            if (fx < 0 || fx >= FRAME_WIDTH) continue;
            const o = (fy * FRAME_WIDTH + fx) * 4;
            const b = frame[o], g = frame[o + 1], r = frame[o + 2];
            scratchMedList[len++] = card.darkInk ? Math.max(r, g, b) : Math.min(r, g, b);
        }
    }
    if (!len) return null;
    sortRange(scratchMedList, len);
    return scratchMedList[Math.floor(len * (card.darkInk ? 0.75 : 0.25))];
}

function textRegion(frame, card, rowRange, isArrowRow) {
    let left = card.width, right = -1, top = card.height, bottom = -1, count = 0;
    // The arrow in a compact card can extend alongside the road-name row.
    const clip = rowRange[3] || (card.overlappingArrow && rowRange === card.rows[0] ? { x: 1432, y: 96 } : null);
    const yStart = Math.max(0, rowRange[0]);
    const yEnd = Math.min(card.height, rowRange[1]);
    const forkBg = isArrowRow ? measureArrowRowBg(frame, card, yStart, yEnd) : null;
    const arrowMaxX = Math.round(card.width * 0.34);
    for (let y = yStart; y < yEnd; y++) {
        if (card.y + y < 0 || card.y + y >= FRAME_HEIGHT) continue;
        let inset = rowRange[2] || 8;
        let rightInset = 8;
        if (card.source === 'main' && card.format === 'junction' && y < 44) {
            const arc = 44 - y;
            const corner = Math.ceil(50 - Math.sqrt(44 * 44 - arc * arc));
            inset = Math.max(inset, corner);
            rightInset = Math.max(rightInset, corner);
        }
        const xEnd = Math.min(card.width - rightInset, FRAME_WIDTH - card.x);
        for (let x = inset; x < xEnd; x++) {
            if (clip && card.x + x >= clip.x && card.y + y >= clip.y) continue;
            const o = ((card.y + y) * FRAME_WIDTH + card.x + x) * 4;
            let hit = guidanceInk(frame, o, card.darkInk) >= 0.75;
            let countAsInk = hit;
            if (!hit) {
                const b = frame[o], g = frame[o + 1], r = frame[o + 2];
                if (isGreenExitPixel(r, g, b)) hit = true;
                else if (forkBg != null && x < arrowMaxX) {
                    const rel = card.darkInk ? (forkBg - Math.max(r, g, b)) : (Math.min(r, g, b) - forkBg);
                    if (rel >= 34) hit = true;
                }
            }
            if (!hit) continue;
            left = Math.min(left, x); right = Math.max(right, x);
            top = Math.min(top, y); bottom = Math.max(bottom, y);
            if (countAsInk) count++;
        }
    }
    if (!count) return null;
    const density = count / ((right - left + 1) * (bottom - top + 1));
    const rx = Math.max(0, card.x + left - 2);
    const ry = Math.max(0, card.y + top - 2);
    const rw = Math.min(FRAME_WIDTH - rx, (card.x + right + 3) - rx);
    const rh = Math.min(FRAME_HEIGHT - ry, (card.y + bottom + 3) - ry);
    return { x: rx, y: ry, w: rw, h: rh, density, clip, darkInk: card.darkInk, forkBg };
}

function glassSurface(style, material) {
    const { width, height, radius, inset = 0 } = style;
    const isSub = height === appearance.subturn.height && inset === 0;
    const tint = (isSub && material.subTint) ? material.subTint : material.tint;
    const opacity = (isSub && material.subOpacity) ? material.subOpacity : material.opacity;
    const { rimHi, rimLo, topGlow = 6, day = false } = material;
    const pixels = Buffer.alloc(width * height * 4);
    const innerW = width - inset * 2;
    const cx = inset + innerW * 0.5;
    const cy = height * 0.5;
    for (let row = 0; row < height; row++) {
        const light = 1 - row / Math.max(1, height - 1);
        const edgeY = Math.min(row + 0.5, height - row - 0.5);
        for (let col = inset; col < width - inset; col++) {
            const edgeX = Math.min(col + 0.5, width - col - 0.5) - inset;
            const dxCorner = Math.max(radius - edgeX, 0);
            const dyCorner = Math.max(radius - edgeY, 0);
            const edge = radius - Math.hypot(dxCorner, dyCorner);
            const coverage = Math.max(0, Math.min(1, edge + 0.5));
            if (!coverage) continue;
            // 沿真实圆角轮廓法线计算双光源（左上主光 + 右下反光）液态金属高光立体边框
            let nx = 0, ny = 0;
            if (dxCorner > 0 || dyCorner > 0) {
                nx = (col < cx ? -dxCorner : dxCorner);
                ny = (row < cy ? -dyCorner : dyCorner);
            } else if (edgeX < edgeY) {
                nx = col < cx ? -1 : 1;
            } else {
                ny = row < cy ? -1 : 1;
            }
            const nlen = Math.hypot(nx, ny) || 1;
            nx /= nlen; ny /= nlen;
            const dotTL = Math.max(0, nx * (-0.58) + ny * (-0.81));
            const dotBR = Math.max(0, nx * 0.58 + ny * 0.81);
            const spec = Math.min(1, Math.pow(dotTL, 1.55) * 1.15 + Math.pow(dotBR, 1.8) * 0.88 + Math.max(0, -ny) * 0.25);
            const rimCore = Math.max(0, 1 - Math.max(0, edge) / (height <= 48 ? 2.2 : 2.6));
            const rimHalo = Math.max(0, 1 - Math.max(0, edge) / (height <= 48 ? 3.2 : 5.8));
            const i = (row * width + col) * 4;
            let r, g, b;
            for (let ch = 0; ch < 3; ch++) {
                const base = Math.min(255, Math.max(0, tint[ch] + topGlow * light));
                if (!day) {
                    const rCol = rimLo[ch] + (rimHi[ch] - rimLo[ch]) * spec;
                    const rimMix = rimCore * (0.48 + 0.52 * spec);
                    const haloMix = rimHalo * rimHalo * spec * 0.24;
                    const val = base * (1 - rimMix) + rCol * rimMix + rimHi[ch] * haloMix;
                    if (ch === 0) r = val; else if (ch === 1) g = val; else b = val;
                } else {
                    // 白天亮地图：外缘 2.1px 立体深钛银金属边（左上/右下高光银、暗面深冷钛灰）+ 内侧纯白抛光高光弧
                    const outerMetal = Math.max(0, 1 - Math.max(0, edge) / 2.1);
                    const innerSpec = Math.max(0, 1 - Math.abs(edge - 2.9) / 1.8) * spec;
                    const darkBezel = 74 + ch * 10;
                    const brightBezel = 188 + ch * 8;
                    const mCol = darkBezel + (brightBezel - darkBezel) * spec;
                    let val = base * (1 - outerMetal * 0.88) + mCol * (outerMetal * 0.88);
                    val = val * (1 - innerSpec * 0.92) + 255 * (innerSpec * 0.92);
                    if (ch === 0) r = val; else if (ch === 1) g = val; else b = val;
                }
            }
            const alpha = Math.min(1, opacity + rimCore * (day ? 0.10 : (0.12 + 0.10 * spec)));
            pixels[i] = Math.round(Math.min(255, Math.max(0, r)));
            pixels[i + 1] = Math.round(Math.min(255, Math.max(0, g)));
            pixels[i + 2] = Math.round(Math.min(255, Math.max(0, b)));
            pixels[i + 3] = Math.round(255 * coverage * alpha);
        }
    }
    return pixels;
}

const turnBackgrounds = [glassSurface(appearance.turn, nightGlass), glassSurface(appearance.turn, dayGlass)];
const junctionBackgrounds = [glassSurface(appearance.junction, nightGlass), glassSurface(appearance.junction, dayGlass)];
const etaBackgrounds = [nightGlass, dayEtaGlass].map(material => {
    const style = appearance.eta;
    const variants = new Map();
    for (let height = etaMinHeight; height <= style.height; height++) {
        const pixels = Buffer.alloc(style.width * style.height * 4);
        glassSurface({ ...style, height }, material).copy(pixels, (style.height - height) * style.width * 4);
        variants.set(height, pixels);
    }
    return variants;
});

function etaInkAt(frame, rx, ry, darkInk, dot, floor, peak, sx, sy) {
    if (dot && sx >= dot.left - 2 && sx <= dot.right + 2 && sy >= dot.top - 2 && sy <= dot.bottom + 2) return 0;
    const i = ((ry + sy) * FRAME_WIDTH + rx + sx) * 4;
    const b = frame[i], g = frame[i + 1], r = frame[i + 2];
    const light = darkInk ? (255 - (r > g ? (r > b ? r : b) : (g > b ? g : b)))
        : (r < g ? (r < b ? r : b) : (g < b ? g : b));
    if (floor) {
        const fl = floor[sx];
        const hi = peak || 224;
        const span = hi - fl;
        const v = (light - fl) / (span > 32 ? span : 32);
        return v <= 0 ? 0 : (v >= 1 ? 1 : v);
    }
    // 主卡文字去粘连锐化：拉高灰阶饱和点（106..198 + smoothstep），避免密笔画汉字间隙被顶成纯白粘连
    const v = (light - 106) / 92;
    if (v <= 0) return 0;
    if (v >= 1) return 1;
    return v * v * (3 - 2 * v);
}

function etaInk(frame, region, x, y) {
    const rw1 = region.w - 1, rh1 = region.h - 1;
    const left = x < 0 ? 0 : (x > rw1 ? rw1 : x);
    const top = y < 0 ? 0 : (y > rh1 ? rh1 : y);
    const x0 = Math.floor(left), y0 = Math.floor(top);
    const x1 = x0 < rw1 ? x0 + 1 : rw1, y1 = y0 < rh1 ? y0 + 1 : rh1;
    const dx = left - x0, dy = top - y0;
    const rx = region.x, ry = region.y, dk = !!region.darkInk, dot = region.separator || null, fl = region.floor || null, pk = region.peak || 0;
    const a = etaInkAt(frame, rx, ry, dk, dot, fl, pk, x0, y0) * (1 - dx) + etaInkAt(frame, rx, ry, dk, dot, fl, pk, x1, y0) * dx;
    const b = etaInkAt(frame, rx, ry, dk, dot, fl, pk, x0, y1) * (1 - dx) + etaInkAt(frame, rx, ry, dk, dot, fl, pk, x1, y1) * dx;
    return a * (1 - dy) + b * dy;
}

function etaPixelInk(frame, region, col, row, width, height, boldBoost) {
    const sx = region.w / width, sy = region.h / height;
    const x = (col + 0.5) * sx - 0.5, y = (row + 0.5) * sy - 0.5;
    let base;
    if (sx <= 1 && sy <= 1) {
        base = etaInk(frame, region, x, y);
    } else {
        // 3x3 超采样（9 个点覆盖整格），比 2x2 更细腻
        let sum = 0;
        for (let iy = 0; iy < 3; iy++) {
            for (let ix = 0; ix < 3; ix++) {
                sum += etaInk(frame, region, x + ((ix + 0.5) / 3 - 0.5) * sx, y + ((iy + 0.5) / 3 - 0.5) * sy);
            }
        }
        base = Math.min(1, (sum / 9) * 1.04);
    }
    // 全屏第二行（如「7 分钟」「1.3 公里」）原图字重为 Regular（比第一行和分屏标杆 case-003 偏细）：
    // 用亚像素柔化加粗（水平略强、垂直保守，避免「里/钟」横向空隙粘连）统一整条 ETA 笔画粗细
    if (boldBoost === true) {
        const hNbr = Math.max(etaInk(frame, region, x - 0.46, y), etaInk(frame, region, x + 0.46, y));
        const vNbr = Math.max(etaInk(frame, region, x, y - 0.24), etaInk(frame, region, x, y + 0.24));
        const nbr = Math.max(hNbr, vNbr * 0.86);
        const mixed = Math.max(base, base * 0.42 + nbr * 0.68);
        return Math.min(1, Math.pow(mixed, 0.84));
    }
    // V37：经典缩放全屏三列 ETA 顶行数字原图为粗体 Bold，轻度收细抗锯齿边缘以对齐分屏 Regular/Medium 字重
    if (boldBoost === -1) {
        return Math.pow(base, 1.35);
    }
    return base;
}

function backgroundFloor(frame, region, minimum, select = Math.max) {
    // The source glass can have different tints under each part of the text.
    // Estimate its local brightness from the rows immediately above and below.
    const floor = new Uint8Array(region.w);
    for (let x = 0; x < region.w; x++) {
        const col = region.x + x;
        const top = (region.y * FRAME_WIDTH + col) * 4;
        const bottom = top + (region.h - 1) * FRAME_WIDTH * 4;
        const above = inkBrightness(frame, top, region.darkInk);
        const below = inkBrightness(frame, bottom, region.darkInk);
        floor[x] = Math.min(200, Math.max(minimum, select(above, below) + 12));
    }
    return floor;
}

function laneStrip(frame, bounds) {
    if (!bounds) return null;
    const floor = bounds.darkInk ? backgroundFloor(frame, bounds, 14) :
        backgroundFloor(frame, bounds, 42, Math.min);
    let marks = 0;
    let top = bounds.h, bottom = -1;
    for (let y = 4; y < bounds.h - 4; y += 2) {
        const offset = ((bounds.y + y) * FRAME_WIDTH + bounds.x) * 4;
        for (let x = 0; x < bounds.w; x += 2) {
            const i = offset + x * 4;
            const light = inkBrightness(frame, i, bounds.darkInk);
            if (light > floor[x] + 16) {
                marks++;
                top = Math.min(top, y);
                bottom = Math.max(bottom, y);
            }
        }
    }
    if (marks < 20) return null;
    const first = Math.max(0, top - 2), last = Math.min(bounds.h, bottom + 4);
    return Object.assign({}, bounds, { y: bounds.y + first, h: last - first, floor });
}

function etaSeparator(frame, region) {
    const runs = [];
    let run;
    for (let x = 0; x < region.w; x++) {
        let top = region.h, bottom = -1;
        for (let y = 0; y < region.h; y++) {
            const i = ((region.y + y) * FRAME_WIDTH + region.x + x) * 4;
            if (inkBrightness(frame, i, region.darkInk) < 128) continue;
            top = Math.min(top, y);
            bottom = y;
        }
        if (bottom < 0) { run = null; continue; }
        if (!run) { run = { left: x, right: x, top, bottom }; runs.push(run); }
        run.right = x;
        run.top = Math.min(run.top, top);
        run.bottom = Math.max(run.bottom, bottom);
    }
    // The separator floats above the baseline with a gap on both sides.
    // A decimal point inside the distance sits on the baseline.
    const dots = runs.filter((part, i) => i > 0 && i < runs.length - 1 &&
        part.right - part.left < 10 && part.bottom - part.top < 10 &&
        part.bottom < region.h * 0.65 && part.left - runs[i - 1].right > 9 &&
        runs[i + 1].left - part.right > 9);
    return dots.length === 1 ? dots[0] : null;
}

// 识别主卡文字行内的绿色高速出口小标志块（如「出口」「出口53A」「出口2265」「出口58B」），昼夜双底通用
function findGreenExitBadge(frame, region) {
    let x0 = 9999, x1 = -1, y0 = 9999, y1 = -1, cnt = 0;
    const xe = region.x + region.w, ye = region.y + region.h;
    for (let y = region.y; y < ye; y += 2) {
        const rowOff = y * FRAME_WIDTH;
        for (let x = region.x; x < xe; x += 2) {
            const o = (rowOff + x) * 4;
            if (isGreenExitPixel(frame[o + 2], frame[o + 1], frame[o])) {
                cnt++;
                if (x < x0) x0 = x; if (x > x1) x1 = x;
                if (y < y0) y0 = y; if (y > y1) y1 = y;
            }
        }
    }
    if (cnt < 90) return null;
    // 1px 精细校准四边，避免 step=2 导致左右/上下边距不对称
    const sx0 = Math.max(region.x, x0 - 2), sx1 = Math.min(xe - 1, x1 + 2);
    const sy0 = Math.max(region.y, y0 - 2), sy1 = Math.min(ye - 1, y1 + 2);
    x0 = 9999; x1 = -1; y0 = 9999; y1 = -1;
    for (let y = sy0; y <= sy1; y++) {
        const rowOff = y * FRAME_WIDTH;
        for (let x = sx0; x <= sx1; x++) {
            const o = (rowOff + x) * 4;
            if (isGreenExitPixel(frame[o + 2], frame[o + 1], frame[o])) {
                if (x < x0) x0 = x; if (x > x1) x1 = x;
                if (y < y0) y0 = y; if (y > y1) y1 = y;
            }
        }
    }
    const bw = x1 - x0 + 1, bh = y1 - y0 + 1;
    if (bw < 28 || bh < 16 || bh > 54) return null;
    return { x0: x0, y0: y0, x1: x1, y1: y1, r: Math.min(7, bh * 0.24) };
}

function badgeWhiteAt(frame, fx, fy) {
    const x0 = Math.max(0, Math.min(FRAME_WIDTH - 1, Math.floor(fx)));
    const y0 = Math.max(0, Math.min(FRAME_HEIGHT - 1, Math.floor(fy)));
    const x1 = x0 < FRAME_WIDTH - 1 ? x0 + 1 : x0;
    const y1 = y0 < FRAME_HEIGHT - 1 ? y0 + 1 : y0;
    const dx = Math.max(0, Math.min(1, fx - x0));
    const dy = Math.max(0, Math.min(1, fy - y0));
    // 绿底 R≈11，内部白字 R≈220~255：用 R 通道双线性插值提取纯白笔画，抗锯齿细腻无毛刺
    const r00 = frame[(y0 * FRAME_WIDTH + x0) * 4 + 2];
    const r10 = frame[(y0 * FRAME_WIDTH + x1) * 4 + 2];
    const r01 = frame[(y1 * FRAME_WIDTH + x0) * 4 + 2];
    const r11 = frame[(y1 * FRAME_WIDTH + x1) * 4 + 2];
    const r = (r00 * (1 - dx) + r10 * dx) * (1 - dy) + (r01 * (1 - dx) + r11 * dx) * dy;
    const v = Math.max(0, Math.min(1, (r - 44) / 146));
    return v > 0 ? Math.pow(v, 0.78) : 0;
}

function paint(pixels, style, frame, region, x, y, scale, native, crispEta = false, textColor = nightText, boldBoost = false) {
    const w = Math.max(1, Math.round(region.w * scale));
    const h = Math.max(1, Math.round(region.h * scale));
    const badge = !native ? findGreenExitBadge(frame, region) : null;
    const forkBg = (!native && region.forkBg != null) ? region.forkBg : null;
    const forkMaxX = region.x + Math.min(region.w, 125);
    const invX = region.w / w, invY = region.h / h;
    for (let row = 0; row < h; row++) {
        const dy = y + row;
        if (dy < 0 || dy >= style.height) continue;
        const srcY = region.y + Math.floor(row * invY);
        const srcYf = region.y + (row + 0.5) * invY - 0.5;
        for (let col = 0; col < w; col++) {
            const dx = x + col;
            if (dx < 0 || dx >= style.width) continue;
            const srcX = region.x + Math.floor(col * invX);
            if (region.clip && srcX >= region.clip.x && srcY >= region.clip.y) continue;
            const src = (srcY * FRAME_WIDTH + srcX) * 4;
            const dst = (dy * style.width + dx) * 4;
            // ① 绿色高速出口小标志块：亚像素平滑圆角翡翠绿底 + 3x3 超采样锐利纯白字（居中无裁切）
            if (badge) {
                const srcXf = region.x + (col + 0.5) * invX - 0.5;
                if (srcXf >= badge.x0 - 0.5 && srcXf <= badge.x1 + 0.5 && srcYf >= badge.y0 - 0.5 && srcYf <= badge.y1 + 0.5) {
                    const ex = Math.min(srcXf - badge.x0 + 0.5, badge.x1 - srcXf + 0.5);
                    const ey = Math.min(srcYf - badge.y0 + 0.5, badge.y1 - srcYf + 0.5);
                    const edge = badge.r - Math.hypot(Math.max(badge.r - ex, 0), Math.max(badge.r - ey, 0));
                    const cov = Math.max(0, Math.min(1, edge + 0.5));
                    if (cov <= 0.01) continue;
                    let tInk;
                    if (invX <= 1.02 && invY <= 1.02) {
                        tInk = badgeWhiteAt(frame, srcXf, srcYf);
                    } else {
                        let sum = 0;
                        for (let jy = -1; jy <= 1; jy++) {
                            for (let jx = -1; jx <= 1; jx++) {
                                sum += badgeWhiteAt(frame, srcXf + jx * 0.32 * invX, srcYf + jy * 0.32 * invY);
                            }
                        }
                        tInk = Math.min(1, (sum / 9) * 1.08);
                    }
                    const bg = pixels[dst + 3] / 255 * (1 - cov);
                    const alpha = cov + bg;
                    const fgR = 14 + (255 - 14) * tInk;
                    const fgG = 158 + (255 - 158) * tInk;
                    const fgB = 96 + (255 - 96) * tInk;
                    pixels[dst] = Math.round((fgR * cov + pixels[dst] * bg) / alpha);
                    pixels[dst + 1] = Math.round((fgG * cov + pixels[dst + 1] * bg) / alpha);
                    pixels[dst + 2] = Math.round((fgB * cov + pixels[dst + 2] * bg) / alpha);
                    pixels[dst + 3] = Math.round(alpha * 255);
                    continue;
                }
            }
            let ink = crispEta ? etaPixelInk(frame, region, col, row, w, h, boldBoost) :
                (native ? 1 : guidanceInk(frame, src, region.darkInk));
            // ② 箭头区灰色分岔线（自适应相对局部基底，兼顾深/浅车机底板）
            if (forkBg != null && srcX < forkMaxX) {
                const b = frame[src], g = frame[src + 1], r = frame[src + 2];
                const rel = region.darkInk ? (forkBg - Math.max(r, g, b)) : (Math.min(r, g, b) - forkBg);
                if (rel > 18) {
                    const fk = rel <= 68 ? (0.48 * smoothstep(18, 52, rel)) : (0.48 + 0.52 * smoothstep(68, 128, rel));
                    if (fk > ink) ink = fk;
                }
            }
            if (!ink) continue;
            const background = pixels[dst + 3] / 255 * (1 - ink);
            const alpha = ink + background;
            for (let channel = 0; channel < 3; channel++) {
                const foreground = native ? frame[src + 2 - channel] : textColor[channel];
                pixels[dst + channel] = Math.round((foreground * ink +
                    pixels[dst + channel] * background) / alpha);
            }
            pixels[dst + 3] = Math.round(alpha * 255);
        }
    }
}

let subTurnBgs = null;   // 副卡底板缓存：玻璃只算一次（原来每帧重算，CPU/内存都浪费）
// 双缓冲池：每张卡预分配 A/B 两块像素缓冲，交替复用。
// 显式避开 avoid（即 layer.previous 正在引用的缓冲），防止跳过推送后下一帧覆写基准导致吞帧。
const pixelPool = {};
function acquirePixels(name, style, avoid) {
    let p = pixelPool[name];
    if (!p) { p = pixelPool[name] = { a: null, b: null, flip: 0 }; }
    const need = style.width * style.height * 4;
    if (!p.a || p.a.length !== need) { p.a = Buffer.allocUnsafe(need); p.b = Buffer.allocUnsafe(need); }
    if (avoid === p.a) return p.b;
    if (avoid === p.b) return p.a;
    p.flip ^= 1;
    return p.flip ? p.a : p.b;
}

function smoothstep(edge0, edge1, x) {
    const t = Math.max(0, Math.min(1, (x - edge0) / Math.max(1e-6, edge1 - edge0)));
    return t * t * (3 - 2 * t);
}

function renderSubTurn(frame, card, daylight, out) {
    // 副卡箭头（V4）：统一图形视觉高度(50px) + Catmull-Rom 双三次锐利抗锯齿 + 逐行局部基底 + 静态零分配缓冲
    const style = appearance.subturn;
    if (!subTurnBgs) subTurnBgs = [glassSurface(style, nightGlass), glassSurface(style, dayGlass)];
    const pixels = out || Buffer.from(subTurnBgs[daylight ? 1 : 0]);
    if (out) subTurnBgs[daylight ? 1 : 0].copy(pixels);
    const rx0 = Math.max(0, card.x), ry0 = Math.max(0, card.y);
    const rw = Math.min(FRAME_WIDTH - rx0, card.width), rh = Math.min(FRAME_HEIGHT - ry0, card.height);
    if (rw <= 2 || rh <= 2) return null;
    const textColor = daylight ? dayText : nightText;
    const dark = !!card.darkInk;   // 车机白天浅色卡：深色主箭头 + 浅灰未激活车道
    const hasBand = !!(card.band && card.band.h > 4 && card.band.w > 4);

    // ① 计算基准底色（带内中位，复用静态缓冲）
    let bgLevel = 0;
    let bsLen = 0;
    const sampleBox = hasBand ? card.band : { x: rx0, y: ry0, w: rw, h: rh };
    const step = hasBand ? 2 : 3;
    for (let yy = sampleBox.y; yy < sampleBox.y + sampleBox.h; yy += step) {
        if (yy < 0 || yy >= FRAME_HEIGHT) continue;
        for (let xx = sampleBox.x; xx < sampleBox.x + sampleBox.w; xx += step) {
            if (xx < 0 || xx >= FRAME_WIDTH || bsLen >= scratchSubSample.length) continue;
            const oo = (yy * FRAME_WIDTH + xx) * 4;
            scratchSubSample[bsLen++] = (frame[oo] + frame[oo + 1] + frame[oo + 2]) / 3;
        }
    }
    if (bsLen) {
        sortRange(scratchSubSample, bsLen);
        bgLevel = scratchSubSample[Math.floor(bsLen * (hasBand ? 0.5 : 0.35))];
    }

    // ② 纵向连续墨迹区（排除玻璃条高光与玻璃条外地图杂线）
    let sy0 = ry0, sy1 = ry0 + rh - 1;
    const coarseTh = dark ? (bgLevel - 16) : (bgLevel + (bgLevel < 40 ? 40 : 24));
    const isCoarseInk = (v) => (dark ? (v < coarseTh) : (v > coarseTh));
    if (hasBand && card.band.w > 45) {
        const hiLim = Math.max(card.band.w * 0.92, 220);
        let okLen = 0;
        const maxOk = Math.min(card.band.h, scratchSubOk.length);
        for (let i = 0; i < maxOk; i++) {
            const yy = card.band.y + i;
            let rvLen = 0;
            let n = 0;
            for (let xx = card.band.x; xx < card.band.x + card.band.w && rvLen < scratchSubRow.length; xx++) {
                const oo = (yy * FRAME_WIDTH + xx) * 4;
                const v = (frame[oo] + frame[oo + 1] + frame[oo + 2]) / 3;
                scratchSubRow[rvLen++] = v;
                if (isCoarseInk(v)) n++;
            }
            sortRange(scratchSubRow, rvLen);
            const rb = rvLen ? scratchSubRow[Math.floor(rvLen * (dark ? 0.80 : 0.15))] : bgLevel;
            scratchSubOk[okLen++] = (n >= 2 && n <= hiLim && Math.abs(rb - bgLevel) <= 30) ? 1 : 0;
        }
        let bStart = -1, bEnd = -1, s2 = -1, gap = 0;
        for (let i = 0; i < okLen; i++) {
            if (scratchSubOk[i]) { if (s2 < 0) s2 = i; gap = 0; }
            else if (s2 >= 0 && ++gap > 2) {
                if (bEnd < 0 || (i - gap - s2) > (bEnd - bStart)) { bStart = s2; bEnd = i - gap; }
                s2 = -1; gap = 0;
            }
        }
        if (s2 >= 0 && (bEnd < 0 || (okLen - 1 - s2) > (bEnd - bStart))) { bStart = s2; bEnd = okLen - 1; }
        if (bStart >= 0 && bEnd > bStart) {
            sy0 = Math.max(0, card.band.y + bStart - 1);
            sy1 = Math.min(FRAME_HEIGHT - 1, card.band.y + bEnd + 1);
        } else {
            sy0 = Math.max(0, card.band.y);
            sy1 = Math.min(FRAME_HEIGHT - 1, card.band.y + card.band.h - 1);
        }
    }

    // ③ 逐行局部基底（消除浅色卡上下渐变）+ 动态去振铃门限（根治 case-014 极暗底压缩白线）
    const sh = Math.min(sy1 - sy0 + 1, scratchSubRowBg.length);
    sy1 = sy0 + sh - 1;
    for (let i = 0; i < sh; i++) {
        const yy = sy0 + i;
        let rvLen = 0;
        for (let xx = rx0; xx < rx0 + rw && rvLen < scratchSubRow.length; xx += 2) {
            const oo = (yy * FRAME_WIDTH + xx) * 4;
            scratchSubRow[rvLen++] = (frame[oo] + frame[oo + 1] + frame[oo + 2]) / 3;
        }
        sortRange(scratchSubRow, rvLen);
        const med = rvLen ? scratchSubRow[Math.floor(rvLen * (dark ? 0.68 : 0.32))] : bgLevel;
        scratchSubRowBg[i] = Math.abs(med - bgLevel) <= 22 ? med : bgLevel;
    }

    // 实测门限：白天黑字 noiseFloor=11（保留 rel=15..18 未激活灰箭头）；全屏极暗底 noiseFloor=44（彻底清振铃）；
    // 分屏亮灰/绿灰玻璃底(bgLevel>=75，如百度分屏 case-066 未激活灰箭头 rel≈37)降门限至 14/28 完整保留灰箭头；其余深底 26/44
    const noiseFloor = dark ? 11 : (bgLevel < 40 ? 44 : (bgLevel >= 75 ? 14 : 26));
    const midEdge = dark ? 21 : (bgLevel >= 75 ? (noiseFloor + 14) : (noiseFloor + 18));
    const strongLo = dark ? 52 : (noiseFloor + 58);
    const strongHi = dark ? 132 : Math.max(strongLo + 45, 200 - bgLevel);
    const grayAlpha = dark ? 0.38 : 0.46;

    function inkAtInt(sx, sy) {
        const cy = sy < sy0 ? sy0 : (sy > sy1 ? sy1 : sy);
        const cx = sx < rx0 ? rx0 : (sx >= rx0 + rw ? rx0 + rw - 1 : sx);
        const oo = (cy * FRAME_WIDTH + cx) * 4;
        const br = (frame[oo] + frame[oo + 1] + frame[oo + 2]) / 3;
        const rel = dark ? (scratchSubRowBg[cy - sy0] - br) : (br - scratchSubRowBg[cy - sy0]);
        if (rel <= noiseFloor) return 0;
        const baseA = grayAlpha * smoothstep(noiseFloor, midEdge, rel);
        const boostA = (1 - grayAlpha) * smoothstep(strongLo, strongHi, rel);
        return Math.min(1, baseA + boostA);
    }

    // ④ 精准收紧纯图形墨迹包围盒（统一消除各用例检测框留白差异，确保全用例图标大小一致）
    let ix0 = 9999, ix1 = -1, iy0 = 9999, iy1 = -1;
    for (let yy = sy0; yy <= sy1; yy++) {
        let n = 0, r0 = 9999, r1 = -1;
        for (let xx = rx0; xx < rx0 + rw; xx++) {
            if (inkAtInt(xx, yy) >= 0.22) { n++; if (xx < r0) r0 = xx; if (xx > r1) r1 = xx; }
        }
        if (n < 2 || n > rw * 0.62) continue;   // 跳过整行高光
        if (r0 < ix0) ix0 = r0;
        if (r1 > ix1) ix1 = r1;
        if (yy < iy0) iy0 = yy;
        if (yy > iy1) iy1 = yy;
    }
    if (ix1 <= ix0 || iy1 <= iy0) return null;

    // 留 1px 柔和边缘避免抗锯齿外扩被裁
    const boxX = Math.max(rx0, ix0 - 1), boxY = Math.max(sy0, iy0 - 1);
    const boxW = Math.min(rx0 + rw - boxX, (ix1 - ix0 + 3));
    const boxH = Math.min(sy1 + 1 - boxY, (iy1 - iy0 + 3));
    const pureW = ix1 - ix0 + 1, pureH = iy1 - iy0 + 1;

    // 预计算源墨迹网格到静态缓冲，后续双三次/超采样直接读表（更快且零分配）
    const useGrid = (boxW * boxH <= scratchSubInk.length);
    if (useGrid) {
        for (let gy = 0; gy < boxH; gy++) {
            const rowOff = gy * boxW;
            const sy = boxY + gy;
            for (let gx = 0; gx < boxW; gx++) {
                scratchSubInk[rowOff + gx] = inkAtInt(boxX + gx, sy);
            }
        }
    }
    function gridAt(gx, gy) {
        const cx = gx < 0 ? 0 : (gx >= boxW ? boxW - 1 : gx);
        const cy = gy < 0 ? 0 : (gy >= boxH ? boxH - 1 : gy);
        return useGrid ? scratchSubInk[cy * boxW + cx] : inkAtInt(boxX + cx, boxY + cy);
    }
    function gridBilinear(fx, fy) {
        const x0 = Math.floor(fx), y0 = Math.floor(fy);
        const dx = fx - x0, dy = fy - y0;
        const a = gridAt(x0, y0) * (1 - dx) + gridAt(x0 + 1, y0) * dx;
        const b = gridAt(x0, y0 + 1) * (1 - dx) + gridAt(x0 + 1, y0 + 1) * dx;
        return a * (1 - dy) + b * dy;
    }
    function gridBicubic(fx, fy) {
        const x0 = Math.floor(fx), y0 = Math.floor(fy);
        const dx = fx - x0, dy = fy - y0;
        const r0 = cubic1D(gridAt(x0 - 1, y0 - 1), gridAt(x0, y0 - 1), gridAt(x0 + 1, y0 - 1), gridAt(x0 + 2, y0 - 1), dx);
        const r1 = cubic1D(gridAt(x0 - 1, y0),     gridAt(x0, y0),     gridAt(x0 + 1, y0),     gridAt(x0 + 2, y0),     dx);
        const r2 = cubic1D(gridAt(x0 - 1, y0 + 1), gridAt(x0, y0 + 1), gridAt(x0 + 1, y0 + 1), gridAt(x0 + 2, y0 + 1), dx);
        const r3 = cubic1D(gridAt(x0 - 1, y0 + 2), gridAt(x0, y0 + 2), gridAt(x0 + 1, y0 + 2), gridAt(x0 + 2, y0 + 2), dx);
        const v = cubic1D(r0, r1, r2, r3, dy);
        return v < 0 ? 0 : (v > 1 ? 1 : v);
    }

    // ⑤ 所有 case 统一缩放到 50px（比 V2 的 64px 略收敛、留白舒适，比 V3 的 37px 更醒目清晰）
    const UNIFORM_ICON_H = 50;
    const scale = Math.min(UNIFORM_ICON_H / pureH, (style.width - 52) / pureW);
    const outW = Math.max(1, Math.round(boxW * scale));
    const outH = Math.max(1, Math.round(boxH * scale));
    const ox = Math.floor((style.width - outW) / 2);
    const oy = Math.floor((style.height - outH) / 2);
    const invX = boxW / outW, invY = boxH / outH;
    const supersample = (invX > 1.05 || invY > 1.05);

    for (let row = 0; row < outH; row++) {
        const dy = oy + row;
        if (dy < 0 || dy >= style.height) continue;
        const fy = (row + 0.5) * invY - 0.5;
        for (let col = 0; col < outW; col++) {
            const dx = ox + col;
            if (dx < 0 || dx >= style.width) continue;
            const fx = (col + 0.5) * invX - 0.5;
            let ink;
            if (supersample) {
                let sum = 0;
                for (let jy = 0; jy < 3; jy++) {
                    for (let jx = 0; jx < 3; jx++) {
                        sum += gridBilinear(fx + ((jx + 0.5) / 3 - 0.5) * invX, fy + ((jy + 0.5) / 3 - 0.5) * invY);
                    }
                }
                ink = Math.min(1, (sum / 9) * 1.04);
            } else {
                ink = gridBicubic(fx, fy);
            }
            if (ink <= 0.01) continue;
            const d = (dy * style.width + dx) * 4;
            const bg = pixels[d + 3] / 255 * (1 - ink);
            const alpha = ink + bg;
            for (let c = 0; c < 3; c++) {
                pixels[d + c] = Math.round((textColor[c] * ink + pixels[d + c] * bg) / alpha);
            }
            pixels[d + 3] = Math.round(alpha * 255);
        }
    }
    return pixels;
}

// 把卡片上一段 y 范围拆成若干「文字行」（按墨迹像素的行分组，支持昼夜双极性）
function splitTextBands(frame, card, range) {
    const isInk = card.darkInk
        ? (r, g, b) => Math.max(r, g, b) < 130
        : (r, g, b) => Math.min(r, g, b) > 140 && Math.max(r, g, b) - Math.min(r, g, b) < 70;
    const out = [];
    let cur = null;
    for (let y = range[0]; y < range[1]; y++) {
        let x0 = 8, x1 = card.width - 8;
        if (card.source === 'main' && card.format === 'junction' && y < 44) {
            const arc = 44 - y;
            const corner = Math.ceil(50 - Math.sqrt(44 * 44 - arc * arc));
            x0 = Math.max(x0, corner);
            x1 = Math.min(x1, card.width - corner);
        }
        let n = 0;
        for (let x = x0; x < x1; x += 2) {
            const o = ((y + card.y) * FRAME_WIDTH + card.x + x) * 4;
            if (isInk(frame[o + 2], frame[o + 1], frame[o])) n++;
        }
        if (n >= 3) { if (!cur) cur = { top: y, bottom: y }; else cur.bottom = y; }
        else {
            if (cur && cur.bottom - cur.top >= 10) out.push([cur.top, cur.bottom + 2]);
            cur = null;
        }
    }
    if (cur && cur.bottom - cur.top >= 10) out.push([cur.top, cur.bottom + 2]);
    // 两行贴得很近时会被当成一条带：若单带过高，就在中段「墨迹最少的一行」强行切开
    if (out.length === 1 && out[0][1] - out[0][0] > 80) {
        const [t0, t1] = out[0];
        const a = t0 + Math.floor((t1 - t0) * 0.32);
        const b = t0 + Math.floor((t1 - t0) * 0.68);
        let cutY = -1, cutN = 1e9;
        for (let y = a; y <= b; y++) {
            let n = 0;
            for (let x = 0; x < card.width; x += 2) {
                const o = ((y + card.y) * FRAME_WIDTH + card.x + x) * 4;
                if (isInk(frame[o + 2], frame[o + 1], frame[o])) n++;
            }
            if (n < cutN) { cutN = n; cutY = y; }
        }
        if (cutY > t0 + 8 && cutY < t1 - 8) return [[t0, cutY - 2], [cutY + 2, t1]];
    }
    return out;
}

// 裁掉区域左端「孤立窄残片」（如上方箭头杆伸进来的一点），从第一段足够宽的文字开始。
function trimLeftFragment(frame, region, darkInk) {
    // 裁掉左侧「孤立残片」（上方箭头杆/尾部伸进来造成的）。判据：一个够宽的墨迹块，
    // 必须紧跟（≤16px 间隙）后面还有下一个墨迹块，才算真正的文字起点；
    // 孤立的一块（如掉头箭头的三角尾）不算。
    const w = region.w, h = region.h;
    const cnt = [];
    for (let x = 0; x < w; x++) {
        let n = 0;
        for (let y = 0; y < h; y++) {
            const o = ((region.y + y) * FRAME_WIDTH + region.x + x) * 4;
            if (guidanceInk(frame, o, darkInk) > 0.5 || isGreenExitPixel(frame[o + 2], frame[o + 1], frame[o])) n++;
        }
        cnt.push(n);
    }
    const runs = [];
    let run = 0, start = -1;
    for (let x = 0; x < w; x++) {
        if (cnt[x] > 0) { if (start < 0) start = x; run++; }
        else { if (start >= 0) runs.push({ s: start, e: x - 1, w: run }); start = -1; run = 0; }
    }
    if (start >= 0) runs.push({ s: start, e: w - 1, w: run });
    if (!runs.length) return region;
    for (let i = 0; i < runs.length; i++) {
        const r = runs[i];
        if (r.w < 22) continue;                       // 太窄：碎片
        const nxt = runs[i + 1];
        // ⚠️ 必须用 Object.assign 保留 darkInk/clip/separator/floor：只返回 {x,y,w,h} 会丢掉 darkInk，
        //    白天卡（darkInk=true）会被当夜间卡算墨迹 → 整块反色（黑底白字）
        const cut = (rx) => Object.assign({}, region, { x: rx, w: region.x + region.w - rx });
        if (!nxt) return cut(region.x + r.s);                                  // 唯一一块：就它
        if (nxt.s - r.e - 1 <= 16) return cut(region.x + r.s);                 // 后面紧跟文字 ✓
        // 否则是孤立块（箭头尾/竖杆），继续往右找
    }
    return region;
}

// 统一的日夜判定：每帧只算一次，供主卡/副卡/ETA 共用（否则各卡独立判定 → 换色不同步）
function frameIsDaylight(frame) {
    return sample(frame, 700, 128, 550, 420, daylightMap, 12) > 0.42;
}

let embedSubScratch = null;

// 双线性缩放 + 四角抗锯齿圆角遮罩绘制路口示意图（BGRA 源帧 -> RGBA 目标画布）
function paintDiagramRounded(pixels, style, frame, diagram, boxX, boxY, boxW, boxH, radTop, radBot) {
    if (!diagram || diagram.w < 4 || diagram.h < 4 || boxW < 4 || boxH < 4) return;
    // 保持原始纵横比居中铺满（绝不裁掉顶部高速龙门架牌或底部箭头），若比例接近目标框则几乎铺满整框
    const scale = Math.min(boxW / diagram.w, boxH / diagram.h);
    const outW = Math.max(1, Math.min(boxW, Math.round(diagram.w * scale)));
    const outH = Math.max(1, Math.min(boxH, Math.round(diagram.h * scale)));
    const ox = boxX + Math.floor((boxW - outW) / 2);
    const oy = boxY + Math.floor((boxH - outH) / 2);
    const invX = diagram.w / outW;
    const invY = diagram.h / outH;
    const maxSrcX = Math.min(FRAME_WIDTH - 1, diagram.x + diagram.w - 1);
    const maxSrcY = Math.min(FRAME_HEIGHT - 1, diagram.y + diagram.h - 1);
    const rT = Math.min(radTop, outW * 0.4, outH * 0.4);
    const rB = Math.min(radBot, outW * 0.4, outH * 0.4);

    for (let row = 0; row < outH; row++) {
        const dy = oy + row;
        if (dy < 0 || dy >= style.height) continue;
        const fy = diagram.y + (row + 0.5) * invY - 0.5;
        const sy0 = Math.max(diagram.y, Math.min(maxSrcY, Math.floor(fy)));
        const sy1 = Math.min(maxSrcY, sy0 + 1);
        const wy = Math.max(0, Math.min(1, fy - sy0));
        const row0 = sy0 * FRAME_WIDTH, row1 = sy1 * FRAME_WIDTH;
        const edgeTop = row + 0.5;
        const edgeBot = outH - row - 0.5;
        for (let col = 0; col < outW; col++) {
            const dx = ox + col;
            if (dx < 0 || dx >= style.width) continue;
            // 四角抗锯齿圆角遮罩
            let cov = 1;
            const edgeL = col + 0.5;
            const edgeR = outW - col - 0.5;
            if (rT > 0 && edgeTop < rT) {
                const ex = edgeL < rT ? (rT - edgeL) : (edgeR < rT ? (rT - edgeR) : 0);
                if (ex > 0) cov = Math.max(0, Math.min(1, rT - Math.hypot(ex, rT - edgeTop) + 0.5));
            } else if (rB > 0 && edgeBot < rB) {
                const ex = edgeL < rB ? (rB - edgeL) : (edgeR < rB ? (rB - edgeR) : 0);
                if (ex > 0) cov = Math.max(0, Math.min(1, rB - Math.hypot(ex, rB - edgeBot) + 0.5));
            }
            if (cov <= 0.01) continue;

            const fx = diagram.x + (col + 0.5) * invX - 0.5;
            const sx0 = Math.max(diagram.x, Math.min(maxSrcX, Math.floor(fx)));
            const sx1 = Math.min(maxSrcX, sx0 + 1);
            const wx = Math.max(0, Math.min(1, fx - sx0));

            const o00 = (row0 + sx0) * 4, o10 = (row0 + sx1) * 4;
            const o01 = (row1 + sx0) * 4, o11 = (row1 + sx1) * 4;
            const w00 = (1 - wx) * (1 - wy), w10 = wx * (1 - wy), w01 = (1 - wx) * wy, w11 = wx * wy;
            const r = frame[o00 + 2] * w00 + frame[o10 + 2] * w10 + frame[o01 + 2] * w01 + frame[o11 + 2] * w11;
            const g = frame[o00 + 1] * w00 + frame[o10 + 1] * w10 + frame[o01 + 1] * w01 + frame[o11 + 1] * w11;
            const b = frame[o00] * w00 + frame[o10] * w10 + frame[o01] * w01 + frame[o11] * w11;

            const dst = (dy * style.width + dx) * 4;
            if (cov >= 0.995) {
                pixels[dst] = Math.round(r);
                pixels[dst + 1] = Math.round(g);
                pixels[dst + 2] = Math.round(b);
                pixels[dst + 3] = 255;
            } else {
                const bg = (pixels[dst + 3] / 255) * (1 - cov);
                const alpha = cov + bg;
                pixels[dst] = Math.round((r * cov + pixels[dst] * bg) / alpha);
                pixels[dst + 1] = Math.round((g * cov + pixels[dst + 1] * bg) / alpha);
                pixels[dst + 2] = Math.round((b * cov + pixels[dst + 2] * bg) / alpha);
                pixels[dst + 3] = Math.round(alpha * 255);
            }
        }
    }
}

// Plan B+ 统一高清大路口图卡片（576x420 → 右侧 360x262，上顶栏文字 + 中高清 2D/3D 路口大图 + 下可选内嵌车道条）
function renderBigJunctionCard(frame, card, daylight, out, embeddedSubturn) {
    const style = appearance.junction;
    const textColor = daylight ? dayText : nightText;
    const pixels = out || Buffer.from(junctionBackgrounds[Number(daylight)]);
    if (out) junctionBackgrounds[Number(daylight)].copy(pixels);

    const hasSub = Boolean(embeddedSubturn);
    // ① 顶部转向文字（单行「163m 通过路口」或双行「↱ 180米 / 进入 打石一路」）
    let rows = card.rows || [[4, Math.max(24, card.diagram.y - card.y - 4)]];
    if (rows.length === 1) {
        const banded = splitTextBands(frame, card, rows[0]);
        if (banded.length >= 2) rows = [banded[0], banded[banded.length - 1]];
    }
    const hdrSlots = hasSub
        ? (rows.length >= 2 ? [[8, 36], [46, 26]] : [[12, 52]])
        : (rows.length >= 2 ? [[10, 38], [50, 28]] : [[14, 56]]);
    const maxHdrW = style.width - 48;
    for (let i = 0; i < Math.min(rows.length, hdrSlots.length); i++) {
        const header = textRegion(frame, card, rows[i], i === 0);
        if (!header) continue;
        const [sy, sh] = hdrSlots[i];
        const sc = Math.min(maxHdrW / header.w, sh / header.h);
        const dw = Math.round(header.w * sc), dh = Math.round(header.h * sc);
        paint(pixels, style, frame, header, Math.floor((style.width - dw) / 2),
            sy + Math.floor((sh - dh) / 2), sc, false, true, textColor);
    }

    // 顶栏下方细分隔线
    const divY = hasSub ? 76 : 84;
    for (let x = 22; x < style.width - 22; x++) {
        const o = (divY * style.width + x) * 4;
        for (let c = 0; c < 3; c++) pixels[o + c] = Math.round(pixels[o + c] * 0.80 + textColor[c] * 0.20);
    }

    // ② 中间高清 2D/3D/实景路口放大图
    if (hasSub) {
        paintDiagramRounded(pixels, style, frame, card.diagram, 12, 80, style.width - 24, 266, 10, 10);
    } else {
        paintDiagramRounded(pixels, style, frame, card.diagram, 12, 88, style.width - 24, 320, 10, 20);
    }

    // ③ 若下方存在车道条，直接内嵌到底部 56px 区域（与高德原版一体化路口卡风格一致，不挤占下方 y=486 瞬时油耗）
    if (hasSub) {
        const subStyle = appearance.subturn;
        const subNeed = subStyle.width * subStyle.height * 4;
        if (!embedSubScratch || embedSubScratch.length !== subNeed) embedSubScratch = Buffer.allocUnsafe(subNeed);
        const subPixels = renderSubTurn(frame, embeddedSubturn, daylight, embedSubScratch);
        if (subPixels) {
            const subDivY = 351;
            for (let x = 22; x < style.width - 22; x++) {
                const o = (subDivY * style.width + x) * 4;
                for (let c = 0; c < 3; c++) pixels[o + c] = Math.round(pixels[o + c] * 0.78 + textColor[c] * 0.22);
            }
            // 复制 renderSubTurn 内部无外框的 544x52 车道区到 y=354..406，底角按圆角 r=18 柔化裁切
            const dstX0 = 16, dstY0 = 354, copyW = 544, copyH = 52;
            const srcX0 = 16, srcY0 = 10, radB = 18;
            for (let row = 0; row < copyH; row++) {
                const dy = dstY0 + row;
                const edgeBot = copyH - row - 0.5;
                for (let col = 0; col < copyW; col++) {
                    const dx = dstX0 + col;
                    let cov = 1;
                    if (edgeBot < radB) {
                        const edgeL = col + 0.5, edgeR = copyW - col - 0.5;
                        const ex = edgeL < radB ? (radB - edgeL) : (edgeR < radB ? (radB - edgeR) : 0);
                        if (ex > 0) cov = Math.max(0, Math.min(1, radB - Math.hypot(ex, radB - edgeBot) + 0.5));
                    }
                    if (cov <= 0.01) continue;
                    const sOff = ((srcY0 + row) * subStyle.width + (srcX0 + col)) * 4;
                    const dOff = (dy * style.width + dx) * 4;
                    const sa = (subPixels[sOff + 3] / 255) * cov;
                    const bg = (pixels[dOff + 3] / 255) * (1 - sa);
                    const a = sa + bg;
                    if (a <= 0.001) continue;
                    pixels[dOff] = Math.round((subPixels[sOff] * sa + pixels[dOff] * bg) / a);
                    pixels[dOff + 1] = Math.round((subPixels[sOff + 1] * sa + pixels[dOff + 1] * bg) / a);
                    pixels[dOff + 2] = Math.round((subPixels[sOff + 2] * sa + pixels[dOff + 2] * bg) / a);
                    pixels[dOff + 3] = Math.round(a * 255);
                }
            }
        }
    }
    return pixels;
}

function renderCard(frame, card, target = 'map', out, embeddedSubturn = null) {
    const style = appearance[card.name];
    const daylight = frameIsDaylight(frame);
    if (card.name === 'eta') return renderEta(frame, card, daylight, target, out);
    if (card.name === 'subturn') return renderSubTurn(frame, card, daylight, out);
    if (card.format === 'junction' && target === 'panel') {
        return renderBigJunctionCard(frame, card, daylight, out, embeddedSubturn);
    }
    const textColor = daylight ? dayText : nightText;
    const pixels = out || Buffer.from(turnBackgrounds[Number(daylight)]);
    if (out) turnBackgrounds[Number(daylight)].copy(pixels);
    if (card.format === 'junction') {
        const { diagram } = card;
        const maxPicW = 264;
        const pictureHeight = style.height - 12;
        const pictureScale = Math.min(pictureHeight / diagram.h, maxPicW / diagram.w);
        const pictureWidth = Math.round(diagram.w * pictureScale);
        const pictureDrawH = Math.round(diagram.h * pictureScale);
        const pictureX = style.width - pictureWidth - 14;
        const pictureY = Math.floor((style.height - pictureDrawH) / 2);
        paintDiagramRounded(pixels, style, frame, diagram, pictureX, pictureY, pictureWidth, pictureDrawH, 16, 16);
        let rows = card.rows || [[0, diagram.y - card.y]];
        // 头部若包含两行文字（距离 + 路名），拆成两条带各占一个槽位，避免挤在一起变小
        if (rows.length === 1) {
            const banded = splitTextBands(frame, card, rows[0]);
            if (banded.length >= 2) rows = [banded[0], banded[banded.length - 1]];
        }
        // 两行文字垂直居中填满左侧，按最终行数决定槽位，彻底杜绝 slots[1] 越界崩溃
        const slots = rows.length >= 2 ? [[26, 58], [88, 42]] : [[38, 74]];
        rows.forEach((range, index) => {
            const header = textRegion(frame, card, range);
            if (!header) return;
            const [y, h] = slots[index];
            const scale = Math.min((pictureX - 40) / header.w, h / header.h);
            paint(pixels, style, frame, header, Math.floor((pictureX - Math.round(header.w * scale)) / 2),
                y + Math.floor((h - Math.round(header.h * scale)) / 2), scale, false, true, textColor);
        });
        return pixels;
    }
    const rows = fitDashboardRows(frame, card) || [[4, card.height - 4]];
    if (!rows) return null;
    const regions = rows.map((range, idx) => textRegion(frame, card, range, idx === 0));
    if (regions[0] && regions[0].h < 28 && !regions[1]) return null;
    const plain = regions[0] && regions.slice(0, 2).every(r => !r || r.density < 0.52) &&
        sample(frame, card.x + 22, card.y + 8, card.width - 44, card.height - 16,
            (r, g, b) => Math.max(r,g,b) - Math.min(r,g,b) > 72) < 0.15;
    if (!plain) {
        const region = { x: card.x, y: card.y, w: card.width, h: card.height };
        const scale = Math.min((style.width - 56) / region.w, (style.height - 20) / region.h);
        paint(pixels, style, frame, region, Math.floor((style.width - Math.round(region.w * scale)) / 2),
            Math.floor((style.height - Math.round(region.h * scale)) / 2), scale, true);
    } else {
        const secondary = laneStrip(frame, card.lanes);
        const slots = secondary ? [[7, 61], [73, 31], [113, 28]] :
            (regions[1] ? (regions[1].h > 55 ? [[10, 62], [80, 60]] : [[13, 69], [101, 36]]) : [[39, 69]]);
        if (regions[1]) regions[1] = trimLeftFragment(frame, regions[1], card.darkInk);
        // 紧凑重叠箭头（如 case-012 / 掉头帧）：拆出左侧大箭头与右侧距离，按 case-010 标杆垂直居中并排对齐
        const row1Clip = rows[0] && rows[0][3];
        regions.forEach((r, i) => {
            if (!r) return;
            const [y, h] = slots[i];
            if (i === 0 && row1Clip) {
                const distEndY = Math.min(rows[0][1], Math.max(rows[0][0] + 10, row1Clip.y - card.y));
                // 按第 1 行全高找箭头与距离文字之间的真正全高空白列（避免右转箭头尖伸过第 2 行走廊被切进距离区）
                let splitLocalX = Math.max(8, row1Clip.x - card.x);
                const scanLo = Math.max(8, splitLocalX - 6), scanHi = Math.min(card.width - 20, splitLocalX + 38);
                let runS = -1, bestS = -1, bestW = 0;
                for (let x = scanLo; x <= scanHi; x++) {
                    let hasInk = false;
                    for (let yy = rows[0][0]; yy < distEndY; yy++) {
                        if (guidanceInk(frame, ((card.y + yy) * FRAME_WIDTH + card.x + x) * 4, card.darkInk) >= 0.65) { hasInk = true; break; }
                    }
                    if (!hasInk) { if (runS < 0) runS = x; }
                    else { if (runS >= 0 && x - runS > bestW) { bestW = x - runS; bestS = runS; } runS = -1; }
                }
                if (runS >= 0 && (scanHi + 1 - runS) > bestW) { bestW = scanHi + 1 - runS; bestS = runS; }
                if (bestW >= 4) splitLocalX = bestS + Math.floor(bestW / 2);

                const arrowCard = Object.assign({}, card, { width: Math.min(card.width, splitLocalX + 4) });
                const arrowReg = textRegion(frame, arrowCard, [rows[0][0], rows[0][1], 8], true);
                const distReg = textRegion(frame, card, [rows[0][0], distEndY, splitLocalX]);
                if (arrowReg && distReg) {
                    const maxW = style.width - 70;
                    const gapX = 25;   // 对齐 case-010 实测间距 25px
                    const aScale0 = Math.min(1, Math.min(h, 66) / arrowReg.h);
                    const dScale0 = Math.min(1, Math.min(h, 43) / distReg.h);
                    const totalW0 = arrowReg.w * aScale0 + gapX + distReg.w * dScale0;
                    const shrink = totalW0 > maxW ? (maxW / totalW0) : 1;
                    const aScale = aScale0 * shrink, dScale = dScale0 * shrink;
                    const aW = Math.round(arrowReg.w * aScale), aH = Math.round(arrowReg.h * aScale);
                    const dW = Math.round(distReg.w * dScale), dH = Math.round(distReg.h * dScale);
                    const gW = Math.round(gapX * shrink);
                    const startX = Math.floor((style.width - (aW + gW + dW)) / 2);
                    const centerY = y + h / 2;
                    paint(pixels, style, frame, arrowReg, startX, Math.round(centerY - aH / 2), aScale, false, true, textColor);
                    paint(pixels, style, frame, distReg, startX + aW + gW, Math.round(centerY - dH / 2), dScale, false, true, textColor);
                    return;
                }
            }
            const scale = Math.min(1, h / r.h, (style.width - 70) / r.w);
            paint(pixels, style, frame, r, Math.floor((style.width - Math.round(r.w * scale)) / 2),
                y + Math.floor((h - Math.round(r.h * scale)) / 2), scale, false, true, textColor);
        });
        if (secondary) {
            const lane = secondary;
            const scale = 28 / lane.h;
            paint(pixels, style, frame, lane, Math.floor((style.width - Math.round(lane.w * scale)) / 2),
                113, scale, false, true, textColor);
            for (let x = 38; x < style.width - 38; x++) {
                const offset = (108 * style.width + x) * 4;
                for (let c = 0; c < 3; c++) {
                    pixels[offset + c] = Math.round(pixels[offset + c] * 0.75 + textColor[c] * 0.25);
                }
            }
        }
    }
    return pixels;
}

// 把一行文字里「位于中间高度、两侧留白的孤立小点」（· 间隔符）剔除，按它切分并丢掉。
// 底部的小数点（1.3 的 .）位置固定在下方，不会被误删。
function splitOffDots(frame, region, darkInk) {
    const w = region.w, h = region.h;
    const floor = backgroundFloor(frame, region, darkInk ? 34 : 100);
    const cnt = [], ys = [];
    for (let x = 0; x < w; x++) {
        let n = 0, sy = 0;
        const th = floor[x] + 34;
        for (let y = 0; y < h; y++) {
            const o = ((region.y + y) * FRAME_WIDTH + region.x + x) * 4;
            if (inkBrightness(frame, o, darkInk) > th) { n++; sy += y; }
        }
        cnt.push(n); ys.push(n ? sy / n : -1);
    }
    const isDot = (x) => cnt[x] > 0 && cnt[x] <= Math.max(2, h * 0.34) && ys[x] > h * 0.28 && ys[x] < h * 0.74;
    const isBlank = (x) => cnt[x] === 0;
    const cuts = [];
    for (let x = 0; x < w; x++) {
        if (!isDot(x)) continue;
        let e = x; while (e < w && isDot(e)) e++;
        let leftBlank = 0, rightBlank = 0;
        for (let k = x - 1; k >= 0 && isBlank(k); k--) leftBlank++;
        for (let k = e; k < w && isBlank(k); k++) rightBlank++;
        if (leftBlank >= 4 && rightBlank >= 4) cuts.push([x, e, leftBlank + rightBlank]);
        x = e - 1;
    }
    if (!cuts.length) return [region];
    // 取两侧留白最宽的唯一真实「·」间隔点（高德第二行仅 1 个圆点，绝不误拆「7 分钟」）
    cuts.sort((a, b) => b[2] - a[2]);
    const chosen = cuts[0];
    // 切口向左右各扩 2px，避免圆点抗锯齿残边混入左右文字段
    const cutL = Math.max(0, chosen[0] - 2), cutR = Math.min(w, chosen[1] + 2);
    const out = [];
    if (cutL > 0) out.push(Object.assign({}, region, { x: region.x, y: region.y, w: cutL, h }));
    if (cutR < w) out.push(Object.assign({}, region, { x: region.x + cutR, y: region.y, w: w - cutR, h }));
    const keep = out.filter(r => r.w >= 9);
    if (keep.length < 2) return [region];
    // 每段收紧到实际文字四边边界，用同一 floor 阈值避免白天浅底残点
    const tighten = (r) => {
        const fl = backgroundFloor(frame, r, darkInk ? 34 : 100);
        let l = -1, rt = -1, t = r.h, bt = -1;
        for (let x = 0; x < r.w; x++) {
            const th = fl[x] + 34;
            for (let y = 0; y < r.h; y++) {
                const o = ((r.y + y) * FRAME_WIDTH + r.x + x) * 4;
                if (inkBrightness(frame, o, darkInk) > th) {
                    if (l < 0) l = x; rt = x;
                    if (y < t) t = y; if (y > bt) bt = y;
                }
            }
        }
        if (l < 0 || bt < t) return r;
        const rx = Math.max(0, r.x + l - 1), ry = Math.max(0, r.y + t - 1);
        const rw = Math.min(FRAME_WIDTH - rx, rt - l + 3), rh = Math.min(FRAME_HEIGHT - ry, bt - t + 3);
        return Object.assign({}, r, { x: rx, y: ry, w: rw, h: rh });
    };
    return keep.map(tighten);
}

// 统一按局部背景基底收紧 ETA 纯字形边界（四边留精确 ±2px 干净背景，消除白天顶边亮地图撑高导致字缩水）
function tightenEtaRegion(frame, r, clampX) {
    const fl = backgroundFloor(frame, r, r.darkInk ? 34 : 100);
    const minRowHits = r.w < 150 ? 2 : 4;
    let t = r.h, bt = -1;
    for (let yy = 0; yy < r.h; yy++) {
        let hits = 0;
        for (let xx = 0; xx < r.w; xx++) {
            const ii = ((r.y + yy) * FRAME_WIDTH + r.x + xx) * 4;
            if (inkBrightness(frame, ii, r.darkInk) > fl[xx] + 34) hits++;
        }
        if (hits >= minRowHits) { if (yy < t) t = yy; bt = yy; }
    }
    if (bt <= t + 8) return r;
    let l = r.w, rt = -1;
    for (let xx = 0; xx < r.w; xx++) {
        const th = fl[xx] + 34;
        for (let yy = t; yy <= bt; yy++) {
            const ii = ((r.y + yy) * FRAME_WIDTH + r.x + xx) * 4;
            if (inkBrightness(frame, ii, r.darkInk) > th) {
                if (xx < l) l = xx;
                rt = xx;
                break;
            }
        }
    }
    if (rt <= l) return r;
    const minX = clampX ? r.x : 0;
    const maxX = clampX ? (r.x + r.w) : FRAME_WIDTH;
    const rx = Math.max(minX, r.x + l - 2);
    const ry = Math.max(0, r.y + t - 2);
    const rw = Math.min(maxX - rx, (r.x + rt + 3) - rx);
    const rh = Math.min(FRAME_HEIGHT - ry, (r.y + bt + 3) - ry);
    return Object.assign({}, r, { x: rx, y: ry, w: rw, h: rh });
}

function renderEta(frame, card, daylight, target, out) {
    const style = appearance.eta;
    const textColor = daylight ? dayText : nightText;
    const rows = card.rows || [[4, card.height - 4]];
    let regions;
    let isThreeCol = false;
    if (card.threeColEta && rows.length >= 2) {
        // V35：经典缩放全屏两行三列 ETA（上行数值、下行单位）按列配对成「10:55 到达 | 7 分钟 | 2.2 公里」
        const colDefs = [
            { x: card.x, width: 216 },
            { x: card.x + 216, width: 150 },
            { x: card.x + 366, width: card.width - 366 }
        ];
        regions = [];
        for (let ci = 0; ci < colDefs.length; ci++) {
            const subCard = Object.assign({}, card, { x: colDefs[ci].x, width: colDefs[ci].width });
            const topR = textRegion(frame, subCard, rows[0]);
            const botR = textRegion(frame, subCard, rows[1]);
            if (topR) regions.push(topR);
            if (botR) regions.push(botR);
        }
        if (regions.length < 4) return null;
        isThreeCol = (regions.length === 6);
    } else {
        regions = rows.map(range => textRegion(frame, card, range));
        if (regions.some(r => !r)) return null;
    }
    let didSplit = false;
    if (!isThreeCol && card.source === 'main' && regions.length >= 2) {
        // 只切第二行（含「·」），第一行「XX:XX 到达」整体保留，避免冒号被误切
        const split = splitOffDots(frame, regions[1], card.darkInk);
        didSplit = split.length > 1;
        regions = [regions[0]].concat(split);
    }
    // 全量用例（分屏白天/夜间、车机白天、全屏）统一扣除局部基底收紧到精确 ±2px 纯字形框
    regions = regions.map((r, idx) => tightenEtaRegion(frame, r, !isThreeCol && card.source === 'main' && idx >= 1));
    // 全屏第二行拆出的左右两段来自同一行同字号：共享统一上下边界，确保基线与字号完全一致
    if (!isThreeCol && card.source === 'main' && regions.length >= 3) {
        const minY = Math.min(regions[1].y, regions[2].y);
        const maxBot = Math.max(regions[1].y + regions[1].h, regions[2].y + regions[2].h);
        regions[1] = Object.assign({}, regions[1], { y: minY, h: maxBot - minY });
        regions[2] = Object.assign({}, regions[2], { y: minY, h: maxBot - minY });
    }
    if (!isThreeCol && !didSplit && regions.length > 1) regions[1].separator = etaSeparator(frame, regions[1]);
    // 全场景统一采用自适应基底 + 按段峰值亮度归一化（高德峰值>=224 保持原标杆，百度偏淡灰字自动拉实到饱满纯白）
    for (let idx = 0; idx < regions.length; idx++) {
        const region = regions[idx];
        if (region.darkInk) region.floor = backgroundFloor(frame, region, 34);
        else if (daylight) region.floor = backgroundFloor(frame, region, 100);
        else region.floor = backgroundFloor(frame, region, 104);
        let pLen = 0;
        for (let yy = 1; yy < region.h - 1; yy += 2) {
            const rowOff = (region.y + yy) * FRAME_WIDTH + region.x;
            for (let xx = 1; xx < region.w - 1; xx += 2) {
                if (pLen >= scratchMedRow.length) break;
                const lt = inkBrightness(frame, (rowOff + xx) * 4, region.darkInk);
                if (lt > region.floor[xx] + 24) scratchMedRow[pLen++] = lt;
            }
        }
        if (pLen >= 8) {
            sortRange(scratchMedRow, pLen);
            const p72 = scratchMedRow[Math.floor(pLen * 0.72)];
            region.peak = Math.max(148, Math.min(224, Math.round(p72)));
        } else {
            region.peak = 224;
        }
    }
    // 全量 29 帧统一按纯字形高度对齐 case-003 标杆（纯字高 23.2px → 视觉高 25px，总宽 ~348px，三板块间隔 27px）
    // 超宽三段（如百度带空格文案）自动微收段间距并轻度等比收窄，保持两侧留白 >= 102px 与高德协调一致
    const TARGET_PURE_H = 23.2;
    let baseScales;
    if (isThreeCol) {
        // V37：两行三列 ETA 数值块（0/2/4）与单位块（1/3/5）拉齐等高（对齐 case-066 / case-070 分屏单行视觉高度），
        // 并配合数值轻度收细 + 单位亚像素柔化加粗，统一整条 ETA 的字号与笔画粗细
        const numPureH = Math.max(10, regions[0].h - 4, regions[2].h - 4, regions[4].h - 4);
        const unitPureH = Math.max(10, regions[1].h - 4, regions[3].h - 4, regions[5].h - 4);
        const numScale = (TARGET_PURE_H * 0.89) / numPureH;
        const unitScale = (TARGET_PURE_H * 0.89) / unitPureH;
        baseScales = regions.map((_, idx) => (idx % 2 === 0 ? numScale : unitScale));
    } else {
        baseScales = regions.map(r => TARGET_PURE_H / Math.max(8, r.h - 4));
    }
    const textWidth = regions.reduce((total, r, idx) => total + r.w * baseScales[idx], 0);
    const nGaps = Math.max(1, regions.length - 1);
    const gap = isThreeCol ? 20 : (regions.length > 1
        ? Math.max(18, Math.min(27, Math.floor((358 - textWidth) / nGaps)))
        : 27);
    const pairGap = 4;
    const totalGap = isThreeCol ? (pairGap * 3 + gap * 2) : (gap * (regions.length - 1));
    const maxSpan = Math.min(style.width - style.inset * 2, isThreeCol ? 344 : 366);
    const fit = Math.min(1, (maxSpan - totalGap) / textWidth);
    const textHeight = Math.round(TARGET_PURE_H * fit);
    const plateHeight = target === 'panel' ? Math.max(etaMinHeight, Math.min(style.height, textHeight + 15)) : etaMinHeight;
    const bgEta = etaBackgrounds[Number(daylight)].get(plateHeight);
    const pixels = out || Buffer.from(bgEta);
    if (out) bgEta.copy(pixels);
    const widths = regions.map((r, idx) => Math.round(r.w * baseScales[idx] * fit));
    let x = Math.floor((style.width - widths.reduce((sum, w) => sum + w, 0) - totalGap) / 2);
    regions.forEach((r, i) => {
        const scale = baseScales[i] * fit;
        const drawnH = Math.round(r.h * scale);
        const y = style.height - plateHeight + Math.floor((plateHeight - drawnH) / 2);
        const weightMode = isThreeCol ? (i % 2 === 1 ? true : -1) : (card.source === 'main' && i >= 1);
        paint(pixels, style, frame, r, x, y, scale, false, true, textColor, weightMode);
        x += widths[i] + (isThreeCol ? (i % 2 === 0 ? pairGap : gap) : gap);
    });
    return pixels;
}

function parseActiveMap(s, mtimeMs, nowMs) {
    if (!s || typeof s !== 'object') return '';
    const target = (s.target === 'map' || s.target === 'panel') ? s.target : '';
    if (!target || s.state !== 'showing') return '';
    // Custom bases publish heartbeat snapshots; retain their strict checks.
    if ('dm_navigation' in s) {
        if (nowMs - mtimeMs > MAX_AGE) return '';
        return (s.dm_navigation === true && s.enabled === true && s.cluster_enabled === true) ? target : '';
    }
    // Upstream writes only when state changes: mtime is not a heartbeat.
    return (s.cluster === 1 || s.cluster === true) ? target : '';
}

function activeMap() {
    try {
        const st = fs.statSync(STATUS);
        const s = JSON.parse(fs.readFileSync(STATUS, 'utf8'));
        return parseActiveMap(s, st.mtimeMs, Date.now());
    } catch (_) { /* Status is absent while the projection service stops. */ }
    return '';
}

function readCapturedFrame(file, frame) {
    const fd = fs.openSync(file, 'r');
    try {
        const size = fs.fstatSync(fd).size;
        if (size !== frame.length) throw new Error('Unexpected center frame size: ' + size);
        let offset = 0;
        while (offset < frame.length) {
            const count = fs.readSync(fd, frame, offset, frame.length - offset, offset);
            if (!count) throw new Error('Incomplete center frame: ' + offset);
            offset += count;
        }
    } finally {
        fs.closeSync(fd);
    }
}

// 视觉大跳变检测（V9）：仅比对前景墨迹区变化率，数字倒数(<0.12)零延迟，换路口/过渡动画(>=0.22)等落稳再切
function inkDiffRatio(a, b, w, h) {
    if (!a || !b || a.length !== b.length) return 1;
    const bgO = (10 * w + 20) * 4;
    const bgA = (a[bgO] + a[bgO + 1] + a[bgO + 2]) / 3;
    const bgB = (b[bgO] + b[bgO + 1] + b[bgO + 2]) / 3;
    if (Math.abs(bgA - bgB) > 40) return 1;
    let ch = 0, ink = 0;
    for (let y = 10; y < h - 10; y += 4) {
        const rowOff = y * w;
        for (let x = 20; x < w - 20; x += 6) {
            const o = (rowOff + x) * 4;
            const dA = Math.abs((a[o] + a[o + 1] + a[o + 2]) / 3 - bgA);
            const dB = Math.abs((b[o] + b[o + 1] + b[o + 2]) / 3 - bgB);
            if (dA > 30 || dB > 30) {
                ink++;
                if (Math.abs(a[o] - b[o]) + Math.abs(a[o + 1] - b[o + 1]) + Math.abs(a[o + 2] - b[o + 2]) > 75) ch++;
            }
        }
    }
    return ink > 10 ? ch / ink : 0;
}

// 大变化落稳判定：返回 true 表示先保持旧图（跳过推送），false 表示已落稳/小变化可立即推送
function shouldHoldVisualJump(layer, pixels, w, h) {
    if (!layer || !layer.previous) return false;
    const jump = inkDiffRatio(layer.previous, pixels, w, h);
    if (jump < 0.22) {
        layer.pendingCount = 0;
        return false;
    }
    if (layer.pendingCount > 0 && layer.pendingBuf && layer.pendingBuf.length === pixels.length) {
        const settle = inkDiffRatio(layer.pendingBuf, pixels, w, h);
        if (settle < 0.10 || layer.pendingCount >= 2) {
            layer.pendingCount = 0;
            return false;
        }
    }
    if (!layer.pendingBuf || layer.pendingBuf.length !== pixels.length) {
        layer.pendingBuf = Buffer.allocUnsafe(pixels.length);
    }
    pixels.copy(layer.pendingBuf);
    layer.pendingCount = (layer.pendingCount || 0) + 1;
    return true;
}

function buildLayoutFmtKey(detected, daylight) {
    if (!detected || !detected.turn) return 'none';
    const t = detected.turn;
    const s = detected.subturn;
    const subKey = s ? ('S' + Math.round(s.y / 8) + 'x' + Math.round(s.height / 8)) : '0';
    return t.source + '/' + (t.format || 'plain') + '/' +
        Math.round(t.y / 8) + 'x' + Math.round(t.height / 8) + '/' + subKey + '/' + (daylight ? 'D' : 'N');
}

// V24 微秒级局部 ROI 像素指纹：覆盖分屏/全屏主副卡、路口图、ETA 与昼夜地图抽样，静止帧直接跳过 findCards 与 renderCard
const ROI_ZONES = [
    [1320, 32, 1908, 390, 20, 14],   // 分屏右上主卡 + 副卡 + 路口图
    [120, 8, 865, 700, 20, 16],      // 全屏左上主卡(含iOS 26/27宽卡) + 按钮栏 + 路口大图 + 底部车道副卡
    [130, 568, 1120, 712, 24, 14],   // 分屏 + 全屏底部 ETA
    [820, 140, 1280, 420, 64, 64]    // 地图中央昼夜亮度稀疏抽样
];
function computeRoiHash(frame) {
    let h = 2166136261 >>> 0;
    for (let z = 0; z < ROI_ZONES.length; z++) {
        const zone = ROI_ZONES[z];
        const x0 = zone[0], y0 = zone[1], x1 = zone[2], y1 = zone[3], sx = zone[4], sy = zone[5];
        for (let y = y0; y < y1; y += sy) {
            const row = y * FRAME_WIDTH;
            for (let x = x0; x < x1; x += sx) {
                const o = (row + x) * 4;
                // 量化高 5 位（容忍 ±4 轻微编码抖动），同时对真实文字/数字变化极其敏感
                h ^= ((frame[o] >> 3) << 10) | ((frame[o + 1] >> 3) << 5) | (frame[o + 2] >> 3);
                h = Math.imul(h, 16777619) >>> 0;
            }
        }
    }
    return h || 1;
}

let sourceWatcher = null;

function run(continuous = process.argv.includes('--continuous')) {
    const { ClusterRender } = require('/var/opt/cluster-render/current/cluster_render_client.js');
    const captureDir = fs.mkdtempSync((process.env.CARPLAY_DASHBOARD_RUNTIME_DIR || '/dev/shm') + '/carplay-dashboard-');
    const framePath = captureDir + '/center.rgb';
    // Detection and rendering finish synchronously before the next capture.
    const frame = Buffer.allocUnsafe(FRAME_BYTES);
    const cr = new ClusterRender('carplay_dashboard_cards');
    const shown = new Set();
    const layers = new Map();
    let lastTarget = '';
    let lastValid = 0;
    let capture = null;
    let nextCapture = 0;
    let lastFmt = '';
    let heldFmtKey = '';          // 已确认的形态与布局结构
    let candKey = '', candFrames = 0, holdFrames = 0;   // 候选形态计数与最大定格保护（防极端连续动态卡死）
    let lastRoiHash = 0, roiSkipStreak = 0, staticFrames = 0, hadNavCards = false;
    let captureFailures = 0;
    let captureTarget = '';
    let stopped = false;
    let checkTimer = null;
    let statusWatcher = null;
    let ctrlWatcher = null;
    let mapHostedInto = '';
    let ctrlMode = 'full';
    let activeStampAt = 0;

    function readCtrlState() {
        let nextMode = 'full';
        try {
            const raw = JSON.parse(fs.readFileSync(CARDS_PRO_CTRL_PATH, 'utf8'));
            if (raw && (raw.mode === 'full' || raw.mode === 'compact' || raw.mode === 'hidden')) {
                nextMode = raw.mode;
            }
        } catch (_) {}
        const changed = nextMode !== ctrlMode;
        ctrlMode = nextMode;
        return changed;
    }

    function writeActiveHeartbeat(active) {
        if (!active) {
            if (activeStampAt) {
                activeStampAt = 0;
                try { fs.unlinkSync(CARDS_PRO_ACTIVE_PATH); } catch (_) {}
            }
            return;
        }
        const now = Date.now();
        if (now - activeStampAt < 1000) return;
        activeStampAt = now;
        try {
            const tmp = CARDS_PRO_ACTIVE_PATH + '.' + process.pid + '.tmp';
            fs.writeFileSync(tmp, String(now) + '\n', { encoding: 'utf8', mode: 0o644 });
            try { fs.chmodSync(tmp, 0o644); } catch (_) {}
            fs.renameSync(tmp, CARDS_PRO_ACTIVE_PATH);
        } catch (_) {
            try {
                fs.writeFileSync(CARDS_PRO_ACTIVE_PATH, String(now) + '\n', 'utf8');
                fs.chmodSync(CARDS_PRO_ACTIVE_PATH, 0o644);
            } catch (__) {}
        }
    }

    function hideCard(name) {
        const layer = layers.get(name);
        if (!layer) return;
        // ⚠️ cr.drop 可能抛异常/失效：无论成功与否都必须删掉簿记，否则图层会永久残留在画面上
        if (layer.ref) {
            // 双保险：先置不可见（即使 drop 被渲染端忽略也不会留在画面上），再删除
            try { cr.set(layer.ref, { visible: false }); } catch (e) {}
            try { cr.drop(layer.ref); console.log(name + ' hidden'); }
            catch (e) { console.error(name + ' drop failed: ' + e.message); }
        }
        layers.delete(name);
    }

    function hide() {
        for (const name of CARD_NAMES) hideCard(name);
        writeActiveHeartbeat(false);
        lastTarget = '';
        lastValid = 0;
        lastRoiHash = 0;
        roiSkipStreak = 0;
        staticFrames = 0;
        hadNavCards = false;
        heldFmtKey = '';
        candKey = '';
        candFrames = 0;
        holdFrames = 0;
    }

    function available() {
        const rawTarget = activeMap();
        if (!cr.ready || !rawTarget) return '';
        if (ctrlMode === 'hidden') return '';
        if (rawTarget === 'map' && (mapHostedInto === 'panel' || (!shown.has('map') && shown.has('panel')))) {
            return shown.has('panel') ? 'panel' : '';
        }
        return shown.has(rawTarget) ? rawTarget : '';
    }

    function present(name, frame, target, card, otherCard, hasSubturn, embeddedSubturn) {
        let layer = layers.get(name);
        // A single missed detection is tolerable while the other card confirms
        // that the same source layout is still on screen.
        if (!card && layer && layer.previous && otherCard && otherCard.source === layer.card.source && !layer.missed) {
            layer.missed = true;
            return;
        }
        if (!card || (layer && layer.card !== card && !layer.ref)) {
            hideCard(name);
            layer = null;
        }
        if (!card) return;
        if (!layer) {
            layers.set(name, { card, target, ref: 0, iw: 0, ih: 0, previous: null, missed: false, retryAt: 0, placeX: null, placeY: null });
            return; // Wait for a second frame of the same source layout.
        }
        const cardChanged = layer.card !== card;
        layer.missed = false;
        if (Date.now() < layer.retryAt) return;
        const isBigJunction = (name === 'turn' && target === 'panel' && card.format === 'junction');
        const style = isBigJunction ? appearance.junction : appearance[name];
        const place = isBigJunction ? appearance.junction.panel : cardPlacement(name, target, Boolean(hasSubturn));
        const poolName = isBigJunction ? 'turn_junction' : name;
        const geomChanged = Boolean(layer.ref && (layer.iw !== style.width || layer.ih !== style.height));
        // 内容指纹没变 → 直接复用上一帧，跳过渲染；若全屏副卡进出引起垂直居中坐标变化，则原地平滑更新位置
        const sig = cardSignature(frame, card) + (isBigJunction && embeddedSubturn ? ('|SUB:' + cardSignature(frame, embeddedSubturn)) : '');
        const dayNow = frameIsDaylight(frame);
        // 日夜变了就必须重绘（否则内容没变会被跳过 → 该卡不换色，造成主副卡不同步）
        // 最大复用时长：指纹相同也不无限复用，避免漏检时长期显示旧内容
        const reuseTooLong = Date.now() - (layer.renderedAt || 0) > 3000;
        if (layer.ref && !cardChanged && !geomChanged && layer.sig === sig && layer.previous && layer.day === dayNow &&
            layer.target === target && !reuseTooLong) {
            if (layer.placeX !== place.x || layer.placeY !== place.y) {
                cr.set(layer.ref, { x: place.x, y: place.y });
                layer.placeX = place.x;
                layer.placeY = place.y;
            }
            return;
        }
        layer.day = dayNow;
        // 显式传入 layer.previous 避开当前基准缓冲，彻底杜绝跳过推送后下一帧覆写自身导致吞帧
        const out = acquirePixels(poolName, style, layer.previous);
        const pixels = renderCard(frame, card, target, out, isBigJunction ? embeddedSubturn : null);
        if (!pixels) { hideCard(name); return; }
        // 主卡大跳变（换路口/中控过渡动画）先保持上一张稳定图，等下一帧落稳再切；尺寸切换已由 2 拍 heldFmtKey 确认，直接无缝替换
        if (name === 'turn' && !geomChanged && shouldHoldVisualJump(layer, pixels, style.width, style.height)) {
            return 'hold';
        }
        layer.sig = sig;
        if (!layer.ref || geomChanged) {
            const oldRef = layer.ref;
            const newRef = cr.image(Object.assign({ target, klass: 'overlay', z: 16, visible: false,
                contend: false, iw: style.width, ih: style.height }, place));
            if (!newRef) {
                layer.retryAt = Date.now() + RENDER_RETRY_INTERVAL;
                return;
            }
            cr.pixels(newRef, null, pixels);
            cr.set(newRef, { visible: true });
            if (oldRef) {
                try { cr.set(oldRef, { visible: false }); } catch (e) {}
                try { cr.drop(oldRef); } catch (e) {}
            }
            layer.ref = newRef;
            layer.iw = style.width;
            layer.ih = style.height;
            layer.placeX = place.x;
            layer.placeY = place.y;
            layer.renderedAt = Date.now();
            console.log(name + (isBigJunction ? '(junction)' : '') + ' showing on ' + target + ' from ' + card.source);
            layer.card = card;
            layer.previous = pixels;
            return 'pushed';
        }
        if (layer.placeX !== place.x || layer.placeY !== place.y) {
            cr.set(layer.ref, { x: place.x, y: place.y });
            layer.placeX = place.x;
            layer.placeY = place.y;
        }
        layer.renderedAt = Date.now();          // 记录「最后一次真正重绘」时间（配合最大复用时长）
        if (layer.previous && layer.previous.equals(pixels)) {
            layer.card = card;
            return;
        }
        cr.pixels(layer.ref, null, pixels);
        if (!layer.previous) cr.set(layer.ref, { visible: true });
        if (!layer.previous || cardChanged) {
            console.log(name + (isBigJunction ? '(junction)' : '') + ' showing on ' + target + ' from ' + card.source);
        }
        layer.card = card;
        layer.previous = pixels;
        return 'pushed';
    }

    function clearFrame() {
        try { fs.unlinkSync(framePath); } catch (_) { /* No frame was produced. */ }
    }

    function removeCaptureDirectory() {
        clearFrame();
        try { fs.rmdirSync(captureDir); } catch (_) { /* The directory was already removed. */ }
    }

    // 诊断日志（崩溃安全、限频 5s、滚动保留最近 20 行，兼容 selfcheck.sh 且绝不无限增长）
    let lastDetectLog = 0;
    const detectLogLines = [];
    const dumpFlipFrames = process.env.CARPLAY_DASHBOARD_DUMP_FLIP === '1';
    function logDetect(target, detected) {
        const now = Date.now();
        if (now - lastDetectLog < 5000) return;
        lastDetectLog = now;
        try {
            const t = detected.turn ? (detected.turn.source + '/' + (detected.turn.format || detected.turn.name)) : 'none';
            const e = detected.eta ? (detected.eta.source + '/' + detected.eta.name) : 'none';
            const s2 = detected.subturn ? 'on' : 'none';
            detectLogLines.push(new Date().toISOString() + ' ' + (target || '-') + ' turn=' + t + ' sub=' + s2 + ' eta=' + e);
            if (detectLogLines.length > 20) detectLogLines.shift();
            fs.writeFileSync('/tmp/carplay-dashboard-detect.log', detectLogLines.join('\n') + '\n');
        } catch (_) { /* diagnostics must never break rendering */ }
    }

    function grab(target) {
        clearFrame();
        capture = execFile('/usr/bin/winston-grabber', ['-s', 'center', '-n', '1', framePath], {
            env: Object.assign({}, process.env, { XDG_RUNTIME_DIR: '/run/wayland', WAYLAND_DISPLAY: 'wayland-0' }),
            timeout: 1150, killSignal: 'SIGKILL', maxBuffer: 32768
        }, error => {
            capture = null;
            try {
                if (stopped || available() !== target) { hide(); return; }
                if (error) throw error;
                readCapturedFrame(framePath, frame);
                if (captureFailures) console.log('center capture recovered after ' + captureFailures + ' failures');
                captureFailures = 0;
                const roiHash = computeRoiHash(frame);
                const roiSame = (lastRoiHash !== 0 && roiHash === lastRoiHash);
                // V24 静止帧快速通道：目标未变、不在形态防抖期且 ROI 指纹未变（每 15 帧强制完整复核一次）→ 跳过整套 findCards 与重绘
                if (target === lastTarget && roiSame && holdFrames === 0 && candFrames === 0 && ++roiSkipStreak < 15) {
                    staticFrames++;
                    lastValid = Date.now();
                    const tl = layers.get('turn');
                    const el = layers.get('eta');
                    writeActiveHeartbeat(Boolean((tl && tl.ref) || (el && el.ref)));
                    nextCapture = Date.now() + (hadNavCards ? STATIC_CAPTURE_INTERVAL : IDLE_CAPTURE_INTERVAL);
                    return;
                }
                roiSkipStreak = 0;
                let detected = findCards(frame);
                // 结构级形态防抖（V9）：覆盖分屏/全屏、路口图、主卡位置/高度、副卡有无与位置、日夜切换
                const fmtKey = buildLayoutFmtKey(detected, frameIsDaylight(frame));
                if (fmtKey === heldFmtKey) {
                    candKey = ''; candFrames = 0; holdFrames = 0;
                } else if (fmtKey === candKey) {
                    candFrames++;
                    if (candFrames >= 2) { heldFmtKey = fmtKey; candKey = ''; candFrames = 0; holdFrames = 0; }
                } else {
                    candKey = fmtKey; candFrames = 1;
                }
                // 未确认前保持上一张稳定纹理；最多连续定格 2 拍（~0.6s），防止极端连续动态卡死
                let holdRender = (heldFmtKey !== '' && fmtKey !== heldFmtKey);
                if (holdRender) {
                    if (++holdFrames > 2) {
                        heldFmtKey = fmtKey; candKey = ''; candFrames = 0; holdFrames = 0;
                        holdRender = false;
                    }
                }
                logDetect(target, detected);
                // 诊断存帧默认关闭（省 ~27.5MB tmpfs 且免阻塞主线程），排查时设 CARPLAY_DASHBOARD_DUMP_FLIP=1 启用
                if (dumpFlipFrames) {
                    try {
                        const fmt = (detected.turn ? (detected.turn.source + '/' + (detected.turn.format || 'plain')) : 'none') + '/' + (detected.subturn ? 'sub' : 'nosub');
                        if (fmt !== lastFmt) {
                            lastFmt = fmt;
                            if (!fs.existsSync('/tmp/flipdir')) fs.mkdirSync('/tmp/flipdir');
                            const keep = fs.readdirSync('/tmp/flipdir').sort();
                            while (keep.length >= 5) { try { fs.unlinkSync('/tmp/flipdir/' + keep.shift()); } catch (e) {} }
                            fs.writeFileSync('/tmp/flipdir/' + Date.now() + '-' + fmt.replace(/[^a-z]/gi, '') + '.rgb', frame);
                        }
                    } catch (e) {}
                }
                hadNavCards = Boolean(detected.turn || detected.eta);
                if (roiSame && !holdRender) staticFrames++;
                else { staticFrames = 0; lastRoiHash = roiHash; }
                const interval = !hadNavCards ? IDLE_CAPTURE_INTERVAL
                    : (holdRender || staticFrames < 2 ? CAPTURE_INTERVAL : STATIC_CAPTURE_INTERVAL);
                nextCapture = Date.now() + interval;
                if (target !== lastTarget) { hide(); lastTarget = target; lastRoiHash = roiHash; hadNavCards = Boolean(detected.turn || detected.eta); }
                lastValid = Date.now();
                if (!holdRender) {
                    let turnHeld = false;
                    const embedSubInJunction = Boolean(target === 'panel' && detected.turn && detected.turn.format === 'junction' && detected.subturn);
                    for (const name of CARD_NAMES) {
                        if (name === 'subturn' && turnHeld) continue; // 主卡大跳变待落稳时，副卡同步保持上一帧
                        if (name === 'subturn' && embedSubInJunction) { hideCard('subturn'); continue; }
                        if (name === 'eta' && ctrlMode === 'compact') { hideCard('eta'); continue; }
                        const otherCard = detected[name === 'turn' ? 'eta' : 'turn'];
                        try {
                            const st = present(name, frame, target, detected[name], otherCard,
                                Boolean(detected.subturn && !embedSubInJunction),
                                (name === 'turn' && embedSubInJunction) ? detected.subturn : null);
                            if (name === 'turn' && st === 'hold') turnHeld = true;
                        } catch (e) {
                            hideCard(name);
                            console.error(name + ' update error: ' + e.message);
                        }
                    }
                } else {
                    console.log('fmt hold: ' + fmtKey + ' (confirmed ' + heldFmtKey + ')');
                }
                // 图层级主副绑定兜底：主卡图层不在 → 副卡一律清掉（防「主卡消失但副卡残留」）
                const turnLayer = layers.get('turn');
                if (!turnLayer || !turnLayer.ref) {
                    if (layers.has('subturn')) { hideCard('subturn'); console.log('subturn force-hidden (no turn layer)'); }
                }
                const etaLayer = layers.get('eta');
                writeActiveHeartbeat(Boolean((turnLayer && turnLayer.ref) || (etaLayer && etaLayer.ref)));
            } catch (e) {
                captureFailures++;
                const delay = Math.min(MAX_CAPTURE_RETRY_DELAY,
                    CAPTURE_RETRY_DELAY * Math.pow(2, Math.min(captureFailures - 1, 5)));
                nextCapture = Date.now() + delay;
                if (captureFailures === 1 || captureFailures % 10 === 0) {
                    console.error('center capture failed (' + captureFailures + '): ' + e.message);
                }
            } finally {
                if (stopped) removeCaptureDirectory();
                else { clearFrame(); scheduleCheck(); }
            }
        });
    }

    function scheduleCheck(delayMs) {
        if (stopped) return;
        if (checkTimer) { clearTimeout(checkTimer); checkTimer = null; }
        let wait = typeof delayMs === 'number' ? delayMs : IDLE_CHECK_INTERVAL;
        if (typeof delayMs !== 'number' && captureTarget && !capture) {
            wait = Math.max(25, Math.min(IDLE_CHECK_INTERVAL, nextCapture - Date.now()));
        }
        checkTimer = setTimeout(check, wait);
    }

    let watchdogAt = 0;
    function check() {
        checkTimer = null;
        // 内存看门狗：Node 8 的 GC 偏懒，长时间运行 RSS 会爬到很高，拖累整车内存
        if (Date.now() - watchdogAt > 10000) {
            watchdogAt = Date.now();
            const rss = process.memoryUsage().rss / 1048576;
            if (rss > 200) {
                console.log('memory watchdog: rss=' + rss.toFixed(0) + 'MB -> restart');
                try { for (const n of CARD_NAMES) hideCard(n); } catch (e) {}
                setTimeout(function () { process.exit(0); }, 200);
                return;
            }
        }
        const target = available();
        const now = Date.now();
        if (lastTarget && (target !== lastTarget || now - lastValid > MAX_AGE)) hide();
        if (target !== captureTarget) {
            captureTarget = target;
            captureFailures = 0;
            nextCapture = 0;
            lastRoiHash = 0;
            roiSkipStreak = 0;
            staticFrames = 0;
        }
        if (!stopped && !capture && target && now >= nextCapture) grab(target);
        else scheduleCheck();
    }

    cr.on('target', (target, state) => {
        if (state === 'shown') shown.add(target);
        else shown.delete(target);
        check();
    });
    cr.on('host', (target, ev) => {
        if (target !== 'map') return;
        mapHostedInto = (ev && ev.into) ? String(ev.into) : '';
        check();
    });
    cr.on('disconnected', () => { shown.clear(); mapHostedInto = ''; hide(); });
    cr.on('refused', (op, ref, reason) => {
        console.error('renderer refused ' + op + ': ' + reason);
        for (const layer of layers.values()) {
            if (layer.ref !== ref) continue;
            layer.retryAt = Date.now() + RENDER_RETRY_INTERVAL;
            layer.ref = 0;
            layer.previous = null;
            cr.drop(ref);
        }
    });
    // 事件驱动监听 waze-on-cluster 状态变化，非投屏时零延迟唤醒、平时彻底休眠
    try {
        statusWatcher = fs.watch(STATUS_DIR, { persistent: false }, (evt, fn) => {
            if (!fn || fn === 'status.json') scheduleCheck(20);
        });
        statusWatcher.on('error', () => {});
    } catch (_) {}
    readCtrlState();
    try {
        ctrlWatcher = fs.watch('/dev/shm', { persistent: false }, (evt, fn) => {
            if (fn && fn !== 'carplay-cards-pro-ctrl.json' && String(fn).indexOf('carplay-cards-pro-ctrl.json') !== 0) return;
            if (!readCtrlState()) return;
            if (ctrlMode === 'hidden') hide();
            else if (ctrlMode === 'compact') hideCard('eta');
            scheduleCheck(20);
        });
        ctrlWatcher.on('error', () => {});
    } catch (_) {}
    const stateTimer = setInterval(() => {
        if (readCtrlState()) {
            if (ctrlMode === 'hidden') hide();
            else if (ctrlMode === 'compact') hideCard('eta');
        }
        if (!checkTimer && !capture) check();
    }, IDLE_CHECK_INTERVAL);
    const requestedTrialMs = Number(process.env.CARPLAY_DASHBOARD_TRIAL_MS);
    const trialTimer = continuous ? null : setTimeout(stop,
        Number.isInteger(requestedTrialMs) && requestedTrialMs > 0 && requestedTrialMs <= DEFAULT_TRIAL_MS ? requestedTrialMs : DEFAULT_TRIAL_MS);
    function stop() {
        if (stopped) return;
        stopped = true;
        clearInterval(stateTimer);
        if (checkTimer) { clearTimeout(checkTimer); checkTimer = null; }
        if (statusWatcher) { try { statusWatcher.close(); } catch (_) {} statusWatcher = null; }
        if (ctrlWatcher) { try { ctrlWatcher.close(); } catch (_) {} ctrlWatcher = null; }
        if (sourceWatcher) { try { sourceWatcher.close(); } catch (_) {} sourceWatcher = null; }
        clearTimeout(trialTimer);
        if (capture) { try { capture.kill('SIGKILL'); } catch (_) {} }
        hide();
        cr.close();
        if (!capture) removeCaptureDirectory();
        console.log('dashboard cards stopped normally');
        // V34：去掉 exitFallback.unref()，确保即使有残留句柄也在 250ms 内强制退出码 0，远低于 systemd 5s 超时
        setTimeout(() => process.exit(0), 250);
    }
    process.on('SIGTERM', stop);
    process.on('SIGINT', stop);
    cr.connect();
    scheduleCheck(50);
    console.log(continuous ? 'dashboard cards running continuously' : 'dashboard card trial ready');
}

module.exports = { parseActiveMap, activeMap, appearance, cardPlacement, renderCard, findCards, acquirePixels, cardSignature, inkDiffRatio, shouldHoldVisualJump, buildLayoutFmtKey, computeRoiHash };
if (require.main === module) {
    // 热更新：源文件被 replace 时自动退出，systemd(Restart=always) 立刻用新代码重启，免手动 restart。
    try {
        let reloading = false;
        sourceWatcher = fs.watch(__dirname, { persistent: false }, (evt, fn) => {
            if (fn !== 'dashboard_cards.js' || reloading) return;
            reloading = true;
            console.log('SOURCE_CHANGED reloading');
            setTimeout(() => process.exit(0), 300);
        });
        sourceWatcher.on('error', () => {});
    } catch (e) { /* 某些文件系统不支持 fs.watch，忽略 */ }
    run();
}
