import SwiftUI

public struct StatusBadge: View {
    private let text: String
    private let tint: Color
    public init(_ text: String, tint: Color = .accentColor) { self.text = text; self.tint = tint }
    public var body: some View {
        Text(text)
            .font(.caption.weight(.semibold))
            .padding(.horizontal, Spacing.s)
            .padding(.vertical, Spacing.xs)
            .background(tint.opacity(0.15), in: Capsule())
            .foregroundStyle(tint)
            .accessibilityLabel("Status: \(text)")
    }
}

public struct PrimaryButtonStyle: ButtonStyle {
    public init() {}
    public func makeBody(configuration: Configuration) -> some View { StyledLabel(configuration: configuration) }

    // A ButtonStyle cannot read the environment itself, so the body lives in a View.
    private struct StyledLabel: View {
        @Environment(\.isEnabled) private var isEnabled
        let configuration: Configuration
        var body: some View {
            configuration.label
                .font(.headline)
                .frame(maxWidth: .infinity)
                .padding(.vertical, Spacing.m)
                .background(Color.accentColor.opacity(configuration.isPressed ? 0.7 : 1), in: RoundedRectangle(cornerRadius: 12))
                .foregroundStyle(.white)
                .opacity(isEnabled ? 1 : 0.4)
        }
    }
}

public struct ErrorBanner: View {
    private let message: String
    public init(_ message: String) { self.message = message }
    public var body: some View {
        Label(message, systemImage: "exclamationmark.triangle.fill")
            .font(.footnote)
            .padding(Spacing.s)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Color.red.opacity(0.12), in: RoundedRectangle(cornerRadius: 8))
            .foregroundStyle(.red)
    }
}

public enum FieldKind { case email, name, password, newPassword, street, city, postalCode, money, quantity }

public extension View {
    /// Keyboard/autofill traits for common fields. iOS only; a no-op elsewhere so the packages also build on macOS CI.
    @ViewBuilder func fieldKind(_ kind: FieldKind) -> some View {
        #if os(iOS)
        switch kind {
        case .email: self.textContentType(.emailAddress).keyboardType(.emailAddress).textInputAutocapitalization(.never).autocorrectionDisabled()
        case .name: self.textContentType(.name)
        case .password: self.textContentType(.password)
        case .newPassword: self.textContentType(.newPassword)
        case .street: self.textContentType(.streetAddressLine1)
        case .city: self.textContentType(.addressCity)
        case .postalCode: self.textContentType(.postalCode).keyboardType(.numbersAndPunctuation)
        case .money: self.keyboardType(.decimalPad)
        case .quantity: self.keyboardType(.numberPad)
        }
        #else
        self
        #endif
    }

    @ViewBuilder func inlineTitle() -> some View {
        #if os(iOS)
        self.navigationBarTitleDisplayMode(.inline)
        #else
        self
        #endif
    }
}

/// Marks a form field that the AI filled. `needsCheck` (low confidence, or money) is louder than a clean fill.
public struct AIBadge: View {
    private let needsCheck: Bool
    public init(needsCheck: Bool = false) { self.needsCheck = needsCheck }
    public var body: some View {
        Label(needsCheck ? "AI · check" : "AI", systemImage: "sparkles")
            .font(.caption2.weight(.semibold))
            .padding(.horizontal, Spacing.s)
            .padding(.vertical, Spacing.xs)
            .background((needsCheck ? Color.orange : Color.purple).opacity(0.15), in: Capsule())
            .foregroundStyle(needsCheck ? Color.orange : Color.purple)
            .accessibilityLabel(needsCheck ? "Filled by AI, please check" : "Filled by AI")
    }
}

/// Non-error notice (for example "AI draft unavailable, fill the form in manually"). Dismissible.
public struct NoticeBanner: View {
    private let message: String
    private let onDismiss: (() -> Void)?
    public init(_ message: String, onDismiss: (() -> Void)? = nil) { self.message = message; self.onDismiss = onDismiss }
    public var body: some View {
        HStack(alignment: .top, spacing: Spacing.s) {
            Label(message, systemImage: "info.circle.fill").font(.footnote)
            Spacer(minLength: 0)
            if let onDismiss {
                Button(action: onDismiss) { Image(systemName: "xmark") }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Dismiss")
            }
        }
        .padding(Spacing.s)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.blue.opacity(0.12), in: RoundedRectangle(cornerRadius: 8))
        .foregroundStyle(Color.blue)
    }
}
