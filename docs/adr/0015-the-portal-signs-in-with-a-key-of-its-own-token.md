# The portal signs in with a key of its own token

> Since [ADR 0016](0016-the-portal-decrypts-id-tokens-with-a-key-of-its-own-token.md), the portal's token also keeps a key for key agreement, with which the portal decrypts the ID tokens that a provider encrypts to it, and which it publishes for encryption in the same key set.

Until now, the portal authenticated to the identity provider's token endpoint with a secret it shared with the provider, which travelled with every token request and sat in `deploy/.env`, in the provider's configuration and in every copy of either. Whoever read it in any of these places could authenticate as the portal.

The portal now authenticates with an assertion that its own key signs (`private_key_jwt`, RFC 7523). The key, an EC P-256 key, lives in a PKCS#11 token of the portal's own, beside its certificate, and never leaves it, as the label authority's keys do in theirs ([ADR 0012](0012-the-label-authority-keeps-its-key-in-a-pkcs11-token.md)). A job of the policy service's image readies the token, as it readies the label authority's: it generates the key, and keeps beside it the certificate that the deployment's PKI issued, else one that the demo authority issues, whose key therefore reaches both jobs. The assertion's header names the key, by the thumbprint of its members (RFC 7638), and its certificate, by `x5t#S256`, so that a provider finds the key by either.

The portal publishes the public keys of its keys at `/.well-known/jwks.json`, its `jwks_uri`: the key it signs with, and those that a setting names beside it. A change of key publishes the next key first, which the job readies, then signs with it while still publishing the previous one, until the assertions that the previous one signed have expired. The local IdP of the standalone stack takes the key set that the job writes, at its start, since it fetches a `jwks_uri` only when it loads its configuration, before the portal answers.

A shared secret remains a setting, for a provider that cannot verify a signature: `client_secret_jwt`, with which the secret authenticates an assertion and never travels, or, for a provider that takes no assertion, `client_secret_basic` or `client_secret_post`, which send it.

## Considered Options

- **A key in the label authority's token**: the portal would hold the PIN with which bindings and labels are signed, and could sign them in the label authority's name. A token of its own keeps each holder to its own keys.
- **The policy service signs the assertion for the portal**: the policy service would hold the portal's identity at the provider, and whoever may call its signing route could obtain tokens in the portal's name.
- **The local IdP reads the portal's `jwks_uri`**: LemonLDAP::NG fetches it when it loads its configuration, at its start, before the portal answers, and leaves the client invalid until a reload. Real providers that read a `jwks_uri` again keep that path; the local IdP takes the key set from the job.
- **Publishing every key the token holds**: no job deletes a key, so a key replaced long ago would stay published, and keep authenticating as the portal wherever a provider took it. The portal publishes the keys that its settings name.

## Consequences

- The portal's image holds SoftHSM's library and installs `pkcs11js`, as the policy service's does; the code that reaches a token is shared by both, in `@dcs/pkcs11`.
- The demo authority's key, `BINDING_AUTHORITY_KEY`, reaches the jobs of both tokens. With the deployment's own PKI, each job names the public key to certify, and the stack starts once the certificate is given.
- The provider learns the portal's keys from its `jwks_uri`, or from the key set or certificate that a deployment registers there; after a change of key, a provider that registered the key set or the certificate needs the new one before the portal signs with it.
- Losing the token's volume loses the key: the job generates another, which the provider must then learn, as after a change of key.
- In the stack, the local IdP requires the portal's assertion, and the end-to-end tests ask a person's token with the password grant through a client of their own, which the portal's client no longer allows.
