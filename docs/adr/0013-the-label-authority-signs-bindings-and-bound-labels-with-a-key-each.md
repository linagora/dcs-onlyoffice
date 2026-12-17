# The label authority signs bindings and bound labels with a key each

ADatP-4778.2 Edition A Version 2 makes ECDSA with SHA-384 the mandatory algorithm of a binding's signature (Table 4), where Version 1 made ECDSA with SHA-256 mandatory; ECDSA with SHA-256 becomes optional, and SHA-384 digests stay mandatory (Table 3). Until now, one P-256 key in the label authority's token signed both the document label bindings, with ECDSA and SHA-256 ([ADR 0004](0004-the-policy-service-signs-the-document-label-binding.md)), and the labels bound to envelopes and sealed copies, with ES256 ([ADR 0010](0010-readers-check-the-bound-label-against-the-envelope-attributes.md)). The token now holds two keys. An EC P-384 key, under the label `BINDING_SIGNING_KEY_LABEL` names, `binding-signer` by default, signs document label bindings with `ecdsa-sha384`. An EC P-256 key, under the label `BOUND_LABEL_SIGNING_KEY_LABEL` names, `bound-label-signer` by default, signs bound labels with ES256, which the OpenTDF SDK verifies, and the route that publishes the keys of bound labels gives its certificate first, then the previous ones. Each key signs with the digest its curve pairs with. The policy service does not start when the key of bindings is not on P-384 or the key of bound labels not on P-256, and, with trust anchors, when no trusted authority issued either certificate, a configured revocation list revokes it, or it is outside its validity. Verification takes `ecdsa-sha384` and `ecdsa-sha256` alike, so that the files signed before keep verifying.

## Considered Options

- **One P-384 key, with ES384 for bound labels**: the OpenTDF SDK signs and verifies assertions with ES256, RS256 or HS256, not ES384, and the panels, the bubble and the portion page check bound labels with that SDK.
- **One P-256 key signing bindings with `ecdsa-sha384`**: a P-256 key gives 128 bits of security, which a SHA-384 digest does not raise, and a single key keeps signing two formats for two kinds of readers.
- **Keeping `ecdsa-sha256` on the one P-256 key**: Version 2 makes it optional, so a reader that implements the mandatory algorithms only could not verify the platform's bindings.

## Consequences

- Each key changes alone, under a new label: a change of the key of bindings needs no previous certificate, since each stored file carries the certificate its signature was made with, which the trust anchors check; a change of the key of bound labels adds the certificate it replaces to the previous ones, as before.
- A deployment's own PKI certifies two keys: the job that readies the token names both public keys when no certificate is given and no demo authority certifies them, and writes both certificates, each after a line that names its key.
- A token of an earlier version holds its one P-256 key under `binding-signer`: the job refuses a key on another curve than its use needs, and gives that key's certificate. The deployment gives the key of bindings a label the token does not hold yet, and adds that certificate to the previous ones, so that the portions it sealed still open without a warning; the files it signed keep verifying while the trust anchors hold the authority that certified it.
- The previous certificates concern bound labels alone: the policy service sets aside, with a log line, any that is not on P-256.
- The demo authority keeps its P-256 key, and certifies both keys.
