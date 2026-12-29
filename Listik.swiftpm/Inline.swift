import SwiftUI

enum Inline {
  // All ranges refer to the unmodified source string so a tap enters the same text.
  static let syntax = try! NSRegularExpression(
    pattern:
      #"\*\*[^*\n]+\*\*|\*[^*\n]+\*|(?<!\w)_[^_\n]+_(?!\w)|==[^=\n]+==|\[\[[^\]\n]+\]\]|https?://[^\s]+|(?<!\w)[#@][\p{L}\p{M}\d_/-]+"#
  )
  static func display(_ value: String, size: CGFloat, done: Bool) -> AttributedString {
    let result = NSMutableAttributedString(string: value)
    let range = NSRange(location: 0, length: result.length)
    result.addAttribute(
      .foregroundColor, value: done ? UIColor.secondaryLabel : UIColor.label, range: range)
    if done {
      result.addAttribute(
        .strikethroughStyle, value: NSUnderlineStyle.single.rawValue, range: range)
    }
    for match in syntax.matches(in: value, range: range) {
      let span = match.range
      let part = (value as NSString).substring(with: span)
      if part.hasPrefix("@") {
        let color = UIColor.pair(0x865025, 0xd4ad85)
        result.addAttribute(.foregroundColor, value: color, range: span)
        result.addAttribute(.backgroundColor, value: color.withAlphaComponent(0.12), range: span)
      } else if part.hasPrefix("==") {
        let picks: [String: UIColor] = [
          "==g:": .systemGreen, "==r:": .systemRed, "==c:": .systemCyan,
        ]
        let color = picks[String(part.prefix(4))] ?? .systemYellow
        result.addAttribute(.backgroundColor, value: color.withAlphaComponent(0.28), range: span)
      } else if part.hasPrefix("*") || part.hasPrefix("_") {
        let font =
          part.hasPrefix("**")
          ? UIFont.boldSystemFont(ofSize: size) : UIFont.italicSystemFont(ofSize: size)
        result.addAttribute(.font, value: font, range: span)
      } else {
        result.addAttribute(.foregroundColor, value: UIColor.systemBlue, range: span)
      }
    }
    return AttributedString(result)
  }
}
