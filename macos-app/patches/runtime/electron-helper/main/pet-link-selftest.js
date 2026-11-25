/**
 * 联动自测钩子（只在 DSH_PET_LINK_SELFTEST=1 时由 main.js 加载）。
 *
 * 为什么要它：两处授权（输入监控 / 辅助功能）没勾时，真键鼠不会产生任何事件，渲染端的
 * 显示条与打字反应就无从验证。这个钩子在主进程里合成事件串（和 keywatch / textwatch 走
 * 同一根 IPC 线、同一个载荷形状），用来验证「主进程 → preload → 渲染端 → 键位条/文本条/动作」
 * 这条链是通的；它不读键盘、不写盘，也不影响正常运行。
 *
 * 环境变量：
 *   DSH_PET_LINK_SELFTEST=1              打开自测
 *   DSH_PET_LINK_SELFTEST_TOGGLE=<petId>  2 秒后把这只的「键鼠互动」关掉（验独立开关）
 *
 * @module dsh-ai-pets/pet-link-selftest
 */
'use strict';

module.exports = function installSelfTest({ petWindows, petLink, everyMs = 6000 }) {
  const windows = () => {
    const out = [];
    try {
      for (const win of petWindows.state.windows.values()) {
        if (win && !win.isDestroyed()) out.push(win);
      }
    } catch {
      /* 窗口集合重建中 */
    }
    return out;
  };

  const send = (channel, payload) => {
    for (const win of windows()) {
      try {
        win.webContents.send(channel, payload);
      } catch {
        /* 窗口销毁竞态 */
      }
    }
  };

  /** 一轮：按键（带键号，点亮键位条）→ 拉丁字符 → 中文快照 → 左/右键 */
  const pump = () => {
    const wins = windows();
    if (wins.length === 0) return;
    const codes = [12, 13, 14, 15, 16, 17, 0, 1, 2, 3]; // Q W E R T Y A S D F
    codes.forEach((code, i) => {
      setTimeout(() => send('pet:key', { code, flags: 0, at: Date.now(), selftest: true }), i * 45);
    });
    // 拉丁字符（模拟 keywatch 的 CHAR）
    ['a', 'b', 'c'].forEach((text, i) => {
      setTimeout(() => send('pet:char', { text, at: Date.now(), selftest: true }), 100 + i * 45);
    });
    // 中文（模拟 textwatch 的 TEXT / SNAP）
    setTimeout(() => send('pet:text', { text: '你好世界', mode: 'append', at: Date.now(), selftest: true }), 300);
    // 鼠标点击
    setTimeout(() => send('pet:click', { button: 'left', at: Date.now(), selftest: true }), 420);
    setTimeout(() => send('pet:click', { button: 'right', at: Date.now(), selftest: true }), 620);
    process.stderr.write('[dsh-pet-link] 自测：已向 ' + wins.length + ' 只宠物合成一轮键鼠与文字事件\n');
  };

  setTimeout(pump, 2500);
  const timer = setInterval(pump, everyMs);
  timer.unref?.();

  const toggleId = process.env.DSH_PET_LINK_SELFTEST_TOGGLE;
  if (toggleId && petLink && typeof petLink.setEnabled === 'function') {
    setTimeout(() => {
      const on = petLink.setEnabled(toggleId, false);
      process.stderr.write('[dsh-pet-link] 自测：把 ' + toggleId + ' 的键鼠互动设为 ' + (on ? '开' : '关') + '\n');
    }, 2000);
  }
};
