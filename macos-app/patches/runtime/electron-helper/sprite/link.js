/**
 * 桌宠联动（鼠标 + 键盘 + 文字）渲染端侧 —— DSH AI Pets 的增量补丁，不属于上游 dsh-pet。
 *
 * 一套代码给全部宠物用：每只实例各自判定、各自反应、各自开关，互不干扰；
 * 提示与显示条都贴在每一只身上，不存在「只有第一只窗口有反应」。
 *
 * 0.1.2 在 0.1.1 的基础上加了三块：
 *   · 键位条：32 键缩略，按下的键高亮 200ms；
 *   · 文本条：最近 24 个字符（中文正常显示），停手 2 秒淡出；中文来自 textwatch，
 *     它没授权时退回 keywatch 的拉丁字符（界面会写明缺哪一步）；
 *   · 鼠标指示：光标相对宠物的方位箭头 + 左/右键短闪；
 *   · 「键鼠互动」开关：挂进这一只自己的右键菜单，关掉后这只不反应、不显示、不读字符。
 *
 * 反应只落在「这一只自己的动作集」里真实存在的名字上（库存由 sprite.animations 现算），
 * 没有就按优先级退到它有的，绝不塞别人的素材、也不造素材里没有的动作。
 * 「趴在键盘上」这类姿势做不到：素材是拍死的 webm，用「宠物 + 键位条 + 文本条」表达同样的意思。
 *
 * @module dsh-ai-pets/link
 */
'use strict';

(function () {
  if (window.__dshPetLinkInstalled) return;
  window.__dshPetLinkInstalled = true;

  const TURN_COOLDOWN_MS = 1500;
  const NEAR_COOLDOWN_MS = 9000;
  const BURST_WINDOW_MS = 1200;
  const BURST_COUNT = 12;
  const TYPING_COOLDOWN_MS = 6000;
  const SAY_MS = 2400;
  const HINT_MS = 14000;
  const KEY_LIT_MS = 200;
  const IDLE_HIDE_MS = 2000;
  const TEXT_MAX = 24;

  const NEAR_CANDIDATES = ['被吓一跳', '点击回应-害羞惊讶', '害羞惊讶', '点击回应-开心跃动', '开心跃动'];
  const TYPE_CANDIDATES = ['原地敲击桌面互动', '写代码', '轻快记录', '小幅度原地360度旋转展示'];

  /** 键位条布局：32 键（三行，笔记本式） */
  const KEY_ROWS = [
    ['Q', 'W', 'E', 'R', 'T', 'Y', 'U', 'I', 'O', 'P', '[', ']'],
    ['A', 'S', 'D', 'F', 'G', 'H', 'J', 'K', 'L', ';', "'"],
    ['Z', 'X', 'C', 'V', 'B', 'N', 'M', ',', '.'],
  ];

  /** macOS 虚拟键号 → 键位条上的标号（标号取字符本身；键号不是输入内容） */
  const CODE_TO_LABEL = {
    0: 'A', 1: 'S', 2: 'D', 3: 'F', 4: 'H', 5: 'G', 6: 'Z', 7: 'X', 8: 'C', 9: 'V',
    11: 'B', 12: 'Q', 13: 'W', 14: 'E', 15: 'R', 16: 'Y', 17: 'T',
    18: '1', 19: '2', 20: '3', 21: '4', 22: '6', 23: '5', 25: '9', 26: '7', 28: '8', 29: '0',
    24: '=', 27: '-', 30: ']', 31: 'O', 32: 'U', 33: '[', 34: 'I', 35: 'P',
    37: 'L', 38: 'J', 39: "'", 40: 'K', 41: ';', 43: ',', 44: '/', 46: 'M', 47: '.',
    50: '`', 42: '\\',
  };

  const CSS = `
.pet-link-say{position:absolute;left:50%;transform:translateX(-50%);bottom:calc(100% - var(--pet-size,462px) * 0.108);width:max-content;max-width:100%;box-sizing:content-box;padding:6px 10px;border-radius:10px;background:rgba(255,255,255,.94);color:#2b2b2b;font-size:calc(var(--pet-size,462px) * .036);line-height:1.5;z-index:4;pointer-events:none;box-shadow:0 2px 8px rgba(0,0,0,.14);white-space:nowrap;transition:opacity .22s ease}
.pet-link-say::after{content:'';position:absolute;left:50%;bottom:-6px;transform:translateX(-50%);border:6px solid transparent;border-top-color:rgba(255,255,255,.94);border-bottom:none}
.pet-link-hint{position:absolute;left:50%;transform:translateX(-50%);top:2px;width:max-content;max-width:calc(var(--pet-size,462px) * 2.4);box-sizing:border-box;padding:8px 10px;border-radius:10px;background:rgba(38,42,56,.92);color:#f4f6ff;font-size:calc(var(--pet-size,462px) * .033);line-height:1.55;z-index:5;pointer-events:none;white-space:normal;box-shadow:0 2px 10px rgba(0,0,0,.28);transition:opacity .25s ease}
.pet-link-pop{position:absolute;left:50%;top:10%;z-index:4;pointer-events:none;color:#4a6bd8;font-size:calc(var(--pet-size,462px) * .045);font-weight:600;animation:pet-link-pop-fly 620ms ease-out forwards}
@keyframes pet-link-pop-fly{0%{opacity:0;transform:translate(-50%,0) scale(.85)}25%{opacity:1;transform:translate(-50%,-8px) scale(1)}100%{opacity:0;transform:translate(-50%,-34px) scale(1)}}

/* ---- 键鼠 HUD：贴在宠物脚下，平时完全隐藏，有输入才浮出来 ---- */
.pet-link-hud{position:absolute;left:50%;bottom:calc(var(--pet-size,462px) * .012);transform:translateX(-50%) translateY(6px);z-index:3;pointer-events:none;opacity:0;transition:opacity .25s ease,transform .25s ease;display:flex;flex-direction:column;align-items:center;gap:calc(var(--pet-size,462px) * .008)}
.pet-link-hud.on{opacity:1;transform:translateX(-50%) translateY(0)}
.pet-link-hud .pl-text{order:1;min-width:calc(var(--pet-size,462px) * .18);max-width:calc(var(--pet-size,462px) * .86);padding:calc(var(--pet-size,462px) * .008) calc(var(--pet-size,462px) * .016);border-radius:999px;background:rgba(255,255,255,.95);color:#1f2330;font-family:'PingFang SC','Hiragino Sans GB','Heiti SC','Microsoft YaHei',system-ui,-apple-system,sans-serif;font-size:calc(var(--pet-size,462px) * .038);line-height:1.35;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;box-shadow:0 2px 10px rgba(0,0,0,.16);direction:ltr;text-align:center}
.pet-link-hud .pl-text:empty{display:none}
.pet-link-hud .pl-row{order:2;display:flex;align-items:flex-end;gap:calc(var(--pet-size,462px) * .012)}
.pet-link-hud .pl-keys{display:flex;flex-direction:column;gap:calc(var(--pet-size,462px) * .005);padding:calc(var(--pet-size,462px) * .008);border-radius:calc(var(--pet-size,462px) * .016);background:rgba(30,34,44,.62);box-shadow:0 2px 10px rgba(0,0,0,.22)}
.pet-link-hud .pl-krow{display:flex;gap:calc(var(--pet-size,462px) * .005)}
.pet-link-hud .pl-key{width:calc(var(--pet-size,462px) * .044);height:calc(var(--pet-size,462px) * .044);border-radius:calc(var(--pet-size,462px) * .008);background:rgba(255,255,255,.16);color:rgba(255,255,255,.82);font-family:'SF Mono',Menlo,monospace;font-size:calc(var(--pet-size,462px) * .026);line-height:calc(var(--pet-size,462px) * .044);text-align:center;transition:background .12s ease,color .12s ease,transform .12s ease}
.pet-link-hud .pl-key.lit{background:rgba(255,255,255,.94);color:#1a1d26;transform:translateY(1px)}
.pet-link-hud .pl-mouse{position:relative;width:calc(var(--pet-size,462px) * .092);height:calc(var(--pet-size,462px) * .092);border-radius:50%;background:rgba(30,34,44,.62);box-shadow:0 2px 10px rgba(0,0,0,.22);display:flex;align-items:center;justify-content:center;transition:background .16s ease,box-shadow .16s ease}
.pet-link-hud .pl-mouse .pl-arrow{font-size:calc(var(--pet-size,462px) * .05);color:rgba(255,255,255,.9);transition:transform .18s ease;transform-origin:50% 50%}
.pet-link-hud .pl-mouse.click-left{background:rgba(74,107,216,.92);box-shadow:0 0 0 2px rgba(255,255,255,.55)}
.pet-link-hud .pl-mouse.click-right{background:rgba(226,138,52,.92);box-shadow:0 0 0 2px rgba(255,255,255,.55)}
.pet-link-hud .pl-mouse .pl-btn{position:absolute;bottom:-2px;font-size:calc(var(--pet-size,462px) * .02);color:rgba(255,255,255,.65);font-family:'SF Mono',Menlo,monospace}
@media (prefers-reduced-motion: reduce){.pet-link-pop{animation-duration:200ms}.pet-link-hud{transition:none}}
`;

  const style = document.createElement('style');
  style.textContent = CSS;
  document.head.appendChild(style);

  const instances = [];
  const originalBuildDom = PetSprite.prototype.buildDom;
  PetSprite.prototype.buildDom = function patchedBuildDom() {
    const result = originalBuildDom.apply(this, arguments);
    if (!instances.includes(this)) instances.push(this);
    return result;
  };

  const alive = () => instances.filter((s) => s && s.el && s.el.isConnected);
  const rand = (arr) => arr[Math.floor(Math.random() * arr.length)];

  /** 这只宠物素材里真实存在的动作名（分类池 + 点击回应 + 事件池 + 待机） */
  function inventory(sprite) {
    if (sprite.__linkInv) return sprite.__linkInv;
    const a = sprite.animations || {};
    const names = new Set();
    for (const cat of a.categories || []) for (const n of cat.actions || []) names.add(n);
    for (const n of a.clicks || []) names.add(n);
    for (const pool of Object.values(a.events || {})) {
      if (Array.isArray(pool)) for (const n of pool) if (typeof n === 'string') names.add(n);
    }
    for (const n of a.idle || []) names.add(n);
    sprite.__linkInv = names;
    return names;
  }

  function chooseAnim(sprite, candidates) {
    const inv = inventory(sprite);
    for (const name of candidates) if (inv.has(name)) return name;
    return null;
  }

  function playSafely(sprite, name) {
    if (!name || !sprite || sprite.sleeping) return false;
    try {
      sprite.playOnce(name);
      return true;
    } catch {
      return false;
    }
  }

  function say(sprite, text) {
    try {
      let el = sprite.__linkSay;
      if (!el) {
        el = document.createElement('div');
        el.className = 'pet-link-say';
        sprite.el.appendChild(el);
        sprite.__linkSay = el;
      }
      el.textContent = text;
      el.style.opacity = '1';
      clearTimeout(sprite.__linkSayTimer);
      sprite.__linkSayTimer = setTimeout(() => {
        el.style.opacity = '0';
      }, SAY_MS);
    } catch {
      /* DOM 重建中：忽略 */
    }
  }

  /** 提示贴到每一只身上（不是只贴第一只窗口） */
  function showHintAll(text) {
    for (const sprite of alive()) {
      try {
        let el = sprite.__linkHint;
        if (!el) {
          el = document.createElement('div');
          el.className = 'pet-link-hint';
          sprite.el.appendChild(el);
          sprite.__linkHint = el;
        }
        el.textContent = text;
        el.style.opacity = '1';
        setTimeout(() => {
          el.style.opacity = '0';
        }, HINT_MS);
      } catch {
        /* 忽略 */
      }
    }
  }

  const POP_GLYPHS = ['·', '✦', '⌨', '▫', '⋆'];
  function pop(sprite) {
    try {
      const el = document.createElement('div');
      el.className = 'pet-link-pop';
      el.textContent = rand(POP_GLYPHS);
      el.style.marginLeft = Math.round((Math.random() - 0.5) * 40) + 'px';
      sprite.el.appendChild(el);
      setTimeout(() => el.remove(), 700);
    } catch {
      /* 忽略 */
    }
  }

  // ---------------------------------------------------------------- 键鼠 HUD
  /** 只为这一只建 HUD（每只窗口各一份 DOM，互不影响） */
  function hud(sprite) {
    if (sprite.__linkHud) return sprite.__linkHud;
    const root = document.createElement('div');
    root.className = 'pet-link-hud';

    const text = document.createElement('div');
    text.className = 'pl-text';

    const row = document.createElement('div');
    row.className = 'pl-row';

    const keys = document.createElement('div');
    keys.className = 'pl-keys';
    const keyEls = new Map();
    for (const rowKeys of KEY_ROWS) {
      const rowEl = document.createElement('div');
      rowEl.className = 'pl-krow';
      for (const label of rowKeys) {
        const keyEl = document.createElement('div');
        keyEl.className = 'pl-key';
        keyEl.textContent = label;
        rowEl.appendChild(keyEl);
        keyEls.set(label, keyEl);
      }
      keys.appendChild(rowEl);
    }

    const mouse = document.createElement('div');
    mouse.className = 'pl-mouse';
    const arrow = document.createElement('div');
    arrow.className = 'pl-arrow';
    arrow.textContent = '➤';
    const btnLabel = document.createElement('div');
    btnLabel.className = 'pl-btn';
    mouse.appendChild(arrow);
    mouse.appendChild(btnLabel);

    row.appendChild(keys);
    row.appendChild(mouse);
    root.appendChild(text);
    root.appendChild(row);
    sprite.el.appendChild(root);

    sprite.__linkHud = { root, text, keyEls, mouse, arrow, btnLabel, chars: [], hideTimer: null, lastAngle: 135 };
    return sprite.__linkHud;
  }

  /** 有输入就浮出来；停手 2 秒淡出（默认开着但不显示、不占地方） */
  function touchHud(sprite) {
    const h = hud(sprite);
    h.root.classList.add('on');
    clearTimeout(h.hideTimer);
    h.hideTimer = setTimeout(() => {
      h.root.classList.remove('on');
    }, IDLE_HIDE_MS);
  }

  function appendText(sprite, text, mode) {
    const h = hud(sprite);
    if (mode === 'snap') {
      // 拼音上屏：字母被汉字替换，用快照覆盖，之前推的字母作废
      h.chars = Array.from(text).slice(-TEXT_MAX);
    } else {
      for (const ch of Array.from(text)) h.chars.push(ch);
      if (h.chars.length > TEXT_MAX) h.chars = h.chars.slice(-TEXT_MAX);
    }
    h.text.textContent = h.chars.join('');
  }

  function lightKey(sprite, label) {
    if (!label) return;
    const h = hud(sprite);
    const el = h.keyEls.get(label) || h.keyEls.get(label.toUpperCase());
    if (!el) return;
    el.classList.add('lit');
    clearTimeout(el.__litTimer);
    el.__litTimer = setTimeout(() => el.classList.remove('lit'), KEY_LIT_MS);
  }

  function setArrow(sprite, dx, dy) {
    const h = hud(sprite);
    // ➤ 默认指向右：角度按光标方位转
    const angle = (Math.atan2(dy, dx) * 180) / Math.PI;
    h.lastAngle = angle;
    h.arrow.style.transform = 'rotate(' + Math.round(angle) + 'deg)';
  }

  function flashClick(sprite, button) {
    const h = hud(sprite);
    h.mouse.classList.add(button === 'right' ? 'click-right' : 'click-left');
    h.btnLabel.textContent = button === 'right' ? 'R' : 'L';
    clearTimeout(h.__clickTimer);
    h.__clickTimer = setTimeout(() => {
      h.mouse.classList.remove('click-left', 'click-right');
      h.btnLabel.textContent = '';
    }, 220);
  }

  // ---------------------------------------------------------------- 开关（每只独立）
  const bridge = window.petBridge;
  const enabledOf = (sprite) => sprite.__linkEnabled !== false;
  let textMode = 'pending'; // 'ax'（能读中文）| 'keys'（只有拉丁）| 'pending'

  function applyEnabled(sprite, enabled) {
    sprite.__linkEnabled = enabled !== false;
    if (!sprite.__linkEnabled) {
      // 关掉：立刻收起所有条、清掉缓冲（这只不再显示任何东西）
      const h = sprite.__linkHud;
      if (h) {
        h.root.classList.remove('on');
        h.chars = [];
        h.text.textContent = '';
      }
      ['__linkSay', '__linkHint'].forEach((name) => {
        const el = sprite[name];
        if (el) el.style.opacity = '0';
      });
    }
  }

  function askEnabled(sprite) {
    if (!bridge || typeof bridge.linkGet !== 'function') {
      sprite.__linkEnabled = true;
      return;
    }
    bridge
      .linkGet(sprite.pet && sprite.pet.id)
      .then((res) => applyEnabled(sprite, res && res.enabled))
      .catch(() => {
        sprite.__linkEnabled = true;
      });
  }

  // 菜单项：文案跟着这一只自己的状态走
  window.__dshLinkMenuEntry = function entryForCurrentSprite() {
    const sprite = instances[instances.length - 1];
    const on = sprite ? enabledOf(sprite) : true;
    return { label: on ? '键鼠互动：开（点它关掉）' : '键鼠互动：关（点它打开）', action: 'link-toggle' };
  };

  const originalMenuAction = PetSprite.prototype.onMenuAction;
  PetSprite.prototype.onMenuAction = function patchedMenuAction(leaf, keepFacing, fromHost) {
    if (leaf && leaf.action === 'link-toggle') {
      this.closeMenu();
      const next = !enabledOf(this);
      applyEnabled(this, next);
      if (bridge && typeof bridge.linkSet === 'function') {
        bridge.linkSet({ id: this.pet && this.pet.id, enabled: next }).catch(() => {});
      }
      say(this, next ? '键鼠互动开了' : '键鼠互动关了');
      return;
    }
    return originalMenuAction.call(this, leaf, keepFacing, fromHost);
  };

  // ---------------------------------------------------------------- 鼠标
  let lastTurnAt = 0;
  const lastFacing = new WeakMap();
  const nearState = new WeakMap();

  function onPointer(payload) {
    if (!payload) return;
    const now = Date.now();
    for (const sprite of alive()) {
      if (!enabledOf(sprite)) continue;
      setArrow(sprite, payload.dx || 0, payload.dy || 0);
      const prevFacing = lastFacing.get(sprite);
      if (payload.facing && payload.facing !== prevFacing) {
        lastFacing.set(sprite, payload.facing);
        if (prevFacing && now - lastTurnAt > TURN_COOLDOWN_MS) {
          const turnPool = (sprite.animations && sprite.animations.turn) || [];
          if (playSafely(sprite, turnPool[0])) lastTurnAt = now;
        }
      }
      const wasNear = nearState.get(sprite) === true;
      const isNear = payload.near === true;
      nearState.set(sprite, isNear);
      if (isNear && !wasNear && now - (sprite.__linkNearAt || 0) > NEAR_COOLDOWN_MS) {
        sprite.__linkNearAt = now;
        say(sprite, rand(['主人？', '在呢在呢', '你靠这么近干嘛', '嗯？']));
        playSafely(sprite, chooseAnim(sprite, NEAR_CANDIDATES));
      }
    }
  }

  function onClick(payload) {
    const button = (payload && payload.button) === 'right' ? 'right' : 'left';
    for (const sprite of alive()) {
      if (!enabledOf(sprite)) continue;
      flashClick(sprite, button);
      touchHud(sprite);
    }
  }

  // ---------------------------------------------------------------- 键盘
  const keyTimes = [];
  let lastTypingAt = 0;

  function reactToTyping(now) {
    for (const sprite of alive()) {
      if (!enabledOf(sprite)) continue;
      pop(sprite);
      touchHud(sprite);
      if (keyTimes.length >= BURST_COUNT && now - lastTypingAt > TYPING_COOLDOWN_MS) {
        lastTypingAt = now;
        say(sprite, rand(['敲得可真快', '主人好忙', '我在看着你打字']));
        playSafely(sprite, chooseAnim(sprite, TYPE_CANDIDATES));
      }
    }
  }

  function onKey(payload) {
    const now = (payload && payload.at) || Date.now();
    keyTimes.push(now);
    while (keyTimes.length && now - keyTimes[0] > BURST_WINDOW_MS) keyTimes.shift();
    const label = CODE_TO_LABEL[payload && payload.code];
    for (const sprite of alive()) {
      if (!enabledOf(sprite)) continue;
      lightKey(sprite, label);
    }
    reactToTyping(now);
  }

  /**
   * 中文/拉丁文本：以「实际收到哪种数据」为准，而不是先验猜授权状态。
   * 收到 textwatch 的增量（能含中文）就切到 ax 模式，之后不再吃 keywatch 的逐字字符；
   * 只有 keywatch 字符时就是 keys 模式（拉丁字母）。两边不会同时拼进同一条文本。
   */
  function onText(payload) {
    if (!payload || !payload.text) return;
    textMode = 'ax';
    for (const sprite of alive()) {
      if (!enabledOf(sprite)) continue;
      if (payload.mode !== 'snap') {
        // 去重：AX 的增量常常就是刚才逐字收到的拉丁字符，已经在尾巴上就不再追加一遍
        const h = hud(sprite);
        const tail = h.chars.join('');
        if (tail.endsWith(payload.text)) {
          touchHud(sprite);
          continue;
        }
      }
      appendText(sprite, payload.text, payload.mode);
      touchHud(sprite);
    }
  }

  function onChar(payload) {
    if (!payload || !payload.text) return;
    if (textMode === 'ax') return; // 已经在读焦点输入框（含中文），逐字字符不再重复显示
    for (const sprite of alive()) {
      if (!enabledOf(sprite)) continue;
      appendText(sprite, payload.text, 'append');
      touchHud(sprite);
    }
  }

  // ---------------------------------------------------------------- 接线
  if (bridge && typeof bridge.onPointer === 'function') bridge.onPointer(onPointer);
  if (bridge && typeof bridge.onKey === 'function') bridge.onKey(onKey);
  if (bridge && typeof bridge.onText === 'function') bridge.onText(onText);
  if (bridge && typeof bridge.onChar === 'function') bridge.onChar(onChar);
  if (bridge && typeof bridge.onClick === 'function') bridge.onClick(onClick);
  if (bridge && typeof bridge.onLinkState === 'function') {
    bridge.onLinkState((payload) => {
      if (!payload || !payload.id) return;
      for (const sprite of alive()) {
        if (sprite.pet && sprite.pet.id === payload.id) applyEnabled(sprite, payload.enabled);
      }
    });
  }
  if (bridge && typeof bridge.onPetHit !== 'function') {
    /* 无关：保留 0.1.1 的判定，不碰 */
  }

  const HINT_MSG = {
    'key-denied':
      '打字联动未启用：系统设置 → 隐私与安全性 → 输入监控 → 勾选「DSH AI Pets 0.1.2」（找不到就先点一下桌宠）。鼠标联动照常。',
    'tap-failed': '按键监听被拒绝（tap-failed）：在「输入监控」重新勾选「DSH AI Pets 0.1.2」后重开应用。',
    'missing-helper': '键盘联动缺少 keywatch（构建不完整）；鼠标联动正常。',
    exited: '键盘监听进程退出，重开应用可恢复；鼠标联动正常。',
    stopped: '键盘监听被系统停止，重开应用并在「输入监控」确认勾选；鼠标联动正常。',
    'text-denied':
      '中文显示未启用：系统设置 → 隐私与安全性 → 辅助功能 → 勾选「Electron」（或「DSH AI Pets 0.1.2」）。现在文字条只能显示拉丁字母；鼠标与键位条照常。',
    'text-stopped': '中文读取被系统停止：在「辅助功能」重新勾选后重开应用；现在只能显示拉丁字母。',
  };

  const hinted = new Set();
  function hintOnce(key) {
    const text = HINT_MSG[key];
    if (!text || hinted.has(key)) return;
    hinted.add(key);
    if (alive().length) showHintAll(text);
    else setTimeout(() => showHintAll(text), 1500);
  }

  function applyStatus(status) {
    if (!status) return;
    console.log(
      '[dsh-pet-link] 键盘状态 ' + status.keyboard + ' / 文字状态 ' + status.text,
    );
    // 文本来源二选一：辅助功能授权 → textwatch（含中文）；否则 → keywatch 的拉丁字符
    if (status.text === 'granted') textMode = 'ax';
    else if (status.text === 'denied' || status.text === 'stopped' || status.text === 'exited' || status.text === 'missing-helper') {
      textMode = 'keys';
    }
    if (status.keyboard === 'pending' || status.keyboard === 'denied') hintOnce('key-denied');
    else if (status.keyboard === 'tap-failed') hintOnce('tap-failed');
    else if (status.keyboard === 'missing-helper') hintOnce('missing-helper');
    else if (status.keyboard === 'exited') hintOnce('exited');
    else if (status.keyboard === 'stopped') hintOnce('stopped');

    if (status.text === 'denied') hintOnce('text-denied');
    else if (status.text === 'stopped') hintOnce('text-stopped');

    // 每只按自己的开关初始化一次
    for (const sprite of alive()) if (sprite.__linkEnabled === undefined) askEnabled(sprite);
  }

  if (bridge && typeof bridge.inputStatus === 'function') {
    bridge.inputStatus().then(applyStatus).catch(() => {});
  }
  if (bridge && typeof bridge.onInputStatus === 'function') bridge.onInputStatus(applyStatus);

  // 0.1.1 起就有的行为：没拿到状态也要让开关就位（默认开）
  setTimeout(() => {
    for (const sprite of alive()) if (sprite.__linkEnabled === undefined) askEnabled(sprite);
  }, 1200);

  console.log('[dsh-pet-link] 联动渲染端已就绪（已登记 ' + instances.length + ' 只）');
  window.__dshPetLink = { alive, chooseAnim, inventory, hud };
})();
