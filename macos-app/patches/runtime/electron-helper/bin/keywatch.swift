// keywatch —— 全系统按键与鼠标点击的最小监听器。
//
// 装一个 listenOnly 的 CGEventTap，每按一个键 / 每点一次鼠标就往 stdout 打一行。
// 不修改、不拦截事件（listenOnly 且回调返回 nil，事件照常发给前台应用）。
//
// 授权：macOS 的「输入监控」（Input Monitoring）是硬门槛。
//   - CGPreflightListenEventAccess() 只查询，不弹窗；
//   - 未授权时调用一次 CGRequestListenEventAccess() 让系统登记本进程（这一步是系统自己的
//     授权面板，不是我们替用户去点设置），然后轮询 60 秒等用户勾选；
//   - 仍未授权就打印 "PERM denied" 并退出（退出码 2），绝不绕过。
//
// stdout 协议（主进程 pet-link.js 逐行解析）：
//   PERM granted     已授权，接着会打印 READY 并开始送事件
//   PERM denied      用户未授权 / 超时
//   PERM tap-failed  已授权但 EventTap 建不起来（极少见，通常是系统临时拒绝）
//   PERM request     正在等用户勾选
//   READY            tap 已就绪
//   KEY <keycode> <flags>   有一次按键按下（keycode 是物理键号，flags 是修饰键位）
//   CHAR <字符>             这一次按键产生的可打印字符（跟随键盘布局；不可打印则不送）
//   CLICK <0|1>             左键 / 右键按下
//
// 关于字符：中文上屏不经过键盘事件（输入法直接把汉字写进输入框），所以这里只是拉丁字母/
// 数字/符号的来源；汉字由 textwatch.swift 从焦点输入框读增量。主进程按授权情况二选一，
// 不会同一段字符显示两遍。
//
// 编译：swiftc -O -o keywatch keywatch.swift
import Foundation
import CoreGraphics

/// 写一行到 stdout 并立刻刷出去（管道里不能攒着）
func emit(_ line: String) {
    FileHandle.standardOutput.write((line + "\n").data(using: .utf8)!)
    fflush(stdout)
}

/// 已授权则 true；否则请求一次并轮询最多 60 秒
func ensurePermission() -> Bool {
    if CGPreflightListenEventAccess() { return true }
    emit("PERM request")
    _ = CGRequestListenEventAccess() // 系统会弹「…想要监控输入」的面板
    for _ in 0..<30 {
        Thread.sleep(forTimeInterval: 2.0)
        if CGPreflightListenEventAccess() { return true }
    }
    return false
}

/// 换行/制表转空格：一行一条协议，不能带控制字符
func sanitize(_ s: String) -> String {
    var out = ""
    for ch in s {
        if ch == "\n" || ch == "\r" || ch == "\t" || ch == "\u{0}" { out.append(" ") } else { out.append(ch) }
    }
    return out
}

guard ensurePermission() else {
    emit("PERM denied")
    exit(2)
}
emit("PERM granted")

let keyDownMask = CGEventMask(1 << CGEventType.keyDown.rawValue)
let leftDownMask = CGEventMask(1 << CGEventType.leftMouseDown.rawValue)
let rightDownMask = CGEventMask(1 << CGEventType.rightMouseDown.rawValue)
let mask = keyDownMask | leftDownMask | rightDownMask

guard
    let tap = CGEvent.tapCreate(
        tap: .cgSessionEventTap,
        place: .headInsertEventTap,
        options: .listenOnly,
        eventsOfInterest: mask,
        callback: { _, type, event, _ in
            switch type {
            case .keyDown:
                // 物理键号 + 修饰键位：给界面的键位条用（键号不是字符，不暴露输入内容）
                let code = event.getIntegerValueField(.keyboardEventKeycode)
                let flags = event.flags.rawValue
                // 字符：跟随键盘布局与 Shift；不可打印（功能键等）时为空，不送
                var buf = [UniChar](repeating: 0, count: 4)
                var count = 0
                event.keyboardGetUnicodeString(maxStringLength: 4, actualStringLength: &count, unicodeString: &buf)
                var text = ""
                if count > 0 {
                    text = sanitize(String(utf16CodeUnits: buf, count: count))
                }
                let printable = !text.isEmpty && text.unicodeScalars.allSatisfy { !CharacterSet.controlCharacters.contains($0) }
                emit("KEY \(code) \(flags)")
                if printable { emit("CHAR " + text) }
            case .leftMouseDown:
                emit("CLICK 0")
            case .rightMouseDown:
                emit("CLICK 1")
            default:
                break
            }
            return nil // listenOnly：丢掉我们这一份副本，事件仍照常投递给前台应用
        },
        userInfo: nil
    )
else {
    emit("PERM tap-failed")
    exit(3)
}

guard let source = CFMachPortCreateRunLoopSource(kCFAllocatorDefault, tap, 0) else {
    emit("PERM tap-failed")
    exit(3)
}

CFRunLoopAddSource(CFRunLoopGetCurrent(), source, .commonModes)
CGEvent.tapEnable(tap: tap, enable: true)
emit("READY")
CFRunLoopRun()
