# 联动补丁（DSH AI Pets 0.1.2）

给上游桌宠运行时 [dsh-pet](https://github.com/PC2005-cloud/dsh-pet) 加「鼠标 + 键盘 + 中文文字同步」，
不动它的任何既有判定（点击穿透、拖拽抛掷、窗口跟随、动作链全部原样）。
形象一律沿用现成 webm 素材，不画图、不生图、不造素材里没有的动作。

这一目录是 **macOS 独立版 `DSH AI Pets 0.1.2.app`** 的构建工程：仓库根目录的 `packs/`、`dist/`、`lib/`
是插件本体，`macos-app/` 只负责「把运行时和素材拼成一个双击就能跑的 .app，并加上键鼠联动」这一段。
插件本体的安装方式没变，见根目录 README。

## 怎么重建

先自备原料：`DSH-AI-Pets-0.1.0-arm64.dmg`（Release 里的 0.1.0 成品），放到 `macos-app/build/`。
没有它就没有可解的运行时与 Electron，脚本会直接停下报缺料，不会去联网下载。

```bash
cd macos-app
node scripts/build-app.mjs            # 从 build/DSH-AI-Pets-0.1.0-arm64.dmg 解原料 → 打补丁 → 出 .app
node scripts/build-app.mjs --install  # 再装到 /Applications/DSH AI Pets.app（旧的先归档到 archive/）
node scripts/build-app.mjs --dmg      # 再压一个 DSH-AI-Pets-0.1.2-arm64.dmg
node scripts/build-app.mjs --rebuild  # 丢掉 work/raw 缓存，强制从 dmg 重新解
```

产物：`macos-app/build/DSH AI Pets 0.1.2.app`（Bundle id 仍是 `com.dsh-ai-pets.app.v011`——
改 id 会让已经勾过的系统授权失效，要重勾一次，所以不改）。
原料缓存落在 `macos-app/work/raw`（约 800MB），`build/`、`work/`、`archive/` 都已进 `.gitignore`，
原 dmg 只读挂载、不改一字。

## 这一版改了什么

| 文件 | 类型 | 作用 |
| --- | --- | --- |
| `patches/runtime/electron-helper/main/pet-link.js` | 新增 | 主进程：80ms 轮询光标方位/距离；拉起 keywatch（按键+点击）与 textwatch（文字增量）；`pet:input-status` 回报两处授权；每只的开关状态落盘 `userData/pet-link.json` |
| `patches/runtime/electron-helper/sprite/link.js` | 新增 | 渲染端：键位条（32 键，按下高亮 200ms）、文本条（最近 24 字符，停手 2 秒淡出）、鼠标方位箭头 + 左右键短闪；换边转向、靠近冒泡、连打动作；「键鼠互动」开关挂进每一只自己的右键菜单 |
| `patches/runtime/electron-helper/bin/keywatch.swift` | 新增 | CGEventTap（listenOnly）：`KEY <键号> <修饰位>`、`CHAR <字符>`、`CLICK <0\|1>`；不拦截事件；未授权打印 `PERM denied` 后退出 |
| `patches/runtime/electron-helper/bin/textwatch.swift` | 新增 | AX 读焦点输入框：120ms 读光标，位置变了才读内容取增量，`TEXT <新增>` / `SNAP <光标前 24 字符>`；密码框整段跳过；未授权打印 `PERM denied` 后退出 |
| `patches/runtime/electron-helper/main/pet-link-selftest.js` | 新增 | `DSH_PET_LINK_SELFTEST=1` 时合成一轮键鼠+文字事件；`DSH_PET_LINK_SELFTEST_TOGGLE=<id>` 把某只关掉，用来验证每只独立 |
| `patches/edits.mjs` | 新增 | 对上游 6 处定点插入（main.js ×2、preload.js ×2、index.html ×1、sprite/menu.js ×1），带命中次数校验 |
| `scripts/build-app.mjs` | 新增 | 从 0.1.0 dmg 解原料 → 覆盖补丁文件 → 应用定点编辑 → 编译两个 swift 小工具 → 写 Info.plist 与启动器 → 可选安装/打包 |

上游文件本身**一行未删**，只在六处插入带 `[dsh-ai-pets 0.1.x]` 注释的代码块。
0.1.2 的两条编辑挂在 0.1.1 已插入的文本之后，两版可以叠着打，互不覆盖。
`edits.mjs` 每处编辑都校验命中次数，上游版本一变就对不上、构建直接失败——不会静默打歪。

## 文字是怎么拿到中文的

键盘事件里没有汉字：拼音输入时系统层面只有 `n i h a o` 的按键，上屏的「你好」是输入法
直接写进输入框的。所以两条流分工：

| 来源 | 拿到什么 | 前提 |
| --- | --- | --- |
| `keywatch` | 物理键号（点亮键位条）、拉丁字母/数字/符号 | 输入监控 |
| `textwatch` | 光标处新增的字符（含中文）、拼音上屏时的替换 | 辅助功能 |

渲染端按「实际收到哪种数据」切换，不靠猜授权：收到 `textwatch` 的增量就切到 AX 模式，
之后不再吃逐字字符；AX 那份增量如果正好等于已经显示的尾巴，就不重复追加。
所以同一段字符不会显示两遍。

## 反应落在哪些动作上

一律取「这一只自己素材里真实存在的名字」（渲染端用 `sprite.animations` 现算库存后按优先级挑）：

| 触发 | 动作来源 | 四只实测命中 |
| --- | --- | --- |
| 光标换到另一侧 | `animations.turn[0]`，播完上游自己翻朝向 | 大肥鱼「东张西望」/ GPT「原地左转奔跑」/ Claude「待机呼吸休闲」/ Gemini「小幅度原地360度旋转展示」 |
| 光标进入 260px 圈 | `被吓一跳` → `点击回应-害羞惊讶` → … 取第一个存在的 | 四只都有「被吓一跳」 |
| 1.2s 内 ≥12 次按键 | `原地敲击桌面互动` → `写代码` → `轻快记录` | 四只都有「原地敲击桌面互动」 |
| 拖拽 | 上游原有「被鼠标拖拽悬空反馈」，未改 | 四只都有 |
| 打字/点击 | 键位条高亮、文本条、鼠标闪、小字符粒 | 不需要动作素材，纯 UI |

「趴在键盘上」这类姿势做不到：素材是拍死的 webm，改不了姿势。用「宠物 + 键位条 + 文本条」
表达同样的意思，也没有为它重画素材。

## 两处授权（都必须用户自己勾，程序只报告缺哪一步）

| 授权 | 系统设置路径 | 缺了会怎样 |
| --- | --- | --- |
| 输入监控 | 隐私与安全性 → 输入监控 | 真的按键/点击收不到：键位条不亮、没有打字反应；鼠标方位仍照常 |
| 辅助功能 | 隐私与安全性 → 辅助功能 | 读不到输入框：中文不显示，文本条只剩拉丁字母；其余照常 |

两个小工具都**只查询、请求一次、然后如实退出**，不重试弹窗、不代点设置、不绕过。
系统设置里它们显示为 **Electron**（小工具是包内子进程），也可能显示为「DSH AI Pets 0.1.2」。
macOS 26 起辅助功能并进了「隐私与安全性 → 设备控制和数据访问」，勾上后该页开关会一起显示为开。

> 注意：本包没有开发者签名（ad-hoc）。每次重建二进制，系统对旧授权的校验就对不上，
> 需要重新勾一次。想让授权长期稳定，得给 .app 做一次稳定的签名。

## 只落盘一样东西

`userData/pet-link.json`，内容只有 `{"main": true, "claude-pet": false, …}` 这种开关状态，
**不存任何文字**。字符只在内存里滚一个 24 字符的环形缓冲，不写日志、不落盘。

## 已知边界

- 光标轮询只按窗口几何算方位，宠物被拖到屏幕边缘时靠近判定会略偏内。
- 多只挨在一起同时进入 260px 圈时，会同时各自冒泡（「各自独立反应」的应有表现）。
- 键位条只覆盖 32 个键位（字母/数字/常用符号）；功能键、方向键不点亮。
- textwatch 读到的是「焦点控件内容的变化」，不是输入法内部状态：极少数应用不暴露 AXValue
  （如部分 Electron 富文本）时中文取不到，会保持拉丁字母。
- keywatch / textwatch 依赖 swiftc 编译，构建机需要 Xcode Command Line Tools。
- 成品 .app / .dmg 不入库：0.1.2 的 .app 约 1GB，dmg 665MB，仓库只放源码与脚本。

## 署名与许可

素材与运行时来自 `PC2005-cloud/dsh-pet`，**未经授权不得商用**；二创在公开渠道必须署名上游。
详见根目录 [NOTICE.md](../NOTICE.md)。
