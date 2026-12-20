# A mission profile is signed by its mission authority, then endorsed

An organisation works in missions, whose rules change from one mission to the next: the security policies they rely on, their participants, the trust anchors and key access servers of each, the algorithms, the journal rules. NATO's Federated Mission Networking bases labelling on the security policy defined for the mission. A national policy can model its missions as values of a context category, as NATO's policy in ADatP-4774 does with its contexts.

A mission is a value of the context category of a national security policy. Its mission profile, an XML document in a namespace of this project, designates that policy, which governs the mission, and the policies under which its documents may be released, each by OID, version and the SHA-256 digest of its SPIF as its authority issued it; it names the identity issuers whose tokens the mission accepts, with the claims each delivers, the mission's security officers, its participants with their trust anchors, certificate status sources, identity issuer and key access groups, its label syntax, algorithms, key access mode, journal rules and authentication levels, and carries its own ADatP-4774 label. The mission authority signs it; the national authority that accredits the system endorses it, with a second signature over the profile and the first signature, so that no mission brings a trust anchor, a KAS or an algorithm that national review has not seen. Both are XML signatures in ecdsa-sha384, made through PKCS#11, and a verifier checks each by path validation from the anchors of its own role. A command line tool assembles, signs, endorses, verifies, compares and prints profiles ([format](../specification/mission-profiles.md)).

## Considered Options

- **A security policy of its own for each mission**: each mission would bring a SPIF of its own, with its equivalences to the national policy. A national policy that already holds its missions as context values needs none, and a mission's documents keep the national policy's labels. A mission policy of its own waits for coalitions.
- **One signature**: the mission authority alone would decide which trust anchors, KAS and algorithms an instance trusts. The endorsement keeps that decision with the national authority that accredits the system.
- **Enveloped signatures over the whole document**: the endorsement, added after the first signature, would break it, unless the first signature excludes the second with an XPath transform, which the platform treats as unsupported elsewhere. Each signature references the profile, and the endorsement the first signature, by their Ids.
- **The tool in a package of its own**: it would duplicate, or depend on, the policy service's SPIF reader, labels, XML signature and trust engine. It lives in the policy service's package, and in its image.

## Consequences

- A profile designates policies by digest: a SPIF changed since its authority published its digest is refused, and a new version of a policy needs a new version of the profile.
- The profile records what missions with partners need, such as the other participants' issuers, brokers, claims and key access groups, and the key access mode, before the platform enforces them.
- A profile carries no signing time: its certificates are checked when it is verified, and certificate status fails closed (ADR 0014).
- Since signatures reference the profile by its Id, a file could hold another profile beside the signed one: the profile is read from its place in the document only, first under the root, and a file that holds anything else there is refused.
