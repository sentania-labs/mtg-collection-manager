# ADR 0006: Registration and administration

Status: accepted, 2026-11-21

## Decision

Accounts may use email addresses as case-insensitive login names, while existing usernames remain valid. Registration is open by default and may be closed by an administrator. Responses do not disclose whether an address already exists. Registration and email-link requests are throttled by client address and name.

SMTP is configured by an administrator. Its password is encrypted at rest with a key derived from `APP_SECRET` and is omitted from responses and logs. Required email verification can only be enabled after an SMTP test succeeds; without SMTP, registration works without verification. Verification and password-reset links carry random tokens, stored only as keyed hashes, single-use and expiring. The public installation URL is configured rather than inferred from request headers; tokens travel in URL fragments and are not sent in web-server request URLs. Existing accounts remain able to sign in.

Administration has users, settings and audit views. An administrator manages the installation and does not use inventory, imports or decks. The API refuses those routes. Promotion of an account with owned data is refused; no data is destroyed. The check is the `account_owns_data` existence probe, evaluated only at promotion time. It runs with the caller's privileges, so row-level security still applies, returns one boolean and never a row, and only an administrator may call it. Administrators gain no read access to another account's owner-scoped rows. An administrator can also mark an account's email as verified (`admin_mark_email_verified`), which clears a pending verification and its tokens. The last active administrator rule remains.

Existing administrators retain their data during migration. If an administrator owns data, create a second, separate administrator and demote the original account to user, as described in DEPLOYMENT.md. Nothing is transferred or deleted. First-start provisioning remains supported, including an email username.

## Consequences

`APP_SECRET` must remain stable or SMTP credentials must be re-entered. Mail delivery requires an external SMTP service; the development profile provides a local catcher. Reset and verification depend on the configured public URL and functioning SMTP. The private token table has no direct application role grants; narrowly scoped database functions handle registration and token operations. Existing ownership policies remain in place.

Password changes invalidate outstanding reset links in the same transaction. The token consumer locks the account before consuming a token, so concurrent password changes and resets cannot leave a stale link usable. Verification and reset links open even if the browser already has a session.
