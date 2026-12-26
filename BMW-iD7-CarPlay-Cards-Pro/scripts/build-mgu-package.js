#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
// Project: BMW-iD7-CarPlay-Cards-Pro | Author: Benn
// Deterministic MGU Store tool packer & strict validator (mgu-deploy compatible).
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const cp = require('child_process');

const REPO_ROOT = path.resolve(__dirname, '..');
const COMP_DIR = path.join(REPO_ROOT, 'components');
const TOOL_ID = 'carplay-cards-pro';
const TOOL_DIR = path.join(REPO_ROOT, 'tools', TOOL_ID);
const FILES_DIR = path.join(TOOL_DIR, 'files');
const UNITS_DIR = path.join(TOOL_DIR, 'units');
const DIST_DIR = path.join(REPO_ROOT, 'dist');
const GITHUB_REPO = 'EMUHUME/BMW-iD7-CarPlay-Cards-Pro';
const REPO_JSON_PATH = path.join(REPO_ROOT, 'mgu-repo.json');
const VERSION = process.argv[2] || JSON.parse(fs.readFileSync(REPO_JSON_PATH, 'utf8')).components[0].version;
const MTIME = 1700000000;

if (!/^\d+\.\d+\.\d+$/.test(VERSION)) {
    throw new Error('Invalid semver version: ' + VERSION);
}

function sha256(buf) {
    return crypto.createHash('sha256').update(buf).digest('hex');
}

function tarHeader(name, size, mode, mtime) {
    const h = Buffer.alloc(512, 0);
    h.write(name, 0, 100, 'utf8');
    h.write(mode.toString(8).padStart(7, '0') + '\0', 100, 8, 'ascii');
    h.write('0000000\0', 108, 8, 'ascii');
    h.write('0000000\0', 116, 8, 'ascii');
    h.write(size.toString(8).padStart(11, '0') + '\0', 124, 12, 'ascii');
    h.write(mtime.toString(8).padStart(11, '0') + '\0', 136, 12, 'ascii');
    h.fill(0x20, 148, 156);
    h.write('0', 156, 1, 'ascii');
    h.write('ustar\0', 257, 6, 'ascii');
    h.write('00', 263, 2, 'ascii');
    let sum = 0;
    for (let i = 0; i < 512; i++) sum += h[i];
    h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8, 'ascii');
    return h;
}

function packTgz(entries) {
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    const chunks = [];
    for (const e of entries) {
        chunks.push(tarHeader(e.name, e.data.length, e.mode, MTIME));
        chunks.push(e.data);
        const rem = e.data.length % 512;
        if (rem) chunks.push(Buffer.alloc(512 - rem, 0));
    }
    chunks.push(Buffer.alloc(1024, 0));
    return zlib.gzipSync(Buffer.concat(chunks), { level: 9, mtime: 0 });
}

function checkJsNode8(filePath) {
    const r = cp.spawnSync(process.execPath, ['--check', filePath], { encoding: 'utf8' });
    if (r.status !== 0) {
        throw new Error('Syntax check failed for ' + filePath + ':\n' + (r.stderr || r.stdout));
    }
    const src = fs.readFileSync(filePath, 'utf8');
    if (/\?\./.test(src.replace(/(['"`])(?:\\.|(?!\1).)*\1/g, '').replace(/\/\/.*$/gm, ''))) {
        throw new Error('Node 8 incompatible optional chaining (?.) found in ' + filePath);
    }
}

// 1. Sync component files from components/ -> tools/carplay-cards-pro/files/
const SYNC_FILES = [
    { name: 'dashboard_cards.js', mode: '0644' },
    { name: 'speed_hud.js', mode: '0644' },
    { name: 'de_bmw_infotainment_vehicle_Vehicle2.json', mode: '0644' }
];
for (const sf of SYNC_FILES) {
    fs.copyFileSync(path.join(COMP_DIR, sf.name), path.join(FILES_DIR, sf.name));
}

const TOOL_FILES = [
    { path: 'dashboard_cards.js', mode: '0644' },
    { path: 'speed_hud.js', mode: '0644' },
    { path: 'de_bmw_infotainment_vehicle_Vehicle2.json', mode: '0644' },
    { path: 'cards_pro_hook.js', mode: '0755' }
];
const TOOL_UNITS = [
    'carplay-cards-pro-nav.service',
    'carplay-cards-pro-speed.service'
];

// 2. Verify JS syntax & collect file entries
const entries = [];
const filesMeta = TOOL_FILES.map((f) => {
    const abs = path.join(FILES_DIR, f.path);
    if (f.path.endsWith('.js')) checkJsNode8(abs);
    if (f.path.endsWith('.json')) JSON.parse(fs.readFileSync(abs, 'utf8'));
    const data = fs.readFileSync(abs);
    entries.push({ name: 'files/' + f.path, data, mode: parseInt(f.mode, 8) });
    return { path: f.path, mode: f.mode, sha256: sha256(data) };
});

const unitsMeta = TOOL_UNITS.map((name) => {
    const abs = path.join(UNITS_DIR, name);
    const data = fs.readFileSync(abs);
    const text = data.toString('utf8');
    if (text.indexOf('\r') >= 0) throw new Error('CRLF found in unit: ' + name);
    if (text.indexOf('/var/opt/' + TOOL_ID + '/current/') < 0) {
        throw new Error('Unit ExecStart must point to /var/opt/' + TOOL_ID + '/current/: ' + name);
    }
    entries.push({ name: 'units/' + name, data, mode: 0o644 });
    return { name };
});

const manifest = {
    id: TOOL_ID,
    kind: 'tool',
    version: VERSION,
    title: 'CarPlayCardsPro',
    author: 'Benn',
    description: 'BMW iDrive 7 CarPlay cluster lane guidance, adaptive frosted nav cards & fullscreen sport speed (Amap/Baidu; requires waze-on-cluster)',
    files: filesMeta,
    units: unitsMeta,
    enable: [
        { unit: 'carplay-cards-pro-nav.service', target: 'waze-on-cluster.service' }
    ],
    recmgr: ['carplay-cards-pro-nav'],
    restart: ['carplay-cards-pro-nav.service'],
    mguHmi: ['ID7'],
    activate: ['node', 'cards_pro_hook.js', 'activate'],
    deactivate: ['node', 'cards_pro_hook.js', 'deactivate']
};

// Write committed component.json for repo-tree installs (with files/ and units/ relative paths)
const repoManifest = Object.assign({}, manifest, {
    uninstallable: true,
    requires: { 'mgu-deploy': '0.7.0', 'cluster-render': '0.1.0', 'waze-on-cluster': '0.1.0' },
    files: filesMeta.map((f) => ({ path: f.path, from: 'files/' + f.path, mode: f.mode, sha256: f.sha256 })),
    units: unitsMeta.map((u) => ({ name: u.name, from: 'units/' + u.name }))
});
fs.writeFileSync(path.join(TOOL_DIR, 'component.json'), JSON.stringify(repoManifest, null, 2) + '\n');

// Update mgu-repo.json version
const repoJsonPath = path.join(REPO_ROOT, 'mgu-repo.json');
const repoJson = JSON.parse(fs.readFileSync(repoJsonPath, 'utf8'));
repoJson.components[0].version = VERSION;
fs.writeFileSync(repoJsonPath, JSON.stringify(repoJson, null, 2) + '\n');

// 3. Build deterministic .tgz artifact & catalog.json
entries.push({ name: 'component.json', data: Buffer.from(JSON.stringify(manifest, null, 2) + '\n'), mode: 0o644 });
const tgzBuf = packTgz(entries);
fs.mkdirSync(DIST_DIR, { recursive: true });
const tgzName = TOOL_ID + '@' + VERSION + '.tgz';
const tgzPath = path.join(DIST_DIR, tgzName);
fs.writeFileSync(tgzPath, tgzBuf);

const ICON_SRC = path.join(TOOL_DIR, 'icon.png');
const ICON_NAME = TOOL_ID + '.png';
const hasIcon = fs.existsSync(ICON_SRC);
let iconSha256 = null;
if (hasIcon) {
    const iconBuf = fs.readFileSync(ICON_SRC);
    if (iconBuf.length > 128 * 1024) throw new Error('Icon exceeds MGU Store 128 KiB limit: ' + iconBuf.length);
    fs.writeFileSync(path.join(DIST_DIR, ICON_NAME), iconBuf);
    iconSha256 = sha256(iconBuf);
}

const catalogEntry = {
    id: TOOL_ID,
    kind: 'tool',
    title: 'CarPlayCardsPro',
    author: 'Benn',
    description: manifest.description,
    version: VERSION,
    artifact: {
        name: tgzName,
        size: tgzBuf.length,
        sha256: sha256(tgzBuf),
        url: 'https://github.com/' + GITHUB_REPO + '/releases/download/v' + VERSION + '/' + tgzName
    },
    requires: {
        'mgu-deploy': '0.7.0',
        'cluster-render': '0.1.0',
        'waze-on-cluster': '0.1.0'
    },
    mguHmi: ['ID7'],
    uninstallable: true,
    texts: {
        'zh-CN': {
            title: 'CarPlayCardsPro',
            description: '宝马 ID7 仪表车道引导、昼夜磨砂导航卡与全屏运动车速（高德/百度，需已装 waze-on-cluster 底座）'
        },
        'zh-TW': {
            title: 'CarPlayCardsPro',
            description: 'BMW ID7 儀表車道引導、晝夜磨砂導航卡與全螢幕運動車速（高德/百度，需已裝 waze-on-cluster 底座）'
        },
        en: {
            title: 'CarPlayCardsPro',
            description: manifest.description
        }
    }
};
if (hasIcon) {
    catalogEntry.icon = ICON_NAME;
    catalogEntry.iconSha256 = iconSha256;
}
const catalog = {
    schema: 2,
    components: [catalogEntry]
};
fs.writeFileSync(path.join(DIST_DIR, 'catalog.json'), JSON.stringify(catalog, null, 2) + '\n');

// 4. Verify tgz by unpacking with system tar -tzf and checking manifest hashes
const list = cp.execFileSync('tar', ['-tzf', tgzPath], { encoding: 'utf8' }).trim().split('\n');
const expected = ['component.json']
    .concat(TOOL_FILES.map((f) => 'files/' + f.path))
    .concat(TOOL_UNITS.map((u) => 'units/' + u))
    .sort();
if (JSON.stringify(list) !== JSON.stringify(expected)) {
    throw new Error('Tar entry mismatch!\nGot: ' + JSON.stringify(list) + '\nExp: ' + JSON.stringify(expected));
}
console.log('OK:', tgzName, 'size=' + tgzBuf.length, 'sha256=' + sha256(tgzBuf));
