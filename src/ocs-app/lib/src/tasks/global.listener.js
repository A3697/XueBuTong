"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.getFileInArguments = exports.globalListenerRegister = void 0;
const window_1 = require("../window");
const electron_1 = require("electron");
const fs_1 = require("fs");
function globalListenerRegister(win) {
    let shown = false;
    win.once('show', () => { shown = true; });
    function activateMain() {
        if (win.isDestroyed()) return;
        if (win.isMinimized()) win.restore();
        if (!win.isVisible()) win.show();
        win.focus();
    }
    if (process.platform === 'win32') {
        // Launcher.cs locates only this product's main window, including the tray case.
        try {
            const handle = win.getNativeWindowHandle();
            const id = handle.length === 8 ? handle.readBigUInt64LE() : handle.readUInt32LE();
            const file = require('node:path').resolve(electron_1.app.getAppPath(), '../../..', 'evidence', 'main-window.txt');
            (0, fs_1.writeFileSync)(file, process.pid + ' ' + id);
        } catch { /* The launcher can fall back to the main window title. */ }
        win.hookWindowMessage(0x8058, () => {
            // Leave the native window procedure before restoring a hidden window.
            setImmediate(() => {
                if (win.isDestroyed() || !shown) return;
                activateMain();
            });
        });
    }
    electron_1.app.on('second-instance', (e, argv) => {
        if (!win.isDestroyed() && process.platform === 'win32') {
            if (shown) activateMain();
            const file = getFileInArguments(argv);
            if (file) win.webContents.send('open-file', file);
        }
    });
    electron_1.app.on('activate', () => {
        if (electron_1.BrowserWindow.getAllWindows().length === 0) {
            (0, window_1.createWindow)();
        }
    });
}
exports.globalListenerRegister = globalListenerRegister;
/**
 *
 * 获取命令行参数中的url信息
 * @param {string[]} argv
 * @returns
 */
function getFileInArguments(argv) {
    argv.shift();
    for (const arg of argv) {
        if (!arg.startsWith('-')) {
            if ((0, fs_1.existsSync)(arg) && (0, fs_1.statSync)(arg).isFile()) {
                return arg;
            }
        }
    }
}
exports.getFileInArguments = getFileInArguments;
