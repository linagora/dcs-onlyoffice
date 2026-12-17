# The label authority signs each bound label, and readers check it against the envelope attributes

> [ADR 0013](0013-the-label-authority-signs-bindings-and-bound-labels-with-a-key-each.md) supersedes the key this record states: bound labels are signed with a P-256 key of their own, apart from the key that signs document label bindings.

A portion's envelope carries its label twice: bound to it, in an assertion whose binding readers check, and as the attribute values OpenTDF decides access with, the envelope attributes. The first envelopes bound their label with an HMAC under the envelope's own key, which every reader holds, so that any of them could bind another label. The policy service now signs each binding as the label authority, with ES256 and the key that signs document label bindings, for an originator who names themselves in the label and whose clearance allows it, and readers check that signature with the label authority's keys alone. The label authority signs blind: it receives the assertion and the envelope's aggregate hash, which the manifest holds in clear, never the envelope. Anyone signed in can therefore have it bind, to an envelope they cannot open, a lower label that their clearance allows. A second check makes that harmless. At each opening, the panel, the bubble and the portion page compare the label they are about to show with the envelope attributes: the bound label when it designates a valid label, the label in clear otherwise. Nobody can change those attributes without the envelope's key, and the KAS has just released that key on them. A label that gives other attribute values refuses the portion, which then shows neither its text nor that label.

## Considered Options

- **Going back to the HMAC, with the same check**: the check alone keeps readers from being shown a label with other access rules, but anyone able to read a portion could bind another label with the same attribute values, naming anyone as its originator, and readers could not tell it from the author's.
- **Carrying the label authority's certificate in the JWS header**: readers would check the binding with a key that the envelope brings, chosen by whoever wrote the header, and would have to check that certificate against the platform's certificate authorities in the browser.
- **Refusing bindings of unknown or revoked keys**: every portion sealed before a change of signing key would stay unreadable until sealed again, while the check against the envelope attributes already keeps such a label from showing other access rules.
- **A journal of signatures**: the policy service would record each binding it signs, with its originator and the aggregate hash, so that a misleading label could be traced afterwards; it would trace without stopping anything, and hold a record of every portion sealed.

## Consequences

- A label shown with a portion's text always gives the attribute values on which OpenTDF released its envelope's key; a label that does not refuses the portion, whatever signed it.
- Someone able to edit a document can make a portion unreadable to every reader by binding another label to its envelope, as they could by damaging the envelope.
- A person whose clearance allows a portion's label can still have the label authority bind, to its envelope, another label with the same attribute values, one that names them as originator or carries other informative categories, and readers see it signed, without a warning.
- Readers need the policy service to show a portion: while it cannot be reached, the text stays hidden.
- After a change of signing key, readers keep checking bindings with the label authority's previous keys while the policy service keeps their certificates: a previous key that leaks binds labels under the label authority's name, without a warning, until a configured revocation list revokes its certificate or the deployment drops it from its previous signing certificates.
- A change of the attribute values a security policy gives its labels leaves the portions sealed before it refused until they are sealed again, which nobody can do from the panel, since it shows no one their text.
