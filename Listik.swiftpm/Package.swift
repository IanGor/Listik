// swift-tools-version: 5.9
import PackageDescription
import AppleProductTypes

let package = Package(
  name: "Listik",
  platforms: [.iOS("17.0")],
  products: [
    .iOSApplication(
      name: "Listik",
      targets: ["AppModule"],
      bundleIdentifier: "app.listik.ipad.preview",
      displayVersion: "0.3.2",
      bundleVersion: "5",
      appIcon: .placeholder(icon: .star),
      accentColor: .presetColor(.blue),
      supportedDeviceFamilies: [.pad],
      supportedInterfaceOrientations: [
        .portrait, .portraitUpsideDown, .landscapeLeft, .landscapeRight,
      ]
    )
  ],
  targets: [.executableTarget(name: "AppModule", path: ".")]
)
