import CryptoKit
import ManadjCore
import SwiftUI
import WebKit

enum MusicAccount: Sendable {
  case owner, recipient
  static var preview: Bool {
    #if DEBUG && RECIPIENT_PREVIEW
      true
    #elseif DEBUG && targetEnvironment(simulator)
      ProcessInfo.processInfo.arguments.contains("--preview-recipient")
    #else
      false
    #endif
  }
  var origin: URL {
    if self == .recipient && Self.preview {
      return URL(string: "https://manadj-owner-sync.murtaza-javaid.workers.dev/preview")!
    }
    return URL(
      string: self == .owner
        ? "https://manadj-owner-sync.murtaza-javaid.workers.dev"
        : "https://manadj-copy.murtaza-javaid.workers.dev")!
  }
}

struct MusicLogin: UIViewRepresentable {
  let account: MusicAccount
  let complete: (String?) -> Void
  func makeCoordinator() -> Delegate { Delegate(self) }
  func makeUIView(context: Context) -> WKWebView {
    let config = WKWebViewConfiguration()
    config.websiteDataStore = .nonPersistent()
    let web = WKWebView(frame: .zero, configuration: config)
    let spinner = context.coordinator.spinner
    web.addSubview(spinner)
    spinner.translatesAutoresizingMaskIntoConstraints = false
    NSLayoutConstraint.activate([
      spinner.centerXAnchor.constraint(equalTo: web.centerXAnchor),
      spinner.topAnchor.constraint(equalTo: web.safeAreaLayoutGuide.topAnchor, constant: 10)
    ])
    web.navigationDelegate = context.coordinator
    web.load(URLRequest(url: account.origin.appendingPathComponent("identity")))
    return web
  }
  func updateUIView(_ web: WKWebView, context: Context) {}

  @MainActor final class Delegate: NSObject, WKNavigationDelegate {
    let spinner = UIActivityIndicatorView(style: .medium)
    func webView(_ web: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
      spinner.color = .systemBlue
      spinner.startAnimating()
    }
    let login: MusicLogin
    init(_ login: MusicLogin) { self.login = login }
    func webView(_ web: WKWebView, didFinish navigation: WKNavigation!) {
      spinner.stopAnimating()
      guard web.url == login.account.origin.appendingPathComponent("identity") else { return }
      web.configuration.websiteDataStore.httpCookieStore.getAllCookies { [login] cookies in
        let value = cookies.first {
          $0.name == "CF_Authorization" && $0.domain == login.account.origin.host && $0.isSecure
        }?.value
        login.complete(value)
      }
    }
    func webView(
      _ web: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!,
      withError error: Error
    ) {
      if (error as NSError).code != NSURLErrorCancelled { login.complete(nil) }
    }
  }
}

private final class NoMusicRedirect: NSObject, URLSessionTaskDelegate {
  func urlSession(
    _ session: URLSession, task: URLSessionTask,
    willPerformHTTPRedirection response: HTTPURLResponse,
    newRequest request: URLRequest, completionHandler: @escaping @Sendable (URLRequest?) -> Void
  ) {
    completionHandler(nil)
  }
}

enum MusicFailure: Error { case expired }

private final class DownloadMeter: NSObject, URLSessionDownloadDelegate {
  let report: @Sendable (Double) -> Void
  let expected: Int64
  init(expected: Int64, report: @escaping @Sendable (Double) -> Void) {
    self.report = report
    self.expected = expected
  }
  func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didFinishDownloadingTo location: URL) {}
  func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didWriteData bytesWritten: Int64,
                  totalBytesWritten: Int64, totalBytesExpectedToWrite: Int64) {
    let size = expected > 0 ? expected : totalBytesExpectedToWrite
    if size > 0 { report(min(1, Double(totalBytesWritten) / Double(size))) }
  }
  func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                  newRequest request: URLRequest, completionHandler: @escaping @Sendable (URLRequest?) -> Void) {
    completionHandler(nil)
  }
}

actor MusicTransfer {
  private let session: URLSession
  private let account: MusicAccount
  private let store: LibraryCopy
  private var cookie: String?
  init(account: MusicAccount, store: LibraryCopy) {
    self.account = account
    self.store = store
    let config = URLSessionConfiguration.ephemeral
    config.httpCookieStorage = nil
    config.urlCache = nil
    config.timeoutIntervalForResource = 180
    session = URLSession(configuration: config, delegate: NoMusicRedirect(), delegateQueue: nil)
  }
  deinit { session.invalidateAndCancel() }
  private func request(_ path: String) throws -> URLRequest {
    guard let cookie else { throw AppFailure("Sign in to download tracks.") }
    var req = URLRequest(url: account.origin.appendingPathComponent(path))
    req.setValue("CF_Authorization=" + cookie, forHTTPHeaderField: "Cookie")
    return req
  }
  private func check(_ response: URLResponse) throws {
    if let http = response as? HTTPURLResponse, [302, 401, 403].contains(http.statusCode) { throw MusicFailure.expired }
    guard let http = response as? HTTPURLResponse, http.statusCode == 200 else {
      throw AppFailure("Download unavailable. Sign in again or check your access.")
    }
  }
  func connect(_ token: String) async throws -> Snapshot {
    cookie = token
    // Never replace the recipient's edited catalog when signing in again.
    if account == .recipient,
      FileManager.default.fileExists(atPath: store.root.appendingPathComponent("catalog.json").path)
    {
      let (_, response) = try await session.data(for: request("identity"))
      try check(response)
      return try store.read()
    }
    let (bytes, response) = try await session.data(for: request("catalog.json"))
    try check(response)
    guard bytes.count < 32 * 1024 * 1024 else { throw AppFailure("Catalog too large") }
    let normalized = try LibraryCopy.nativeCatalog(bytes)
    let snapshot = try SnapshotJson.parse(String(decoding: normalized, as: UTF8.self))
    guard !snapshot.tracks.isEmpty else { throw AppFailure("Empty catalog") }
    for track in snapshot.tracks { _ = try store.file(track) }
    try FileManager.default.createDirectory(
      at: store.root.appendingPathComponent("audio"), withIntermediateDirectories: true)
    try normalized.write(to: store.root.appendingPathComponent("catalog.json"), options: .atomic)
    return snapshot
  }
  func fetch(_ track: LibraryTrack, progress: @escaping @Sendable (Double) -> Void = { _ in }) async throws -> URL {
    let file = try store.file(track)
    if FileManager.default.fileExists(atPath: file.path) { return file }
    guard let key = track.audioRev else { throw AppFailure("Missing fingerprint") }
    let (temp, response) = try await session.download(for: request("audio/" + key), delegate: DownloadMeter(expected: track.fileSizeBytes ?? 0, report: progress))
    defer { try? FileManager.default.removeItem(at: temp) }
    try check(response)
    try LibraryCopy.verify(temp, track: track)
    try Task.checkCancellation()
    try FileManager.default.moveItem(at: temp, to: file)
    return file
  }
}
