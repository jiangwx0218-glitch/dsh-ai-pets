/**
 * 对上游 dsh-pet 运行时的定点编辑规格。
 *
 * 只做「插入」，不改上游任何一行原有逻辑：每条 find 都是上游原文件的完整一行/一段，
 * replace 是它 + 我们追加的部分。expect 用来核对命中次数，对不上就直接构建失败，
 * 免得上游版本一变就悄悄少打一个补丁。
 *
 * 每处改动都以 `[dsh-ai-pets 0.1.x]` 注释打头，方便日后 grep 出全部落脚点。
 * 0.1.2 的两条（preload 扩展、右键菜单项）都挂在 0.1.1 已插入的文本之后，
 * 所以两条补丁可以叠着打，互不覆盖。
 */
export const EDITS = [
  {
    file: 'runtime/electron-helper/main.js',
    why: '主进程引入联动模块',
    find: "const { dshHomeDir, resolveUserDataDir } = require('./main/user-data.js');",
    replace: [
      "const { dshHomeDir, resolveUserDataDir } = require('./main/user-data.js');",
      '// [dsh-ai-pets 0.1.1] 鼠标/键盘联动（本包增量，不属于上游 dsh-pet）',
      "const { startPetLink } = require('./main/pet-link.js');",
    ].join('\n'),
    expect: 1,
  },
  {
    file: 'runtime/electron-helper/main.js',
    why: '窗口与 IPC 就绪后启动联动（光标轮询 + keywatch + textwatch）',
    find: '  registerIpc({ ipcMain, petWindows, shell, openTarget: OPEN_TARGET, petRoute: PET_ROUTE });',
    replace: [
      '  registerIpc({ ipcMain, petWindows, shell, openTarget: OPEN_TARGET, petRoute: PET_ROUTE });',
      '  // [dsh-ai-pets 0.1.1] 启动联动：光标方位轮询 + keywatch 键盘监听；键盘未授权只降级，不绕过',
      '  // [dsh-ai-pets 0.1.2] 同时拉起 textwatch（读焦点输入框增量，拿中文）与每只的开关状态',
      '  const petLink = startPetLink({ screen, petWindows, ipcMain });',
      "  if (process.env.DSH_PET_LINK_SELFTEST === '1') {",
      "    require('./main/pet-link-selftest.js')({ petWindows, petLink });",
      '  }',
    ].join('\n'),
    expect: 1,
  },
  {
    file: 'runtime/electron-helper/preload.js',
    why: '把联动事件暴露给渲染端',
    find: [
      '  onDisplays(cb) {',
      "    ipcRenderer.on('pet:displays', (e, geo) => cb(geo));",
      '  },',
      '});',
    ].join('\n'),
    replace: [
      '  onDisplays(cb) {',
      "    ipcRenderer.on('pet:displays', (e, geo) => cb(geo));",
      '  },',
      '  // [dsh-ai-pets 0.1.1] 联动：光标方位 / 按键节拍 / 键盘授权状态',
      '  onPointer(cb) {',
      "    ipcRenderer.on('pet:pointer', (e, payload) => cb(payload));",
      '  },',
      '  onKey(cb) {',
      "    ipcRenderer.on('pet:key', (e, payload) => cb(payload));",
      '  },',
      '  onInputStatus(cb) {',
      "    ipcRenderer.on('pet:input-status', (e, status) => cb(status));",
      '  },',
      '  inputStatus() {',
      "    return ipcRenderer.invoke('pet:input-status');",
      '  },',
      '});',
    ].join('\n'),
    expect: 1,
  },
  {
    file: 'runtime/electron-helper/index.html',
    why: '加载联动渲染端脚本（须在 sprite/init.js 之后）',
    find: '    <script src="./renderer.js"></script>',
    replace: [
      '    <!-- [dsh-ai-pets 0.1.1] 联动渲染端：依赖 PetSprite.prototype（sprite/* 全部加载完之后） -->',
      '    <script src="./sprite/link.js"></script>',
      '    <script src="./renderer.js"></script>',
    ].join('\n'),
    expect: 1,
  },
  {
    file: 'runtime/electron-helper/preload.js',
    why: '[0.1.2] 文字流 / 鼠标点击 / 每只开关 的桥',
    // 挂在 0.1.1 已插入的尾巴之后：find 的是 0.1.1 那段文本的结尾
    find: [
      '  inputStatus() {',
      "    return ipcRenderer.invoke('pet:input-status');",
      '  },',
      '});',
    ].join('\n'),
    replace: [
      '  inputStatus() {',
      "    return ipcRenderer.invoke('pet:input-status');",
      '  },',
      '  // [dsh-ai-pets 0.1.2] 文字（中文拼音上屏）与鼠标点击；字符只在内存里滚，不落盘',
      '  onText(cb) {',
      "    ipcRenderer.on('pet:text', (e, payload) => cb(payload));",
      '  },',
      '  onChar(cb) {',
      "    ipcRenderer.on('pet:char', (e, payload) => cb(payload));",
      '  },',
      '  onClick(cb) {',
      "    ipcRenderer.on('pet:click', (e, payload) => cb(payload));",
      '  },',
      '  // [dsh-ai-pets 0.1.2] 每只宠物自己的「键鼠互动」开关（落盘 userData/pet-link.json）',
      '  linkGet(petId) {',
      "    return ipcRenderer.invoke('pet:link-get', petId);",
      '  },',
      '  linkSet(payload) {',
      "    return ipcRenderer.invoke('pet:link-set', payload);",
      '  },',
      '  onLinkState(cb) {',
      "    ipcRenderer.on('pet:link-state', (e, payload) => cb(payload));",
      '  },',
      '});',
    ].join('\n'),
    expect: 1,
  },
  {
    file: 'runtime/electron-helper/sprite/menu.js',
    why: '[0.1.2] 右键菜单里加「键鼠互动」开关（每只自己一份，文案跟状态走）',
    find: "      { label: '对话', action: 'chat', hint: S.CHAT_HOTKEY_HINT },",
    replace: [
      "      { label: '对话', action: 'chat', hint: S.CHAT_HOTKEY_HINT },",
      '      // [dsh-ai-pets 0.1.2] 键鼠互动开关：入口由渲染端补丁（sprite/link.js）提供，',
      '      // 没有装那层补丁时整项不出现，上游行为不受影响。',
      '      ...(typeof window !== "undefined" && window.__dshLinkMenuEntry ? [window.__dshLinkMenuEntry()] : []),',
    ].join('\n'),
    expect: 1,
  },
];
