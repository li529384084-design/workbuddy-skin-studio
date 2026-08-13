// WorkBuddySkinStudio — 菜单栏换肤控制台
// 依赖：node + workbuddy-skin-studio 的 src/cli.mjs
import Cocoa

// MARK: - 路径发现

let HOME = FileManager.default.homeDirectoryForCurrentUser.path

func findNode() -> String? {
    let managed = "\(HOME)/.workbuddy/binaries/node/versions"
    if let versions = try? FileManager.default.contentsOfDirectory(atPath: managed) {
        for v in versions.sorted(by: >) {
            let p = "\(managed)/\(v)/bin/node"
            if FileManager.default.isExecutableFile(atPath: p) { return p }
        }
    }
    let candidates = ["/opt/homebrew/bin/node", "/usr/local/bin/node", "/usr/bin/node", "/usr/local/bin/node"]
    for c in candidates where FileManager.default.isExecutableFile(atPath: c) { return c }
    return nil
}

func findStudioDir() -> String? {
    if let env = ProcessInfo.processInfo.environment["WORKBUDDY_SKIN_STUDIO_DIR"], !env.isEmpty,
       FileManager.default.fileExists(atPath: "\(env)/src/cli.mjs") { return env }
    let candidates = ["\(HOME)/workbuddy-skin-studio", "\(HOME)/.workbuddy/workbuddy-skin-studio"]
    for c in candidates where FileManager.default.fileExists(atPath: "\(c)/src/cli.mjs") { return c }
    return nil
}

let APP_BUNDLE = "/Applications/WorkBuddy.app"
let CDP_PORT = "9223"
let nodePath = findNode() ?? "node"
let studioDir = findStudioDir()

// MARK: - CLI 运行

func runCLI(_ args: [String], timeout: Double = 60, completion: @escaping (String?, Int32) -> Void) {
    guard let studio = studioDir else {
        completion(nil, 2); return
    }
    DispatchQueue.global(qos: .userInitiated).async {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: nodePath)
        process.arguments = ["\(studio)/src/cli.mjs"] + args
        process.currentDirectoryURL = URL(fileURLWithPath: studio)
        let pipe = Pipe()
        process.standardOutput = pipe
        process.standardError = pipe
        do {
            try process.run()
            let semaphore = DispatchSemaphore(value: 0)
            DispatchQueue.global().asyncAfter(deadline: .now() + timeout) { semaphore.signal() }
            process.waitUntilExit()
            let data = pipe.fileHandleForReading.readDataToEndOfFile()
            let output = String(data: data, encoding: .utf8)
            completion(output, process.terminationStatus)
        } catch {
            completion(nil, 1)
        }
    }
}

func runShellScript(_ script: String, completion: @escaping (String?, Int32) -> Void) {
    DispatchQueue.global(qos: .userInitiated).async {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/bin/bash")
        process.arguments = ["-lc", script]
        let pipe = Pipe()
        process.standardOutput = pipe
        process.standardError = pipe
        do {
            try process.run()
            process.waitUntilExit()
            let data = pipe.fileHandleForReading.readDataToEndOfFile()
            let output = String(data: data, encoding: .utf8)
            completion(output, process.terminationStatus)
        } catch {
            completion(nil, 1)
        }
    }
}

// MARK: - CDP 探测

func cdpAlive(completion: @escaping (Bool) -> Void) {
    guard let url = URL(string: "http://127.0.0.1:\(CDP_PORT)/json/version") else { completion(false); return }
    var request = URLRequest(url: url)
    request.timeoutInterval = 1.5
    URLSession.shared.dataTask(with: request) { _, response, _ in
        let ok = (response as? HTTPURLResponse)?.statusCode == 200
        completion(ok)
    }.resume()
}

// MARK: - 数据模型

struct ThemeItem {
    let id: String
    let name: String
    let accent: String
    let path: String
}

func parseThemes(_ output: String?) -> [ThemeItem] {
    guard let data = output?.data(using: .utf8),
          let list = try? JSONSerialization.jsonObject(with: data) as? [[String: Any]] else { return [] }
    return list.compactMap { item in
        guard let id = item["id"] as? String, let name = item["name"] as? String else { return nil }
        let colors = item["colors"] as? [String: Any]
        return ThemeItem(id: id, name: name, accent: (colors?["accent"] as? String) ?? "#888888", path: (item["path"] as? String) ?? "")
    }
}

// MARK: - 应用

final class AppDelegate: NSObject, NSApplicationDelegate, NSMenuDelegate {
    private var statusItem: NSStatusItem!
    private var themes: [ThemeItem] = []
    private var currentId: String?
    private var watchProcess: Process?
    private var isRefreshing = false

    func applicationDidFinishLaunching(_ notification: Notification) {
        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        if let button = statusItem.button {
            // 强制 Emoji 文字兜底，避免 SF Symbol 在自定义背景下不可见
            button.title = "🎨"
            button.imagePosition = .imageLeft
            if let img = NSImage(systemSymbolName: "paintpalette.fill", accessibilityDescription: "WorkBuddy 换肤") {
                img.isTemplate = false
                button.image = img
            }
        }
        statusItem.menu = NSMenu()
        statusItem.menu?.delegate = self
        rebuildMenu(placeholder: true)
        startWatchIfEnabled()
    }

    // MARK: 菜单构建

    private func rebuildMenu(placeholder: Bool) {
        guard let menu = statusItem.menu else { return }
        menu.removeAllItems()

        let title = NSMenuItem(title: "WorkBuddy 换肤", action: nil, keyEquivalent: "")
        title.isEnabled = false
        menu.addItem(title)

        if placeholder {
            let loading = NSMenuItem(title: "加载中…", action: nil, keyEquivalent: "")
            loading.isEnabled = false
            menu.addItem(loading)
            menu.addItem(.separator())
            let quit = NSMenuItem(title: "退出", action: #selector(quitApp), keyEquivalent: "q")
            menu.addItem(quit)
            return
        }

        menu.addItem(.separator())

        // 状态行
        let stateLine: String
        if let current = currentId {
            stateLine = "当前皮肤：\(themes.first(where: { $0.id == current })?.name ?? current)"
        } else {
            stateLine = "当前皮肤：原生界面"
        }
        let stateItem = NSMenuItem(title: stateLine, action: nil, keyEquivalent: "")
        stateItem.isEnabled = false
        menu.addItem(stateItem)

        // 主题列表
        let themeSub = NSMenuItem(title: "🎨 切换主题", action: nil, keyEquivalent: "")
        let themeMenu = NSMenu()
        for theme in themes {
            let item = NSMenuItem(title: theme.name, action: #selector(switchTheme(_:)), keyEquivalent: "")
            item.representedObject = theme.id
            item.state = (theme.id == currentId) ? .on : .off
            themeMenu.addItem(item)
        }
        if themes.isEmpty {
            let none = NSMenuItem(title: "（无可用主题）", action: nil, keyEquivalent: "")
            none.isEnabled = false
            themeMenu.addItem(none)
        }
        themeMenu.addItem(.separator())
        let native = NSMenuItem(title: "原生界面", action: #selector(pauseSkin), keyEquivalent: "")
        themeMenu.addItem(native)
        themeSub.submenu = themeMenu
        menu.addItem(themeSub)

        menu.addItem(.separator())

        let importItem = NSMenuItem(title: "导入主题 ZIP…", action: #selector(importZip), keyEquivalent: "i")
        menu.addItem(importItem)

        let dreamskinItem = NSMenuItem(title: "从 DreamSkin 导入社区主题…", action: #selector(importDreamskin), keyEquivalent: "d")
        menu.addItem(dreamskinItem)

        let restoreItem = NSMenuItem(title: "重启 WorkBuddy 并应用皮肤", action: #selector(restartAndApply), keyEquivalent: "r")
        menu.addItem(restoreItem)

        let watchItem = NSMenuItem(title: "守护注入（自动恢复皮肤）", action: #selector(toggleWatch), keyEquivalent: "")
        watchItem.state = watchEnabled ? .on : .off
        menu.addItem(watchItem)

        let openDir = NSMenuItem(title: "打开主题目录…", action: #selector(openThemesDir), keyEquivalent: "")
        menu.addItem(openDir)

        menu.addItem(.separator())
        let quit = NSMenuItem(title: "退出", action: #selector(quitApp), keyEquivalent: "q")
        menu.addItem(quit)
    }

    // 打开菜单前异步刷新
    func menuWillOpen(_ menu: NSMenu) {
        if isRefreshing { return }
        isRefreshing = true
        runCLI(["list"]) { output, _ in
            let parsed = parseThemes(output)
            runCLI(["current"]) { currentOut, _ in
                var id: String? = nil
                if let data = currentOut?.data(using: .utf8),
                   let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                   let active = obj["activeThemeId"] as? String, !active.isEmpty { id = active }
                DispatchQueue.main.async {
                    self.themes = parsed
                    self.currentId = id
                    self.isRefreshing = false
                    self.rebuildMenu(placeholder: false)
                }
            }
        }
    }

    // MARK: 动作

    @objc private func switchTheme(_ sender: NSMenuItem) {
        guard let id = sender.representedObject as? String else { return }
        runCLI(["apply", "--theme", id]) { _, status in
            DispatchQueue.main.async {
                self.currentId = id
                self.rebuildMenu(placeholder: false)
                self.notify(title: "皮肤已切换", message: "主题 \(id) 已应用")
            }
        }
    }

    @objc private func pauseSkin() {
        runCLI(["pause"]) { _, _ in
            DispatchQueue.main.async {
                self.currentId = nil
                self.rebuildMenu(placeholder: false)
                self.notify(title: "已恢复原生界面", message: "注入的皮肤已移除")
            }
        }
    }

    @objc private func importZip() {
        let panel = NSOpenPanel()
        panel.title = "选择主题 ZIP 包"
        panel.allowedFileTypes = ["zip"]
        panel.allowsMultipleSelection = false
        panel.begin { response in
            guard response == .OK, let url = panel.url else { return }
            runCLI(["import", "--zip", url.path, "--force"]) { output, status in
                DispatchQueue.main.async {
                    if status == 0 {
                        self.notify(title: "主题已导入", message: output ?? "完成")
                    } else {
                        let msg = output ?? "导入失败"
                        self.notify(title: "导入失败", message: msg)
                    }
                    self.rebuildMenu(placeholder: false)
                }
            }
        }
    }

    @objc private func importDreamskin() {
        guard let studio = studioDir else { return }
        let cmd = "cd \\\"\(studio)\\\" && \\\"\(nodePath)\\\" src/cli.mjs dreamskin --force"
        let appleScript = "tell application \"Terminal\" to do script \"\(cmd)\""
        runShellScript("osascript -e '\(appleScript)'") { _, _ in }
    }

    @objc private func restartAndApply() {
        guard let studio = studioDir else { return }
        let script = """
        cd "\(studio)" && ./scripts/apply.command
        """
        runShellScript(script) { output, status in
            DispatchQueue.main.async {
                if status == 0 {
                    self.notify(title: "已重启并应用皮肤", message: "WorkBuddy 已重新打开")
                } else {
                    self.notify(title: "应用失败", message: output ?? "未知错误")
                }
                self.rebuildMenu(placeholder: false)
            }
        }
    }

    private var watchEnabled: Bool {
        get { UserDefaults.standard.bool(forKey: "watchEnabled") }
        set { UserDefaults.standard.set(newValue, forKey: "watchEnabled") }
    }

    @objc private func toggleWatch() {
        watchEnabled.toggle()
        if watchEnabled { startWatchIfEnabled() } else { stopWatch() }
        rebuildMenu(placeholder: false)
    }

    private func startWatchIfEnabled() {
        stopWatch()
        guard watchEnabled, let studio = studioDir else { return }
        let process = Process()
        process.executableURL = URL(fileURLWithPath: nodePath)
        process.arguments = ["\(studio)/src/cli.mjs", "watch", "--interval", "6"]
        process.currentDirectoryURL = URL(fileURLWithPath: studio)
        let pipe = Pipe()
        process.standardOutput = pipe
        process.standardError = pipe
        do { try process.run(); watchProcess = process } catch { watchProcess = nil }
    }

    private func stopWatch() {
        watchProcess?.terminate()
        watchProcess = nil
    }

    @objc private func openThemesDir() {
        guard let studio = studioDir else { return }
        let stateRoot = "\(HOME)/Library/Application Support/WorkBuddySkinStudio/themes"
        var target = stateRoot
        if !FileManager.default.fileExists(atPath: target) {
            target = "\(studio)/themes"
        }
        NSWorkspace.shared.openFile(target)
    }

    @objc private func quitApp() {
        stopWatch()
        NSApp.terminate(nil)
    }

    private func notify(title: String, message: String) {
        let notification = NSUserNotification()
        notification.title = title
        notification.informativeText = message
        NSUserNotificationCenter.default.deliver(notification)
    }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.accessory)
app.run()
