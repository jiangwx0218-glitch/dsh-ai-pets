// textwatch —— 读取「焦点输入框里新出现的字符」，用来显示中文（拼音上屏）。
//
// 为什么需要它：keywatch 只能拿到按键（拼音输入时是 n i h a o 这些字母键），
// 上屏的「你好」是输入法直接写进输入框的，键盘事件里根本没有这两个字。
// 所以中文只能从输入框内容里取增量。
//
// 授权：需要「辅助功能」（Accessibility，系统设置 → 隐私与安全性 → 辅助功能）。
//   - 未授权：AXIsProcessTrusted() 为 false，直接打印 PERM denied 并退出（退出码 2）。
//     这里**不**调用任何带 prompt 的 API 去弹窗，也不重试——界面会告诉用户去哪一步勾。
//   - 已授权：打印 PERM granted，开始轮询。
//
// 省开销：每 ~120ms 先读 kAXSelectedTextRange（便宜），只有光标位置变了才读 kAXValue。
// 元素身份用 pid + role + CFHash 组合隔离；焦点应用/控件一变就重建基线，
// 绝不把整篇文档当成「新增」推出去。
//
// 安全输入：kAXSubrole 为 AXSecureTextField 或字段 AXProtected 为真时，立即清空基线、
// 停止推送；离开该控件后重新建基线（之前的内容一个字符都不会推出去）。
//
// 不写日志、不落盘、不留历史：只往 stdout 推当前这一拍的结果。
//
// stdout 协议（主进程 pet-link.js 逐行解析）：
//   PERM granted
//   PERM denied
//   TEXT <新增的字符>     正常打字：只推新增那一段（单行最多 8 字符）
//   SNAP <光标前的尾巴>    检测到「替换」（拼音上屏把 nihao 换成 你好）：让界面用这份快照覆盖
//
// 编译：swiftc -O -o textwatch textwatch.swift
import Foundation
import ApplicationServices

/// 写一行到 stdout 并立刻刷出去
func emit(_ line: String) {
    FileHandle.standardOutput.write((line + "\n").data(using: .utf8)!)
    fflush(stdout)
}

/// 取一个 AX 属性；失败返回 nil
func attr(_ el: AXUIElement, _ name: String) -> CFTypeRef? {
    var value: CFTypeRef?
    let err = AXUIElementCopyAttributeValue(el, name as CFString, &value)
    return err == .success ? value : nil
}

func strAttr(_ el: AXUIElement, _ name: String) -> String? {
    guard let v = attr(el, name) else { return nil }
    if CFGetTypeID(v) == CFStringGetTypeID() { return (v as! CFString) as String }
    return nil
}

/// 焦点元素（系统级）：拿不到就是 nil（没有焦点控件、或前台应用不暴露 AX）
func focusedElement() -> AXUIElement? {
    let systemWide = AXUIElementCreateSystemWide()
    guard let v = attr(systemWide, kAXFocusedUIElementAttribute) else { return nil }
    if CFGetTypeID(v) != AXUIElementGetTypeID() { return nil }
    return (v as! AXUIElement)
}

func caretLocation(_ el: AXUIElement) -> Int? {
    guard let v = attr(el, kAXSelectedTextRangeAttribute) else { return nil }
    if CFGetTypeID(v) != AXValueGetTypeID() { return nil }
    var range = CFRange()
    guard AXValueGetValue((v as! AXValue), .cfRange, &range) else { return nil }
    return range.location
}

func textValue(_ el: AXUIElement) -> String? {
    guard let v = attr(el, kAXValueAttribute) else { return nil }
    if CFGetTypeID(v) == CFStringGetTypeID() { return (v as! CFString) as String }
    return nil
}

/// 安全输入框判定：子角色是密码框，或字段自己带 AXProtected
func isSecure(_ el: AXUIElement) -> Bool {
    if let sub = strAttr(el, kAXSubroleAttribute), sub == "AXSecureTextField" { return true }
    if let v = attr(el, "AXProtected") {
        if CFGetTypeID(v) == CFBooleanGetTypeID() { return CFBooleanGetValue((v as! CFBoolean)) }
        if CFGetTypeID(v) == CFNumberGetTypeID() { return (v as! NSNumber).boolValue }
    }
    return false
}

/// 把换行/制表符换成空格：一行一条协议，不能带控制字符
func sanitize(_ s: String) -> String {
    var out = ""
    for ch in s {
        if ch == "\n" || ch == "\r" || ch == "\t" || ch == "\u{0}" { out.append(" ") } else { out.append(ch) }
    }
    return out
}

guard AXIsProcessTrusted() else {
    emit("PERM denied")
    exit(2)
}
emit("PERM granted")

let POLL_US: useconds_t = 120_000   // 120ms
let SNAP_TAIL = 24                  // 快照只取光标前 24 字符（与界面文本条同宽）
let CHUNK = 8                       // 单行最多推 8 字符

var baseKey = ""
var baseCaret = -1
var secureLatch = false             // 停在密码框里：期间一个字符都不推

while true {
    usleep(POLL_US)

    guard let el = focusedElement() else {
        baseKey = ""
        baseCaret = -1
        secureLatch = false
        continue
    }

    var pid: pid_t = 0
    AXUIElementGetPid(el, &pid)
    let role = strAttr(el, kAXRoleAttribute) ?? ""
    let key = "\(pid)|\(role)|\(CFHash(el))"

    if key != baseKey {
        // 换了控件/换了应用：重建基线，什么都不推
        baseKey = key
        baseCaret = -1
        secureLatch = false
        continue
    }

    if isSecure(el) {
        // 安全输入：清空基线并停推；离开这个控件后（key 变）才会重新建基线
        baseCaret = -1
        if !secureLatch {
            secureLatch = true
        }
        continue
    }
    secureLatch = false

    guard let caret = caretLocation(el) else { baseCaret = -1; continue }

    if baseCaret < 0 {
        baseCaret = caret
        continue
    }
    if caret == baseCaret { continue }

    guard let text = textValue(el) else { baseCaret = caret; continue }
    let ns = text as NSString
    let len = ns.length

    // 光标后退：多半是「替换」（拼音上屏把字母换成汉字），也可能是删字。
    // 两种情况都用光标前的一小段快照覆盖界面，比继续猜增量可靠。
    if caret < baseCaret || caret > len {
        let tailStart = max(0, caret - SNAP_TAIL)
        if caret <= len {
            let tail = ns.substring(with: NSRange(location: tailStart, length: caret - tailStart))
            emit("SNAP " + sanitize(tail))
        }
        baseCaret = caret
        continue
    }

    // 正常前进：只取这一段的增量
    let deltaLen = caret - baseCaret
    if deltaLen > 400 {
        // 一次跳太多（换行粘贴/程序改文本）：不当成用户打字，重建基线
        baseCaret = caret
        continue
    }
    let delta = ns.substring(with: NSRange(location: baseCaret, length: deltaLen))
    let clean = sanitize(delta)
    if clean.isEmpty {
        baseCaret = caret
        continue
    }
    var consumed = 0
    var chunk = clean
    if (clean as NSString).length > CHUNK {
        // 太长就只推前 8 个，基线往前挪，剩下的下一拍继续推
        chunk = (clean as NSString).substring(to: CHUNK)
        consumed = (chunk as NSString).length
    } else {
        consumed = deltaLen
    }
    emit("TEXT " + chunk)
    baseCaret += consumed
}
