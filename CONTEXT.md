# DCS ONLYOFFICE

Portion-level confidentiality labelling and encryption for documents edited in ONLYOFFICE Docs or one of its forks, following NATO STANAG 4774 and 4778, with every rule read from a security policy.

## Language

### Policy and labels

**Security policy**:
The machine-readable rules of one organisation: classifications, categories, markings and access rules, read from an Open XML SPIF file.
_Avoid_: SPIF (for the concept), policy file

**Policy settings**:
What the deployment gives beside a security policy that it loads as issued: the policy's name and OID, its attribute namespace, its rollup indicator, its national context and its default label.
_Avoid_: SPIF settings, policy configuration

**Attribute namespace**:
The host name under which OpenTDF keeps the attributes derived from a security policy, which every envelope names and which can never change once documents exist.
_Avoid_: attribute domain, OpenTDF namespace (for the concept)

**Rollup indicator**:
The informative category of a security policy that the clear-parts rule adds to a document label when a portion is more restrictive than the base label.
_Avoid_: rollup marker, more-restrictive flag

**National context**:
The category of the tag set of the missions' context values, named in the policy settings, that a portion of a mission space may hold in place of the mission's context value, so that only nationals read it; outside any mission space, no label holds another value of that tag set.
_Avoid_: national mission, national caveat (for the category)

**Default label**:
The label under which a document without a base label counts, and an uploaded file that carries no label: the one the policy settings name, or else the least restrictive label of a policy small enough for its labels to be listed; a larger policy must name one.
_Avoid_: implicit label, fallback label

**Label**:
An ADatP-4774 confidentiality label: one security policy, one classification and a set of categories.
_Avoid_: tag, classification (for the whole label)

**Classification**:
The hierarchical level of a label, such as DIFFUSION RESTREINTE.
_Avoid_: level, grade

**Category**:
A value of a label beside its classification: restrictive (every one must be held to read, such as SPECIAL FRANCE), permissive (holding one is enough, such as Releasable To NATO) or informative (no access rule reads it).
_Avoid_: caveat, mention

**Tag set**:
A named group of categories of one type in a security policy, such as Releasable To.
_Avoid_: category group, tag (for the group)

**Selection limits**:
How many values of one tag set a label must hold at least and may hold at most, as its security policy sets them for every classification; a clearance is not held to them.
_Avoid_: cardinality; minSelection, maxSelection, singleSelection (for the concept)

**Marking**:
The human-readable rendering of a label, in the language the security policy provides.
_Avoid_: label text, banner

**Replacement phrase**:
The phrase that a marking prints in place of the security policy's name, carried by the label's classification, by one of its categories or by the security policy itself; an empty one leaves the name out.
_Avoid_: policy phrase, replacePolicy (for the concept)

**Equivalence**:
A correspondence that the SPIF of one security policy declares between one of its classifications or categories and one of another policy, applied when a label is issued for that other policy, when one of its labels is read, or both.
_Avoid_: mapping (for the concept), translation

**Originator**:
Who a label names as having set it: for a bound label, the person who had the label authority bind it, normally the author who sealed the portion; for a signed document label, the label authority, which computed it.
_Avoid_: owner, signer

**Sensitivity label**:
A Microsoft Purview label defined in one Microsoft 365 tenant, which Office shows and applies that tenant's rules to. It has no categories of its own and nothing for protected portions.
_Avoid_: Purview label, MIP label, AIP label

**Sensitivity label with encryption**:
A sensitivity label that encrypts the whole file it is applied to: Office then opens the file only for the people its permissions name. It protects the file outside the platform, where an envelope protects one portion.
_Avoid_: protection label, protected label

**Label mapping**:
The correspondence between the labels of the security policy and the sensitivity labels of one Microsoft 365 tenant, which gives a document its sensitivity label and reads the one an uploaded file carries.
_Avoid_: correspondence table, crosswalk

**DLP rule**:
A rule of a Microsoft Purview data loss prevention policy, in one Microsoft 365 tenant, that restricts what people may do with the files that carry given sensitivity labels, such as sharing them outside the organisation.
_Avoid_: Purview policy

### Documents

**Document Server**:
The server that runs the editors and co-editing for the portal: ONLYOFFICE Docs, or one of its forks, Euro-Office or ElixirOffice, which the stack can run instead.
_Avoid_: ONLYOFFICE (for the server), editing server, office server

**Workbook**:
A spreadsheet document, edited in the Document Server's spreadsheet editor, whose protected portions are ranges of cells.
_Avoid_: spreadsheet (for the file), Excel file

**Protected portion**:
A part of a document whose text is typed in the labelling panel, never in the document itself, or taken from content already in the document by a protection of existing content, and which carries its own label; the document only shows its placeholder.
_Avoid_: secret paragraph, encrypted block, protected cell

**Protection of existing content**:
Making a protected portion of content already in the document, paragraphs or cells, which its author selected, or which the panel selected from its warning of a copy in clear, and which the author saw and confirmed, warned that it went through the Document Server in clear: the content is protected from then on only, and copies made before keep it.
_Avoid_: retroactive protection, encryption in place

**Place**:
Where a document lies: in the mission space of the mission its metadata names, or outside any mission. Its place decides which labels it may hold, which the panel offers and the policy service checks at each upload and save.
_Avoid_: location, folder (for the concept)

**Placeholder**:
What the document shows of a protected portion: its marking, where the portion sits, which authors cannot edit but through the labelling panel. In a text document it is a locked block; in a workbook, a merged range of locked cells.
_Avoid_: stub, mask

**Portion page**:
The page of the portal that shows the text of one protected portion of a stored document, outside the editor, to a person who may open the document and whose clearance allows the portion's label. A placeholder links to it, so that a reader in Word or Excel reads the portion there.
_Avoid_: viewer, reading page

**Copy guard**:
The refusal, in the labelling panel, the bubble and the portion pages, to let a copy, a cut or a drag take a protected portion's text out of the page, and the panel's search for copies in clear. A courtesy of those pages, not an access control: whoever reads a portion can still photograph the screen, or retype the text, in this document or in another, which the guard does not stop.
_Avoid_: copy protection, DLP

**Portion label**:
The label of one protected portion. The file holds it in clear, for everyone and for other labelling tools, and bound in the portion's envelope. An author changing the portion may raise it to any label their clearance allows; only an administrator whose clearance allows it may lower it.

**Portion lock**:
The right to change or delete a protected portion, held by one author at a time who can edit the document and read the portion; it lapses unless their labelling panel renews it.
_Avoid_: checkout, reservation

**Portion version**:
How many times a protected portion's text or label has changed since it was inserted; the file keeps only its latest envelope.
_Avoid_: revision, history

**Bound label**:
The portion label as the envelope carries it, bound to the envelope by the label authority's signature; envelopes sealed before the label authority signed bindings carry an HMAC under the envelope's own key instead. A sealed copy carries the document label in the same way. Readers are warned of a binding that the label authority did not sign, such as an HMAC or a signature with a key of someone's own. For a reader who can open the envelope, it prevails over the label in clear, which anyone able to edit the file could change, provided it gives the envelope attributes: otherwise the portion is refused. A sealed copy whose bound label does not give its attributes is refused too, and the file inside must carry that label as its own document label.
_Avoid_: assertion label, inner label

**Label syntax**:
The syntax a bound label is written in: XML, or JSON in a mission whose profile names it. It changes nothing of what the label says, nor of who may open what it is bound to, and every reader reads both. Labels inside an Office file, those in clear beside its portions included, are always in XML.
_Avoid_: label format, label encoding

**Label authority**:
The policy service, as the signer of labels' bindings: a document label's binding to the package parts, and to each sealed copy of the document; and each bound label's binding to its envelope, which it signs for an originator who names themselves in the label and whose clearance allows it.
_Avoid_: label signer, trusted labeller, authority (alone, which names a certificate authority)

**Client secret**:
The secret that the policy service's two clients, the portal and the OpenTDF provisioning job, send it with every call but those of signing, of the clearance directory's administration and of the import of mission profiles, which take secrets of their own that only the portal holds. The policy service refuses any call that carries none of them, before it reads who the caller names (`POLICY_CLIENT_SECRET`).
_Avoid_: client credential, portal secret (the provisioning job holds it too), OIDC client secret (the portal's secret at the identity provider)

**Label authority's token**:
The PKCS#11 token that keeps the label authority's two keys, which never leave it, each with its certificate beside it under the same key label: the EC P-384 key that signs document label bindings and the EC P-256 key that signs bound labels. It also keeps the certificates of the authorities above them, as the deployment's PKI delivered them. SoftHSM's in the stack, a hardware security module's or a smart card's where a deployment has one.
_Avoid_: HSM (which names hardware only), keystore

**Client assertion**:
What the portal authenticates with at the identity provider's token endpoint (`private_key_jwt`): a JWT that the portal's key signs, naming the portal as issuer and subject and the provider as audience, whose header names the key and the thumbprint of its certificate. The provider verifies it with the public keys that the portal publishes in its key set, or that it registered. For a provider that cannot verify a signature, a secret that the portal shares with it authenticates the JWT instead (`client_secret_jwt`).
_Avoid_: client secret (the policy service's), signed request, JWT (alone)

**Signed authorization request**:
The parameters of an authorization request in a JWS that the portal's key signs, or that the shared secret authenticates, which the person's browser carries to the identity provider and cannot change. It names the portal as issuer, never as subject: it is no client assertion.
_Avoid_: request object, JAR, signed request (alone)

**Portal's token**:
The PKCS#11 token that keeps the portal's keys, each with its certificate beside it under the same key label: those with which it signs its client assertions, the key it signs with, and those it publishes beside, the next one before a change of key, the previous one after it; and those with which it decrypts the ID tokens that a provider encrypts to it, the key it publishes for encryption, and the previous ones, which still decrypt after a change of key. A token of its own, never the label authority's: the portal holds no PIN of the label authority's token.
_Avoid_: portal keystore, portal HSM

**Trust anchor**:
A certificate authority that a deployment trusts as it configures it, whatever its own validity and extensions, and from which certification paths lead to the certificates that sign bindings. A deployment may configure several, such as its national PKI's root and a partner's.
_Avoid_: trusted CA, trust store, root (an intermediate authority can be a trust anchor too)

**Certification path**:
The certificates from a signing certificate up to a trust anchor, each issued by the next, along which a binding's signature is trusted when each holds (RFC 5280). It is built from the chain that the binding carries and from the certificates the label authority's token keeps.
_Avoid_: trust chain

**Chain**:
The certificates of the authorities above a certificate, its issuer's first: as a PKI delivers them with it, as the label authority's token keeps them, or as a binding carries them after its signing certificate, without a self-signed root. Certification paths are built from chains; a chain alone proves nothing until a path through it reaches a trust anchor.
_Avoid_: certificate bundle

**Certificate status**:
What a fresh revocation list of the authority that issued a certificate, or a fresh answer of an OCSP responder, says of it: good, or revoked. The lists come from the deployment, or from the distribution points the certificate names, and the answers from the responders it names. A list or an answer is fresh from its issue to its next update, and within the maximum age a deployment may set. A certificate that one source revokes is revoked. Every certificate on a certification path below its trust anchor needs a known status; without one, the signature counts as not verified. A list past its next update gives no status, even for a certificate it revokes. Not a **Revocation**, which is a change of clearance.
_Avoid_: revocation (for a certificate), CRL check, validity (which is a certificate's own period)

**Algorithm setting**:
A deployment's choice, by use, among the signature and digest algorithms that ADatP-4778.2 Version 2 lists as mandatory or optional: for binding signatures, those the label authority signs with and those a signature may use to be trusted. Left empty, it is Version 2's tables, and bindings are signed with ecdsa-sha384. A use the platform does not govern yet is refused, not ignored.
_Avoid_: crypto policy, cipher suite

**Signed by another tool, not validated**:
What verifying a binding finds when another tool signed it with a construct that ADatP-4778.2 Annex A allows and the label authority does not support, such as Canonical XML 1.1 or an XPath transform, so that it cannot tell whether the signature holds; or with several MetadataBindings, or a signature that envelops one, once the signature holds and the parts are unchanged, since it cannot tell which label is the document's. The binding is then neither valid nor altered. A binding that another tool signed in a layout it supports verifies as its own do, with the parts of Tables 12 and 13 referenced.
_Avoid_: invalid signature, foreign signature, unsupported (alone)

**Base label**:
The label an author gives to the document's unprotected content. It decides who may open the document; anyone may raise it, but only an administrator whose clearance allows it may lower it. A document without one counts as the default label.

**Upload**:
A DOCX or an XLSX brought into the portal from outside, as the file itself or as the file inside a sealed copy, which the uploader's browser opens. Its base label is the label the file carries, as a bound document label or as a sensitivity label that the label mapping knows, which the upload form reads as soon as the file is chosen, or else one the person uploading it builds step by step; a file that carries none counts as the default label.
_Avoid_: import, deposit

**Restricted document**:
A document whose base label the person's clearance does not allow: the portal lists it with that label's marking only, without its name, and does not open it.
_Avoid_: hidden document, protected document

**Document label**:
The label of the whole document, computed from its base label and its portion labels, and bound to the file as ADatP-4778.2 prescribes, in a binding the policy service signs. It keeps the time it was set, and the date of its review, as long as it stays the same.
_Avoid_: global label, rollup

**Alternative label**:
A label under another security policy that stands for one of a document's labels, its document label, its base label or a portion label, which the equivalences of a SPIF give it; the label authority binds a document's alternative labels under one policy apart from its own labels, and signs them apart. Readers who work under that policy see them in place of the labels they stand for; who may open the document or a portion still follows its own labels.
_Avoid_: translated label, equivalent label

**Release**:
A document's having alternative labels under another security policy than its own, which someone who may modify it and whose clearance allows all its labels asks for, and which every save gives again until someone ends the release or a label has no equivalent there. It changes nothing of who may open the document.
_Avoid_: export (for the concept); a mission profile's release nations, its `Release` element, are the nations its documents may be released to, not releases

**Page marking**:
The marking of the document label, repeated at the top and the bottom of every page. In a text document it sits in a place of its own that authors cannot edit; in a workbook, in the headers and footers of every sheet, which only printing and PDF show.
_Avoid_: banner, header label

**Screen marking**:
The marking of a workbook's document label, shown above and below its editor on the portal's page, in the label's colour, since the spreadsheet editor shows the page marking only when printing.
_Avoid_: banner

**Journal**:
The record of what changed labels and access, which administrators read: each change of a base label or of a protected portion, each deletion of a protected portion and each protection of existing content, made in the panel, with who made it; each copy in clear a panel finds, with whose panel found it and where, as the editor names a paragraph or as a workbook's sheet position and row number do, never as a sheet's name; each document created in a mission space, with its author, its template, its base label and the mission; each upload, with the label read from the file, the base label it got and the mission whose space it went into, and, for a file that came in a sealed copy, the document label bound to the copy; each export of a sealed copy, with who exported it, the document label it carries, the KAS key it is sealed for and those of the portions it holds, and each export refused, with its reason; each save that lowers a label or removes a protected portion, with who took part in the editing session; each save refused because its labels take the document out of its mission space or into one, or because the policy service could not check those of a document of a mission space, with the mission and the reason; each change of a clearance, with the administrator who made it; each pending clearance attached at a sign-in, and each left waiting, with why; each editing session ended because someone may no longer open the document; and each stored file served that no longer matches its signature, whose signature uses an algorithm the algorithm setting does not accept, whose signing certificate is untrusted or revoked, whose signature could not be verified for lack of certificate status, that another tool signed in a way the platform could not validate, that holds none, or that holds a Sensitivity Label Information part; and each import of a mission profile, with the mission, the version and the signers, and each import refused, with the reason and whom the signatures name. Entries are only ever added, and never hold a portion's text. The journal chain links them.
_Avoid_: audit trail, history, log (for the concept)

**Journal chain**:
What links each entry of the journal to the one before it, from an entry of its own that starts it: the digest of an entry covers its content and the digest of the entry before it, so that verifying the journal names the first entry changed, deleted or inserted. The entries recorded before it started belong to the journal but not to the chain, which vouches for none of them.
_Avoid_: blockchain, ledger

**Envelope**:
The encrypted form of a protected portion's text: a ZTDF object that also carries the portion label, bound to it.
_Avoid_: ciphertext, blob, TDF (for the concept)

**Envelope attributes**:
The attribute values an envelope carries, given by its portion label when it was sealed, informative categories aside, against which OpenTDF decides at each opening who gets the envelope's key. Nobody can change them without that key.
_Avoid_: data attributes, envelope policy, KAS policy

**KAS key**:
A key whose public half envelopes and sealed copies wrap their key for, and with which the KAS opens them: the active one, which new envelopes are sealed for and which OpenTDF calls the base key, and the keys rotated out before it, which still open what they sealed. OpenTDF's key registry keeps them, wrapped with a root key, and the stack never deletes one.
_Avoid_: KAS public key

**Sealed copy**:
A copy of a stored document sealed whole in one ZTDF object, for exchange outside the platform. It carries the document label, bound to it by the label authority's signature, and that label's attribute values, informative categories aside, against which OpenTDF decides who gets its key; its protected portions stay inside in their own envelopes. Anyone who may download the document may export one, and anyone whose clearance allows its label may upload one: their browser opens it, and the portal receives the file inside.
_Avoid_: document envelope, ZTDF export, TDF file

**Unencrypted portion**:
A protected portion created before encryption existed, whose text sits in clear in the file; it can still be read, but no longer created.
_Avoid_: legacy portion, clear portion

**Copy in clear**:
All or part of the text of a protected portion whose label is more restrictive than the base label, found in the unprotected content of the portion's own document, in a paragraph of a text document or across the cells of one row of a workbook's sheet, where it is stored in clear for anyone who may open the document.
_Avoid_: leak, leaked text, duplicate, unencrypted portion

### Missions

**Mission**:
What an organisation undertakes, nationally or with partners, from a start to an end, with its participants: a value of the context category of the national security policy, whose rules its mission profile gives.
_Avoid_: operation (for the concept), project, campaign

**Governing policy**:
The security policy that governs a place: in a mission space, the one among those its mission profile designates of which the mission's context value and release nations are categories and the profile's own label is a label, for a national mission the national policy; outside missions, the one the instance names, under whose default label a document without a base label counts.
_Avoid_: main policy, primary policy

**Context value**:
The category of the governing policy that is a mission, in the tag set its profile names: a label that holds it marks a document of the mission, and a clearance that holds it gives a person the mission; under one policy, one mission at a time that is not closed holds it.
_Avoid_: mission tag, mission category

**Mission profile**:
The signed XML document that holds everything that grounds trust for one mission: the security policies it relies on, by OID, version and digest, the identity issuers whose tokens it accepts, with their claims, its security officers, participants, label syntax, algorithms, key access mode, journal rules, authentication levels and its own label. A version only grows; a closed one ends the mission.
_Avoid_: mission settings, mission configuration

**Profile in force**:
The newest version of a mission's profile that the instance holds, once its signatures verify and the policies it designates are loaded as it designates them, which applies to the mission; a newest version that no longer verifies, or designates a policy the instance no longer loads as designated, leaves the mission with none.
_Avoid_: current profile, active profile

**Profile import**:
An administrator's giving the instance a version of a mission's profile, which it keeps once both signatures verify, every policy it designates is loaded with the version and digest it designates, the mission's context value and release nations are categories of the governing policy that no other mission, not closed, holds as context value, and the version is newer than the newest it holds for the mission; a document comes in by an upload instead.
_Avoid_: upload (for a profile), profile deployment

**Open mission**:
A mission whose profile in force says it is open, at a time within its validity; the policy service gives each person those whose context value their clearance holds.
_Avoid_: active mission, current mission

**Mission space**:
The part of the portal where the documents of an open mission lie, for each person whose clearance holds its context value: a document created or uploaded there belongs to the mission, its base label holds the mission's context value, its portions that value or the national context, and none of its labels releases to a nation the profile does not list. Once the mission is no longer open, its documents are listed apart and open to be read only.
_Avoid_: mission folder, mission workspace

**Policy authority**:
The organisation that issues a security policy's SPIF, and may sign it over its whole; an instance trusts its signature from the anchors of the policy authorities, which its settings give.
_Avoid_: SPIF owner, policy issuer (for the signer)

**Mission authority**:
Who signs a mission's profile, first, through PKCS#11.
_Avoid_: mission owner, profile signer

**Endorsement**:
The second signature of a mission profile, over the profile and the mission authority's signature, by the endorsing authority, so that no mission brings a trust anchor, a KAS or an algorithm it has not reviewed.
_Avoid_: countersignature, approval

**Endorsing authority**:
The national authority that accredits the system, and endorses each mission profile, through PKCS#11.
_Avoid_: accreditor (for the signer), countersigner

**Participant**:
A nation or organisation that takes part in a mission, with its entry and exit dates, the trust anchors and certificate status sources of its PKI, the identity issuer that vouches for its people, and its key access groups.
_Avoid_: member, partner (for one participant)

**Security officer**:
A person a mission profile names, by issuer and subject, who manages the mission's context value in clearances, within the profile's participants and dates.
_Avoid_: mission administrator, security manager

### People and access

**Clearance**:
What one person may read under one security policy: the highest classification, the categories held and a validity period.
_Avoid_: habilitation (in English text), entitlement, permissions

**Derived clearance**:
A clearance under one security policy that a person has through one they hold under another, whose SPIF's equivalences say how its people read the first policy's labels: it follows the clearance it derives from, one the person holds under the same policy prevails over it, and it never holds a mission's context value, so that it opens neither a mission's space nor its documents.
_Avoid_: implied clearance, computed clearance, inherited clearance

**Clearance directory**:
The record of every person's clearances, kept apart from the identity provider. The directory knows each person by the issuer of their identity, exactly as the tokens the portal receives name it, and the subject that issuer names them by; their e-mail address is an attribute that administrators see and search.
_Avoid_: attribute store, référentiel (in English text)

**Identity issuer**:
Who vouches for a person's identity in the tokens the portal receives, by its issuer identifier: an identity provider, or, behind an identity broker that re-issues the tokens of the providers it federates, the broker.
_Avoid_: IdP (for a broker), realm

**Pending clearance**:
A clearance granted before its holder's first sign-in, which waits under their identity issuer and e-mail address until that sign-in attaches it to their subject.
_Avoid_: unclaimed clearance, invitation

**Clearance source**:
Where a clearance came from: entered by an administrator, read from the seed files, or received from an identity provider or a directory; under each security policy, one source is authoritative.
_Avoid_: origin, provenance

**Access decision**:
Whether a clearance lets its holder read a label, by the rules of the label's security policy.
_Avoid_: authorization, entitlement check

**Revocation**:
A change of a clearance that lets its holder read less than before: a lower classification, fewer categories, a validity period that ends sooner, or its expiry. It applies to the holder's open editing sessions at once when made on the administration page, within a minute otherwise, and within seconds to what their panel has read.
_Avoid_: withdrawal, de-authorisation
