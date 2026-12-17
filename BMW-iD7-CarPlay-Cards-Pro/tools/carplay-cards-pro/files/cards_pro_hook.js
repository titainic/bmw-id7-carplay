#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
// Project: BMW-iD7-CarPlay-Cards-Pro | Author: Benn
// mgu-deploy activate/deactivate hook: yields legacy card/speed services safely
// on install and restores them on uninstall. Strict Node 8.16.2, zero deps.
'use strict';

var fs = require('fs');
var path = require('path');
var cp = require('child_process');

var LEGACY_UNITS = [
    'carplay-dashboard-cards.service',
    'carplay-speed-hud.service'
];
var STATE_FILE = '/var/opt/carplay-cards-pro/legacy-state.json';

function run(cmd, args) {
    return cp.spawnSync(cmd, args, { encoding: 'utf8', timeout: 15000 });
}

function unitFileExists(unit) {
    return fs.existsSync('/etc/systemd/system/' + unit) ||
        fs.existsSync('/lib/systemd/system/' + unit) ||
        fs.existsSync('/usr/lib/systemd/system/' + unit);
}

function isUnitActive(unit) {
    var r = run('systemctl', ['is-active', '--quiet', unit]);
    return r.status === 0;
}

function isUnitEnabled(unit) {
    var r = run('systemctl', ['is-enabled', '--quiet', unit]);
    return r.status === 0;
}

function isRootReadOnly() {
    try {
        var mounts = fs.readFileSync('/proc/mounts', 'utf8').split('\n');
        for (var i = 0; i < mounts.length; i++) {
            var cols = mounts[i].split(' ');
            if (cols[1] === '/') {
                var opts = (cols[3] || '').split(',');
                return opts.indexOf('ro') >= 0;
            }
        }
    } catch (_) {}
    return true;
}

function withWritableRoot(fn) {
    var wasRo = isRootReadOnly();
    if (wasRo) {
        var rw = run('mount', ['-o', 'remount,rw', '/']);
        if (rw.status !== 0) {
            throw new Error('remount rw failed: ' + (rw.stderr || rw.stdout || rw.status));
        }
    }
    try {
        return fn();
    } finally {
        if (wasRo) {
            run('mount', ['-o', 'remount,ro', '/']);
        }
    }
}

function readSavedState() {
    try {
        if (fs.existsSync(STATE_FILE)) {
            return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
        }
    } catch (_) {}
    return null;
}

function writeSavedState(state) {
    var dir = path.dirname(STATE_FILE);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir);
    fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2) + '\n', { mode: 0o644 });
}

function activate() {
    var saved = readSavedState();
    if (!saved) {
        saved = { version: 1, units: {} };
        for (var i = 0; i < LEGACY_UNITS.length; i++) {
            var u = LEGACY_UNITS[i];
            if (!unitFileExists(u)) continue;
            saved.units[u] = {
                wasActive: isUnitActive(u),
                wasEnabled: isUnitEnabled(u)
            };
        }
        writeSavedState(saved);
    }

    var toDisable = [];
    var stopped = [];
    for (var j = 0; j < LEGACY_UNITS.length; j++) {
        var unit = LEGACY_UNITS[j];
        if (!unitFileExists(unit)) continue;
        if (isUnitActive(unit)) {
            run('systemctl', ['stop', unit]);
            stopped.push(unit);
        }
        if (isUnitEnabled(unit)) {
            toDisable.push(unit);
        }
    }

    if (toDisable.length > 0) {
        withWritableRoot(function () {
            for (var k = 0; k < toDisable.length; k++) {
                run('systemctl', ['disable', toDisable[k]]);
            }
        });
        run('systemctl', ['daemon-reload']);
    }

    var msg = (stopped.length || toDisable.length)
        ? ('yielded legacy units: ' + stopped.concat(toDisable).join(', '))
        : 'no conflicting legacy units active';
    process.stdout.write(JSON.stringify({ status: msg }) + '\n');
}

function deactivate() {
    var saved = readSavedState();
    if (!saved || !saved.units) {
        process.stdout.write(JSON.stringify({ status: 'no saved legacy state to restore' }) + '\n');
        return;
    }

    var toEnable = [];
    var toStart = [];
    var names = Object.keys(saved.units);
    for (var i = 0; i < names.length; i++) {
        var unit = names[i];
        var info = saved.units[unit];
        if (!info || !unitFileExists(unit)) continue;
        if (info.wasEnabled) toEnable.push(unit);
        if (info.wasActive) toStart.push(unit);
    }

    if (toEnable.length > 0) {
        withWritableRoot(function () {
            for (var k = 0; k < toEnable.length; k++) {
                run('systemctl', ['enable', toEnable[k]]);
            }
        });
        run('systemctl', ['daemon-reload']);
    }

    for (var j = 0; j < toStart.length; j++) {
        run('systemctl', ['start', toStart[j]]);
    }

    try { fs.unlinkSync(STATE_FILE); } catch (_) {}
    var msg = (toEnable.length || toStart.length)
        ? ('restored legacy units: ' + toStart.concat(toEnable).join(', '))
        : 'nothing to restore';
    process.stdout.write(JSON.stringify({ status: msg }) + '\n');
}

var mode = process.argv[2] || '';
if (mode === 'activate') {
    activate();
} else if (mode === 'deactivate') {
    deactivate();
} else {
    process.stderr.write('usage: cards_pro_hook.js activate|deactivate\n');
    process.exit(2);
}
