import SwiftUI
import AppCore
import AuthFeature
import DesignSystem

/// Sign in only when the person tries to do something that needs an account (rent, see orders), like a shop checkout.
/// The sheet closes by itself once they are signed in, then `onSignedIn` continues what they were doing.
private struct SignInSheet: ViewModifier {
    @Binding var isPresented: Bool
    let session: Session
    let reason: String
    let onSignedIn: (() -> Void)?

    func body(content: Content) -> some View {
        content
            .sheet(isPresented: $isPresented) {
                AuthView(session: session, role: .customer, reason: reason) { isPresented = false }
            }
            .onChange(of: session.user?.id) { _, id in
                guard id != nil, isPresented else { return }
                isPresented = false
                onSignedIn?()
            }
    }
}

extension View {
    func signInSheet(isPresented: Binding<Bool>, session: Session, reason: String, onSignedIn: (() -> Void)? = nil) -> some View {
        modifier(SignInSheet(isPresented: isPresented, session: session, reason: reason, onSignedIn: onSignedIn))
    }
}

/// What a guest sees on tabs that need an account.
struct GuestPrompt: View {
    let session: Session
    let systemImage: String
    let title: String
    let message: String
    @State private var showSignIn = false

    var body: some View {
        VStack(spacing: Spacing.m) {
            Image(systemName: systemImage).font(.system(size: 44)).foregroundStyle(.secondary).accessibilityHidden(true)
            Text(title).font(.title3.bold())
            Text(message).font(.subheadline).foregroundStyle(.secondary).multilineTextAlignment(.center)
            Button("Sign in or create an account") { showSignIn = true }
                .buttonStyle(PrimaryButtonStyle())
                .padding(.top, Spacing.s)
        }
        .padding(Spacing.l)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .signInSheet(isPresented: $showSignIn, session: session, reason: message)
    }
}
