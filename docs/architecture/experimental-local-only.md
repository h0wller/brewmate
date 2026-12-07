# Dedicated local-only experiment (#146)

This branch is a preview-only variant. Do not merge it into main or use its Vercel build command for a production release.

- Build: `npm run build:experiment`; the normal `npm run build` keeps existing sync behavior. Vercel preview uses the experiment build command in this branch's vercel.json. Vite refuses experiment builds when VERCEL_ENV is production; this is a build check, not a general deployment authorization system.
- Open the exact new deployment URL (distinct origin); use only disposable test data. Never copy production sync credentials or production backup. Finish active brews before switching builds. Do not use an origin that previously served a sync-capable/legacy build.
- The experimental bundle rejects syncAll before constructing a Supabase client, ignores existing sync config on read, refuses sync config saves and hides connection controls. Existing config bytes are not erased. Local journal, measurements, backup and restore remain available. AI features are separate; this is not a general network sandbox or server-side access control.
- No local namespace migration, no database changes, no cross-device guarantee. Same-origin old running JS cannot be fenced by the new bundle. Origin separation remains a required operational assumption.
- Rollback: stop using the dedicated preview; retain its verified local backup/recovery. Do not downgrade its origin to old code. Production is unchanged. No physical device or installed-PWA acceptance is implied by synthetic tests.
