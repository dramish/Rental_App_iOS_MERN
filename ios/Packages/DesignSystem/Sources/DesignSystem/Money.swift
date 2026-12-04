import Foundation

public enum Money {
    /// Amounts are integer minor units (paise/cents). Formatting happens only at the edge.
    public static func format(minor: Int, currency: String) -> String {
        let f = NumberFormatter()
        f.numberStyle = .currency
        f.currencyCode = currency
        f.maximumFractionDigits = 2
        return f.string(from: NSNumber(value: Double(minor) / 100)) ?? "\(minor)"
    }

    /// Parses what a person types ("800", "5,000", "₹799.50") into integer minor units. nil if it is not a plain amount.
    /// Strict on purpose: no letters, no negatives, at most 2 decimals, so "12abc" is rejected instead of read as 12.
    public static func minor(fromMajor text: String) -> Int? {
        let cleaned = text
            .trimmingCharacters(in: .whitespaces)
            .replacingOccurrences(of: "₹", with: "")
            .replacingOccurrences(of: ",", with: "")
            .trimmingCharacters(in: .whitespaces)
        guard cleaned.range(of: #"^\d+(\.\d{1,2})?$"#, options: .regularExpression) != nil,
              let d = Decimal(string: cleaned, locale: Locale(identifier: "en_US_POSIX")) else { return nil }
        return NSDecimalNumber(decimal: d * Decimal(100)).intValue
    }

    /// Minor units to what goes in a text field: 80000 -> "800", 79950 -> "799.50".
    public static func majorString(minor: Int) -> String {
        let whole = minor / 100
        let frac = minor % 100
        return frac == 0 ? "\(whole)" : String(format: "%ld.%02ld", whole, frac)
    }
}
