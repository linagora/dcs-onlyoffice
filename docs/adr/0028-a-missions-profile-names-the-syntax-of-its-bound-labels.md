# A mission's profile names the syntax of its bound labels

ADatP-4774 writes a label in XML, and ADatP-4774.7 in JSON. A mission profile names one of the two (ADR 0018), for partners whose tools read JSON, but the platform bound every label in XML. No standard says how the assertion that binds a label to a ZTDF object names the syntax of that label.

In a mission whose profile in force names JSON, the labels bound to new envelopes and sealed copies are in JSON: an object whose one member, `ocl`, holds the originator label. The statement of the assertion keeps the schema that a label in XML has, `urn:nato:stanag:4774:confidentialitymetadatalabel:1:0`, and its format names the syntax: `json-structured`, where a label in XML has `xml-structured`. Its value is text, the canonical form of that object (RFC 8785), which ADatP-4778.1, chapter 5, asks of what a binding covers in JSON; the label authority signs a JSON label in no other form. The policy service chooses the syntax: the panel and the portal name the document's mission when they ask it for the label to bind, and get it as the assertion will hold it. Outside any mission, and in a mission without a profile in force, labels are in XML; a mission that is no longer open keeps the syntax of its profile in force, for the sealed copies of its documents. The label authority signs both syntaxes, whatever the mission, and every reader reads both. Inside an Office file, labels stay in XML: in its bindings, which are Custom XML parts (ADatP-4778.2, section 4.6), and beside each portion, in clear.

## Considered Options

- **The schema `urn:nato:stanag:5636:A:1:elements:json` with the format `json+stanag5636`**, the pair that OpenTDF's SDKs and cross-tests use for a label in JSON: the platform's readers find a label by its schema, so a panel opened before the update would find none in an envelope sealed in JSON, and each reader would have two schemas to look for. OpenTDF's own specification of assertion statements gives a label as its example, with the ADatP-4774 namespace and `json-structured`.
- **An identifier of the JSON schema of ADatP-4774.7**: that schema gives itself none, and a reader opened before the update would find no label either.
- **A JSON object as the value**, as OpenTDF's specification describes `json-structured`: its Go and Java SDKs turn an object into text before they compute the hash that the binding signs, where its JavaScript SDK hashes the object as it stands, so that a binding would verify with one and not with the others. For a text, the three compute the same hash.
- **A label authority that refuses the syntax the mission does not name**: the request to sign a binding names no mission, and one that did would only repeat what the caller says; a panel opened before a new version of the profile would seal nothing until it is reloaded. A syntax is no access rule, and every reader reads both.
- **A panel that chooses the syntax**: each page that seals, and the portal, would write every syntax, and learn each new one.
- **XML once the mission is no longer open**: the sealed copies of one document would change form on the day its mission closes.

## Consequences

- A new version of a mission's profile changes the syntax of what is sealed from then on, and nothing of what was sealed before: a portion takes the new syntax when someone changes it.
- The policy service answers with two forms of a portion's label, from one call so that they give the same originator and dates: the one to bind, and the XML that the file holds in clear.
- The JSON label of a sealed copy is written from the label of the stored file's binding, once its signature is verified: the label authority writes it again itself before it signs, and compares.
- Reading is as tolerant in JSON as in XML: a label that is not in canonical form, or that holds a privacy mark or a member the platform does not know, is read without them. The label authority signs neither.
- The syntax shows in the mission's profile alone, on the Missions page.
- The JSON schema of ADatP-4774.7 is not in the repository, as the XML one is not: tests check the exact text of labels.
