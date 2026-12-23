# Run HeartBeat as one application

Run `npm ci` and `npm run dev` at the repository root on Node 22.15+.
Open http://localhost:3000. The first page starts embedded PostgreSQL and applies
migrations. Use synthetic records only. Don't run the standalone API against
the same data directory. Restart dev after changing the API or contracts.
The optional HAEMOS_API_URL override is only for local testing.

## Public demo

On Vercel, a deployment with none of the server variables below opens a
read-only snapshot of fictional records. Set HAEMOS_DEMO=0 to opt out.
To preview locally, set HAEMOS_DEMO=1 for a production build and start.
Any production variable in the list disables this fallback. Incomplete
configuration stays locked. The snapshot uses a fixed clock and no database.
Regenerate it from the repository root with `node --import tsx scripts/generate-demo.mjs`.

## Deploy

Use the Git repository and commit containing this change. Set the Vercel project
root to `apps/web`, allow source files outside that directory, select Next.js,
and use `npm run build`. Clear any dashboard output directory override.
The web prebuild compiles both workspaces. Server components and actions run
the existing Fastify handlers in process. No separate API URL or public API
proxy is needed. Use a separate database and OIDC client for previews.

### Database

Use PostgreSQL 16 with TLS. Use a trusted admin workstation to set
`DATABASE_MIGRATION_URL` to the direct migration connection with permission
to create the group roles in migration 0009. From the repo root run
`npm run db:migrate` and `npm run db:seed --workspace @haemos/api -- --no-facility` for the role and
permission catalogue. Omit the flag only for a synthetic starter facility.
Never seed development users in production. Grant the haemos_app group to
a dedicated runtime login with no ownership, superuser or BYPASSRLS rights.
Only that login's pooled connection belongs in the application. Keep migration
credentials outside Vercel. Review facility reference data before use.

### Server environment

Set these on the deployment, never as NEXT_PUBLIC variables.

| Variable                                        | Value                                                                                     |
| ----------------------------------------------- | ----------------------------------------------------------------------------------------- |
| DATABASE_URL                                    | TLS PostgreSQL connection for the runtime login                                           |
| PHI_ENCRYPTION_KEY_B64, PHI_BLIND_INDEX_KEY_B64 | Separate 32-byte base64 keys. Preserve existing keys for existing data. Back up securely. |
| JWT_PRIVATE_KEY_B64, JWT_PUBLIC_KEY_B64         | Base64 key pair required by shared API configuration. Web sessions use a separate secret. |
| APP_ORIGIN                                      | Canonical HTTPS origin without a path                                                     |
| OIDC_ISSUER, OIDC_CLIENT_ID, OIDC_CLIENT_SECRET | Confidential OpenID Connect client supporting discovery and authorization code with PKCE  |
| OIDC_STAFF                                      | JSON object mapping the issuer's immutable subject IDs to internal user UUIDs             |
| WEB_SESSION_SECRET                              | Independent 32 random bytes encoded as base64                                             |
| CRON_SECRET                                     | Another independent 32 random bytes encoded as base64                                     |

Register `https://<your-host>/auth/callback` for this client. Provision active
internal human users, a primary facility and effective role assignments in
PostgreSQL. The application does not automatically enroll new identities.
The schema requires a password hash for active humans even for federated login.
Use your approved staff provisioning process. Require the identity provider
to include `mfa` in the signed ID token's `amr` array for MFA roles.
Disable accounts or revoke database sessions to end existing access immediately.
Rotate WEB_SESSION_SECRET when changing identity providers or staff mappings.
Sign-out ends the HeartBeat session only.

### Expiry and verification

Schedule an HTTPS GET to `/api/expiry` every five minutes using a scheduler
that supports this frequency. Set the Authorization header to `Bearer <CRON_SECRET>`.
Alert on non-200 responses and on no successful response for 15 minutes.
Do not operate inventory without scheduling and monitoring this job.

On a [Vercel plan that supports five-minute schedules](https://vercel.com/docs/schedules/cron-jobs/usage-and-pricing),
merge this property into `apps/web/vercel.json` before deployment.
Hobby projects require another scheduler for this frequency.

```json
{
  "crons": [{ "path": "/api/expiry", "schedule": "*/5 * * * *" }]
}
```

After deployment verify staff sign-in, role restrictions, the expiry job,
sign-out and session revocation with synthetic records before any live use.
This integration requires a deployment-specific access and clinical safety review.
