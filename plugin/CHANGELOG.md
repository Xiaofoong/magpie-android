# Changelog

## 0.1.1

- Add a user-confirmed Android official-page check-in experiment, gated by a separate host capability.
- Verify the browser account before opening the activity page and again before accepting completion.
- Keep the daily/automatic hook read-only; report success only after a fresh official state confirms it.
- Preserve existing login/model behavior and add offline coverage for wrong-account, cancellation, duplicate-window and false-success cases.
- Real-device redemption remains unverified; this version opens a visible WebView, not a bundled headless Chromium.

## 0.1.0

- Add native Android Doubao Work sign-in through an explicitly advertised app-private file bridge.
- Verify the account before persisting it and reuse the provider's model discovery.
- Handle cancellation, expiry and malformed responses without leaking credentials.
- Use the distinct `doubao-mobile` provider ID and isolated vault/cache defaults.
- Preserve the MIT licensed provider implementation from chenxin799/magpie-doubao 0.2.5 and its upstream credits.

Pending: real-account Android verification, a signed compatible APK, community review and publication.
