import UIKit

/// Hides field data from the app switcher and from an in-progress screen
/// recording when `screenCaptureBlocked` is true in capacitor.config.json.
///
/// iOS has no public API that blocks a foreground screenshot. Android uses
/// FLAG_SECURE for screenshots, recording, and the recents thumbnail.
/// A missing file or key does not block capture.
enum ScreenCaptureGuard {
    private static let coverTag = 913_451
    private static var captureBlocked = false
    /// The cover we added. Removed directly so a failed key-window lookup
    /// cannot leave it on screen.
    private static var cover: UIView?

    /// Read the Capacitor config once. A missing file or key leaves capture allowed.
    static func start() {
        captureBlocked = readScreenCaptureBlocked()
        guard captureBlocked else { return }
        NotificationCenter.default.addObserver(
            forName: UIScreen.capturedDidChangeNotification,
            object: nil,
            queue: .main
        ) { _ in
            if UIScreen.main.isCaptured {
                conceal()
            } else if UIApplication.shared.applicationState != .background {
                // Leave the cover in place while backgrounded so the app-switcher
                // snapshot stays blank. didBecomeActive removes it on return.
                reveal()
            }
        }
        if UIScreen.main.isCaptured {
            conceal()
        }
    }

    /// Call from `applicationWillResignActive` so the switcher snapshot is blank.
    static func conceal() {
        guard captureBlocked else { return }
        if cover?.superview != nil { return }
        guard let window = hostWindow() else { return }
        let view = UIView(frame: window.bounds)
        view.tag = coverTag
        view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.backgroundColor = .systemBackground
        window.addSubview(view)
        cover = view
    }

    /// Call from `applicationDidBecomeActive`. Stays covered while recording.
    static func reveal() {
        guard captureBlocked else { return }
        if UIScreen.main.isCaptured { return }
        cover?.removeFromSuperview()
        cover = nil
        for window in allWindows() {
            window.viewWithTag(coverTag)?.removeFromSuperview()
        }
    }

    private static func readScreenCaptureBlocked() -> Bool {
        guard let url = Bundle.main.url(forResource: "capacitor.config", withExtension: "json"),
              let data = try? Data(contentsOf: url),
              let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
        else {
            return false
        }
        return json["screenCaptureBlocked"] as? Bool ?? false
    }

    private static func hostWindow() -> UIWindow? {
        let windows = allWindows()
        return windows.first { $0.isKeyWindow } ?? windows.first
    }

    private static func allWindows() -> [UIWindow] {
        let sceneWindows = UIApplication.shared.connectedScenes
            .compactMap { $0 as? UIWindowScene }
            .flatMap(\.windows)
        if !sceneWindows.isEmpty {
            return sceneWindows
        }
        if let window = (UIApplication.shared.delegate as? AppDelegate)?.window {
            return [window]
        }
        return []
    }
}
