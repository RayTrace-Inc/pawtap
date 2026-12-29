// pawtap-hook <agent>: run by the agent on each hook event. It reads the event,
// keeps a few allowlisted fields, hands them to the app and exits. It never prints
// a decision and never fails, so it cannot change what the agent does.
import Foundation

func finish(_ agent: String, _ event: String) -> Never {
  // agy, and Codex on Stop, expect a JSON reply. An empty object changes nothing.
  if agent == "agy" || (agent == "codex" && event == "Stop") { print("{}") }
  exit(0)
}

struct Proc { let pid, parent: pid_t; let tty: String?; let name: String }
func process(_ pid: pid_t) -> Proc? {
  var mib: [Int32] = [CTL_KERN, KERN_PROC, KERN_PROC_PID, pid]
  var info = kinfo_proc(); var size = MemoryLayout<kinfo_proc>.stride
  guard sysctl(&mib, 4, &info, &size, nil, 0) == 0, size > 0 else { return nil }
  let device = info.kp_eproc.e_tdev
  let tty = device == -1 ? nil : devname(device, mode_t(S_IFCHR)).map { "/dev/" + String(cString: $0) }
  let name = withUnsafeBytes(of: info.kp_proc.p_comm) { String(decoding: $0.prefix { $0 != 0 }, as: UTF8.self) }
  return Proc(pid: pid, parent: info.kp_eproc.e_ppid, tty: tty, name: name)
}

let agent = CommandLine.arguments.dropFirst().first ?? ""
guard ["claude", "codex", "agy"].contains(agent) else { exit(0) }
alarm(3) // never hold the agent up
signal(SIGALRM) { _ in _exit(0) }

let input = FileHandle.standardInput.readDataToEndOfFile()
guard let body = (try? JSONSerialization.jsonObject(with: input)) as? [String: Any] else { finish(agent, "Stop") }
func text(_ keys: String..., limit: Int = 100) -> String? {
  for k in keys { if let v = body[k] as? String, !v.isEmpty { return String(v.prefix(limit)) } }
  return nil
}
let event = text("hook_event_name", "hookEventName") ?? ""

/// Walks up from a process. The agent is the first one that is not a shell, and its
/// terminal says which tab it is in. The last one is the app that owns the terminal.
func lookUp(from first: pid_t) -> (tty: String?, host: pid_t?) {
  let shells: Set<String> = ["sh", "bash", "zsh", "dash", "fish", "env"]
  var tty: String?, host: pid_t?, found = false, next = first
  for _ in 0..<40 {
    guard next > 1, let p = process(next) else { break }
    if !found, !shells.contains(p.name) { found = true; tty = p.tty }
    host = p.pid
    next = p.parent
  }
  return (tty, host)
}
func folder(of pid: pid_t) -> String? {
  var info = proc_vnodepathinfo(); let size = Int32(MemoryLayout<proc_vnodepathinfo>.size)
  guard proc_pidinfo(pid, PROC_PIDVNODEPATHINFO, 0, &info, size) == size else { return nil }
  return withUnsafeBytes(of: info.pvi_cdir.vip_path) { String(decoding: $0.prefix { $0 != 0 }, as: UTF8.self) }
}

var (tty, host) = lookUp(from: getppid())
var candidates: [String]?
// Codex runs its sessions in a background server that has no terminal. Find the Codex
// windows open in the same folder. The app works out which one, or names no tab.
if tty == nil, agent == "codex", let cwd = body["cwd"] as? String {
  var pids = [pid_t](repeating: 0, count: 8192)
  let n = proc_listallpids(&pids, Int32(pids.count * MemoryLayout<pid_t>.size))
  let open = pids.prefix(Int(max(0, n))).filter { pid in
    guard let p = process(pid), p.name == "codex", p.tty != nil else { return false }
    return folder(of: pid) == cwd
  }.map { lookUp(from: $0) }
  if let first = open.first {
    host = open.allSatisfy { $0.host == first.host } ? first.host : nil
    candidates = Array(Set(open.compactMap { $0.tty })).sorted().prefix(30).map { $0 }
    tty = candidates?.count == 1 ? first.tty : "several"
  }
}

let env = ProcessInfo.processInfo.environment
var message: [String: Any] = ["v": 1, "agent": agent, "event": event]
message["session"] = text("session_id", "conversationId")
let call = body["toolCall"] as? [String: Any]
message["tool"] = text("tool_name") ?? (call?["name"] as? String).map { String($0.prefix(100)) }
message["reason"] = text("terminationReason", limit: 40)
message["idle"] = body["fullyIdle"] as? Bool
message["sub"] = body["agent_id"] is String
message["tty"] = tty
message["ttys"] = candidates
message["host"] = host.map { Int($0) }

let home = env["PAWTAP_DIR"] ?? NSHomeDirectory() + "/Library/Application Support/PawTap"
if let data = try? JSONSerialization.data(withJSONObject: message), data.count < 2000 {
  let fd = socket(AF_UNIX, SOCK_DGRAM, 0)
  var address = sockaddr_un(); address.sun_family = sa_family_t(AF_UNIX)
  let path = Array((home + "/pawtap.sock").utf8)
  if fd >= 0, path.count < MemoryLayout.size(ofValue: address.sun_path) {
    withUnsafeMutableBytes(of: &address.sun_path) { $0.copyBytes(from: path) }
    _ = data.withUnsafeBytes { bytes in
      withUnsafePointer(to: &address) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
        sendto(fd, bytes.baseAddress, bytes.count, MSG_DONTWAIT, $0, socklen_t(MemoryLayout<sockaddr_un>.size)) } }
    }
  }
}
finish(agent, event)
