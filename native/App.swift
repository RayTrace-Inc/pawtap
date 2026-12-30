// PawTap.app: listens for hook events, asks brain.cjs what the cat should do,
// and draws the cat over the right terminal window.
import AppKit
import JavaScriptCore
import WebKit

let folder = URL(fileURLWithPath: ProcessInfo.processInfo.environment["PAWTAP_DIR"]
  ?? NSHomeDirectory() + "/Library/Application Support/PawTap")
let appVersion = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "dev"
func log(_ s: String) { FileHandle.standardError.write(Data(("pawtap: " + s + "\n").utf8)) }

// MARK: - WezTerm

/// What WezTerm says about one running instance. Asked with the `wezterm` that ships
/// inside the running app: another installed version may not speak the same protocol.
struct WezTerm {
  struct Pane { let id, tab, window: Int; let tty, title: String; let active: Bool }
  var panes: [Pane] = []
  var focused: Int?, idle: Double? // seconds since the last input WezTerm received

  static func tool(_ host: pid_t) -> String? {
    // Asks the system directly: NSRunningApplication can come back empty off the main thread.
    var exe = [CChar](repeating: 0, count: 4096)
    guard proc_pidpath(host, &exe, UInt32(exe.count)) > 0 else { return nil }
    let path = URL(fileURLWithPath: String(cString: exe)).deletingLastPathComponent().appendingPathComponent("wezterm").path
    return FileManager.default.isExecutableFile(atPath: path) ? path : nil
  }

  static func run(_ host: pid_t, _ sock: String, _ args: [String]) -> Data? {
    guard let tool = tool(host) else { return failed("no wezterm program next to process \(host)") }
    let p = Process(), out = Pipe()
    p.executableURL = URL(fileURLWithPath: tool)
    p.arguments = ["cli", "--no-auto-start"] + args
    p.environment = ["HOME": NSHomeDirectory(), "PATH": "/usr/bin:/bin", "WEZTERM_UNIX_SOCKET": sock]
    p.standardOutput = out; p.standardError = FileHandle.nullDevice; p.standardInput = FileHandle.nullDevice
    do { try p.run() } catch { return failed("could not start wezterm: \(error.localizedDescription)") }
    let stop = DispatchWorkItem { if p.isRunning { p.terminate() } }
    DispatchQueue.global().asyncAfter(deadline: .now() + 2, execute: stop)
    let data = out.fileHandleForReading.readDataToEndOfFile()
    p.waitUntilExit(); stop.cancel()
    guard p.terminationStatus == 0 else { return failed("wezterm \(args[0]) ended with \(p.terminationStatus)") }
    healthy = true
    return data
  }
  /// Written to the log once per run of failures, not on every try.
  private static var healthy = true
  private static func failed(_ why: String) -> Data? {
    if healthy { log("\(Date().formatted(date: .omitted, time: .standard)) \(why)") }
    healthy = false
    return nil
  }

  static func look(_ host: pid_t, _ sock: String) -> WezTerm? {
    func rows(_ command: String) -> [[String: Any]]? {
      run(host, sock, [command, "--format", "json"]).flatMap { try? JSONSerialization.jsonObject(with: $0) as? [[String: Any]] }
    }
    guard let list = rows("list") else { return nil }
    var w = WezTerm()
    w.panes = list.compactMap { r in
      guard let id = r["pane_id"] as? Int, let tab = r["tab_id"] as? Int, let win = r["window_id"] as? Int else { return nil }
      return Pane(id: id, tab: tab, window: win, tty: r["tty_name"] as? String ?? "",
        title: (r["tab_title"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? r["title"] as? String ?? "", active: r["is_active"] as? Bool ?? true)
    }
    let clients = rows("list-clients") ?? []
    let client = clients.first { ($0["pid"] as? Int) == Int(host) } ?? clients.first
    w.focused = client?["focused_pane_id"] as? Int
    w.idle = ((client?["idle_time"] as? [String: Any])?["secs"] as? NSNumber)?.doubleValue
    return w
  }

  var windows: Int { Set(panes.map(\.window)).count }
  func tabNumber(_ pane: Int) -> Int? { tabs(around: pane).map { $0.index + 1 } }
  /// The titles of all tabs in the pane's window, left to right, and which one holds the pane.
  func tabs(around pane: Int) -> (titles: [String], index: Int)? {
    guard let p = panes.first(where: { $0.id == pane }) else { return nil }
    var tabs: [Int] = []
    for q in panes where q.window == p.window && !tabs.contains(q.tab) { tabs.append(q.tab) }
    let titles = tabs.map { t in (panes.first { $0.tab == t && $0.active } ?? panes.first { $0.tab == t })?.title ?? "" }
    return tabs.firstIndex(of: p.tab).map { (titles, $0) }
  }
  /// The user's wezterm.lua, which can change how tabs are drawn.
  static func settings() -> String {
    for path in ["/.wezterm.lua", "/.config/wezterm/wezterm.lua"] {
      if let s = try? String(contentsOfFile: NSHomeDirectory() + path, encoding: .utf8) { return s }
    }
    return ""
  }
}

struct Place {
  let host: pid_t?, sock: String?, pane: Int?
  init(_ d: [String: Any]) {
    host = (d["host"] as? Int).map { pid_t($0) }; sock = d["sock"] as? String; pane = d["pane"] as? Int
  }
}

// MARK: - The cat's window

/// Sits on top of the web view and takes the clicks, so the page never needs any.
final class ClickView: NSView {
  var onClick: () -> Void = {}, onMenu: (NSEvent) -> Void = { _ in }
  override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
  override func mouseDown(with event: NSEvent) { event.modifierFlags.contains(.control) ? onMenu(event) : onClick() }
  override func rightMouseDown(with event: NSEvent) { onMenu(event) }
}

final class CatWindow: NSObject, WKNavigationDelegate {
  // The cat's box inside the panel. Keep in step with #cat in cat.html.
  static let size = NSSize(width: 620, height: 270), cat = NSRect(x: 244, y: 50, width: 122, height: 116)
  static let paw: CGFloat = 73 // the tapping paw, from the cat's left. It stays put when the cat shrinks.
  let panel = NSPanel(contentRect: NSRect(origin: .zero, size: size), styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
  // A second, cat-sized window takes the clicks. The big one lets every click through,
  // so PawTap never has to watch the mouse, which macOS treats as input monitoring.
  let button = NSPanel(contentRect: cat, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
  let web: WKWebView, clicks = ClickView()
  private var ready = false, pending: String?, target = NSPoint.zero, size: CGFloat = 1

  override init() {
    web = WKWebView(frame: NSRect(origin: .zero, size: Self.size))
    super.init()
    for w in [panel, button] {
      w.isOpaque = false; w.hasShadow = false; w.level = .statusBar; w.hidesOnDeactivate = false
      w.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
    }
    panel.backgroundColor = .clear; panel.ignoresMouseEvents = true
    button.backgroundColor = NSColor(white: 1, alpha: 0.005) // fully clear windows do not get clicks
    button.ignoresMouseEvents = false
    panel.setAccessibilityLabel("PawTap cat")
    web.setValue(false, forKey: "drawsBackground")
    web.navigationDelegate = self
    panel.contentView = web
    button.contentView = clicks
    panel.addChildWindow(button, ordered: .above) // moves together with the cat
    if let page = Bundle.main.url(forResource: "cat", withExtension: "html") { web.loadFileURL(page, allowingReadAccessTo: page) }
  }
  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    ready = true
    if let p = pending { web.evaluateJavaScript(p) }
  }
  func show(mood: String, text: String, visit: Int, still: Bool, side: String, scale: CGFloat) {
    guard let args = try? JSONSerialization.data(withJSONObject: [mood, text, visit, still, side, Double(scale)]) else { return }
    let script = "show(...\(String(decoding: args, as: UTF8.self)))"
    if script == pending { return }
    pending = script
    if ready { web.evaluateJavaScript(script) }
  }
  func hide() { panel.orderOut(nil); button.orderOut(nil) }
  private func clickable(at origin: NSPoint) -> NSRect {
    let c = Self.cat
    return NSRect(x: origin.x + c.minX + Self.paw * (1 - size), y: origin.y + c.minY, width: c.width * size, height: c.height * size)
  }
  /// Puts the cat's feet at a point on the screen.
  func stand(at feet: NSPoint, scale: CGFloat, glide: Bool) {
    let origin = NSPoint(x: (feet.x - Self.cat.minX).rounded(), y: (feet.y - Self.cat.minY).rounded())
    if origin == target, scale == size, panel.isVisible { return }
    size = scale
    if button.parent != nil { button.setFrame(clickable(at: panel.frame.origin), display: false) } // then moves along with the panel
    let far = hypot(origin.x - target.x, origin.y - target.y) > 60
    target = origin
    if glide, far, panel.isVisible {
      NSAnimationContext.runAnimationGroup { $0.duration = 0.5; panel.animator().setFrame(NSRect(origin: origin, size: Self.size), display: true) }
    } else { panel.setFrameOrigin(origin) }
    panel.orderFrontRegardless()
    if button.parent == nil { button.setFrame(clickable(at: origin), display: false); panel.addChildWindow(button, ordered: .above) }
  }
}

// MARK: - App

final class App: NSObject, NSApplicationDelegate, NSMenuDelegate {
  var cat: CatWindow!, status: NSStatusItem!, js: JSContext!, brain: JSValue!, whichTab: JSValue!
  var view: [String: Any] = [:], config: [String: Any] = [:], lastState = ""
  var wez: [String: WezTerm] = [:], missing: [String: Int] = [:]
  var locked = false, polling = false, lastPoll = Date.distantPast, visit = 0, lastKey = "", snoozedUntil = Date.distantPast
  var lastTab: (id: String, x: CGFloat)?
  var source: DispatchSourceRead?, timer: Timer?, onWindow = false, busyUntil = Date.distantPast
  let work = DispatchQueue(label: "pawtap.wezterm")
  var now: Double { Date().timeIntervalSince1970 * 1000 }
  var still: Bool { NSWorkspace.shared.accessibilityDisplayShouldReduceMotion && config["animate"] as? String != "always" }

  func applicationDidFinishLaunching(_ n: Notification) {
    loadConfig()
    js = JSContext()
    js.exceptionHandler = { _, e in log("rules error: \(e?.toString() ?? "?")") }
    guard let file = Bundle.main.url(forResource: "brain", withExtension: "cjs"), let code = try? String(contentsOf: file, encoding: .utf8) else { log("brain.cjs is missing"); exit(1) }
    js.evaluateScript(code)
    brain = js.objectForKeyedSubscript("PawTap").invokeMethod("createBrain", withArguments: [["nagMinutes": nag]])
    whichTab = js.objectForKeyedSubscript("PawTap").invokeMethod("createTabMemory", withArguments: [])
    guard listen() else { log("could not open the event socket"); exit(1) }
    cat = CatWindow()
    cat.clicks.onClick = { [weak self] in self?.clicked() }
    cat.clicks.onMenu = { [weak self] e in guard let self else { return }; NSMenu.popUpContextMenu(self.menu(), with: e, for: self.cat.clicks) }
    status = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
    status.button?.image = NSImage(systemSymbolName: "pawprint.fill", accessibilityDescription: "PawTap")
    status.button?.imagePosition = .imageLeading
    let m = NSMenu(); m.delegate = self; status.menu = m
    let center = DistributedNotificationCenter.default()
    center.addObserver(forName: .init("com.apple.screenIsLocked"), object: nil, queue: .main) { [weak self] _ in self?.locked = true }
    center.addObserver(forName: .init("com.apple.screenIsUnlocked"), object: nil, queue: .main) { [weak self] _ in self?.locked = false }
    NotificationCenter.default.addObserver(forName: NSApplication.didChangeScreenParametersNotification, object: nil, queue: .main) { [weak self] _ in self?.tick() }
    timer = Timer(timeInterval: 0.5, repeats: true) { [weak self] _ in
      guard let self, Date() < self.busyUntil || (self.view["waiting"] as? Int ?? 0) > 0 || self.view["mood"] as? String != "sleep" else { return }
      self.tick()
    }
    timer!.tolerance = 0.1
    RunLoop.main.add(timer!, forMode: .common)
    tick()
  }

  // MARK: Settings

  var nag: Double { config["nagMinutes"] as? Double ?? 2 }
  func loadConfig() {
    if let d = try? Data(contentsOf: folder.appendingPathComponent("config.json")), let c = try? JSONSerialization.jsonObject(with: d) as? [String: Any] { config = c }
  }
  func set(_ key: String, _ value: Any) {
    config[key] = value
    if let d = try? JSONSerialization.data(withJSONObject: config, options: [.prettyPrinted, .sortedKeys]) { try? d.write(to: folder.appendingPathComponent("config.json"), options: .atomic) }
    brain.invokeMethod("configure", withArguments: [["nagMinutes": nag]])
    tick()
  }

  // MARK: Events

  func listen() -> Bool {
    let path = Array(folder.appendingPathComponent("pawtap.sock").path.utf8)
    var a = sockaddr_un(); a.sun_family = sa_family_t(AF_UNIX)
    guard path.count < MemoryLayout.size(ofValue: a.sun_path) else { return false }
    withUnsafeMutableBytes(of: &a.sun_path) { $0.copyBytes(from: path) }
    let fd = socket(AF_UNIX, SOCK_DGRAM, 0)
    unlink(folder.appendingPathComponent("pawtap.sock").path)
    let bound = withUnsafePointer(to: &a) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { Darwin.bind(fd, $0, socklen_t(MemoryLayout<sockaddr_un>.size)) } }
    guard fd >= 0, bound == 0 else { return false }
    chmod(folder.appendingPathComponent("pawtap.sock").path, 0o600)
    _ = fcntl(fd, F_SETFL, O_NONBLOCK)
    let s = DispatchSource.makeReadSource(fileDescriptor: fd, queue: work)
    s.setEventHandler { [weak self] in
      var buffer = [UInt8](repeating: 0, count: 4096)
      while case let n = recv(fd, &buffer, buffer.count, 0), n > 0 {
        if let m = (try? JSONSerialization.jsonObject(with: Data(buffer[0..<n]))) as? [String: Any], m["v"] as? Int == 1 { self?.receive(m) }
      }
    }
    s.resume(); source = s
    return true
  }

  /// Runs on `work`, one event at a time, so events stay in order.
  func receive(_ m: [String: Any]) {
    // The terminal decides the tab. WEZTERM_PANE is not used, because a background
    // server can carry the number of whichever tab first started it.
    let host = m["host"] as? Int, sock = host.map { NSHomeDirectory() + "/.local/share/wezterm/gui-sock-\($0)" }
    let ask = m["tty"] is String && host != nil
    // Without an answer the alert would lose its tab, so a missed question is asked again.
    let wez = ask ? WezTerm.look(pid_t(host!), sock!) ?? WezTerm.look(pid_t(host!), sock!) : nil
    DispatchQueue.main.async {
      var e = m
      if let wez, let sock { self.wez[sock] = wez }
      if m["ttys"] != nil {
        let front = wez?.panes.first { $0.id == wez?.focused }?.tty
        if let known = self.whichTab.call(withArguments: [m, front ?? NSNull(), wez?.idle ?? NSNull()]), known.isString { e["tty"] = known.toString() }
      }
      if let pane = wez?.panes.first(where: { $0.tty == e["tty"] as? String }) { e["sock"] = sock; e["pane"] = pane.id }
      self.brain.invokeMethod("event", withArguments: [e])
      self.lastPoll = .distantPast; self.busyUntil = Date().addingTimeInterval(3); self.tick()
    }
  }

  // MARK: The loop

  func places() -> [Place] { ((view["items"] as? [[String: Any]]) ?? []).compactMap { ($0["place"] as? [String: Any]).map(Place.init) } }

  /// Asks WezTerm about focus and closed panes, but only while something is waiting.
  func poll() {
    let live = places().filter { $0.pane != nil && $0.host != nil && $0.sock != nil }
    guard !live.isEmpty, !polling, Date().timeIntervalSince(lastPoll) > 1 else { return }
    polling = true; lastPoll = Date()
    let targets = Dictionary(live.map { ($0.sock!, $0.host!) }, uniquingKeysWith: { a, _ in a })
    work.async {
      let seen = targets.reduce(into: [String: WezTerm]()) { $0[$1.key] = WezTerm.look($1.value, $1.key) }
      DispatchQueue.main.async {
        self.polling = false
        for sock in targets.keys {
          // WezTerm sometimes misses a question. Keep the last answer, but not what is in front.
          if let w = seen[sock] { self.wez[sock] = w } else { self.wez[sock]?.focused = nil }
        }
        for p in live {
          let id = "\(p.sock!)#\(p.pane!)"
          guard let w = seen[p.sock!] else { continue }
          self.missing[id] = w.panes.contains { $0.id == p.pane } ? nil : (self.missing[id] ?? 0) + 1
        }
      }
    }
  }

  func tick() {
    poll()
    var ctx: [String: Any] = ["locked": locked]
    let front = NSWorkspace.shared.frontmostApplication?.processIdentifier
    if let p = places().first(where: { $0.host == front && $0.pane != nil }), let sock = p.sock, let f = wez[sock]?.focused {
      ctx["focusedPane"] = f; ctx["focusedSock"] = sock
      if let idle = wez[sock]?.idle { ctx["typedAgo"] = idle }
    }
    ctx["closed"] = missing.filter { $0.value >= 2 }.keys.compactMap { id -> [String: Any]? in
      guard let cut = id.lastIndex(of: "#"), let pane = Int(id[id.index(after: cut)...]) else { return nil }
      return ["sock": String(id[..<cut]), "pane": pane]
    }
    missing = missing.filter { $0.value < 2 }
    for i in (view["items"] as? [[String: Any]]) ?? [] { // the terminal app itself was closed
      if let host = (i["place"] as? [String: Any])?["host"] as? Int, kill(pid_t(host), 0) != 0, errno == ESRCH { brain.invokeMethod("dismiss", withArguments: [i["key"]!]) }
    }
    view = brain.invokeMethod("tick", withArguments: [now, ctx])?.toDictionary() as? [String: Any] ?? [:]
    draw()
  }

  func draw() {
    let mood = view["mood"] as? String ?? "sleep", key = view["key"] as? String ?? ""
    if !key.isEmpty, key != lastKey { visit += 1; lastKey = key }
    if mood == "sleep" { lastKey = "" }
    let place = (view["place"] as? [String: Any]).map(Place.init)
    let spot = mood == "sleep" ? nil : place.flatMap { onTopOf($0, tall: mood.contains("pound")) }
    onWindow = spot != nil
    if mood == "sleep", config["hideNap"] as? Bool == true { cat.hide() } else {
      cat.stand(at: spot?.feet ?? edge(), scale: spot?.scale ?? 1, glide: !still)
      cat.show(mood: mood, text: label(view, pounding: mood.contains("pound")), visit: visit, still: still, side: spot?.side ?? "", scale: spot?.scale ?? 1)
    }
    let waiting = view["waiting"] as? Int ?? 0
    status.button?.title = waiting > 0 ? " \(waiting)" : ""
    writeState(mood)
  }

  func label(_ v: [String: Any], pounding: Bool = false) -> String {
    guard let agent = v["agent"] as? String, let kind = v["kind"] as? String else { return "" }
    var s: String
    switch kind {
    case "approval": s = "\(agent) needs your OK"
    case "question": s = "\(agent) has a question"
    case "failed": s = "\(agent) hit an error"
    default: s = pounding ? "\(agent) is still waiting" : "\(agent) is ready"
    }
    if let p = (v["place"] as? [String: Any]).map(Place.init), let pane = p.pane, let sock = p.sock, let n = wez[sock]?.tabNumber(pane) { s += " · tab \(n)" }
    if let w = v["waiting"] as? Int, w > 1 { s += " · +\(w - 1)" }
    return s
  }

  // MARK: Where the cat stands

  func edge() -> NSPoint {
    let s = (NSScreen.screens.first ?? NSScreen.main)?.visibleFrame ?? .zero
    return NSPoint(x: s.maxX - CatWindow.cat.width - 24, y: s.minY + 4)
  }

  /// The middle of the agent's tab, from the window's left edge. nil when that cannot be worked out.
  func tabMiddle(_ p: Place, in width: CGFloat) -> CGFloat? {
    guard let sock = p.sock, let pane = p.pane, let t = wez[sock]?.tabs(around: pane) else { return nil }
    let font = NSFont(name: "Helvetica-Bold", size: 12) ?? .boldSystemFont(ofSize: 12)
    let measure: @convention(block) (String) -> Double = { NSAttributedString(string: $0, attributes: [.font: font]).size().width }
    let rules = js.objectForKeyedSubscript("PawTap")!
    guard let style = rules.invokeMethod("tabStyle", withArguments: [WezTerm.settings()]), !style.isNull,
      let x = rules.invokeMethod("tabCenter", withArguments: [t.titles, t.index, Double(width), style, JSValue(object: measure, in: js)!]), x.isNumber else { return nil }
    // Agents animate their titles, which nudges the tabs. Do not shuffle along with that.
    let id = "\(sock)#\(pane)#\(t.index)", new = CGFloat(x.toDouble())
    if let old = lastTab, old.id == id, abs(old.x - new) < 16 { return old.x }
    lastTab = (id, new)
    return new
  }

  /// On the agent's tab, or else at the right end of its window. nil when that window is hidden, covered or uncertain.
  func onTopOf(_ p: Place, tall: Bool) -> (feet: NSPoint, side: String, scale: CGFloat)? {
    guard let host = p.host, let primary = NSScreen.screens.first else { return nil }
    if let sock = p.sock, p.pane != nil, let w = wez[sock], w.windows > 1 { return nil } // cannot tell which window yet
    let me = ProcessInfo.processInfo.processIdentifier
    let all = (CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []).compactMap { w -> (pid: pid_t, frame: CGRect)? in
      guard w[kCGWindowLayer as String] as? Int == 0, let pid = w[kCGWindowOwnerPID as String] as? Int, pid_t(pid) != me, (w[kCGWindowAlpha as String] as? Double ?? 1) > 0,
        let b = w[kCGWindowBounds as String] as? NSDictionary, let r = CGRect(dictionaryRepresentation: b) else { return nil }
      return (pid_t(pid), r)
    }
    let mine = all.indices.filter { all[$0].pid == host && all[$0].frame.width > 250 && all[$0].frame.height > 150 }
    guard mine.count == 1, let index = mine.first else { return nil }
    let win = all[index].frame, box = CatWindow.cat, height = tall ? box.height * 1.45 : box.height
    // Window list coordinates start at the top left of the first screen.
    let top = primary.frame.maxY - win.minY
    let tab = tabMiddle(p, in: win.width).map { win.minX + $0 }
    guard let screen = NSScreen.screens.first(where: { $0.frame.contains(NSPoint(x: tab ?? win.maxX - 40, y: top - 20)) }) else { return nil }
    let right = min(win.maxX, screen.visibleFrame.maxX) - box.width
    let above = top + box.height * 1.45 + 30 <= screen.visibleFrame.maxY
    let paw = CatWindow.paw
    var x = tab.map { max(screen.visibleFrame.minX, min(right, $0 - paw)) } ?? right - 36
    var y = top - 9, side = "", scale: CGFloat = 1
    if !above {
      // Too close to the top of the screen for the whole cat. A smaller one still fits on
      // the tab, over the menu bar. In full screen there is no room even for that.
      let feet = top - 20, fits = min(1, (screen.frame.maxY - feet) / 106)
      if let tab, fits >= 0.45 {
        scale = (fits * 100).rounded(.down) / 100; y = feet; side = "under"
        x = max(screen.visibleFrame.minX - paw * (1 - scale), min(right, tab - paw))
      } else {
        y = min(top - (tab == nil ? 2 : 28), screen.visibleFrame.maxY) - height
        side = tab != nil && x - screen.visibleFrame.minX < 250 ? "side right" : "side" // where the label has room
      }
    }
    let covered = CGRect(x: x + paw * (1 - scale), y: primary.frame.maxY - y - box.height * scale, width: box.width * scale, height: box.height * scale)
    if all[..<index].contains(where: { $0.frame.intersects(covered) }) { return nil }
    return (NSPoint(x: x, y: y), side, scale)
  }

  // MARK: Opening a pane

  func clicked() {
    if let key = view["key"] as? String, let p = (view["place"] as? [String: Any]).map(Place.init) { open(key, p) }
    else { status.button?.performClick(nil) }
  }
  func open(_ key: String, _ p: Place) {
    guard let host = p.host, let app = NSRunningApplication(processIdentifier: host) else { return }
    work.async {
      if let pane = p.pane, let sock = p.sock, WezTerm.run(host, sock, ["activate-pane", "--pane-id", String(pane)]) == nil { return } // keep the alert
      DispatchQueue.main.async {
        app.activate(options: [.activateIgnoringOtherApps])
        self.confirm(key, p, app, tries: 6)
      }
    }
  }
  /// The alert only settles once the right pane is really in front.
  func confirm(_ key: String, _ p: Place, _ app: NSRunningApplication, tries: Int) {
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) {
      if NSWorkspace.shared.frontmostApplication?.processIdentifier == p.host {
        guard let pane = p.pane, let sock = p.sock else { self.brain.invokeMethod("opened", withArguments: [key]); return self.tick() }
        self.work.async {
          let right = WezTerm.look(p.host!, sock)?.focused == pane
          DispatchQueue.main.async { if right { self.brain.invokeMethod("opened", withArguments: [key]); self.tick() } }
        }
      } else if tries > 0 {
        if tries == 4, let url = app.bundleURL { NSWorkspace.shared.openApplication(at: url, configuration: .init()) }
        self.confirm(key, p, app, tries: tries - 1)
      }
    }
  }

  // MARK: Menu

  func menuNeedsUpdate(_ m: NSMenu) { m.removeAllItems(); for i in menu().items { i.menu?.removeItem(i); m.addItem(i) } }
  func item(_ title: String, on: Bool = false, _ action: @escaping () -> Void) -> NSMenuItem {
    let i = NSMenuItem(title: title, action: #selector(run(_:)), keyEquivalent: ""); i.target = self; i.representedObject = action; i.state = on ? .on : .off
    return i
  }
  @objc func run(_ sender: NSMenuItem) { (sender.representedObject as? () -> Void)?() }
  func submenu(_ title: String, _ items: [NSMenuItem]) -> NSMenuItem {
    let i = NSMenuItem(title: title, action: nil, keyEquivalent: ""), m = NSMenu(); items.forEach(m.addItem); i.submenu = m
    return i
  }
  func menu() -> NSMenu {
    let m = NSMenu(), items = view["items"] as? [[String: Any]] ?? []
    if items.isEmpty { m.addItem(NSMenuItem(title: "Nobody is waiting for you", action: nil, keyEquivalent: "")) }
    for i in items {
      guard let key = i["key"] as? String, let place = (i["place"] as? [String: Any]).map(Place.init) else { continue }
      let seen = i["seen"] as? Bool == true ? " (seen, no reply yet)" : ""
      m.addItem(submenu(label(i) + seen, [
        item("Open") { self.open(key, place) },
        item("Done with this one") { self.brain.invokeMethod("dismiss", withArguments: [key]); self.tick() },
      ]))
    }
    m.addItem(.separator())
    let snoozed = snoozedUntil > Date()
    m.addItem(snoozed ? item("Wake up") { self.snooze(0) } : submenu("Snooze", [15, 30, 60].map { n in item("\(n) minutes") { self.snooze(Double(n)) } }))
    m.addItem(submenu("Pound on the terminal after", [0, 2, 5, 10, 15].map { n in item(n == 0 ? "Never" : "\(n) minutes", on: Double(n) == nag) { self.set("nagMinutes", Double(n)) } }))
    let always = config["animate"] as? String == "always"
    m.addItem(item("Animate even with Reduce Motion on", on: always) { self.set("animate", always ? "system" : "always") })
    let hide = config["hideNap"] as? Bool == true
    m.addItem(item("Hide the cat while it naps", on: hide) { self.set("hideNap", !hide) })
    m.addItem(.separator())
    m.addItem(item("Quit PawTap") { NSApp.terminate(nil) })
    return m
  }
  func snooze(_ minutes: Double) {
    snoozedUntil = minutes > 0 ? Date().addingTimeInterval(minutes * 60) : .distantPast
    brain.invokeMethod("snooze", withArguments: [now, minutes]); tick()
  }

  // MARK: State for `pawtap status`

  func writeState(_ mood: String) {
    let items = (view["items"] as? [[String: Any]] ?? []).map { i -> [String: Any] in
      ["agent": i["agent"]!, "kind": i["kind"]!, "seen": i["seen"]!, "pane": Place(i["place"] as? [String: Any] ?? [:]).pane as Any? ?? NSNull()]
    }
    let state: [String: Any] = ["pid": Int(getpid()), "version": appVersion, "mood": mood, "on": onWindow ? "window" : "edge", "label": label(view, pounding: mood.contains("pound")),
      "still": still, "snoozed": snoozedUntil > Date(), "frame": [cat.panel.frame.minX, cat.panel.frame.minY], "items": items]
    guard let d = try? JSONSerialization.data(withJSONObject: state, options: .sortedKeys) else { return }
    let s = String(decoding: d, as: UTF8.self)
    if s == lastState { return }
    lastState = s
    let url = folder.appendingPathComponent("state.json")
    try? d.write(to: url, options: .atomic); chmod(url.path, 0o600)
  }
  func applicationWillTerminate(_ n: Notification) {
    unlink(folder.appendingPathComponent("pawtap.sock").path); unlink(folder.appendingPathComponent("state.json").path)
  }
}

umask(0o077)
try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
chmod(folder.path, 0o700)
// One cat at a time.
let lock = open(folder.appendingPathComponent("lock").path, O_CREAT | O_RDWR, 0o600)
if lock < 0 || flock(lock, LOCK_EX | LOCK_NB) != 0 { log("already running"); exit(0) }
signal(SIGTERM, SIG_IGN)
let quit = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .main)
quit.setEventHandler { NSApp.terminate(nil) }
quit.resume()
let app = NSApplication.shared, delegate = App()
app.setActivationPolicy(.accessory)
app.delegate = delegate
app.run()
