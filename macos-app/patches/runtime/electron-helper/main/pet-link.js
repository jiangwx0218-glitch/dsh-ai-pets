/**
 * 桌宠联动（鼠标 + 键盘 + 文字）主进程侧。
 *
 * 这个文件是 DSH AI Pets 的增量补丁，不属于上游 dsh-pet。0.1.1 建了骨架，0.1.2 加了三样：
 *   ① 轮询系统光标，把「相对每只宠物的方位/距离」推给渲染端（穿透窗收不到鼠标事件，
 *      主进程的 screen.getCursorScreenPoint() 是唯一始终可用的来源）；
 *   ② 拉起 bin/keywatch（CGEventTap）收全系统按键与鼠标点击；
 *   ③ 拉起 bin/textwatch（AX）读取焦点输入框里新出现的字符——中文拼音上屏只能这么拿；
 *   ④ 通过 pet:input-status 如实回报两处授权状态，供界面降级提示使用；
 *   ⑤ 每只宠物一个「键鼠互动」开关，落盘到 userData/pet-link.json（只存 id→true/false）。
 *
 * 设计取舍：
 *   - 不改上游任何判定（点击穿透、拖拽、抛掷、窗口跟随全部原样），只旁路推事件；
 *   - 两条授权都绝不绕过：没授权就降级、把状态报给界面；
 *   - 字符只走内存：本模块不写任何日志文件，唯一的落盘是开关状态；
 *   - 键盘字符二选一：textwatch 授权时以它为准（能拿中文），否则退回 keywatch 的 CHAR
 *     （只有拉丁字母），两条流不会同时拼进同一条文本，不会一段字符显示两遍。
 *
 * @module dsh-ai-pets/pet-link
 */
'use strict';

const { spawn } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');

/** 光标轮询间隔：80ms 足够跟手，又不会让主进程空转 */
const POINTER_POLL_MS = 80;
/** 靠近判定半径（屏幕像素，从宠物身体中心算） */
const NEAR_RADIUS_PX = 260;
/** 单个按键事件的最小转发间隔：键位条要高亮，但不给 IPC 打爆 */
const KEY_MIN_GAP_MS = 16;
/** 距离变化超过该值才推一次，避免每帧都发 */
const POINTER_DIST_EPS = 24;
/** 方位判定的死区：光标离中线太近不翻朝向，防止边界抖动来回翻 */
const FACING_DEAD_ZONE_PX = 40;
/** 开关状态文件名（放在 userData 下，只存 id → true/false） */
const STATE_FILE = 'pet-link.json';

/**
 * 启动联动：光标轮询 + 键盘监听 + 文字增量 + 开关状态 IPC。
 * @param {object} opts
 * @param {import('electron').Screen} opts.screen
 * @param {object} opts.petWindows createWindows() 的返回值（用它的 state.windows）
 * @param {object} opts.ipcMain Electron ipcMain（用于 pet:input-status / pet:link-*）
 * @returns {{stop: Function, status: Function}}
 */
function startPetLink({ screen, petWindows, ipcMain }) {
  const log = (msg) => process.stderr.write('[dsh-pet-link] ' + msg + '\n');

  const state = {
    keyboard: process.platform === 'darwin' ? 'starting' : 'unsupported',
    text: process.platform === 'darwin' ? 'starting' : 'unsupported',
    detail: '',
    keyEvents: 0,
    forwarded: 0,
    textEvents: 0,
    clickEvents: 0,
  };

  // ---------------------------------------------------------------- 开关状态（唯一落盘）
  const statePath = (() => {
    try {
      const { app } = require('electron');
      return path.join(app.getPath('userData'), STATE_FILE);
    } catch {
      return null;
    }
  })();

  /** id → boolean；缺省视为开启（主人要求默认开） */
  let enabledMap = {};
  if (statePath) {
    try {
      const raw = fs.readFileSync(statePath, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        for (const [key, value] of Object.entries(parsed)) {
          if (typeof value === 'boolean') enabledMap[key] = value;
        }
      }
    } catch {
      /* 没有文件 / 坏文件：全部按默认开启，不报错打扰用户 */
    }
  }

  const isEnabled = (petId) => enabledMap[petId] !== false;

  let writeQueued = false;
  const persist = () => {
    if (!statePath || writeQueued) return;
    writeQueued = true;
    setImmediate(() => {
      writeQueued = false;
      try {
        const tmp = statePath + '.tmp';
        fs.writeFileSync(tmp, JSON.stringify(enabledMap, null, 2) + '\n', 'utf8');
        fs.renameSync(tmp, statePath);
      } catch (error) {
        log('开关状态写入失败：' + String((error && error.message) || error));
      }
    });
  };

  /** 当前所有活着的宠物窗口 */
  const liveWindows = () => {
    const out = [];
    try {
      for (const win of petWindows.state.windows.values()) {
        if (win && !win.isDestroyed()) out.push(win);
      }
    } catch {
      /* 窗口集合在重建中：这一拍跳过 */
    }
    return out;
  };

  const broadcast = (channel, payload, onlyId) => {
    if (onlyId) {
      try {
        const win = petWindows.state.windows.get(onlyId);
        if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
      } catch {
        /* 忽略 */
      }
      return;
    }
    for (const win of liveWindows()) {
      try {
        win.webContents.send(channel, payload);
      } catch {
        /* 窗口正在销毁：忽略这一只 */
      }
    }
  };

  // ---------------------------------------------------------------- ① 鼠标方位
  const lastByWin = new Map();
  const pointerTimer = setInterval(() => {
    const wins = liveWindows();
    if (wins.length === 0) return;
    let cursor;
    try {
      cursor = screen.getCursorScreenPoint();
    } catch {
      return;
    }
    for (const win of wins) {
      let box;
      try {
        box = win.getBounds();
      } catch {
        continue;
      }
      // 锚点取身体中心偏下：宠物脚底在窗口底部，用几何中心会让「靠近」偏上半个身位
      const cx = box.x + box.width / 2;
      const cy = box.y + box.height * 0.72;
      const dx = cursor.x - cx;
      const dy = cursor.y - cy;
      const dist = Math.round(Math.hypot(dx, dy));
      const near = dist <= NEAR_RADIUS_PX;
      const facing = Math.abs(dx) < FACING_DEAD_ZONE_PX ? null : dx < 0 ? 'left' : 'right';
      const prev = lastByWin.get(win.id);
      // 只在「方位变了 / 进出靠近区 / 距离明显变化」时推，静止不动时不发
      const changed =
        !prev || prev.facing !== facing || prev.near !== near || Math.abs(prev.dist - dist) > POINTER_DIST_EPS;
      if (!changed) continue;
      lastByWin.set(win.id, { facing, near, dist });
      try {
        win.webContents.send('pet:pointer', { dx, dy, dist, near, facing, at: Date.now() });
      } catch {
        /* 同上 */
      }
    }
  }, POINTER_POLL_MS);
  pointerTimer.unref?.();

  // ---------------------------------------------------------------- ② 键盘 + 鼠标点击
  let child = null;
  let textChild = null;
  let stopping = false;
  let lastKeyAt = 0;

  /**
   * 逐行解析子进程 stdout。
   * @param {import('node:child_process').ChildProcess} proc
   * @param {(line: string) => void} onLine
   * @param {string} tag 日志前缀
   */
  const pipeLines = (proc, onLine, tag) => {
    let buf = '';
    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (chunk) => {
      buf += chunk;
      let idx;
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx).replace(/\r$/, '');
        buf = buf.slice(idx + 1);
        if (!line) continue;
        try {
          onLine(line);
        } catch (error) {
          log(tag + ' 解析出错：' + String((error && error.message) || error));
        }
      }
    });
    proc.stderr.setEncoding('utf8');
    proc.stderr.on('data', (chunk) => {
      const text = String(chunk).trim();
      if (text) log(tag + ': ' + text);
    });
  };

  const startKeyboard = () => {
    if (process.platform !== 'darwin') return;
    const bin = path.join(__dirname, '..', 'bin', 'keywatch');
    if (!fs.existsSync(bin)) {
      state.keyboard = 'missing-helper';
      log('键盘联动不可用：找不到 ' + bin + '（构建脚本缺少 swiftc 编译步骤）');
      return;
    }
    try {
      child = spawn(bin, [], { stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (error) {
      state.keyboard = 'spawn-failed';
      state.detail = String((error && error.message) || error);
      log('keywatch 启动失败：' + state.detail);
      return;
    }

    pipeLines(
      child,
      (line) => {
        if (line.startsWith('PERM ')) {
          const verdict = line.slice(5).trim();
          if (verdict === 'granted') state.keyboard = 'granted';
          else if (verdict === 'denied') state.keyboard = 'denied';
          else if (verdict === 'request') state.keyboard = 'pending';
          else if (verdict === 'tap-failed') state.keyboard = 'tap-failed';
          else state.detail = verdict;
          log('键盘授权状态：' + state.keyboard + (state.detail ? '（' + state.detail + '）' : ''));
          broadcast('pet:input-status', status());
          return;
        }
        if (line.startsWith('KEY ')) {
          // KEY <keycode> <flags>：只给键位条高亮，不含字符
          const parts = line.split(' ');
          const code = Number(parts[1]);
          const flags = Number(parts[2]);
          state.keyEvents += 1;
          const now = Date.now();
          if (now - lastKeyAt < KEY_MIN_GAP_MS) return; // 节流：只统计，不转发
          lastKeyAt = now;
          state.forwarded += 1;
          broadcast('pet:key', { code, flags: Number.isFinite(flags) ? flags : 0, at: now });
          return;
        }
        if (line.startsWith('CHAR ')) {
          // 字符：只在「没有辅助功能授权」时当文本来源；有 textwatch 就以它为准（能拿中文）
          const text = line.slice(5);
          if (!text) return;
          state.textEvents += 1;
          broadcast('pet:char', { text, at: Date.now() });
          return;
        }
        if (line.startsWith('CLICK ')) {
          const button = line.slice(6).trim();
          state.clickEvents += 1;
          broadcast('pet:click', { button: button === '1' ? 'right' : 'left', at: Date.now() });
        }
      },
      'keywatch',
    );

    child.on('exit', (code, signal) => {
      child = null;
      if (stopping) return;
      if (state.keyboard === 'granted') {
        // 已授权却退了：tap 被系统停用（常见于授权被撤销或进程被打断）
        state.keyboard = 'stopped';
        log('keywatch 退出（code=' + code + ' signal=' + signal + '），键盘联动停止');
      } else if (state.keyboard === 'starting') {
        state.keyboard = 'exited';
        log('keywatch 提前退出（code=' + code + ' signal=' + signal + '）');
      }
      broadcast('pet:input-status', status());
    });
  };

  // ---------------------------------------------------------------- ③ 文字（中文）
  const startText = () => {
    if (process.platform !== 'darwin') return;
    const bin = path.join(__dirname, '..', 'bin', 'textwatch');
    if (!fs.existsSync(bin)) {
      state.text = 'missing-helper';
      log('文字联动不可用：找不到 ' + bin + '（构建脚本缺少 swiftc 编译步骤）');
      return;
    }
    try {
      textChild = spawn(bin, [], { stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (error) {
      state.text = 'spawn-failed';
      log('textwatch 启动失败：' + String((error && error.message) || error));
      return;
    }

    pipeLines(
      textChild,
      (line) => {
        if (line.startsWith('PERM ')) {
          const verdict = line.slice(5).trim();
          if (verdict === 'granted') state.text = 'granted';
          else if (verdict === 'denied') state.text = 'denied';
          else state.text = verdict;
          log('文字授权状态（辅助功能）：' + state.text);
          broadcast('pet:input-status', status());
          return;
        }
        if (line.startsWith('TEXT ')) {
          const text = line.slice(5);
          if (!text) return;
          broadcast('pet:text', { text, mode: 'append', at: Date.now() });
          return;
        }
        if (line.startsWith('SNAP ')) {
          // 拼音上屏把字母替换成汉字：用快照覆盖界面，之前推的字母作废
          broadcast('pet:text', { text: line.slice(5), mode: 'snap', at: Date.now() });
        }
      },
      'textwatch',
    );

    textChild.on('exit', (code, signal) => {
      textChild = null;
      if (stopping) return;
      if (state.text === 'granted') {
        state.text = 'stopped';
        log('textwatch 退出（code=' + code + ' signal=' + signal + '）');
      } else if (state.text === 'starting') {
        state.text = 'exited';
        log('textwatch 提前退出（code=' + code + ' signal=' + signal + '）');
      }
      broadcast('pet:input-status', status());
    });
  };

  // ---------------------------------------------------------------- ④ 授权状态 + 开关 IPC
  const status = () => ({
    keyboard: state.keyboard,
    text: state.text,
    detail: state.detail,
    keyEvents: state.keyEvents,
    forwarded: state.forwarded,
    textEvents: state.textEvents,
    clickEvents: state.clickEvents,
    platform: process.platform,
  });

  if (ipcMain) {
    ipcMain.handle('pet:input-status', () => status());
    // 开关：按 petId 读写，缺省开启；改完立刻落盘并告诉这个窗口
    ipcMain.handle('pet:link-get', (_event, petId) => ({
      id: petId,
      enabled: isEnabled(petId),
      all: { ...enabledMap },
    }));
    ipcMain.handle('pet:link-set', (_event, payload) => {
      const petId = payload && payload.id;
      if (!petId) return { ok: false, error: 'missing-id' };
      const enabled = !(payload && payload.enabled === false);
      enabledMap[petId] = enabled;
      persist();
      broadcast('pet:link-state', { id: petId, enabled });
      log('键鼠互动 ' + (enabled ? '开' : '关') + '：' + petId);
      return { ok: true, id: petId, enabled };
    });
  }

  startKeyboard();
  startText();
  log(
    '联动已启动：光标轮询 ' + POINTER_POLL_MS + 'ms，键盘状态 ' + state.keyboard + '，文字状态 ' + state.text,
  );

  return {
    stop() {
      stopping = true;
      clearInterval(pointerTimer);
      for (const proc of [child, textChild]) {
        if (!proc) continue;
        try {
          proc.kill('SIGTERM');
        } catch {
          /* 已退出 */
        }
      }
    },
    status,
    isEnabled,
    // 供自测钩子与将来的菜单外入口使用：改一只的开关并立刻落盘 + 广播
    setEnabled(petId, enabled) {
      enabledMap[petId] = enabled !== false;
      persist();
      broadcast('pet:link-state', { id: petId, enabled: enabledMap[petId] });
      log('键鼠互动 ' + (enabledMap[petId] ? '开' : '关') + '：' + petId);
      return enabledMap[petId];
    },
  };
}

module.exports = { startPetLink, POINTER_POLL_MS, NEAR_RADIUS_PX };
