// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');
const root = path.resolve(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'components/dashboard_cards.js'), 'utf8');
let status = null;
let age = 0;
let failStat = false;
let failRead = false;
const context = {
    module: { exports: {} },
    require: function (name) {
        if (name === 'fs') return {
            statSync: function () {
                if (failStat) throw new Error('missing status');
                return { mtimeMs: 100000 - age };
            },
            readFileSync: function () {
                if (failRead) throw new Error('unreadable status');
                return typeof status === 'string' ? status : JSON.stringify(status);
            }
        };
        return require(name);
    },
    Buffer: Buffer,
    Date: { now: function () { return 100000; } }
};
vm.runInNewContext(source, context, { filename: 'dashboard_cards.js' });
const activeMap = context.module.exports.activeMap;
let passed = 0;
function check(name, value, elapsed, expected) {
    status = value;
    age = elapsed;
    assert.strictEqual(activeMap(), expected, name);
    passed++;
}
const upstream = { state: 'showing', target: 'map', cluster: 1 };
const custom = { state: 'showing', target: 'map', dm_navigation: true, enabled: true, cluster_enabled: true };
['map', 'panel'].forEach(function (target) {
    [0, 10000, 10001, 86400000].forEach(function (elapsed) {
        check('upstream ' + target + ' age=' + elapsed, Object.assign({}, upstream, { target: target }), elapsed, target);
    });
    check('custom fresh ' + target, Object.assign({}, custom, { target: target }), 0, target);
    check('custom heartbeat boundary ' + target, Object.assign({}, custom, { target: target }), 10000, target);
    check('custom expired ' + target, Object.assign({}, custom, { target: target }), 10001, '');
});
check('upstream boolean cluster', Object.assign({}, upstream, { cluster: true }), 86400000, 'map');
[0, false, '1', null, undefined].forEach(function (cluster) {
    check('inactive or invalid cluster ' + cluster, Object.assign({}, upstream, { cluster: cluster }), 0, '');
});
['idle', 'off', 'starting', 'error'].forEach(function (state) {
    check('upstream ' + state, Object.assign({}, upstream, { state: state }), 0, '');
    check('custom ' + state, Object.assign({}, custom, { state: state }), 0, '');
});
['hud', '', null].forEach(function (target) {
    check('invalid upstream target', Object.assign({}, upstream, { target: target }), 0, '');
    check('invalid custom target', Object.assign({}, custom, { target: target }), 0, '');
});
['dm_navigation', 'enabled', 'cluster_enabled'].forEach(function (field) {
    [false, 0, 1, null].forEach(function (value) {
        const s = Object.assign({}, custom, { cluster: 1 });
        s[field] = value;
        check('custom ' + field + '=' + value + ' must not fall back', s, 0, '');
    });
});
check('custom missing enabled', { state: 'showing', target: 'map', dm_navigation: true, cluster: 1 }, 0, '');
[null, {}, [], true, 1].forEach(function (value) { check('invalid snapshot', value, 0, ''); });
check('invalid JSON', '{', 0, '');
failStat = true;
check('missing file', upstream, 0, '');
failStat = false;
failRead = true;
check('read failure', upstream, 0, '');
failRead = false;
check('snapshot recovers', upstream, 86400000, 'map');
const bundled = fs.readFileSync(path.join(root, 'tools/carplay-cards-pro/files/dashboard_cards.js'), 'utf8');
assert.strictEqual(bundled, source, 'Sync dashboard_cards.js into the MGU Store package');
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'tools/carplay-cards-pro/component.json'), 'utf8'));
const file = manifest.files.filter(function (f) { return f.path === 'dashboard_cards.js'; })[0];
assert.strictEqual(file.sha256, crypto.createHash('sha256').update(bundled).digest('hex'), 'Refresh the package dashboard hash');
['components/carplay-dashboard-cards.service', 'tools/carplay-cards-pro/units/carplay-cards-pro-nav.service'].forEach(function (file) {
    assert(/^BindsTo=waze-on-cluster.service$/m.test(fs.readFileSync(path.join(root, file), 'utf8')), 'Upstream status requires service lifecycle binding: ' + file);
});
console.log('OK: ' + passed + ' status cases; package synchronization, hash and service bindings');
