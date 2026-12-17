# Certificate status fails closed

Until now, the policy service read the binding revocation lists once, at startup, and never their dates: a list stopped by its authority went on saying that nothing was revoked, for ever, and a certificate whose authority gave no list at all counted as not revoked. A signature is now verified only when the status of every certificate on its certification path below the trust anchor is known: a revocation list of the authority that issued the certificate, signed by that authority, says whether it revoked it, and the list is fresh, that is issued no later than five minutes after the time of the check, a margin we chose for clocks that drift apart, before its next update, and, when `BINDING_STATUS_MAX_AGE_HOURS` sets one, issued within that many hours. Only a fresh list gives a status, as in RFC 5280, section 6.3.3: a fresh list that revokes the certificate means "revoked", and no fresh list means "certificate status unknown", with the certificate concerned and the reason: no list, a list not yet valid, one past its next update, or one older than the maximum age. A list past its next update gives no status even for a certificate it revokes: the verdict stays a refusal, and the reason points to the list to renew.

The answer of the verify route now tells apart the signature that holds, the binding altered, the certificate untrusted, revoked, or of unknown status, and the binding unsigned. Integrity comes first: a file whose parts or signature changed reads "altered", whoever signed it. Each consumer treats the new answers as a binding that does not verify:

- the portal journals a stored file served with each, under a message of its own, the certificate concerned among its fields when the status is unknown;
- the export of a sealed copy stops, with the reason, and the name and serial number of the certificate when its status is unknown ([ADR 0011](0011-a-sealed-copy-carries-its-document-labels-attributes.md));
- an upload whose binding is signed reads as not matching the platform's certificate;
- the route that publishes the keys of bound labels gives, at each request, only those whose certificate holds a certification path of known status, which may be none: a reader then sees the warning of a binding the label authority did not sign, and the check against the envelope attributes still decides ([ADR 0010](0010-readers-check-the-bound-label-against-the-envelope-attributes.md)). A bound label carries no signing time, so the validity of a previous certificate is not checked.

The policy service still refuses to start when one of its own certificates has no certification path to a trust anchor, or one that a fresh list revokes; when the status of one of them is unknown, it starts, and logs it. It refuses a list without a next update, which RFC 5280 requires, and one that marks critical an extension it does not process, such as an issuing distribution point or a delta list's indicator: it could not take such a list as complete.

## Considered Options

- **Fail open on unknown status, with a log line**: a stopped list, or an authority that gives none, would leave every certificate it issued trusted, which is what revocation lists exist to prevent.
- **Require a status for the signing certificate alone**: a compromised intermediate authority, revoked by the authority above it, could go on issuing certificates that the platform trusts whenever the list that revokes it is missing or stale.
- **Keep a certificate revoked by a stale list revoked**: more telling in the journal, but a stale list may say what no longer holds, of a certificate on hold since released for one, and the verdict refuses the signature either way.
- **A default maximum age**: a list's next update is its authority's own promise of the next one; a shorter default would refuse the lists of authorities that issue them monthly. A deployment that wants fresher status sets one.
- **Refuse to start when the status of an own certificate is unknown**: an outage of the PKI would then stop the platform's signing, though what it signs stays checkable later; the signature it makes stays verifiable once a fresh list comes.

## Consequences

- Every deployment with trust anchors gives the lists of its authorities, renewed before their next update. `init-env.sh` gives the demo authority a list that revokes nothing and stays fresh ten years, like the authority, in a new `deploy/.env` as in an existing one whose demo authority has none; a Kubernetes deployment sets it in `policy.revocationLists`.
- Lists come from the deployment's settings, read at startup: a new list takes a restart. Fetching lists from distribution points, OCSP, and the extensions refused here belong to later work, behind the same status interface.
- A previous certificate of bound labels whose status is unknown is kept, not set aside, and its key is published again once a fresh list gives its status.
