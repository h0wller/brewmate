# Optional self-service room host (isolated room project)

OFF by default. Existing closed pilot password accounts, manual grants and one-use organizer codes remain unchanged. The room service advertises Google only when existing host Auth is configured **and** `CUPPING_HOST_SELF_SERVICE_ENABLED=1`. No provider configuration is changed by this patch. Apply `host-self-service.sql` once after `deployment-storage.sql` and `host-accounts.sql` in the isolated room database, not the personal sync project.

Before enabling, review the actual Google and Supabase project configuration, including a deliberate provider enrollment policy. The closed pilot QA project still has signup disabled and autoconfirm false; do not globally change those settings, enable anonymous accounts, or bypass ownership checks to make the button work. Configure the Google provider and exact permitted callback/return URL for your actual HTTPS origin: `https://<app-origin>/?bm_room_host=1`. Google redirect URI is the Supabase Auth callback, not the room QR. No secret belongs in application client config.

The dedicated host client uses PKCE and same-tab, short-lived, non-secret room draft restoration. A successful account sign-in never creates a room until the host explicitly presses Create. Verified Google subject and confirmed provider email come from the server-validated Auth user identity, not browser metadata. QR guests never require an account.

Global 6 unfinished/24 retained rooms and 4-hour TTL are unchanged. Self-service hosts additionally have 2 unfinished/6 retained rooms. Entitlement and limits are checked atomically with the room insert. Disabling the service flag or revoking/expiring the self-service grant prevents new rooms; existing capabilities continue through normal TTL. Revocation/expiry retains a private SHA-256 subject digest and timestamp even after Auth user deletion; no raw subject, email or UUID is kept in this witness. It remains until explicit operator review/removal; it must not be automatically removed on sign-in or account deletion. Document and approve that retention policy before activation. Explicit manual pilot entitlement follows the existing manual policy, not automatic self-service regrant.

Validation layers are independent: synthetic SDK browser tests exercise the real PKCE client and QR guest path; SQL QA runs in a disposable isolated database, including parallel connections when Docker is available; none constitute a real hosted Google sign-in or physical iOS verified return. Do not enable the flag in production without exact candidate review, hosted provider testing, privacy/retention review and owner approval.

References: [Google sign-in](https://supabase.com/docs/guides/auth/social-sign-in/auth-google), [PKCE flow](https://supabase.com/docs/guides/auth/sessions/pkce-flow), [pinned GoTrue identity REST shape](https://github.com/supabase/auth/blob/v2.180.0/internal/models/identity.go).

## Telegram (second self-service provider, OFF by default)

The button appears only with `CUPPING_HOST_AUTH_ENABLED=1`, `CUPPING_HOST_SELF_SERVICE_ENABLED=1` and `CUPPING_HOST_TELEGRAM_ENABLED=1`. The server cannot see whether the SQL or the Auth provider is ready: set the last flag only after all of these.

1. Hosted Auth must support custom providers and `email_optional` (absent in v2.180.0, which the local host QA harness pins; require >= 2.196.0 and record the actual version).
2. Apply `host-telegram.sql` after `host-self-service.sql`.
3. Custom OIDC provider `custom:telegram`, issuer `https://oauth.telegram.org`, scopes `openid profile` only, `email_optional=true`, PKCE on, **no attribute mapping** (it could overwrite `sub`/`iss`). No `phone` or `telegram:bot_access`. New accounts need signup allowed; review that separately.

Identity contract (GoTrue v2.196.0 source): identity `id` equals `identity_data.sub` from the verified ID token, with `identity_data.iss`; no UserInfo call. `sub` is an opaque string, not the numeric Telegram user id (the `id` claim is not stored). Its stability rests on the OIDC requirement; it has not been observed with real Telegram. Google and Telegram accounts stay separate; an account with more than one identity gets no Telegram proof. `profile` stores name, username and picture URL in Auth.

Not run: hosted Auth, real Telegram, native Telegram app, physical iPhone.

The pending local OAuth draft binds the selected provider. If that provider is disabled before callback exchange, keep the setup draft and refuse the code even if the other provider is still enabled. The local browser fixtures use a genuine loopback HTTP redirect with synthetic tokens, not the live provider. `qa/room-cva/host-telegram-security.sql` checks the additive migration on disposable PostgreSQL with synthetic Auth users, including provider namespaces, immutable ownership, revocation after UUID replacement, OFF fallback and capacity; this is not a custom-provider GoTrue test.
