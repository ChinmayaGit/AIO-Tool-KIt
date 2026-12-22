import Flutter
import UIKit

@main
@objc class AppDelegate: FlutterAppDelegate, FlutterImplicitEngineDelegate {
  private let files = FilesChannel()

  override func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?
  ) -> Bool {
    return super.application(application, didFinishLaunchingWithOptions: launchOptions)
  }

  func didInitializeImplicitFlutterEngine(_ engineBridge: FlutterImplicitEngineBridge) {
    GeneratedPluginRegistrant.register(with: engineBridge.pluginRegistry)
    if let registrar = engineBridge.pluginRegistry.registrar(forPlugin: "WebdeckFiles") {
      files.attach(messenger: registrar.messenger())
    }
  }
}

/// `webdeck/files` on iOS: shows saved files in a preview with the share sheet
/// (Save to Files, AirDrop, other apps) and opens folders in the Files app.
final class FilesChannel: NSObject, UIDocumentInteractionControllerDelegate {
  private var channel: FlutterMethodChannel?
  private var doc: UIDocumentInteractionController?

  func attach(messenger: FlutterBinaryMessenger) {
    let ch = FlutterMethodChannel(name: "webdeck/files", binaryMessenger: messenger)
    ch.setMethodCallHandler { [weak self] call, result in self?.handle(call, result) }
    channel = ch
  }

  private func handle(_ call: FlutterMethodCall, _ result: @escaping FlutterResult) {
    let args = call.arguments as? [String: Any]
    let path = args?["path"] as? String ?? ""
    switch call.method {
    case "open":
      guard FileManager.default.fileExists(atPath: path) else {
        return result(FlutterError(code: "not_found", message: "File not found", details: nil))
      }
      let controller = UIDocumentInteractionController(url: URL(fileURLWithPath: path))
      controller.delegate = self
      doc = controller
      if !controller.presentPreview(animated: true), let view = topController()?.view {
        // Types Quick Look can't preview still get the "Open in…" / share menu.
        controller.presentOptionsMenu(from: view.bounds, in: view, animated: true)
      }
      result(true)
    case "openFolder":
      // The Files app opens app folders through the shareddocuments:// scheme.
      let url = URL(string: "shareddocuments://" + (path.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? path))
      if let url = url, UIApplication.shared.canOpenURL(url) {
        UIApplication.shared.open(url)
        result(true)
      } else {
        result(FlutterError(code: "failed", message: "The Files app is not available", details: nil))
      }
    default:
      result(FlutterMethodNotImplemented)
    }
  }

  private func topController() -> UIViewController? {
    let scene = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first { $0.activationState == .foregroundActive }
      ?? UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first
    var top = scene?.windows.first { $0.isKeyWindow }?.rootViewController ?? scene?.windows.first?.rootViewController
    while let presented = top?.presentedViewController { top = presented }
    return top
  }

  func documentInteractionControllerViewControllerForPreview(_ controller: UIDocumentInteractionController) -> UIViewController {
    return topController() ?? UIViewController()
  }
}
