#!/usr/bin/env node
/**
 * 把 DSH AI Pets 0.1.0 的成品 dmg 当原料，重放「鼠标 + 键盘 + 中文文字联动」补丁，产出 0.1.2。
 *
 *   node scripts/build-app.mjs           # 只组装 .app
 *   node scripts/build-app.mjs --dmg     # 组装后再打 dmg
 *   node scripts/build-app.mjs --rebuild # 丢掉 work/ 原料缓存，重新从 dmg 解一遍
 *   node scripts/build-app.mjs --install # 组装后装到 /Applications（旧的先归档到 archive/）
 *
 * 为什么从 dmg 拿原料：当初打包用的 ~/.dsh/profiles/desktop/node_modules/dsh-pet 和
 * ~/.dsh/electron/Electron.app 已被清掉，只有 dmg 里还完整留着运行时（dsh-pet）与
 * Electron 276MB。全程离线，不装依赖、不下载。
 *
 * 改动全部以源码形式放在 patches/ 下：
 *   patches/runtime/**   覆盖进 dsh-pet 包的新文件（pet-link.js、sprite/link.js、keywatch.swift、
 *                        textwatch.swift…）
 *   patches/edits.mjs    对上游现有文件的定点插入（带命中次数校验，对不上就构建失败）
 * 别人（和下次的自己）跑一遍这个脚本就能重建出同一份带联动的 .app。
 */
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync, chmodSync } from 'node:fs'
import { dirname, join, resolve, relative } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const PROJECT = resolve(HERE, '..')
const WORKSPACE = resolve(PROJECT, '..')
// 本脚本既能在独立工程里跑（同级有 dsh-ai-pets/ 插件目录），也能在本仓库里跑
// （本目录就是插件仓库，packs/ 在仓库根）。两种布局都认。
const PLUGIN = existsSync(join(WORKSPACE, 'dsh-ai-pets')) ? join(WORKSPACE, 'dsh-ai-pets') : WORKSPACE
const OUT = join(PROJECT, 'build')
const WORK = join(PROJECT, 'work')
const RAW = join(WORK, 'raw')
const MNT = join(WORK, 'dmg')
const PATCHES = join(PROJECT, 'patches')

const SRC_DMG = join(OUT, 'DSH-AI-Pets-0.1.0-arm64.dmg')
const APP_NAME = 'DSH AI Pets 0.1.2'
const APP = join(OUT, APP_NAME + '.app')
const BUNDLE_ID = 'com.dsh-ai-pets.app.v011'
const VERSION = '0.1.2'
const PET_DIR_IN_APP = 'Contents/Resources/app/node_modules/dsh-pet'

const log = (m) => console.log('[build] ' + m)
const die = (m) => {
  console.error('[build] 失败：' + m)
  process.exit(1)
}
const run = (cmd, args, opts = {}) => {
  const r = spawnSync(cmd, args, { stdio: 'inherit', ...opts })
  if (r.status !== 0) die(`${cmd} 退出码 ${r.status}`)
}
const du = (p) => {
  const r = spawnSync('du', ['-sh', p], { encoding: 'utf8' })
  return (r.stdout || '').trim().split('\t')[0] || '?'
}

// ---------------------------------------------------------------- 0. 原料
if (process.argv.includes('--rebuild')) {
  log('清空 work/ 原料缓存')
  rmSync(WORK, { recursive: true, force: true })
}
mkdirSync(WORK, { recursive: true })

const rawReady = () => existsSync(join(RAW, 'Resources/app/node_modules/dsh-pet/runtime/electron-helper/main.js'))
if (!rawReady()) {
  if (!existsSync(SRC_DMG)) die('缺少原料 dmg：' + SRC_DMG)
  log('挂载 dmg（只读）…')
  rmSync(MNT, { recursive: true, force: true })
  mkdirSync(MNT, { recursive: true })
  run('hdiutil', ['attach', '-readonly', '-nobrowse', '-mountpoint', MNT, SRC_DMG])
  const srcApp = join(MNT, 'DSH AI Pets.app')
  if (!existsSync(srcApp)) die('dmg 里没找到 DSH AI Pets.app')
  log('把 Resources（app / electron / home / icon）复制到 work/raw …')
  rmSync(RAW, { recursive: true, force: true })
  mkdirSync(join(RAW, 'Resources'), { recursive: true })
  // electron 里全是相对符号链接：必须 cp -R 保结构，不能用解引用的递归拷贝
  for (const item of ['app', 'electron', 'home']) {
    run('cp', ['-R', join(srcApp, 'Contents/Resources', item), join(RAW, 'Resources', item)])
  }
  run('cp', [join(srcApp, 'Contents/Resources/icon.icns'), join(RAW, 'Resources/icon.icns')])
  log('卸载 dmg')
  run('hdiutil', ['detach', MNT, '-quiet'])
} else {
  log('复用 work/raw 原料缓存（--rebuild 可强制重解）')
}

// ---------------------------------------------------------------- 1. 骨架
log('清空并重建 ' + relative(PROJECT, APP))
rmSync(APP, { recursive: true, force: true })
mkdirSync(join(APP, 'Contents/MacOS'), { recursive: true })
mkdirSync(join(APP, 'Contents/Resources'), { recursive: true })
for (const item of ['app', 'home']) {
  log('复制 ' + item + ' …')
  run('cp', ['-R', join(RAW, 'Resources', item), join(APP, 'Contents/Resources', item)])
}
log('复制 electron …')
run('cp', ['-R', join(RAW, 'Resources/electron'), join(APP, 'Contents/Resources/electron')])
run('cp', [join(RAW, 'Resources/icon.icns'), join(APP, 'Contents/Resources/icon.icns')])

const petRoot = join(APP, PET_DIR_IN_APP)

// ---------------------------------------------------------------- 2. 新文件覆盖
log('覆盖 patches/runtime 下的新增/改动文件…')
const copied = []
const walk = (dir) => {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) walk(p)
    else copied.push(p)
  }
}
walk(join(PATCHES, 'runtime'))
for (const src of copied) {
  const rel = relative(join(PATCHES, 'runtime'), src)
  const dst = join(petRoot, "runtime", rel)
  mkdirSync(dirname(dst), { recursive: true })
  cpSync(src, dst)
  log('  + ' + rel)
}

// ---------------------------------------------------------------- 3. 定点编辑
const { EDITS } = await import(pathToFileURL(join(PATCHES, 'edits.mjs')).href)
log('应用 ' + EDITS.length + ' 处定点编辑…')
for (const edit of EDITS) {
  const file = join(petRoot, edit.file)
  if (!existsSync(file)) die('找不到要编辑的文件：' + edit.file)
  const before = readFileSync(file, 'utf8')
  const hits = before.split(edit.find).length - 1
  if (hits !== edit.expect) {
    die(`${edit.file} 命中 ${hits} 次（期望 ${edit.expect}）：上游版本可能变了 — ${edit.why}`)
  }
  if (before.includes(edit.replace)) {
    log('  = 已打过，跳过：' + edit.why)
    continue
  }
  writeFileSync(file, before.replace(edit.find, edit.replace))
  log('  ✓ ' + edit.why)
}

// ---------------------------------------------------------------- 4. 两个 swift 小工具
// keywatch：CGEventTap 收按键与点击（输入监控）；textwatch：读焦点输入框增量（辅助功能）
log('编译 keywatch / textwatch（swiftc，离线）…')
const binDir = join(petRoot, 'runtime/electron-helper/bin')
for (const name of ['keywatch', 'textwatch']) {
  const sw = join(binDir, name + '.swift')
  const bin = join(binDir, name)
  if (!existsSync(sw)) die('缺少 ' + name + '.swift')
  run('swiftc', ['-O', '-o', bin, sw])
  chmodSync(bin, 0o755)
  log('  ' + name + ' ' + du(bin))
}

// ---------------------------------------------------------------- 5. Info.plist
log('写 Info.plist（' + VERSION + '）…')
writeFileSync(
  join(APP, 'Contents/Info.plist'),
  `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>${APP_NAME}</string>
  <key>CFBundleDisplayName</key><string>${APP_NAME}</string>
  <key>CFBundleIdentifier</key><string>${BUNDLE_ID}</string>
  <key>CFBundleVersion</key><string>${VERSION}</string>
  <key>CFBundleShortVersionString</key><string>${VERSION}</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleExecutable</key><string>launcher</string>
  <key>CFBundleIconFile</key><string>icon</string>
  <key>LSMinimumSystemVersion</key><string>11.0</string>
  <key>LSUIElement</key><true/>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSInputMonitoringUsageDescription</key><string>读取按键与鼠标点击，用来让桌宠显示键位并做反应；只显示最近的字，不写盘。</string>
  <key>NSAccessibilityUsageDescription</key><string>读取焦点输入框里新出现的字符，用来在桌宠旁边显示中文（拼音上屏只能这样拿到）；不记录、不落盘。</string>
</dict>
</plist>
`,
)

// ---------------------------------------------------------------- 6. 启动器
log('写启动器…')
const launcher = `#!/bin/sh
# DSH AI Pets ${VERSION} 启动器：dsh-pet standalone 跑在自带的 Electron（node 模式）里。
set -e
BUNDLE="$(cd "$(dirname "$0")/.." && pwd -P)"
APP_DIR="$BUNDLE/Resources/app"
ELECTRON="$BUNDLE/Resources/electron/Electron.app/Contents/MacOS/Electron"
SEED="$BUNDLE/Resources/home"

DSH_HOME="\${DSH_PET_HOME:-$HOME/Library/Application Support/dsh-ai-pets}"
mkdir -p "$DSH_HOME/dsh-pet"
if [ ! -d "$DSH_HOME/dsh-pet/pet" ]; then
  /bin/cp -R "$SEED/dsh-pet/pet" "$DSH_HOME/dsh-pet/pet"
fi

export DSH_HOME
export DSH_PET_ELECTRON_PATH="$ELECTRON"
cd "$APP_DIR"
exec env ELECTRON_RUN_AS_NODE=1 "$ELECTRON" "$APP_DIR/node_modules/dsh-pet/lib/standalone.js" "$@"
`
const launcherPath = join(APP, 'Contents/MacOS/launcher')
writeFileSync(launcherPath, launcher)
chmodSync(launcherPath, 0o755)

// ---------------------------------------------------------------- 7. 收尾
log(`.app 完成：${APP}（${du(APP)}）`)

// ---------------------------------------------------------------- 8. 安装（替换 /Applications 里的旧版）
if (process.argv.includes('--install')) {
  const target = '/Applications/DSH AI Pets.app'
  const archive = join(PROJECT, 'archive')
  mkdirSync(archive, { recursive: true })
  // 正在跑的进程不换掉：先把旧的请下来（只杀本应用，不动别的）
  spawnSync('pkill', ['-f', 'DSH AI Pets.app/Contents/MacOS/launcher'], { stdio: 'ignore' })
  spawnSync('pkill', ['-f', 'DSH AI Pets.app/Contents/Resources/electron'], { stdio: 'ignore' })
  if (existsSync(target)) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
    const keep = join(archive, 'DSH AI Pets 0.1.0 ' + stamp + '.app')
    log('归档现有 ' + target + ' → ' + relative(PROJECT, keep))
    run('ditto', [target, keep])
    // 归档完成后才删旧的安装副本（archive/ 里仍有一份，可回退）
    rmSync(target, { recursive: true, force: true })
  }
  log('安装到 ' + target + ' …')
  run('ditto', [APP, target])
  log('已安装：' + target + '（' + VERSION + '）')
}

if (process.argv.includes('--dmg')) {
  log('打包 dmg…')
  const dmg = join(OUT, `DSH-AI-Pets-${VERSION}-arm64.dmg`)
  rmSync(dmg, { force: true })
  const stage = join(WORK, 'dmg-stage')
  rmSync(stage, { recursive: true, force: true })
  mkdirSync(stage, { recursive: true })
  run('cp', ['-R', APP, join(stage, APP_NAME + '.app')])
  run('ln', ['-s', '/Applications', join(stage, 'Applications')])
  run('hdiutil', ['create', '-volname', APP_NAME, '-srcfolder', stage, '-ov', '-format', 'UDZO', dmg])
  rmSync(stage, { recursive: true, force: true })
  log(`dmg 完成：${dmg}（${du(dmg)}）`)
}

if (!existsSync(join(PLUGIN, 'packs'))) log('提示：没找到 ' + PLUGIN + '（不影响本次产物）')
log('全部完成')
