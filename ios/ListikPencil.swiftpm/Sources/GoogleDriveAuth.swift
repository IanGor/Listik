import AuthenticationServices
import CryptoKit
import Foundation
import Security
import UIKit

/// Native iOS Google OAuth 2.0 flow using `ASWebAuthenticationSession`, PKCE (S256),
/// and Keychain persistence for the `refresh_token`.
final class GoogleDriveAuth: NSObject, ASWebAuthenticationPresentationContextProviding {
    static let defaultClientID = "788257603277-beomqn7djrm7h3f9lhna6vde0elkrqr5.apps.googleusercontent.com"
    private static let keychainService = "dev.listik.gdrive"
    private static let tokenEndpoint = URL(string: "https://oauth2.googleapis.com/token")!
    private static let authEndpoint = "https://accounts.google.com/o/oauth2/v2/auth"

    static func reversedClientID(from clientID: String = defaultClientID) -> String {
        clientID.split(separator: ".").reversed().joined(separator: ".")
    }

    private var activeSession: ASWebAuthenticationSession?
    private weak var anchorWindow: UIWindow?

    func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        if let anchorWindow { return anchorWindow }
        if let scene = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }).first,
           let window = scene.windows.first(where: { $0.isKeyWindow }) ?? scene.windows.first {
            return window
        }
        return UIWindow()
    }

    func requestAccessToken(
        scope: String,
        silent: Bool,
        anchor: UIWindow?,
        completion: @escaping (Result<(token: String, expiresIn: Int), Error>) -> Void
    ) {
        if let savedRefresh = loadRefreshToken() {
            refreshToken(savedRefresh) { [weak self] result in
                switch result {
                case .success(let pair):
                    completion(.success(pair))
                case .failure(let error):
                    let ns = error as NSError
                    if ns.domain == "GoogleDriveAuth" && (ns.code == 400 || ns.code == 401) {
                        self?.deleteRefreshToken()
                    }
                    if silent {
                        completion(.failure(NSError(domain: "GoogleDriveAuth", code: -2, userInfo: [NSLocalizedDescriptionKey: "NO_SILENT_TOKEN"])))
                    } else {
                        DispatchQueue.main.async {
                            self?.startInteractiveAuth(scope: scope, anchor: anchor, completion: completion)
                        }
                    }
                }
            }
            return
        }

        if silent {
            completion(.failure(NSError(domain: "GoogleDriveAuth", code: -2, userInfo: [NSLocalizedDescriptionKey: "NO_SILENT_TOKEN"])))
            return
        }

        DispatchQueue.main.async {
            self.startInteractiveAuth(scope: scope, anchor: anchor, completion: completion)
        }
    }

    private func startInteractiveAuth(
        scope: String,
        anchor: UIWindow?,
        completion: @escaping (Result<(token: String, expiresIn: Int), Error>) -> Void
    ) {
        let clientID = Self.defaultClientID
        let scheme = Self.reversedClientID(from: clientID)
        let redirectURI = "\(scheme):/oauth2redirect"
        let codeVerifier = Self.makeCodeVerifier()
        let codeChallenge = Self.makeCodeChallenge(from: codeVerifier)

        var comps = URLComponents(string: Self.authEndpoint)!
        comps.queryItems = [
            URLQueryItem(name: "client_id", value: clientID),
            URLQueryItem(name: "redirect_uri", value: redirectURI),
            URLQueryItem(name: "response_type", value: "code"),
            URLQueryItem(name: "scope", value: scope),
            URLQueryItem(name: "code_challenge", value: codeChallenge),
            URLQueryItem(name: "code_challenge_method", value: "S256"),
        ]
        guard let authURL = comps.url else {
            completion(.failure(NSError(domain: "GoogleDriveAuth", code: -1, userInfo: [NSLocalizedDescriptionKey: "Неверный URL авторизации Google"])))
            return
        }

        self.anchorWindow = anchor
        let session = ASWebAuthenticationSession(
            url: authURL,
            callbackURLScheme: scheme
        ) { [weak self] callbackURL, error in
            guard let self else { return }
            self.activeSession = nil
            if let error {
                completion(.failure(error))
                return
            }
            guard let callbackURL,
                  let cbComps = URLComponents(url: callbackURL, resolvingAgainstBaseURL: false) else {
                completion(.failure(NSError(domain: "GoogleDriveAuth", code: -3, userInfo: [NSLocalizedDescriptionKey: "Не удалось разобрать ответ Google OAuth"])))
                return
            }
            if let oauthError = cbComps.queryItems?.first(where: { $0.name == "error" })?.value {
                completion(.failure(NSError(domain: "GoogleDriveAuth", code: -4, userInfo: [NSLocalizedDescriptionKey: oauthError])))
                return
            }
            guard let code = cbComps.queryItems?.first(where: { $0.name == "code" })?.value, !code.isEmpty else {
                completion(.failure(NSError(domain: "GoogleDriveAuth", code: -5, userInfo: [NSLocalizedDescriptionKey: "Код авторизации Google отсутствует"])))
                return
            }
            self.exchangeCode(code, codeVerifier: codeVerifier, redirectURI: redirectURI, completion: completion)
        }
        session.presentationContextProvider = self
        session.prefersEphemeralWebBrowserSession = false
        self.activeSession = session
        if !session.start() {
            self.activeSession = nil
            completion(.failure(NSError(domain: "GoogleDriveAuth", code: -6, userInfo: [NSLocalizedDescriptionKey: "Не удалось открыть системное окно входа Safari"])))
        }
    }

    private func exchangeCode(
        _ code: String,
        codeVerifier: String,
        redirectURI: String,
        completion: @escaping (Result<(token: String, expiresIn: Int), Error>) -> Void
    ) {
        let params: [(String, String)] = [
            ("grant_type", "authorization_code"),
            ("client_id", Self.defaultClientID),
            ("redirect_uri", redirectURI),
            ("code", code),
            ("code_verifier", codeVerifier),
        ]
        postTokenRequest(params: params, completion: completion)
    }

    private func refreshToken(
        _ refreshToken: String,
        completion: @escaping (Result<(token: String, expiresIn: Int), Error>) -> Void
    ) {
        let params: [(String, String)] = [
            ("grant_type", "refresh_token"),
            ("client_id", Self.defaultClientID),
            ("refresh_token", refreshToken),
        ]
        postTokenRequest(params: params, completion: completion)
    }

    private func postTokenRequest(
        params: [(String, String)],
        completion: @escaping (Result<(token: String, expiresIn: Int), Error>) -> Void
    ) {
        var req = URLRequest(url: Self.tokenEndpoint)
        req.httpMethod = "POST"
        req.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
        var allowed = CharacterSet.urlQueryAllowed
        allowed.remove(charactersIn: "+&=?/")
        let bodyString = params.map { key, value in
            let ek = key.addingPercentEncoding(withAllowedCharacters: allowed) ?? key
            let ev = value.addingPercentEncoding(withAllowedCharacters: allowed) ?? value
            return "\(ek)=\(ev)"
        }.joined(separator: "&")
        req.httpBody = Data(bodyString.utf8)

        URLSession.shared.dataTask(with: req) { [weak self] data, response, error in
            if let error {
                completion(.failure(error))
                return
            }
            let status = (response as? HTTPURLResponse)?.statusCode ?? 0
            guard let data,
                  let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
                completion(.failure(NSError(domain: "GoogleDriveAuth", code: status, userInfo: [NSLocalizedDescriptionKey: "Пустой ответ от token endpoint Google"])))
                return
            }
            if !(200..<300).contains(status) {
                let desc = (json["error_description"] as? String) ?? (json["error"] as? String) ?? "HTTP \(status)"
                completion(.failure(NSError(domain: "GoogleDriveAuth", code: status, userInfo: [NSLocalizedDescriptionKey: desc])))
                return
            }
            guard let accessToken = json["access_token"] as? String, !accessToken.isEmpty else {
                completion(.failure(NSError(domain: "GoogleDriveAuth", code: -7, userInfo: [NSLocalizedDescriptionKey: "Отсутствует access_token"])))
                return
            }
            if let newRefresh = json["refresh_token"] as? String, !newRefresh.isEmpty {
                self?.saveRefreshToken(newRefresh)
            }
            let expiresIn = (json["expires_in"] as? Int) ?? 3500
            completion(.success((token: accessToken, expiresIn: expiresIn)))
        }.resume()
    }

    // MARK: - PKCE

    private static func makeCodeVerifier() -> String {
        var bytes = [UInt8](repeating: 0, count: 32)
        _ = SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes)
        return base64URLEncode(Data(bytes))
    }

    private static func makeCodeChallenge(from verifier: String) -> String {
        let digest = SHA256.hash(data: Data(verifier.utf8))
        return base64URLEncode(Data(digest))
    }

    private static func base64URLEncode(_ data: Data) -> String {
        data.base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }

    // MARK: - Keychain

    private func keychainQuery() -> [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: Self.keychainService,
            kSecAttrAccount as String: Self.defaultClientID,
        ]
    }

    private func loadRefreshToken() -> String? {
        var query = keychainQuery()
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var item: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &item)
        guard status == errSecSuccess, let data = item as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }

    private func saveRefreshToken(_ token: String) {
        let data = Data(token.utf8)
        let query = keychainQuery()
        let attrs: [String: Any] = [kSecValueData as String: data]
        let status = SecItemUpdate(query as CFDictionary, attrs as CFDictionary)
        if status == errSecItemNotFound {
            var addQuery = query
            addQuery[kSecValueData as String] = data
            SecItemAdd(addQuery as CFDictionary, nil)
        }
    }

    private func deleteRefreshToken() {
        SecItemDelete(keychainQuery() as CFDictionary)
    }
}
