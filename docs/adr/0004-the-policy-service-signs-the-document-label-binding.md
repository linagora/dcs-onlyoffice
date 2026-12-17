# The policy service signs the document label binding at each save

> [ADR 0013](0013-the-label-authority-signs-bindings-and-bound-labels-with-a-key-each.md) supersedes the algorithm this record states: since ADatP-4778.2 Edition A Version 2, the binding is signed with ECDSA and SHA-384, by a P-384 key of its own.

The ADatP-4778.2 binding of the document label is signed on the server, not by the author: its signature covers package parts that every save rewrites, such as `docProps/core.xml`, so only a party that receives the saved file can sign it, and the editor never holds that file. The portal receives every save from the Document Server; before storing it, it has the policy service compute the document label again from the stored base label and portion labels, replace a different one, and sign the binding with ECDSA P-256 and SHA-256, the profile's mandatory algorithm, over SHA-384 digests. The policy service holds the key because it is the authority on labels; the portal only brings the parts to sign.

## Considered Options

- **The author's browser signs**: the panel sees the document model, not the package parts the signature covers, and any later save would break the signature.
- **The portal signs with its own key**: simpler, but it would vouch for labels it does not compute.
- **An unsigned binding**, which the profile allows: other tools could not tell a label written by the platform from one written by hand.

## Consequences

- A signature proves that the platform computed and bound the label when it stored the file, not who wrote the content.
- The demonstrator signs with a key that a demo certificate authority certifies, which `init-env.sh` generates; the key itself lives in a PKCS#11 token since [ADR 0012](0012-the-label-authority-keeps-its-key-in-a-pkcs11-token.md), which generates it. A deployment would use a certificate from its PKI, and trust its authority.
- Files saved before signing existed get a signature at their next save.
- The label the policy service computes names the label authority as its originator. Since the panel dates each binding it writes, the label keeps the creation and review dates of the label the stored file's signed binding holds while it stays the same, which the portal sends with each save, as it sends the stored custom properties.
