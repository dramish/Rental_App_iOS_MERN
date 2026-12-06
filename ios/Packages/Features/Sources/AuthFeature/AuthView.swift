import SwiftUI
import AuthenticationServices
import CryptoKit
import AppCore
import Networking
import DesignSystem

public struct AuthView: View {
    private let session: Session
    private let role: Role
    private let reason: String?
    private let onClose: (() -> Void)?
    @State private var email = ""
    @State private var password = ""
    @State private var name = ""
    @State private var isRegistering = false
    @State private var busy = false
    @State private var error: String?
    @State private var rawNonce = ""

    /// `reason` explains why we are asking ("Sign in to rent this item"). `onClose` adds a Close button when shown as a sheet.
    public init(session: Session, role: Role, reason: String? = nil, onClose: (() -> Void)? = nil) {
        self.session = session
        self.role = role
        self.reason = reason
        self.onClose = onClose
    }

    private var canSubmit: Bool { !busy && !email.isEmpty && password.count >= 8 && (!isRegistering || !name.isEmpty) }

    private var tagline: String {
        switch role {
        case .customer: return "Rent what you need, delivered to your door."
        case .shop: return "List your items and manage your rentals."
        case .driver: return "Pick up and deliver rentals."
        case .admin: return "Lend administration."
        }
    }

    public var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: Spacing.l) {
                    header
                    if let reason { NoticeBanner(reason) }

                    VStack(spacing: Spacing.m) {
                        if isRegistering { box { TextField("Name", text: $name).fieldKind(.name) } }
                        box { TextField("Email", text: $email).fieldKind(.email) }
                        box {
                            SecureField("Password (8+ characters)", text: $password)
                                .fieldKind(isRegistering ? .newPassword : .password)
                                .onSubmit { if canSubmit { Task { await submit() } } }
                        }
                    }

                    if let error { ErrorBanner(error) }

                    VStack(spacing: Spacing.m) {
                        Button(isRegistering ? "Create account" : "Sign in") { Task { await submit() } }
                            .buttonStyle(PrimaryButtonStyle())
                            .disabled(!canSubmit)
                        Button(isRegistering ? "I already have an account" : "New here? Create an account") {
                            isRegistering.toggle(); error = nil
                        }
                        .font(.subheadline)
                    }

                    if role == .customer {
                        HStack(spacing: Spacing.s) {
                            Rectangle().fill(Color.secondary.opacity(0.3)).frame(height: 1)
                            Text("or").font(.footnote).foregroundStyle(.secondary)
                            Rectangle().fill(Color.secondary.opacity(0.3)).frame(height: 1)
                        }
                        SignInWithAppleButton(.signIn) { request in
                            rawNonce = AuthView.randomNonce()
                            request.requestedScopes = [.fullName, .email]
                            request.nonce = AuthView.sha256Hex(rawNonce) // Apple embeds the HASH; the server checks it against the raw nonce
                        } onCompletion: { result in
                            Task { await handleApple(result) }
                        }
                        .frame(height: 50)
                        .clipShape(RoundedRectangle(cornerRadius: 12))
                    }
                }
                .padding(Spacing.l)
                .frame(maxWidth: 480) // keeps the form a sensible width on iPad
                .frame(maxWidth: .infinity)
            }
            .scrollDismissesKeyboard(.interactively)
            .toolbar {
                if let onClose { ToolbarItem(placement: .cancellationAction) { Button("Close", action: onClose) } }
            }
            .disabled(busy)
        }
    }

    private var header: some View {
        VStack(spacing: Spacing.s) {
            Image(systemName: "shippingbox.fill")
                .font(.system(size: 34))
                .foregroundStyle(.white)
                .frame(width: 72, height: 72)
                .background(Color.accentColor, in: RoundedRectangle(cornerRadius: 18))
                .accessibilityHidden(true)
            Text(role == .driver ? "Lend Driver" : role == .shop ? "Lend Shop" : "Lend").font(.largeTitle.bold())
            Text(tagline).font(.subheadline).foregroundStyle(.secondary).multilineTextAlignment(.center)
        }
        .padding(.top, Spacing.l)
    }

    private func box<Content: View>(@ViewBuilder _ content: () -> Content) -> some View {
        content()
            .padding(Spacing.m)
            .background(Color.secondary.opacity(0.12), in: RoundedRectangle(cornerRadius: 12))
    }

    private func submit() async {
        busy = true; error = nil
        defer { busy = false }
        do {
            if isRegistering {
                try await session.register(email: email, password: password, name: name, role: role)
            } else {
                try await session.login(email: email, password: password)
            }
        } catch let APIError.server(_, code, message) {
            error = message ?? code ?? "Something went wrong"
        } catch {
            self.error = "Could not reach the server. Check your connection."
        }
    }

    private func handleApple(_ result: Result<ASAuthorization, Error>) async {
        busy = true; error = nil
        defer { busy = false }
        switch result {
        case .failure(let err):
            if (err as? ASAuthorizationError)?.code != .canceled { error = "Sign in with Apple failed." }
        case .success(let auth):
            guard let cred = auth.credential as? ASAuthorizationAppleIDCredential,
                  let tokenData = cred.identityToken,
                  let token = String(data: tokenData, encoding: .utf8) else { error = "Apple did not return a token."; return }
            // Apple only provides the name on the FIRST authorization.
            let fullName = [cred.fullName?.givenName, cred.fullName?.familyName].compactMap { $0 }.joined(separator: " ")
            do {
                try await session.signInWithApple(identityToken: token, rawNonce: rawNonce, fullName: fullName.isEmpty ? nil : fullName)
            } catch {
                self.error = "Sign in with Apple was rejected by the server."
            }
        }
    }

    static func randomNonce(length: Int = 32) -> String {
        var bytes = [UInt8](repeating: 0, count: length)
        _ = SecRandomCopyBytes(kSecRandomDefault, length, &bytes)
        return bytes.map { String(format: "%02x", $0) }.joined()
    }

    static func sha256Hex(_ input: String) -> String {
        SHA256.hash(data: Data(input.utf8)).map { String(format: "%02x", $0) }.joined()
    }
}
