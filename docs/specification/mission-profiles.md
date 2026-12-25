# Mission Profiles

> **License of this text.** Copyright © 2026 [LINAGORA](https://linagora.com). This specification, its schema included, is licensed under [Creative Commons Attribution 4.0 International](https://creativecommons.org/licenses/by/4.0/) (CC BY 4.0).
>
> Suggested credit: "Mission Profiles, version 1, by LINAGORA, CC BY 4.0", with a link to this file.

- **Version:** 1
- **Date:** 19 December 2026
- **Namespace:** `urn:linagora:dcs:mission-profile:1`
- **Schema:** [`mission-profile.xsd`](mission-profile.xsd)
- **Location:** `docs/specification/mission-profiles.md` in [linagora/dcs-onlyoffice](https://github.com/linagora/dcs-onlyoffice)

Version 1 is tied to the namespace above: a document whose root element is `MissionProfile` in that namespace is a mission profile of version 1.

## Contents

- [1. Introduction](#1-introduction)
- [2. Overview](#2-overview)
- [3. The profile](#3-the-profile)
- [4. Signatures](#4-signatures)
- [5. Verifying a profile](#5-verifying-a-profile)
- [Annex A. The profile tool](#annex-a-the-profile-tool)

## 1. Introduction

### 1.1 Purpose

A mission, national or with partners, has a start, an end and participants. A mission profile holds everything that grounds trust for one mission: the security policies it relies on, its participants with their trust anchors, identity issuers and key access servers, the algorithms, the key access mode, the journal rules and the profile's own label. Its mission authority signs it, and the national authority that accredits the system endorses it with a second signature, so that no mission brings a trust anchor, a KAS or an algorithm that national review has not seen.

This specification gives the profile's format and its signature rules, so that other tools can produce and check profiles.

### 1.2 Scope

It covers the profile document (Section 3), its two signatures (Section 4) and their verification (Section 5). It does not cover how an instance imports a profile, which versions it keeps, nor what it enforces of a profile: a profile records the fields that missions with partners need, such as the issuers of other participants and the key access mode, before any instance applies them.

### 1.3 Conventions

The key words MUST, MUST NOT, REQUIRED, SHALL, SHALL NOT, SHOULD, SHOULD NOT, RECOMMENDED, NOT RECOMMENDED, MAY and OPTIONAL in this document are to be interpreted as described in BCP 14 (RFC 2119, RFC 8174) when, and only when, they appear in all capitals. Everything is normative except Section 2 and Annex A.

### 1.4 References

- ADatP-4774, Confidentiality Metadata Label Syntax, and ADatP-4774.1, its implementation guidance.
- Open XML SPIF, schema 2.1.
- XML Signature Syntax and Processing (XMLDSig 1.1), and Exclusive XML Canonicalization 1.0.
- RFC 6931, Additional XML Security Uniform Resource Identifiers, for ecdsa-sha384 and SHA-384.
- RFC 5280, Internet X.509 Public Key Infrastructure Certificate and CRL Profile.
- OpenID Connect Core 1.0.

## 2. Overview

```
MissionProfile
├── Profile Id="profile"        the mission's rules
├── ds:Signature Id="mission-authority"   over Profile
└── ds:Signature Id="endorsement"         over Profile and the first signature
```

A mission is a value of the context category of a national security policy, as NATO's policy in ADatP-4774 models its contexts: the profile designates that policy, which governs the mission, and the policies under which its documents may be released, each by OID, version and the SHA-256 digest of its SPIF as its authority issued it.

## 3. The profile

The `Profile` element MUST carry the attribute `Id` with the value `profile`, and MUST hold, in this order, the elements below. Instants are in UTC, as `xs:dateTime` with `Z`.

### 3.1 Mission

`Mission` carries the mission's identifier `id`, its `version`, a positive integer that MUST grow from one version of the profile to the next, and its `state`, `open` or `closed`. It holds:

- `Name`, the mission's name;
- `Validity`, with `notBefore` and `notAfter`;
- `Context`, with `tagSet`, the name of the governing policy's category whose values are its missions, and `value`, the mission's value in it, which that category MUST define;
- `Release`, with `tagSet`, the name of the governing policy's category that names nations, and one `Nation` for each nation the mission's documents may be released to, each a value that category MUST define.

### 3.2 Policies

`Policies` holds one `Policy` for each security policy the profile designates, with its `oid`, its `version`, as its SPIF's `version` attribute gives it, `1` for a SPIF that gives none, as the SPIF schema's default, and `sha256`, the SHA-256 digest of the SPIF file, in lowercase hexadecimal. Exactly one carries `governing="true"`: the national policy of which the mission is a context value. The others, `governing="false"`, are the policies under which the mission's documents may be released.

### 3.3 Issuers

`Issuers` holds one `Issuer` or more, each an OpenID Connect issuer whose tokens the mission accepts, a participant's own or a broker that re-issues them, with its `url`, the issuer identifier, an `https` address. A profile lists each issuer once. Each `Issuer` holds four `Claim` elements, one for each `role`, `name`, `email`, `username` and `groups`, whose `name` is the claim of that issuer's tokens that delivers it.

### 3.4 Security officers

`SecurityOfficers` holds a `SecurityOfficer` for each person who manages the mission's context value in clearances, by the `issuer`, one of the profile's issuers, and the `subject` that name them.

### 3.5 Participants

`Participants` holds one `Participant` or more, with its `id` and `name`, each holding:

- `Participation`, with the `entry` date and, when known, the `exit` date;
- `TrustAnchors`, one `TrustAnchor` or more: the certificate of a certificate authority, its DER in base64;
- `CertificateStatus`, with `maxAgeHours`, the age beyond which a status answer or a revocation list is no longer fresh, and one `Source` or more: the addresses that give certificate status, revocation lists or OCSP responders;
- `Identity`, with `issuer`, the one of the profile's issuers that vouches for the participant's people, and, when that issuer is a broker that re-issues their tokens, `subjectDomain`, the domain of the subjects it relays for the participant;
- `KeyAccessGroups`, one `KeyAccessGroup` or more: keys that one authority holds, with the group's `id` and that `authority`, each served by one `Kas` or more, with its `url`, an `https` address, and one `KeyFingerprint` or more, the `sha256` of a key that KAS seals with. A participant may hold several groups, such as its own and that of a community of interest it runs.

### 3.6 Label syntax, algorithms, key access, journal and authentication

- `LabelSyntax`, `xml` or `json`: the syntax of the labels bound to the envelopes and the sealed copies that the mission's documents are given, that of ADatP-4774 or of ADatP-4774.7 ([Protected Portions in OOXML](protected-portions-in-ooxml.md), Sections 3.2 and 3.5). Readers read both, and labels inside a file stay in XML.
- `Algorithms/BindingSignatures`: `SignWith`, with the `signature` and `digest` algorithms that sign document label bindings, and `Accept`, the `Signature` and `Digest` algorithms a verifier accepts, by the names of ADatP-4778.2 Edition A Version 2's tables.
- `KeyAccessMode`, `any-of` or `all-of`.
- `Journal`, whose `required` says whether an action whose journal entry cannot be stored is refused.
- `AuthenticationLevels`, the mission's `acr` values, each in a `Level`, the weakest first.

### 3.7 Label

`Label` holds the profile's own ADatP-4774 originator label, under the governing policy, which MUST define it. Its creation date is when the profile was assembled, and its review date the end of the mission's validity.

## 4. Signatures

Two XML signatures follow `Profile`, children of `MissionProfile`, in this order:

1. The mission authority's, with `Id="mission-authority"`, whose `SignedInfo` references `#profile`, and nothing else.
2. The endorsement, with `Id="endorsement"`, whose `SignedInfo` references `#profile`, then `#mission-authority`, and nothing else.

Each signature MUST use Exclusive XML Canonicalization 1.0 as its canonicalization method and as the only transform of each reference, `http://www.w3.org/2001/04/xmldsig-more#ecdsa-sha384` as its signature method and `http://www.w3.org/2001/04/xmldsig-more#sha384` as each reference's digest method, with an EC P-384 key. Its `KeyInfo` holds an `X509Data` whose first `X509Certificate` is the signing certificate, followed by the certificates of the authorities above it, up to the trust anchor excluded.

Since each signature references elements by their Id rather than the whole document, the endorsement, appended after the mission authority's signature, leaves that signature valid; no XPath transform is used.

## 5. Verifying a profile

A verifier holds two sets of trust anchors: the mission authorities' and the endorsing authorities'. A profile is valid when:

1. its root `MissionProfile` holds the `Profile` first, the only element of the document whose Id is `profile`, then the two signatures of Section 4, in their order, and nothing else;
2. each signature holds over exactly the references Section 4 gives, with the canonicalization, the transforms and the algorithms that Section 4 requires;
3. each signature's certificate leads, by a certification path that RFC 5280 validates, to an anchor of its own role's set, each certificate on the path with a known status, fresh, as a revocation list or an OCSP answer gives it; a profile carries no signing time, so certificates are checked when the profile is verified.

A verifier MUST refuse a profile when a certificate's status is unknown. A reader MUST take the profile from the position that point 1 gives, the one the signatures cover, and from nowhere else in the document.

## Annex A. The profile tool

The repository's policy service holds a command line tool, informative here, that implements this specification: `node src/mission-profile.ts` in `policy/`.

- `assemble <settings.json> --spif <file>... --out <profile.xml>` writes an unsigned profile from a settings file in JSON and the SPIFs it designates; it refuses a context value or a release nation that the governing policy does not define, a SPIF whose digest differs from the one designated, a profile label that the governing policy does not define, settings that do not designate exactly one governing policy or that designate a policy twice, and a security officer or a participant whose issuer the settings do not list. The settings name their trust anchor files relative to the settings file; a file may hold several certificates.
- `sign` and `endorse <profile.xml> --key-label <label> [--chain <certificates.pem>] --out <signed.xml>` sign as mission authority and endorse with a key of the PKCS#11 token that `PKCS11_MODULE`, `PKCS11_TOKEN_LABEL` and `PKCS11_PIN` name; `--chain` gives the certificates of the authorities between the key's certificate and the anchor.
- `verify <profile.xml> --mission-anchors <certificates.pem> --endorsing-anchors <certificates.pem> [--revocation-lists <lists.pem>] [--fetch-status]` verifies as Section 5 describes. It takes the revocation lists that an anchor signed, or an authority whose certificate a signature carries, and refuses any other.
- `diff <before.xml> <after.xml>` shows, as lines of path and value, what a version removes and adds, the authentication levels by their position; `print <profile.xml>` lists every field and the subject of each signature's certificate, for review.
