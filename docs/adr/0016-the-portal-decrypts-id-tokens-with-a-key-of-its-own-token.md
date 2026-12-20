# The portal decrypts ID tokens with a key of its own token

An identity provider may encrypt the ID tokens it issues to a relying party, as JWE (RFC 7516), so that the relying party alone reads them; a deployment's provider may do so for every client. The portal's sign-in client, openid-client, decrypts only with a private key that it holds itself, as a WebCrypto key, where the portal keeps its keys in a PKCS#11 token of its own, which never lets them out ([ADR 0015](0015-the-portal-signs-in-with-a-key-of-its-own-token.md)).

The portal's token now keeps a second key, an EC P-256 key for key agreement, which can derive and cannot sign, beside its certificate, which certifies it for key agreement. The job that readies the token generates it, as it generates the key that signs the portal's client assertions. The portal publishes it in its key set, with `use` set to `enc`, `alg` to `ECDH-ES` and an identifier of its own, and decrypts the ID token of a token response in the fetch that it gives openid-client, before openid-client checks it as any other ID token. The token agrees on the secret of each ID token with the provider's ephemeral key, by ECDH; the portal derives the keys from that secret with JOSE's Concat KDF, and decrypts. It accepts ECDH-ES and its variants with AES Key Wrap, with AES-GCM or AES-CBC with HMAC-SHA-2 (RFC 7518, sections 4.6 and 5), and refuses an ephemeral key that is not on its curve before it reaches the token.

A change of key publishes the new key alone, and the portal still decrypts with the previous ones that a setting names, until the provider has read the new key set. The job deletes no key.

## Considered Options

- **openid-client's own decryption, with a key in a setting or a file**: the private key would sit in `deploy/.env`, in a Secret and in every copy of either, against the rule that the platform's private keys live in tokens ([ADR 0012](0012-the-label-authority-keeps-its-key-in-a-pkcs11-token.md)).
- **The token derives the keys too**: PKCS#11 2.40 offers the key derivation functions of ANSI X9.63 with ECDH, not JOSE's Concat KDF, whose input orders the counter, the secret and the other information differently. The secret of each ID token leaves the token, for that one ID token; the key never does.
- **RSA-OAEP**: some providers offer it first, or alone, but it would take a second kind of key in the token, to generate, certify and change. A provider that encrypts to RSA keys only cannot encrypt to the portal; a key of that kind can come with such a provider.
- **Publishing the next key beside the current one, as the keys that sign do**: a provider would encrypt to either, and the portal decrypts with the new key as soon as it publishes it. Publishing it alone, and decrypting with the previous ones, needs one step where a change of the signing key needs two.

## Consequences

- The secret of each ID token is read out of the token, which must let a derived secret be read: a token whose policy forbids it cannot decrypt for the portal.
- The portal decrypts only when it signs in with its key: with a shared secret, it holds no token, and refuses an encrypted ID token.
- The portal refuses at its start a key to decrypt with on another curve than P-256, the curve of the keys that the job generates, on which its decryption is tested.
- The logout sends the provider no ID token that came encrypted: RP-initiated logout carries its hint in a URL, through the browser, where the claims would be left in clear. The portal's logout then names its client and where to send the person back only, and the provider may ask the person to confirm it: until they do, the provider's session goes on.
- The portal does not ask for UserInfo, whose encrypted answers therefore do not concern it.
- LemonLDAP::NG 2.23.4, the stack's local IdP, encrypts no token to a relying party whatever its options say: the end-to-end tests do not see an encrypted ID token until the local IdP encrypts, and the portal's own tests show the decryption with a fictional provider.
