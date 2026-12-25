# Protected Portions in Office Open XML

> **License of this text.** Copyright © 2026 [LINAGORA](https://linagora.com). This specification, its examples included, is licensed under [Creative Commons Attribution 4.0 International (CC BY 4.0)](https://creativecommons.org/licenses/by/4.0/). You may share and adapt it, for any purpose, even commercially, if you give appropriate credit, link to the license and indicate what you changed. The software of this repository that implements it stays under the [GNU Affero General Public License v3.0](../../LICENSE).
>
> Suggested credit: "Protected Portions in Office Open XML, version 1, by LINAGORA, CC BY 4.0", with a link to this file.

- **Version:** 1
- **Date:** 6 December 2026, amended 17, 24 and 25 December 2026 (Annex D)
- **Portion part namespace:** `urn:linagora:dcs:portion:1`
- **Location:** `docs/specification/protected-portions-in-ooxml.md` in [linagora/dcs-onlyoffice](https://github.com/linagora/dcs-onlyoffice)

Version 1 is tied to the namespace above: a Custom XML part whose root element is `portion` in that namespace is a portion part of version 1. The `version` attribute of a portion part (Section 4.3) is the portion's own version and has nothing to do with the version of this specification.

## Contents

- [1. Introduction](#1-introduction)
- [2. Overview](#2-overview)
- [3. Labels](#3-labels)
- [4. The portion part](#4-the-portion-part)
- [5. Placeholders](#5-placeholders)
- [6. The label in clear](#6-the-label-in-clear)
- [7. The envelope](#7-the-envelope)
- [8. Reading a portion](#8-reading-a-portion)
- [9. The label authority](#9-the-label-authority)
- [10. The document label](#10-the-document-label)
- [11. The sealed copy](#11-the-sealed-copy)
- [12. Opening a sealed copy](#12-opening-a-sealed-copy)
- [13. Security considerations](#13-security-considerations)
- [Annex A. Provenance of the examples](#annex-a-provenance-of-the-examples)
- [Annex B. Differences from the OpenTDF text](#annex-b-differences-from-the-opentdf-text)
- [Annex C. Reference implementation](#annex-c-reference-implementation)
- [Annex D. Changes](#annex-d-changes)

## 1. Introduction

### 1.1 Purpose

A document edited on the platform may hold protected portions: paragraphs or cells whose text only the people whose clearance allows their label can read, wherever the file travels. A reader who opens the file in Word, Excel or any other tool sees a placeholder in their place, and the label of each portion in clear. This specification says:

- how a DOCX or an XLSX holds each protected portion, its envelope and its label;
- what a reader checks before it shows a portion's label or text;
- how the document label is bound to the parts of the package, as the label authority signs it;
- how a whole stored document is sealed in one ZTDF object, a sealed copy, and how a sealed copy is opened.

It is written so that another implementation can read and write the files that the platform's labelling panel, portal and policy service read and write.

### 1.2 Scope

This specification covers the Custom XML part that holds each protected portion (Section 4), the placeholder that the document shows and the label in clear (Sections 5 and 6), the envelope with its key access, policy attributes, label assertion and the binding of that assertion (Section 7), the checks of a reader (Section 8), the label authority (Section 9), the document label and its binding to the package (Section 10), and the sealed copy and its opening (Sections 11 and 12).

It does not cover the labelling panel's user interface and portion locks; the page marking, a locked content control in the headers and footers of a text document (in a workbook, the centre section of its headers and footers) that repeats the document label, which a reader only has to ignore as a portion (Section 5.1); the portal's access decisions, storage and journal; the Microsoft Purview sensitivity label that the platform writes beside the document label; the security policy file and the provisioning of OpenTDF from it; or how a KAS decides.

It claims no conformance to ACP-240, or to any other profile of ZTDF. A ZTDF object, in this specification, is an archive as the OpenTDF SDK writes it under OpenTDF specification 4.3.0, and Annex B lists where it differs from the OpenTDF text.

### 1.3 Conventions

The key words MUST, MUST NOT, REQUIRED, SHALL, SHALL NOT, SHOULD, SHOULD NOT, RECOMMENDED, NOT RECOMMENDED, MAY and OPTIONAL in this document are to be interpreted as described in BCP 14, [RFC 2119] and [RFC 8174], when, and only when, they appear in all capitals, as shown here.

Everything is normative except what is marked "Example (informative)" or "Note (informative)", Section 2 and the annexes. The examples come from files that the platform wrote (Annex A); line breaks and indentation were added to them for reading, and `...` stands for key material, digests, signatures and certificates, or for repeated content.

Each requirement is addressed to a role of Section 1.7. Where a sentence describes what the reference implementation does and asks no more of another implementation, it says so.

"base64" is the encoding of [RFC 4648] section 4, with padding; "base64url" is that of section 5, without padding. Element prefixes in examples are `dcs` for the portion namespace, `slab` for the ADatP-4774 label namespace, `mb` for the ADatP-4778 binding namespace, and `ds` for the Custom XML properties namespace.

### 1.4 Terms

- **Platform**: the deployment that reads and writes these files: the portal, the policy service and an OpenTDF platform. `<platform>` stands for the address of the OpenTDF platform, and **the platform's KAS** for its key access server, at `<platform>/kas`.
- **Package**: an Open Packaging Conventions package, a DOCX (a text document) or an XLSX (a workbook).
- **Security policy**: the machine-readable rules of one organisation, read from an Open XML SPIF file: classifications, categories and the rules between them.
- **Label**: an ADatP-4774 confidentiality label: one security policy, one classification and categories. A **label code** is its short form (Section 3.1).
- **Protected portion**: a part of a document whose text the document does not hold in clear: the text lives in the portion's envelope.
- **Placeholder**: what the document shows of a protected portion (Section 5).
- **Portion part**: the Custom XML part that holds a portion's label and envelope (Section 4).
- **Portion label**: the label of one protected portion. **The label in clear** is the portion label as the package states it in the clear (Section 6); **the bound label** is the portion label as the envelope carries it (Section 7.5).
- **Envelope**: the encrypted form of a protected portion's text: a ZTDF object that also carries the portion label, bound to it (Section 7).
- **Envelope attributes**: the attribute values that the envelope's policy carries, from which OpenTDF decides who gets the envelope's key (Section 7.4).
- **Label authority**: the service that signs the bindings of labels: of a portion label to its envelope, of a document label to the package parts and of a document label to a sealed copy (Section 9).
- **Base label**, **document label**: the label of the unprotected content of a document, and the label of the whole document, computed from the base label and the portion labels (Section 10).
- **Sealed copy**: a stored document sealed whole in one ZTDF object (Section 11).
- **Reader**: software that shows a portion's label or text to a person.

### 1.5 References

Normative:

- **[ADatP-4774]** NATO, ADatP-4774 *Confidentiality Metadata Label Syntax*, Edition A Version 1, 20 December 2017 (STANAG 4774). Its implementation guidance is **[ADatP-4774.1]**, Edition A Version 1, November 2021, and **[ADatP-4774.4]**, *Generating Alternative Confidentiality Metadata Labels*, Edition A Version 1, August 2024, says how alternative labels are generated and bound. **[ADatP-4774.7]**, Edition A Version 1, July 2026, gives the JSON syntax of a label.
- **[ADatP-4778]** NATO, ADatP-4778 *Metadata Binding Mechanism*, Edition A Version 1, 26 October 2018 (STANAG 4778). Its implementation guidance is **[ADatP-4778.1]**, Edition A Version 1, November 2021, whose chapter 5 gives the canonical forms of what a binding covers, and **[ADatP-4778.2]**, *Profiles for Binding Metadata to a Data Object*, Edition A Version 2, October 2026, whose chapter 4 is the OOXML profile, and whose Annexes A and B to chapter 1 profile the XML signature of a binding.
- **[OpenTDF]** The OpenTDF specification, version 4.3.0, [github.com/opentdf/spec](https://github.com/opentdf/spec), at commit `8712f7b7abf122f8101c3780f275d03d7b33223c` (17 October 2025): `schema/OpenTDF` and its `json-schema`. The tag `4.3.0` of that repository predates its assertion documents; the file `VERSION` of that commit says 4.3.0, which is the value of `schemaVersion` in the manifests the SDK writes.
- **[Open XML SPIF]** Open XML SPIF 2.1, [xmlspif.org](http://www.xmlspif.org/).
- **[ECMA-376]** Office Open XML File Formats, 5th edition: Part 1 (2016), sections 15.2.5 and 15.2.6 (Custom XML parts); Part 2 (2021), Open Packaging Conventions; Part 4 (2016), Transitional Migration Features.
- **[RFC 2119]**, **[RFC 8174]**, **[RFC 4648]** (base64 and base64url), **[RFC 7515]** (JSON Web Signature), **[RFC 7518]** section 3.4 (ES256), **[RFC 8785]** (JSON Canonicalization Scheme), **[RFC 6931]** (additional XML security URIs), **[RFC 5280]** section 6 (certification path validation), **[RFC 6960]** (OCSP), **[RFC 4516]** (LDAP URLs).
- **[XMLDSig]** XML Signature Syntax and Processing Version 1.1, section 4 (the elements of a signature) and section 6.4.3 (ECDSA signature values), and **[XML-EXC-C14N]** Exclusive XML Canonicalization 1.0.

Where to read the NATO documents is listed in [docs/research/labelling-standards.md](../research/labelling-standards.md), which studied Edition A Version 1 of [ADatP-4778.2]. Version 2 keeps its OOXML profile, `urn:nato:stanag:4778:profile:ooxml:1:2`, and the parts that profile references, in chapter 4 and Tables 12 and 13 where Version 1 has chapter 5 and Tables 5-2 and 5-3; it makes the signature method `ecdsa-sha384` mandatory, where Version 1 made `ecdsa-sha256` mandatory. This specification cites these documents and does not restate them.

Informative: [ADR 0003](../adr/0003-attribute-namespace-declared-by-the-security-policy.md), [ADR 0006](../adr/0006-a-workbook-portion-is-a-user-protected-range.md), [ADR 0010](../adr/0010-readers-check-the-bound-label-against-the-envelope-attributes.md), [ADR 0011](../adr/0011-a-sealed-copy-carries-its-document-labels-attributes.md), [ADR 0013](../adr/0013-the-label-authority-signs-bindings-and-bound-labels-with-a-key-each.md), [ADR 0020](../adr/0020-the-deployment-declares-a-policys-attribute-namespace-beside-its-spif.md) and [ADR 0028](../adr/0028-a-missions-profile-names-the-syntax-of-its-bound-labels.md) of the reference implementation give the reasons for some of the rules below.

### 1.6 Identifiers

- `urn:linagora:dcs:portion:1`: the namespace of the portion part, root element `portion`.
- `urn:linagora:dcs:document:1`: the namespace of the document part, root element `document`.
- `urn:nato:stanag:4774:confidentialitymetadatalabel:1:0`: the namespace of the ADatP-4774 label. It is also the `schema` of a label assertion's statement, whatever the syntax of its label.
- `xml-structured` and `json-structured`: the `format` of a label assertion's statement, which names the syntax of its label, XML (Section 3.2) or JSON (Section 3.5).
- `urn:nato:stanag:4778:bindinginformation:1:0`: the namespace of the ADatP-4778 `BindingInformation` element.
- `urn:linagora:dcs:signature:1`: the namespace of the signature property that names the signed document (Section 10.3).
- `portion-label` and `document-label`: the `id` of the handling assertion that binds a portion label to an envelope, and a document label to a sealed copy.
- `{231B7EB2-2AFC-4442-B178-5FFDF5851E7C}`: the `uri` of the worksheet extension in which ONLYOFFICE writes user protected ranges (Section 5.3).

### 1.7 Conformance

An implementation conforms to this specification as one or more of these roles, and says which:

- **Portion writer**: puts a protected portion into a text document or a workbook. It satisfies the requirements addressed to a writer in Sections 3 to 7.
- **Portion reader**: shows the label or the text of a protected portion. It satisfies the requirements addressed to a reader in Sections 3 to 8.
- **Label authority**: signs the bindings of labels. It satisfies Sections 9 and 10, and Section 11.4.
- **Sealed copy writer**: seals a stored document. It satisfies Section 11.
- **Sealed copy reader**: opens a sealed copy. It satisfies Section 12, and the requirements of Section 8 that Section 12 names.

A claim reads: "Conforms to Protected Portions in Office Open XML, version 1, as a portion reader".

## 2. Overview

*Note (informative).* A text document that holds one protected portion looks like this inside:

```text
document.docx
├── word/document.xml              the placeholder of the portion          (Section 5)
├── word/_rels/document.xml.rels   the relationships to the parts below and to the portion page
├── customXml/item1.xml            the portion part: label in clear and envelope   (Sections 4, 7)
├── customXml/item2.xml            the document label binding, signed        (Section 10)
├── customXml/item3.xml            the document part: base label             (Section 10)
└── customXml/itemProps1.xml ...   the properties of each Custom XML part
```

In a workbook, the placeholder is a merged range of cells and a user protected range in the worksheet; the other parts are the same.

An author seals a portion's text into an envelope in the labelling panel, before the text reaches the Document Server. The envelope is a ZTDF object: it names the platform's KAS, and its policy carries the attribute values of the portion's label, so that OpenTDF gives its key only to people whose clearance allows the label. It also carries the label itself, as a handling assertion that the label authority binds to the envelope with a signature. The package keeps the envelope in the portion part, next to the label in clear.

A reader opens the envelope through the KAS, checks the binding with the label authority's keys, and checks the label that it will show against the envelope attributes, which nobody can change without the envelope's key. A label that does not give the envelope attributes refuses the portion.

The label authority also signs the document label's binding to the parts of the package at each save, and the binding of the document label to a sealed copy, the stored file sealed whole in one ZTDF object, whose key OpenTDF gives only to people whose clearance allows the document label.

## 3. Labels

### 3.1 Label codes

A label belongs to one security policy, read from an Open XML SPIF file ([Open XML SPIF]), which this specification does not restate. It uses these facts about a policy: its name and OID; its classifications, each with a name, a label and cert value (`lacv`, a number) and a hierarchy level; its tag sets, each with a name, an OID and a type (restrictive, permissive or informative); and the categories of each tag set, each with a name and a `lacv`.

The platform writes a label as a short code, in the `label` attribute of a portion part (Section 4.3) and in the tag of a text document's placeholder (Section 5.2):

```text
<policy name>:<classification lacv>/<tag set arc>.<lacv>[+<lacv>...]/...
```

The tag set arc is the last arc of the tag set's OID. The code has one segment for each tag set that has categories in the label. Tag sets come in the order of the policy, and the values of a tag set in the order of the policy. The code of the label DIFFUSION RESTREINTE with the category SPECIAL FRANCE of the tag set Special Handling, whose OID ends in `.1`, in the policy DEMO-FR where DIFFUSION RESTREINTE has the `lacv` 2 and SPECIAL FRANCE the `lacv` 1, is `DEMO-FR:2/1.1`. A code matches `^([^:]+):(\d+)((?:/[^/.]+\.\d+(?:\+\d+)*)*)$`.

A writer MUST write the canonical code. Readers compare codes as strings (Section 8.3): a code whose values come in another order designates the same label, and is not equal to its canonical code.

### 3.2 The ADatP-4774 label

Where a label travels in full, it is an `originatorConfidentialityLabel` element of [ADatP-4774], in the namespace `urn:nato:stanag:4774:confidentialitymetadatalabel:1:0`, except where an envelope or a sealed copy carries it in JSON (Section 3.5). A writer, and the label authority, write it with these elements, in this order, which is that of the ADatP-4774 schema:

- the attribute `ReviewDateTime` on the root element, always: the creation date plus a review period that the label authority sets (five years in the examples), at the start of the day in UTC, as `YYYY-MM-DDT00:00:00Z`;
- `ConfidentialityInformation`, which holds:
  - `PolicyIdentifier`, with the attribute `URI` set to `urn:oid:` followed by the policy's OID, and the policy's name as text;
  - `Classification`, with the classification's name in the policy as text;
  - one `Category` for each tag set that has categories in the label, with the attributes `Type` (`RESTRICTIVE`, `PERMISSIVE` or `INFORMATIVE`), `TagName` (the tag set's name) and `URI` (`urn:oid:` followed by the tag set's OID), which holds one `GenericValue` for each category, with the category's name in the policy as text;
- `OriginatorID`, when the label names an originator: for a person, with the attribute `IDType` set to `rfc822Name` and the person's e-mail address as text; for the label authority, with `IDType` set to `directoryName` and the subject of its signing certificate as text, a distinguished name written as a string as [ADatP-4774] Appendix 1, Table 9 shows it, its most specific part first and its parts separated by a comma and a space;
- `CreationDateTime`, the time the label was created, as `YYYY-MM-DDTHH:MM:SSZ` in UTC.

Category values are the names of the policy, never their `lacv` ([ADatP-4774.1], Table 10). A portion label names its originator, the author who seals the portion; the document label that the label authority signs names the label authority, and keeps the dates of the label that the stored file's signed binding holds while the two designate the same label (Section 10.3).

An envelope and a portion part carry the label as text. A reader MUST NOT reformat it: the label assertion's hash covers its text (Section 7.6).

*Example (informative): the portion label of the examples below.*

```xml
<slab:originatorConfidentialityLabel
    xmlns:slab="urn:nato:stanag:4774:confidentialitymetadatalabel:1:0"
    ReviewDateTime="2031-12-06T00:00:00Z">
  <slab:ConfidentialityInformation>
    <slab:PolicyIdentifier URI="urn:oid:2.25.166231019600111174217682845337071458325">DEMO-FR</slab:PolicyIdentifier>
    <slab:Classification>DIFFUSION RESTREINTE</slab:Classification>
    <slab:Category Type="RESTRICTIVE" TagName="Special Handling"
                   URI="urn:oid:2.25.166231019600111174217682845337071458325.1">
      <slab:GenericValue>SPECIAL FRANCE</slab:GenericValue>
    </slab:Category>
  </slab:ConfidentialityInformation>
  <slab:OriginatorID IDType="rfc822Name">alice.martin@dcs.test</slab:OriginatorID>
  <slab:CreationDateTime>2026-12-06T10:59:26Z</slab:CreationDateTime>
</slab:originatorConfidentialityLabel>
```

### 3.3 Reading a label

A reader of labels MUST read an `originatorConfidentialityLabel` as follows, and MUST NOT take a text that does not follow these rules for a label:

- The text is well-formed XML with no document type declaration. The root element is `originatorConfidentialityLabel` in the label namespace.
- The root holds exactly one `ConfidentialityInformation`, whose child elements are `PolicyIdentifier`, `Classification`, `PrivacyMark` and `Category` elements of the label namespace, and elements of other namespaces: no other element of the label namespace, and no element of no namespace.
- It holds exactly one `PolicyIdentifier` and exactly one `Classification`, each with text that is not empty once white space is trimmed.
- Each `Category` has a `TagName` that is not empty, and at least one child, and all its children are `GenericValue` elements whose text is not empty. A reader finds the tag set by its `TagName`, not by `Type` or `URI`.
- The originator is the text of the `OriginatorID` child, when there is exactly one and its `IDType` is `rfc822Name` or `directoryName`; otherwise there is none.

A reader ignores what else [ADatP-4774] Appendix 1 lets a label carry: a `PrivacyMark`, a `SuccessionHandling`, and the elements and attributes of other namespaces, which it allows other systems to ignore.

The text then designates a label under a security policy: the policy that `PolicyIdentifier` names; when `PolicyIdentifier` has a `URI`, it MUST be `urn:oid:` followed by that policy's OID. The policy, the classification, the tag sets and the categories are found by their names, which match without regard to case but with their accents, and the label MUST satisfy the rules of the policy:

- no classification or category is obsolete;
- a tag set that allows a single value has no more than one, and no tag set has more values than the maximum that it sets;
- the categories that the classification requires are present;
- for each category: its classification is not one that excludes it, and is the one that it requires, if it requires one; no category that it cannot be combined with is present; and the categories that it requires are present.

A text that breaks one of these rules designates no label.

### 3.4 Attribute values

OpenTDF decides who gets an envelope's key from attribute values. A label gives them as follows ([ADR 0003](../adr/0003-attribute-namespace-declared-by-the-security-policy.md) gives the reasons):

- A security policy's attribute namespace is declared beside its SPIF, which is loaded as issued, in the policy settings that the deployment gives ([ADR 0020](../adr/0020-the-deployment-declares-a-policys-attribute-namespace-beside-its-spif.md)), or in the SPIF's extensions, as `<dcs:attributeNamespace name="demo-fr.dcs.linagora.com"/>` in the namespace `urn:linagora:dcs:spif:1`. It MUST be a lower-case host name of at least two labels, and two policies MUST NOT share one.
- The value of an attribute is `https://<namespace>/attr/<attribute>/value/<value>`.
- The classification is the attribute `classification`, with the rule HIERARCHY: its values go from the highest classification down, and two classifications at one hierarchy level make the policy unusable. Each restrictive tag set is an attribute with the rule ALL_OF, and each permissive tag set an attribute with the rule ANY_OF, both named after the tag set. Informative tag sets give no attribute.
- An attribute or a value is its name in the policy written in decomposed Unicode form (NFD), without combining marks, in lower case, with each run of characters other than a to z and 0 to 9 replaced by one hyphen, and no hyphen at either end. Two attributes, or two values of one attribute, that come to the same text, and a name that comes to no text at all, make the policy unusable.
- The attribute values of a label are that of its classification, then those of its categories in restrictive and permissive tag sets, in the order of the label. Readers compare them as sets, whatever their order.

*Example (informative).* The label of Section 3.2 gives:

```text
https://demo-fr.dcs.linagora.com/attr/classification/value/diffusion-restreinte
https://demo-fr.dcs.linagora.com/attr/special-handling/value/special-france
```

A writer MUST NOT seal an envelope or a sealed copy whose label gives no attribute value: the KAS would give its key to anyone signed in.

### 3.5 The label in JSON

The label that an envelope or a sealed copy carries (Sections 7.5 and 11.3) MAY be in the JSON syntax of [ADatP-4774.7]. Everywhere else, in a portion part (Section 4.4) and in a binding of a package (Section 10), a label MUST be in XML. The syntax changes nothing of what the label says: the two texts that give one label in XML and in JSON designate the same label, with the same originator and the same dates.

A writer, and the label authority, write the label as a JSON object with one member, `ocl`, whose value is an object with these members:

- `catl`, when the label has categories: an array of one object for each tag set that has categories in the label, in the order of the label. Its `name` is the tag set's name, its `type` `R` for a restrictive tag set, `P` for a permissive one and `I` for an informative one, its `uri` `urn:oid:` followed by the tag set's OID, and its `vals` the array of the categories' names in the policy;
- `cls`: the classification's name in the policy;
- `dcr`: the time the label was created, as `CreationDateTime` gives it in Section 3.2;
- `drv`: the date of its review, always, as `ReviewDateTime` gives it;
- `orig`, when the label names an originator: an object whose `id` is the e-mail address or the distinguished name that `OriginatorID` holds in Section 3.2, and whose `type` is `rfc822` for an e-mail address, `dir` for a distinguished name;
- `pol`: the policy's name;
- `puri`: `urn:oid:` followed by the policy's OID.

They MUST write the text in the canonical form of [RFC 8785], which [ADatP-4778.1], chapter 5, asks of the JSON that a binding covers: without white space, and with the members of each object in the order of their names, which is the order above for those of `ocl`.

*Example (informative): the label of Section 3.2 in JSON. The text itself has no line break and no indentation.*

```json
{
  "ocl": {
    "catl": [
      {
        "name": "Special Handling",
        "type": "R",
        "uri": "urn:oid:2.25.166231019600111174217682845337071458325.1",
        "vals": ["SPECIAL FRANCE"]
      }
    ],
    "cls": "DIFFUSION RESTREINTE",
    "dcr": "2026-12-06T10:59:26Z",
    "drv": "2031-12-06T00:00:00Z",
    "orig": { "id": "alice.martin@dcs.test", "type": "rfc822" },
    "pol": "DEMO-FR",
    "puri": "urn:oid:2.25.166231019600111174217682845337071458325"
  }
}
```

A reader of labels MUST read a label in JSON as follows, whether or not its text is in canonical form, and MUST NOT take a text that does not follow these rules for a label:

- The text is JSON whose value is an object, and its member `ocl` is an object.
- `pol` and `cls` are strings that are not empty, and `puri`, when there is one, is a string.
- `catl`, when there is one, is an array, and each of its items has a `name`, a string that is not empty, and `vals`, an array of one string or more. A reader finds the tag set by its `name`, not by `type` or `uri`.
- The originator is the `id` of `orig`, when it is a string that is not empty and the `type` of `orig` is `rfc822` or `dir`; otherwise there is none.

An object of the text that names one member several times is not in canonical form, and the label authority never signs it (Section 9.2): a reader MAY refuse such a text, or take the last of these members, as the reference reader does.

A reader ignores what else [ADatP-4774.7] lets the text carry, such as a privacy mark (`pm`), a succession (`dsn` and `scl`) or another label beside `ocl` (`acl`), and the members that it does not know. The text then designates a label under a security policy as Section 3.3 says, `pol` standing for `PolicyIdentifier`, `puri` for its `URI`, `cls` for `Classification` and each item of `catl` for a `Category`.

## 4. The portion part

### 4.1 Registration

A portion writer MUST store each portion in a Custom XML Data Storage part ([ECMA-376] Part 1, section 15.2.5) whose root element is `portion` in the portion namespace. The part is stored under a name such as `customXml/item1.xml`, with the content type `application/xml` that the package's default for `xml` gives, and is the target of a relationship of the type `http://schemas.openxmlformats.org/officeDocument/2006/relationships/customXml` from the package's main part (`word/document.xml` or `xl/workbook.xml`).

A writer SHOULD register the part with a Custom XML properties part (section 15.2.6), as the Document Server's editors do: a `ds:datastoreItem` in `http://schemas.openxmlformats.org/officeDocument/2006/customXml` with a GUID as `ds:itemID` (with or without braces: no reader checks it) and the namespaces used in the part as `ds:schemaRef`, the target of a relationship of the type `http://schemas.openxmlformats.org/officeDocument/2006/relationships/customXmlProps` from the Custom XML part's own relationships part, and with the content type `application/vnd.openxmlformats-officedocument.customXmlProperties+xml`.

*Example (informative): what registers `customXml/item1.xml` in the package of Section 5.2.*

```xml
<!-- word/_rels/document.xml.rels -->
<Relationship Id="rId15"
              Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/customXml"
              Target="../customXml/item1.xml"/>

<!-- customXml/_rels/item1.xml.rels -->
<Relationship Id="rId1"
              Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/customXmlProps"
              Target="itemProps1.xml"/>

<!-- customXml/itemProps1.xml -->
<ds:datastoreItem ds:itemID="06B3FF3B-38E3-D633-8784-F65DCF46217A"
                  xmlns:ds="http://schemas.openxmlformats.org/officeDocument/2006/customXml">
  <ds:schemaRefs>
    <ds:schemaRef ds:uri="urn:linagora:dcs:portion:1"/>
    <ds:schemaRef ds:uri="urn:nato:stanag:4774:confidentialitymetadatalabel:1:0"/>
  </ds:schemaRefs>
</ds:datastoreItem>

<!-- [Content_Types].xml -->
<Override PartName="/customXml/itemProps1.xml"
          ContentType="application/vnd.openxmlformats-officedocument.customXmlProperties+xml"/>
```

The Document Server writes a part again when it saves, and a reader MUST NOT depend on a part's bytes: it writes, for instance, `<dcs:document ... />` as `<dcs:document ...></dcs:document>`. A reader MUST read parts as XML.

### 4.2 Locating portion parts

A reader that reads a package without an editor MUST find the Custom XML parts of the package among:

- the parts named `customXml/item<N>.xml`, where `<N>` is a sequence of decimal digits;
- the targets of the relationships of the type `http://schemas.openxmlformats.org/officeDocument/2006/relationships/customXml`, or of the Strict type `http://purl.oclc.org/ooxml/officeDocument/relationships/customXml`, whose `TargetMode` is not `External`, in the relationships part of any part of the package (`<folder>/_rels/<part name>.rels`), a relative target being relative to the part that the relationships belong to. The reference readers do not read the package's own relationships part, `_rels/.rels`, for this: a writer MUST NOT register a portion part there.

A relationship's target names a part without regard to case. A reader MUST identify a portion part by its root element, `portion` in the portion namespace, and by its `id` attribute, and never by its name. A reader that reads through an editor asks the editor for the parts that declare the portion namespace, and checks each one's root element in the same way.

A package MUST NOT hold two portion parts with one `id`. What a reader does with two is not specified: the reference implementation's readers take the last one, but not in the same order. The labelling panel takes the last in the editor's order, the policy service the last in the plain sort order of the part names, and the portal the last in their numeric sort order, so that the last two differ for parts numbered 10 and above (`customXml/item10.xml` comes before `customXml/item2.xml` in the plain order).

A writer MUST write the relationships parts, the Custom XML parts and the parts that hold placeholders (Section 5) as well-formed XML without a document type declaration. What a reader does with a part that is not is not specified, and the reference readers differ. The label authority skips such a part, except a Custom XML part that mentions the binding namespace, which it takes as a malformed binding (Section 10.5). The portal cannot read the labels of a file in which one of these parts is not well-formed, and keeps that document closed.

### 4.3 The root element

The root element `portion` has three attributes, all required:

- `id`: the portion's identifier, which is also the identifier in its placeholder (Section 5). A writer SHOULD make it a random UUID in lower case with hyphens, as the reference writer does, and MUST make it unique in the package.
- `version`: a decimal integer, 1 for the portion's first envelope and, when a change of its text or label writes a new envelope, one more than the envelope it replaces. The labelling panel reads a missing `version` as 0 and ignores a part whose `version` is not an integer; no other reader uses it.
- `label`: the portion label's code in clear (Section 3.1).

A writer MUST give `id` and `label` a value that is not empty. What a reader does with a part that lacks one, or gives it an empty value, is not specified, and the reference readers differ: the labelling panel ignores a part that lacks `id` or `label` and accepts an empty value, the policy service ignores a part for which either is empty or lacking, and the portal's reader requires neither to be non-empty.

A writer MUST write the children `label` and `content`, in this order, in the portion namespace. A reader finds each by its name (Sections 4.4 and 4.5).

### 4.4 The label element

`dcs:label` holds one element: the portion's ADatP-4774 label (Section 3.2). A portion writer MUST write the same label as the code in the `label` attribute designates, and SHOULD write the text that is the statement of the envelope's label assertion (Section 7.5) or, when that statement is in JSON, the same label in XML, with the same originator and the same dates. A reader reads the first element child of the first `dcs:label` element. The element is the label in clear, in full: it names the portion's originator.

### 4.5 The content element

`dcs:content` holds the envelope, in the encoding that its `encoding` attribute names. A reader reads the first `content` element of the portion namespace in the part, and the text of the element without the white space around it.

- `ztdf`: the text is the base64 of the envelope, a ZIP archive (Section 7.1). A writer MUST write this encoding, with the padding of [RFC 4648] section 4 and without white space in the text. A reader that cannot decode the text as base64 treats the envelope as damaged; the reference reader decodes it as the web platform's `atob` does, which ignores white space.
- `base64`: the text is the base64 of the portion's text in UTF-8. This is an unencrypted portion, which an earlier version of the platform wrote before it encrypted portions. A writer MUST NOT write it. A reader MUST read it (Section 8.5).
- Any other value of `encoding`, or no `content` element: the portion has no readable content.

The text of a portion is UTF-8 text. A writer SHOULD NOT seal more than 20,000 characters, counted as Unicode code points, in one portion: every change sends the whole part through co-editing twice, and this limit keeps it far below the Document Server's message limit.

*Note (informative).* The reference writer makes the text of paragraphs by joining them with a line feed. It makes the text of cells as a copy from a grid does: the rows separated by a line feed, the cells of a row by a tab, and a cell that holds a tab, a line feed, a carriage return or a quote written between quotes, with its quotes doubled.

*Example (informative): the portion part of a text document, with the label as in Section 3.2 and the envelope abridged.*

```xml
<dcs:portion xmlns:dcs="urn:linagora:dcs:portion:1"
             id="e85f8d6d-0d01-4aa5-b550-3baea20330dc" version="1" label="DEMO-FR:2/1.1">
  <dcs:label>
    <slab:originatorConfidentialityLabel xmlns:slab="urn:nato:stanag:4774:confidentialitymetadatalabel:1:0"
                                         ReviewDateTime="2031-12-06T00:00:00Z">
      ...
    </slab:originatorConfidentialityLabel>
  </dcs:label>
  <dcs:content encoding="ztdf">UEsDBBQACAgAAG1Xhl0AAAAA...</dcs:content>
</dcs:portion>
```

### 4.6 Changing and deleting a portion

When a portion's text or label changes, the writer replaces its portion part with a new one, of the same `id` and the next `version`, and the label in its placeholder with the new label (Section 6). The package keeps only the latest envelope of a portion: a writer MUST NOT leave the old part. When a portion is deleted, the writer removes its placeholder and its part. The reference implementation writes each of these, with the document part and the binding of the document label that the portion's label gives (Section 10) and the page marking, in one step of the editor's history, so that one undo reverts them all.

## 5. Placeholders

### 5.1 Which portions count

In a text document, a portion is a placeholder that holds a portion tag (Section 5.2). A portion part with no placeholder is no portion: a reader MUST NOT show it, and the document label does not count it. A placeholder whose part is missing or cannot be read is a portion that a reader cannot read ("unavailable", Section 8.1).

In a workbook, a portion is both a user protected range named with the portion's `id` and a portion part with that `id` (Section 5.3). A range with no part, and a part with no range, are no portion. A workbook holds no label in its placeholder: the part's `label` attribute stands for it.

A content control whose tag is not a portion tag is no placeholder. The page marking, for instance, is a locked content control in the first block of each header and the last block of each footer whose tag is `{"v":1,"kind":"page-marking","label":"<label code>"}`: it has no `id`, and a reader MUST ignore it as a portion.

### 5.2 In a text document

A portion writer MUST write the placeholder of a portion as a block-level content control, a `w:sdt` element, whose properties hold a `w:tag` with the portion tag: the compact JSON text

```json
{"v":1,"id":"<portion id>","label":"<label code>"}
```

with the members in this order, and `<label code>` the portion label's code (Section 3.1). `v` is the version of the tag form and is 1.

A reader MUST ignore a content control whose tag is not JSON, or is not an object that has a string `id` and a string `label`. The labelling panel also ignores a tag whose `v` is not 1; the portal and the policy service do not look at `v`.

A placeholder lies in the main document part, or in a header or a footer. A reader that reads a package without an editor MUST look in `word/document.xml`, `word/header<N>.xml` and `word/footer<N>.xml`, where `<N>` may be empty or a sequence of digits, as the Document Server names them; it MUST read the `w:val` of each `w:tag` in them.

A writer SHOULD also:

- lock the content of the placeholder: `<w:lock w:val="sdtContentLocked"/>`, so that nobody changes it other than through the labelling panel;
- give the content control an alias, such as "Protected portion", and a border in the colour of the label's marking;
- make the control's content one paragraph that shows the label's marking, then a separator and a phrase that says that the paragraph is a protected portion, the whole as a hyperlink to the portion's page.

The link of a placeholder is `<portal>/documents/<document id>/portions/<portion id>`, with each identifier percent-encoded as `encodeURIComponent` does. The editor writes it as an external relationship of the part that holds the control, and repeats it as the hyperlink's tooltip. It names the document and the portion and nothing else: a placeholder, its link and its relationships MUST NOT carry the portion's text.

*Example (informative): a placeholder in `word/document.xml`, and the relationship that its hyperlink uses.*

```xml
<w:sdt>
  <w:sdtPr>
    <w:alias w:val="Protected portion"/>
    <w:tag w:val="{&quot;v&quot;:1,&quot;id&quot;:&quot;e85f8d6d-0d01-4aa5-b550-3baea20330dc&quot;,&quot;label&quot;:&quot;DEMO-FR:2/1.1&quot;}"/>
    <w15:appearance w15:val="boundingBox"/>
    <w:lock w:val="sdtContentLocked"/>
    <w:border w:val="single" w:color="e8590cff" w:sz="4" w:space="0"/>
  </w:sdtPr>
  <w:sdtContent>
    <w:p>
      <w:hyperlink r:id="rId18"
                   w:tooltip="https://portail.dcs.localhost/documents/exercise-northwind-52511fe7/portions/e85f8d6d-0d01-4aa5-b550-3baea20330dc">
        <w:r><w:t xml:space="preserve">DIFFUSION RESTREINTE – SPÉCIAL FRANCE – protected portion</w:t></w:r>
      </w:hyperlink>
    </w:p>
  </w:sdtContent>
</w:sdt>

<!-- word/_rels/document.xml.rels -->
<Relationship Id="rId18"
              Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink"
              Target="https://portail.dcs.localhost/documents/exercise-northwind-52511fe7/portions/e85f8d6d-0d01-4aa5-b550-3baea20330dc"
              TargetMode="External"/>
```

### 5.3 In a workbook

A portion writer MUST write the placeholder of a portion as a user protected range ([ADR 0006](../adr/0006-a-workbook-portion-is-a-user-protected-range.md)): in the `extLst` of the worksheet that holds it, an `ext` element whose `uri` is `{231B7EB2-2AFC-4442-B178-5FFDF5851E7C}` holds `userProtectedRanges`, and in it a `userProtectedRange` whose `name` is the portion's `id` and whose `sqref` is the range of cells of the placeholder. These elements are in the SpreadsheetML main namespace. A writer SHOULD list no editor in the range, so that nobody changes the cells other than through the labelling panel. The range is an extension of ONLYOFFICE: another spreadsheet editor keeps it in the file and need not enforce it (the ADR records that Microsoft Excel does not).

A reader that reads a package without an editor MUST look for the ranges in the worksheets `xl/worksheets/sheet<N>.xml`, and take the `name` of each `userProtectedRange` of that `ext` as the id of a placeholder.

A writer SHOULD also:

- merge the cells of the range, put the label's marking, a separator and a phrase that says that the cells are a protected portion in the merged cell, in bold and underlined, with the text wrapped and centred, in the label's colour, with medium borders of that colour on the four sides;
- link the whole range to the portion's page, as Section 5.2 says: a `hyperlink` of the worksheet whose `ref` is the range, with an external relationship of the worksheet.

A writer MUST insert the placeholder only in cells that are empty, not merged and not part of another portion, and that hold no formula. When a portion's text is protected from cells that already hold it, the writer replaces them with the placeholder.

*Example (informative): the placeholder of a portion in the worksheet `xl/worksheets/sheet1.xml`; the cell `F4` holds the placeholder's text as a shared string.*

```xml
<mergeCells count="1"><mergeCell ref="F4:G4"/></mergeCells>
<hyperlinks><hyperlink r:id="rId1" ref="F4:G4"/></hyperlinks>
<extLst>
  <ext uri="{231B7EB2-2AFC-4442-B178-5FFDF5851E7C}">
    <userProtectedRanges>
      <userProtectedRange name="04c1ccc2-432c-4faa-b042-fc783b931749" sqref="F4:G4"></userProtectedRange>
    </userProtectedRanges>
  </ext>
</extLst>
```

## 6. The label in clear

The package states a portion's label in clear in these places, where any tool can read it without the envelope: the tag of its placeholder (a text document), the `label` attribute of its portion part, and the label of the part's `dcs:label` element. In a workbook, the part's `label` attribute is also the placeholder's label.

A portion writer MUST write the same label in all of them. The reference implementation does so in one step of the editor's history, so that co-authors never see them disagree.

The label in clear is not trusted. Anyone able to edit the file can change it. A reader decides what to show with the bound label and the envelope attributes (Section 8), never with the label in clear alone. The document label is computed from the labels in clear, by the label authority at each save (Section 10.6): its signature says that the label authority computed the document label from them, not that they match the bound labels.

## 7. The envelope

### 7.1 The ZTDF object

An envelope is a ZTDF object as the OpenTDF SDK writes it under [OpenTDF] version 4.3.0: a ZIP archive with two entries at its root, `0.payload`, the encrypted text, and `0.manifest.json`, the manifest. The reference SDK stores both entries without compression. A reader MUST read the manifest from `0.manifest.json` and the payload from `0.payload`, which is also what `payload.url` says in the manifests that the SDK writes.

The payload, once decrypted, is the portion's text in UTF-8. The text is encrypted with AES-256-GCM, in segments, with a key that the KAS gives.

This specification does not restate the objects of [OpenTDF]. It adds the requirements below, which a writer MUST follow and on which a reader MAY depend.

### 7.2 The manifest

The manifest is a JSON object with these members:

- `payload`: `type` `reference`, `url` `0.payload`, `protocol` `zip`, `isEncrypted` `true`, and a `mimeType`, which is `unknown` in the envelopes of portions, as the SDK writes it when it is given no media type;
- `encryptionInformation` (Sections 7.3 and 7.4);
- `assertions`: an array that holds exactly one assertion, the portion label assertion (Section 7.5);
- `schemaVersion`: `4.3.0`.

A writer MUST write `schemaVersion` at the top level of the manifest. The SDK reads it, or else `tdf_spec_version`, to decide how an assertion's binding is made (Section 7.6): a manifest that states neither is read as the earlier 4.2.2 form, which makes `assertionSig` from the hexadecimal text of the hashes, so that a binding of this specification does not verify with it.

A portion writer MUST write the one assertion above and no other. A reader leaves any other assertion to the SDK, which verifies the binding of every assertion of a manifest: with the key that the reader gives it for the assertion's `id` (Section 8.2) and, for any other `id`, under the envelope's own key.

### 7.3 Key access

`encryptionInformation` has `type` `split`, one `keyAccess` array, a `method`, the `integrityInformation` and the `policy`. A writer MUST write exactly one key access object, and set:

- `url`: the platform's KAS, `<platform>/kas`. What a reader does with another address is in Section 8.2, step 5, and, for a sealed copy, in Section 12;
- `protocol`: `kas`;
- `type`: how the key is wrapped for the KAS's key. The reference stack's base key is hybrid post-quantum, `hpqt:secp384r1-mlkem1024`, so its objects are `hybrid-wrapped` and carry its `kid`, `hybrid-1`; for other keys, the SDK also writes `wrapped`, `ec-wrapped` and `mlkem-wrapped`;
- `wrappedKey`, `encryptedMetadata` and `policyBinding` (`alg` `HS256`), as [OpenTDF] defines them, and `schemaVersion` `1.0`, which the SDK writes and [OpenTDF] does not define (Annex B).

The `method` is `AES-256-GCM`, streamable, with its `iv`. `integrityInformation` has a `rootSignature` whose `alg` is `HS256`, `segmentHashAlg` `GMAC`, the `segments`, and the defaults `segmentSizeDefault` 1048576 and `encryptedSegmentSizeDefault` 1048604. A segment has its `hash`, in base64, and its `segmentSize` and `encryptedSegmentSize`, each of which the SDK leaves out when it equals its default. A reader does not check these members itself: the SDK checks `integrityInformation` while it decrypts, and fails the opening when it does not match.

### 7.4 The policy and the envelope attributes

`encryptionInformation.policy` is the base64 of a JSON object `{"uuid":"<UUID>","body":{"dataAttributes":[{"attribute":"<value>"}, ...],"dissem":[]}}`. The `attribute` values are the attribute values of the portion label (Section 3.4), informative categories aside: they are the envelope attributes. Nobody can change them without the envelope's key: the KAS checks the policy against its binding, in the key access object, before it releases the key ([OpenTDF], key access object).

A reader reads the envelope attributes from `body.dataAttributes[].attribute`. When the policy cannot be decoded and read, or an `attribute` is not a string, the envelope is damaged.

### 7.5 The portion label assertion

A portion writer MUST write one assertion, with these members:

- `id`: `portion-label`;
- `type`: `handling`;
- `scope`: `tdo`;
- `appliesToState`: `unencrypted`;
- `statement`: `format`, `xml-structured` or `json-structured`, `schema` `urn:nato:stanag:4774:confidentialitymetadatalabel:1:0`, and `value`, the portion label as a string that holds, for `xml-structured`, the XML text of Section 3.2 and, for `json-structured`, the JSON text of Section 3.5. The label SHOULD be the label of the portion part's `dcs:label` element;
- `binding`: `method` `jws` and `signature`, the compact JWS of Section 7.6.

A writer writes one syntax or the other, as its deployment chooses. In the reference implementation, the label authority gives the panel the statement to write: in the syntax that the profile of the document's mission names ([Mission Profiles](mission-profiles.md), Section 3.6), and in XML outside any mission. An envelope keeps the syntax it was sealed with until a change of its portion replaces it (Section 4.6), so a document MAY hold envelopes of both.

A reader finds this assertion as the first assertion whose `id` is `portion-label` and whose `statement.schema` is the label namespace. It MUST read the label of its `value` in both syntaxes, whatever the document it is in. The reference reader does not look at `format`: a reader that does MUST accept `xml-structured`, `json-structured` and `xml` (Section 7.7). The label of its `value` is the bound label.

*Note (informative).* The `value` of a label in JSON is a string that holds the JSON text, not a JSON object. The SDKs of OpenTDF compute one hash (Section 7.6) for a string; for an object, the JavaScript SDK hashes the object as it stands, where the Go and Java SDKs first turn it into text, so that a binding made by one would not verify with the others.

*Example (informative): the manifest of the portion part of Section 4.5, abridged.*

```json
{
  "payload": { "type": "reference", "url": "0.payload", "protocol": "zip", "isEncrypted": true, "mimeType": "unknown" },
  "encryptionInformation": {
    "type": "split",
    "keyAccess": [
      {
        "type": "hybrid-wrapped",
        "url": "https://tdf.dcs.localhost/kas",
        "protocol": "kas",
        "wrappedKey": "...",
        "encryptedMetadata": "...",
        "policyBinding": { "alg": "HS256", "hash": "..." },
        "schemaVersion": "1.0",
        "kid": "hybrid-1"
      }
    ],
    "method": { "algorithm": "AES-256-GCM", "isStreamable": true, "iv": "..." },
    "integrityInformation": {
      "rootSignature": { "alg": "HS256", "sig": "..." },
      "segmentHashAlg": "GMAC",
      "segments": [ { "hash": "...", "segmentSize": 71, "encryptedSegmentSize": 99 } ],
      "segmentSizeDefault": 1048576,
      "encryptedSegmentSizeDefault": 1048604
    },
    "policy": "..."
  },
  "assertions": [
    {
      "id": "portion-label",
      "type": "handling",
      "scope": "tdo",
      "appliesToState": "unencrypted",
      "statement": {
        "format": "xml-structured",
        "schema": "urn:nato:stanag:4774:confidentialitymetadatalabel:1:0",
        "value": "<slab:originatorConfidentialityLabel xmlns:slab=\"urn:nato:stanag:4774:confidentialitymetadatalabel:1:0\" ReviewDateTime=\"2031-12-06T00:00:00Z\">...</slab:originatorConfidentialityLabel>"
      },
      "binding": { "method": "jws", "signature": "eyJhbGciOiJFUzI1NiJ9.<payload>.<signature>" }
    }
  ],
  "schemaVersion": "4.3.0"
}
```

*Example (informative): the policy of that envelope, once decoded.*

```json
{"uuid":"d55fe35c-4083-4a97-b447-2e2747c7c6b5","body":{"dataAttributes":[{"attribute":"https://demo-fr.dcs.linagora.com/attr/classification/value/diffusion-restreinte"},{"attribute":"https://demo-fr.dcs.linagora.com/attr/special-handling/value/special-france"}],"dissem":[]}}
```

### 7.6 The binding

The binding of the label assertion is a JWS in compact serialization ([RFC 7515]), `<header>.<payload>.<signature>`, made by the label authority and never by the writer (Section 9.2):

- the header, once decoded from base64url, is exactly the text `{"alg":"ES256"}`: no space, no other member, and in particular no member that names a key, such as `jwk` or `x5c`, with which the SDK would verify the signature;
- the payload, once decoded from base64url, is the compact JSON text `{"assertionHash":"<hash>","assertionSig":"<signature>"}`, with these two members in this order;
- `assertionHash` is the SHA-256 digest, in 64 lower-case hexadecimal digits, of the assertion in the canonical form of [RFC 8785] with its `binding` left out: the five members `appliesToState`, `id`, `scope`, `statement` (itself with `format`, `schema` and `value`) and `type`, in that order, written as JSON writes strings, in UTF-8;
- `assertionSig` is the base64 of the segment hashes of the envelope, each decoded from the base64 of `integrityInformation.segments[].hash` and all in order, followed by the 32 bytes of the assertion hash. With the single segment of a portion, it is that segment's hash and the assertion hash. A reader recomputes it from the manifest: it binds the assertion to this envelope;
- the signature is that of ECDSA with the curve P-256 and SHA-256, over the ASCII bytes `<header>.<payload>` with the header and payload as written, in the form of [RFC 7518] section 3.4: the 64 bytes R followed by S, in base64url, with no DER structure.

*Note (informative).* The OpenTDF SDK that the reference implementation vendors, 0.21.0-hybrid.1, checks the ES256 signature of an assertion's binding (step 6 of Section 8.2) as a DER structure, where this section has R followed by S. The reference reader therefore converts the 64 bytes to DER before it hands the signature to the SDK; its source says that the SDK takes R followed by S from version 0.22.0 (web-sdk#987), which makes the conversion unnecessary. The reference reader checks the signature itself, in step 4 of Section 8.2, on the 64 bytes.

*Example (informative): the header and the payload of the binding of Section 7.5, decoded.*

```text
{"alg":"ES256"}
{"assertionHash":"d7beac40f6ae10578ab448483f8d6599a23594518e4a0350a95d31762e364630","assertionSig":"..."}
```

### 7.7 Earlier envelopes

Envelopes that the platform sealed before it changed two choices stay in files, and a reader MUST still read them:

- **The statement format `xml`.** The assertion is the same, with `statement.format` set to `xml` (and `assertionHash` computed with `xml`). For a label in XML, writers MUST write `xml-structured`, the format that [OpenTDF] names for an XML statement; the label authority still signs the binding of the earlier one (Section 9.2).
- **The binding under the envelope's own key.** The header is exactly `{"alg":"HS256"}`, the signature is an HMAC with SHA-256 under the envelope's key, which the KAS gives to everyone who may read the portion. A reader MUST treat such a binding as not signed by the label authority (Section 8.4), since anyone able to read the portion could bind another label with it. A writer MUST NOT write it.

A portion part may also hold an unencrypted portion (Section 4.5).

## 8. Reading a portion

### 8.1 Outcomes

A portion reader reads each portion with one of these outcomes:

- **unavailable**: the portion has no part, or no readable content (Section 4.5);
- **unencrypted**: the content is an unencrypted portion (Section 8.5);
- **damaged**: the envelope is not valid base64, its binding is not accepted (Section 8.2, step 3), its policy cannot be read, or the SDK raises one of its errors for an envelope that is invalid, altered or undecryptable: `InvalidFileError`, `IntegrityError` and `DecryptError`, the last two being kinds of the first, as is `UnsafeUrlError`, which the SDK raises when none of the key access objects of a split names a KAS that the reader allows (Section 8.2, step 5); the reader does not try again until the envelope changes;
- **failed**: a service the reader needs did not answer, a request outlasted its limit, or the SDK raised any other error, which the reader does not count as damage; the reader may try again later (Section 8.6);
- **denied**: the KAS did not give the key: the person's clearance does not allow the label;
- **refused**: the label that the reader would show does not give the envelope attributes (Section 8.3);
- **opened**: the reader has the text, and the label to show with it (Section 8.3), with its warnings (Section 8.4).

A reader MUST NOT show a portion's text in any outcome other than opened and unencrypted.

### 8.2 Steps

A reader MUST read an encrypted portion in this order, and a step that fails ends the reading with the outcome it names.

1. **The content.** Take the portion's part (Section 4.2) and its content (Section 4.5). A part that holds no readable content gives unavailable; the encoding `base64` gives unencrypted. For `ztdf`, decode the text as base64; if it is not, the envelope is damaged.
2. **The manifest.** Read the manifest, without asking the KAS for anything. Find the portion label assertion (Section 7.5).
3. **The header.** When the assertion exists, the first segment of its `binding.signature`, decoded from base64url, MUST be exactly `{"alg":"ES256"}` or exactly `{"alg":"HS256"}`. Any other header, an assertion with no binding, or a signature that is not a string, makes the envelope damaged. A reader MUST NOT go further: the SDK would verify a binding with the key that a header names.
4. **The label authority's keys.** For an ES256 header, check the signature (Section 7.6) with each of the label authority's keys, in the order that Section 9.1 gives them. The first key that verifies it is the verifying key, and the binding is **label-authority**. When no key verifies, and the reader had held those keys since an earlier reading, it asks the label authority for its keys again, once, unless another reading did since: the label authority may have changed its key; with no verifying key, the binding is **unverified**. An HS256 header gives the binding **envelope-key**. An envelope with no label assertion has no bound label, and its binding is envelope-key too.
5. **The key.** Ask the platform's KAS for the key. A reader MUST NOT send a key request to an origin other than the platform's: it allows the SDK the platform's KAS and no other. The reference SDK compares origins only, not paths. It leaves out the key access objects whose origin is not the platform's and goes on with those that remain, so that an envelope with a key access object for the platform and another for a different origin opens; it raises an error, which makes the envelope damaged (Section 8.1), only when a split of the key (the key access objects that share a `sid`, or all of them when none has one) is left with none. Section 7.3 therefore asks writers for more than the reference reader checks. A sealed copy gets a stricter check, before any key request (Section 12). How the reader authenticates itself to the KAS is not specified; the reference reader sends the SDK's calls through the portal's relay, which adds the person's token ([ADR 0001](../adr/0001-opentdf-calls-through-a-portal-relay.md)). The KAS decides on the envelope attributes with the person's clearance: when it refuses, the outcome is denied.
6. **The assertions.** Once the SDK has the key, it checks the binding of each assertion (Section 7.6): that `assertionHash` is the hash of the assertion, that `assertionSig` is made of the segment hashes and that hash, and the JWS signature. For the label assertion of a label-authority binding, the signature is checked with the key that verified it in step 4; for an envelope-key binding, under the envelope's own key. For an unverified binding, the reader tells the SDK to skip the checks of the assertions: the integrity information of the envelope is checked all the same. A failure makes the envelope damaged.
7. **The attributes.** Read the envelope attributes (Section 7.4).
8. **The label.** Check the label to show (Section 8.3). The outcome is refused, or opened with the text.

*Note (informative).* OpenTDF platform 0.27 answers `forbidden: pdp-denied` when the KAS could not make the decision, for instance when it cannot read the clearance directory. The reference reader tells it from a refusal and gives failed.

### 8.3 The label that is checked and shown

The **bound label** is the label that the `value` of the label assertion designates (Sections 3.3 and 3.5), or none when there is no assertion or its value designates no label of a security policy that the reader knows. The **checked code** is the code of the bound label when there is one, and the portion's code in clear (Section 6) otherwise.

A reader MUST compute the attribute values of the checked code (Section 3.4) and compare them as sets with the envelope attributes. When they differ, or the checked code designates no valid label, the portion is refused: the reader MUST NOT show its text, nor any label for it. The reference reader shows the marking "Refused label" in the label's place and keeps the refusal until the envelope changes.

The labels **agree** when the bound label exists and the portion's code in clear (the tag's, in a text document), the `label` attribute of its part and the code of the label that its part's `dcs:label` designates are all equal to the code of the bound label. A `dcs:label` that is missing or designates no label makes them disagree.

The label to show with an opened portion is:

- when there is no bound label, the label in clear that was checked, with the warning "The label bound to this portion's envelope cannot be read.";
- when the labels agree, the label in clear, which is the bound label;
- otherwise, the bound label, with the warning "The label in clear does not match the label bound to this portion's envelope, shown above."

These are the words of the reference panel in English, which also words them in French; Section 8.4 gives the third warning.

A portion that is neither opened nor refused, that is, one that is denied, damaged, failed or not yet read, shows its label in clear, without a warning, since it has no bound label to compare it with. A refused portion shows no label, as above.

*Note (informative).* A portion whose envelope changed is not yet read until its new envelope is: the label bound to the previous envelope is no label of the portion's. The reference panel shows such a portion as being decrypted, with its label in clear. It neither compares that label with the one bound to the previous envelope nor shows the previous text, which the person may no longer be allowed to read.

### 8.4 Warnings

A reader MUST warn the person of each of these, in the place where it shows the label:

- **the bound label cannot be read**: there is none, or it designates no valid label;
- **the labels differ**: the labels in clear and the bound label do not agree (Section 8.3);
- **the label authority did not sign the bound label**: its binding is envelope-key or unverified. Anyone able to read the portion could have bound another label with the same attribute values under the envelope's key, and anyone able to edit the file could have bound one with a key of their own. The reference panel says "The label authority did not sign the label bound to this portion's envelope."

The third warning goes with the second when both apply, or alone when the labels agree; the reference panel puts the second first and separates them with a space. When the bound label cannot be read, the reader gives the first warning alone.

*Note (informative).* The reference panel lets an author change or delete a portion only when the labels agree, and the portion is not locked by another author.

### 8.5 Unencrypted portions

A reader MAY show the text of an unencrypted portion. It MUST then warn the person that the portion is not encrypted. The text is the UTF-8 text that the base64 content decodes to; when it does not decode, the portion has no readable text.

### 8.6 Failures

*Note (informative).* The reference reader treats the unreachable KAS, policy service or label authority, an undecided KAS, a request that outlasts its limit, 30 seconds for the key and 20 seconds for the label authority's keys and for each answer of the policy service, and any other error that the SDK raises, apart from the KAS's refusal (denied) and the errors of damage that Section 8.1 names, as failures worth another try, and does not keep them. It keeps a damaged envelope and a refusal until the envelope changes.

## 9. The label authority

### 9.1 The keys

The label authority publishes the keys with which a reader checks the bindings that it signs: a JSON object `{"keys":[{"alg":"ES256","publicKey":"<PEM>"}, ...]}`, each `publicKey` an EC P-256 public key in the PEM form of SubjectPublicKeyInfo. The first key is its current key for bound labels (Section 9.2). The others are those of its previous signing certificates that it keeps: those from which a certification path leads to a trust anchor it trusts, through the certificates it keeps, that holds as Section 10.5, step 12, validates it, whatever the validity of its certificates, and whose key is an EC P-256 key; a deployment that trusts no trust anchor keeps none. With trust anchors, it gives at each request only the keys whose certificate's path holds, the status of each certificate on it known (Section 10.5, step 12), whatever their validity, its current key included, so that the answer may hold none. A reader MUST use these keys and no other to check a binding, and ignores the entries whose `alg` is not `ES256`. When the answer holds no usable key, no key verifies a binding, which is then unverified (Section 8.2, step 4); an answer of another form makes the reading fail, and the reference reader tries again later.

The reference label authority offers the keys at `GET /labels/assertion-keys` of the policy service, which the portal relays at `/api/policy/labels/assertion-keys`.

### 9.2 Signing the binding of a portion label

The label authority signs the binding of a label assertion for the writer who asks, and only for a label that names the writer as its originator and that the writer's clearance allows. The reference label authority offers this at `POST /labels/assertion-signature`.

The request is a JSON object with exactly two members, `assertion` and `signingInput`:

- `assertion` has exactly the members `id`, `type`, `scope`, `appliesToState` and `statement`, and `statement` exactly `format`, `schema` and `value`, as Section 7.5 writes them without the binding, with `format` `xml-structured`, `json-structured` or `xml`;
- `signingInput` is the text `<header>.<payload>` of Section 7.6, of the assertion that the writer's SDK has made.

The label authority MUST refuse, before it signs:

- a request of another shape (the reference status is 400);
- a signing input that does not have exactly two segments that decode, each in its only base64url form, to the header `{"alg":"ES256"}` and to a payload that is exactly the compact JSON text of Section 7.6 with a lower-case hexadecimal `assertionHash` of 64 digits and a string `assertionSig`; whose `assertionHash` is not the hash of the `assertion` it was sent, computed for the format it names; or whose `assertionSig` is not canonical base64, or is no longer than 32 bytes, or does not end with the 32 bytes of `assertionHash` (422);
- a `statement.value` that is not, in the syntax that its `format` names, an ADatP-4774 originator label that designates a valid label (Sections 3.3 and 3.5) (422);
- a label in XML whose `ConfidentialityInformation` holds a `PrivacyMark` or an element of another namespace, which a reader ignores and the label authority would sign without reading (422);
- a label in JSON that is not exactly the text that Section 3.5 has the label authority write for the label it reads there, with the originator and the dates that the text gives (422): a text that is not in canonical form, that lacks a date, that holds a member which a reader ignores, or whose `type` and `uri` of a tag set are not those of the policy;
- a label whose originator is not the e-mail address of the person who asks (403). The reference label authority takes that address from the header `X-User-Email`, and finds the person's clearance by the issuer and subject of their identity, from the headers `X-User-Issuer` and `X-User-Id`, which the portal's relay sets after it has signed the person in. Unlike the routes that sign the bindings of documents and of sealed copies, which ask for a secret that only the portal holds, this one asks for the client secret, which the provisioning job holds too: it takes the header's word from any caller that holds that secret, and the person's clearance with it (Section 13);
- a label that the person's clearance does not allow, by the access decision of the label's security policy (403).

It then signs the bytes of the signing input, in ASCII, as Section 7.6 says, and answers `{"signature":"<base64url of R followed by S>"}`.

The label authority signs without seeing the envelope or the text: it receives the assertion and the aggregate hash that the manifest holds in clear. It keeps no record of the bindings it signs. The reader's check of the label against the envelope attributes (Section 8.3) is what keeps this safe: a person signed in can have a lower label that their clearance allows bound to an envelope they cannot open, and nobody can change the envelope attributes ([ADR 0010](../adr/0010-readers-check-the-bound-label-against-the-envelope-attributes.md)).

The label authority signs bound labels, those of portions and of sealed copies (Section 11.3), with ES256, so with an EC P-256 key, and the bindings of documents with `ecdsa-sha384`, unless the deployment's algorithm setting names another algorithm (Section 10.3). The reference label authority holds a key for each: an EC P-256 key for bound labels, and an EC P-384 key for the bindings of documents, or a key on the curve of the ECDSA algorithm that the setting names, whose certificate each of those bindings carries ([ADR 0013](../adr/0013-the-label-authority-signs-bindings-and-bound-labels-with-a-key-each.md)).

### 9.3 Reading labels

*Note (informative).* A reader has to read a bound label (Sections 3.3 and 3.5), compute attribute values (Section 3.4) and, for a writer, have a portion label written (Sections 3.2 and 3.5). The reference policy service answers these, for readers that have no security policy of their own, at `POST /labels/parse` (`{"xml": ...}`, whose member holds the text of the label in either syntax, answer `{"label": ...}`; 400 when the text is no label, 422 when it designates none), `POST /policies/<policy>/labels/attributes` (`{"code": ...}`, answer `{"attributes": [...]}`; 404, 400 and 422 for an unknown policy, a request of another shape and a code that designates no valid label) and `POST /policies/<policy>/labels/adatp4774` (`{"code": ...}`, answer `{"xml": ..., "statement": {"format": ..., "schema": ..., "value": ...}, "label": ...}`). This last answer names the person who asks as originator, and gives one label in two forms, with the same dates: `xml` for the portion part (Section 4.4), and the `statement` of the envelope's assertion (Section 7.5). With `?mission=<identifier>`, the statement is in the syntax that the profile of that mission names, and a mission that is not open to the person is refused (403); without it, in XML.

## 10. The document label

### 10.1 The document part

The document part is a Custom XML part (registered as Section 4.1 says) whose root element is `document` in `urn:linagora:dcs:document:1`, with two attributes and no content:

- `base`: the code of the base label, the label of the document's unprotected content. It decides who may open the document;
- `label`: the code of the document label that the panel last wrote beside it. It is not trusted: the label authority computes the document label itself (Section 10.6).

A package SHOULD hold one document part. The labelling panel reads the first one it parses, and the portal and the policy service the last.

*Example (informative).*

```xml
<dcs:document xmlns:dcs="urn:linagora:dcs:document:1" base="DEMO-FR:1" label="DEMO-FR:1/3.1"></dcs:document>
```

### 10.2 The binding part

The binding part is a Custom XML part whose root element is `BindingInformation` in `urn:nato:stanag:4778:bindinginformation:1:0`, as the OOXML profile of [ADatP-4778.2] (chapter 4) lays it out. A writer MUST write at most one in a package. It holds one `MetadataBindingContainer` with one `MetadataBinding`, whose `Id` is `mb-document`, whose `Metadata` holds the document label as an ADatP-4774 label (Section 3.2), and whose `DataReference` elements name parts of the package by their `URI` `pack:///<part name>`, each segment of the name percent-encoded as `encodeURIComponent` does (the brackets of `[Content_Types].xml` become `%5BContent_Types%5D.xml`). A reference to a part whose content type is not XML states it in `xmime:contentType` (namespace `http://www.w3.org/2005/05/xmlmime`), as Annex A to chapter 1 of [ADatP-4778.2] asks: the content type that the package declares for the part, or else the one that its extension gives (a part for which neither gives one has no `xmime:contentType`). A signed binding may hold, after that container, containers of alternative labels (Section 10.7).

Which parts the `DataReference` elements name depends on who wrote the binding:

- the label authority, when it signs the binding, names every part of Section 10.4 that the package holds, for each save that the portal stores and for each file that it uploads (Section 10.3);
- the labelling panel writes the binding without a signature, which the profile allows, and names six parts, whatever else the package holds: for a text document `word/document.xml`, `word/styles.xml`, `word/footnotes.xml`, `word/endnotes.xml`, `docProps/core.xml` and `docProps/app.xml`; for a workbook `xl/workbook.xml`, `xl/styles.xml`, `xl/sharedStrings.xml`, `xl/worksheets/sheet1.xml`, `docProps/core.xml` and `docProps/app.xml`;
- a save that the label authority cannot sign, its key being out of reach, is stored unsigned with the binding that the label authority writes all the same, which names every part of Section 10.4 that the package holds, as a signed binding does, and with the other parts it writes for a signed save. The reference portal records the failure;
- a save stored while the label authority cannot be reached at all, or that it refuses to sign for another reason, such as labels in clear that name no valid label (Section 10.6), is stored unsigned, as the Document Server saved it, less the signature of an earlier save and the alternative labels it carried (Section 10.7). Its `DataReference` elements are those of the binding that the file held: the panel's six parts, or the parts of an earlier signing. The reference portal records the failure.

[ADatP-4778.2] asks the binding of a whole document to reference every part of its Tables 12 and 13 that is present (pages 4-3 to 4-5). The panel's binding, and that of a save stored while the label authority cannot be reached or refuses to sign, fall short of it, and the `DataReference` elements of a signed binding are not what a verifier checks: the reference verification reads the `Manifest` of the signature (Section 10.5, step 8). A package that holds a base label and no binding is altered (Section 10.5).

### 10.3 The signature

The label authority signs a document label's binding in the form of Annexes A and B to chapter 1 of [ADatP-4778.2]. The `Signature` element of the namespace `http://www.w3.org/2000/09/xmldsig#` is the first child of `BindingInformation`, and the `MetadataBindingContainer` follows it. The label authority declares that namespace on `Signature` without a prefix, and keeps the whitespace of the binding as it signed it (Annex A.4.1). The label authority MUST write a signed binding that holds these elements and no other, but for the containers of alternative labels and their signatures that follow them (Section 10.7). What a verifier checks of this form is less than what the label authority writes, and Section 10.5 (steps 4 to 7) says what it is:

- `Signature`, with `Id` `binding-signature`, which holds, in this order:
  - `SignedInfo`: the canonicalization method [XML-EXC-C14N], `http://www.w3.org/2001/10/xml-exc-c14n#`; the signature method `http://www.w3.org/2001/04/xmldsig-more#ecdsa-sha384` ([RFC 6931]; the value is R followed by S, [XMLDSig] section 6.4.3), which [ADatP-4778.2] Table 4 makes mandatory, or `ecdsa-sha256` or `ecdsa-sha512`, which it makes optional, when the deployment's algorithm setting names one of them to sign with; and exactly three `Reference` elements, in this order, each with the transform of exclusive canonicalization and the digest method `http://www.w3.org/2001/04/xmldsig-more#sha384`, which its Table 3 makes mandatory, or the optional one of that table that the setting names to sign with: to `#mb-document`; to `#binding-parts`, of the type `http://www.w3.org/2000/09/xmldsig#Manifest`; and to `#binding-signing-time`, of the type `http://www.w3.org/2000/09/xmldsig#SignatureProperties`;
  - `SignatureValue`;
  - `KeyInfo`, with one `X509Data` that holds the signing certificate, then the certificates of the authorities on its certification path, issuer first, up to and excluding the trust anchor, then, when that anchor is not a self-signed root, the anchor and the authorities above it that the label authority knows, without a self-signed root, each in an `X509Certificate` of its own, as [ADatP-4778.2] Annex B.8 recommends, so that a verifier that trusts an authority above the label authority's anchor builds the path as well; a label authority that trusts no trust anchor writes, after the signing certificate, the chain of authorities it keeps, without a self-signed root;
  - one `Object`, with a `Manifest` whose `Id` is `binding-parts`, which has a `Reference` for each part of Section 10.4, with the `URI` `pack:///<part name>`, the digest method of the `SignedInfo` references and the digest, in base64, of the part's bytes; then `SignatureProperties`, whose `Id` is `binding-signing-time`, with a `SignatureProperty` whose `Target` is `#binding-signature` and which holds a `wsu:Timestamp` with a `wsu:Created` that gives the time of signing (namespace `http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-utility-1.0.xsd`), whose `ValueType` is `xsd:dateTime`, the prefix `xsd` being declared on `wsu:Timestamp` for `http://www.w3.org/2001/XMLSchema` (Annex A.4.16), and, when the label authority is told which document the file is stored as, a second `SignatureProperty` with the same `Target` which holds a `sig:document` element, in `urn:linagora:dcs:signature:1`, whose text is the identifier of that document;
- `MetadataBindingContainer`, with the one `MetadataBinding` of Section 10.2.

The document label in the `MetadataBinding` names the label authority as its originator (Section 3.2), unless the subject of its signing certificate is empty. It keeps the `CreationDateTime` and `ReviewDateTime` of the document label that the binding of the stored file holds, the file as stored before the save, when that binding holds a signature, and that label gives both dates and designates the same label (Section 3.3), so that its review date can come. Otherwise, and for a file that it uploads, the label authority creates the label when it signs. It does not keep the dates of the label in the binding of the save, which the panel dates anew whenever it writes the binding, nor those of a stored binding without a signature, which anyone able to edit the document could have written for a save that the label authority could not sign (Section 10.2).

*Example (informative): a signed binding, abridged.*

```xml
<mb:BindingInformation xmlns:mb="urn:nato:stanag:4778:bindinginformation:1:0"
                       xmlns:xmime="http://www.w3.org/2005/05/xmlmime">
  <Signature Id="binding-signature" xmlns="http://www.w3.org/2000/09/xmldsig#">
    <SignedInfo>
      <CanonicalizationMethod Algorithm="http://www.w3.org/2001/10/xml-exc-c14n#"/>
      <SignatureMethod Algorithm="http://www.w3.org/2001/04/xmldsig-more#ecdsa-sha384"/>
      <Reference URI="#mb-document">
        <Transforms><Transform Algorithm="http://www.w3.org/2001/10/xml-exc-c14n#"/></Transforms>
        <DigestMethod Algorithm="http://www.w3.org/2001/04/xmldsig-more#sha384"/>
        <DigestValue>...</DigestValue>
      </Reference>
      <Reference URI="#binding-parts" Type="http://www.w3.org/2000/09/xmldsig#Manifest">...</Reference>
      <Reference URI="#binding-signing-time" Type="http://www.w3.org/2000/09/xmldsig#SignatureProperties">...</Reference>
    </SignedInfo>
    <SignatureValue>...</SignatureValue>
    <KeyInfo><X509Data><X509Certificate>...</X509Certificate></X509Data></KeyInfo>
    <Object>
      <Manifest Id="binding-parts">
        <Reference URI="pack:///word/document.xml">
          <DigestMethod Algorithm="http://www.w3.org/2001/04/xmldsig-more#sha384"/>
          <DigestValue>...</DigestValue>
        </Reference>
        ...
      </Manifest>
      <SignatureProperties Id="binding-signing-time">
        <SignatureProperty Target="#binding-signature">
          <wsu:Timestamp xmlns:wsu="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-utility-1.0.xsd"
                         xmlns:xsd="http://www.w3.org/2001/XMLSchema">
            <wsu:Created ValueType="xsd:dateTime">2026-12-17T14:30:28.719Z</wsu:Created>
          </wsu:Timestamp>
        </SignatureProperty>
        <SignatureProperty Target="#binding-signature">
          <sig:document xmlns:sig="urn:linagora:dcs:signature:1">exercise-northwind-0d443dca</sig:document>
        </SignatureProperty>
      </SignatureProperties>
    </Object>
  </Signature>
  <mb:MetadataBindingContainer>
    <mb:MetadataBinding Id="mb-document">
      <mb:Metadata>
        <slab:originatorConfidentialityLabel xmlns:slab="urn:nato:stanag:4774:confidentialitymetadatalabel:1:0"
                                             ReviewDateTime="2031-12-17T00:00:00Z">
          <slab:ConfidentialityInformation>
            <slab:PolicyIdentifier URI="urn:oid:2.25.166231019600111174217682845337071458325">DEMO-FR</slab:PolicyIdentifier>
            <slab:Classification>DIFFUSION RESTREINTE</slab:Classification>
            <slab:Category Type="INFORMATIVE" TagName="Composition"
                           URI="urn:oid:2.25.166231019600111174217682845337071458325.3">
              <slab:GenericValue>MORE RESTRICTIVE PORTIONS</slab:GenericValue>
            </slab:Category>
          </slab:ConfidentialityInformation>
          <slab:OriginatorID IDType="directoryName">CN=DCS ONLYOFFICE demo binding signer</slab:OriginatorID>
          <slab:CreationDateTime>2026-12-17T14:30:28Z</slab:CreationDateTime>
        </slab:originatorConfidentialityLabel>
      </mb:Metadata>
      <mb:DataReference URI="pack:///word/document.xml"/>
      ...
      <mb:DataReference URI="pack:///%5BContent_Types%5D.xml"/>
      ...
    </mb:MetadataBinding>
  </mb:MetadataBindingContainer>
</mb:BindingInformation>
```

### 10.4 The parts a binding references

The binding that the label authority signs references every part of the package that is one of these, and no other, in its `DataReference` elements and in the `Manifest` of its signature (Section 10.2 says what the unsigned bindings name):

- the parts of [ADatP-4778.2] Tables 12 and 13, and the other parts that can hold content, which the tables leave out, as listed below for the kind of the package;
- every Custom XML part of the package (Section 4.2), and every other part that lies directly in the folder `customXml/`, the properties parts included, except the binding part itself, which holds the signature;
- every relationships part (`_rels/.rels` and each `_rels/<part name>.rels`, in any folder) and `[Content_Types].xml`, which a part added or re-targeted changes.

For a text document, the parts of the first kind are:

- `word/document.xml`, `word/styles.xml`, `word/header<N>.xml`, `word/footer<N>.xml`, `word/footnotes.xml`, `word/endnotes.xml`, `word/comments.xml` and `word/commentsExtended.xml`;
- `word/people.xml`, `word/commentsIds.xml` and `word/commentsExtensible.xml`;
- `word/glossary/document.xml` and `word/glossary/styles.xml`;
- `word/charts/chart<N>.xml`, `word/charts/chartEx<N>.xml`, `word/charts/colors<N>.xml`, `word/charts/style<N>.xml` and `word/charts/styles<N>.xml`;
- `word/drawings/*.xml` and `word/diagrams/*.xml`;
- `word/media/*`, `word/embeddings/*`, `word/ink/*` and `word/activeX/*`;
- `docProps/core.xml`, `docProps/app.xml`, `docProps/custom.xml` and `docProps/thumbnail.*`.

For a workbook, they are:

- `xl/workbook.xml`, `xl/styles.xml`, `xl/sharedStrings.xml`, `xl/worksheets/sheet<N>.xml` and `xl/chartsheets/sheet<N>.xml`;
- `xl/charts/chart<N>.xml`, `xl/charts/chartEx<N>.xml`, `xl/charts/colors<N>.xml`, `xl/charts/style<N>.xml` and `xl/charts/styles<N>.xml`;
- `xl/pivotTables/pivotTable<N>.xml`, `xl/pivotCache/pivotCacheDefinition<N>.xml` and `xl/pivotCache/pivotCacheRecords<N>.xml`;
- `xl/tables/table<N>.xml`, `xl/slicers/slicer<N>.xml` and `xl/slicerCaches/slicerCache<N>.xml`;
- `xl/comments<N>.xml`, `xl/threadedComments/threadedComment<N>.xml` and `xl/persons/person<N>.xml`;
- `xl/drawings/drawing<N>.xml`, `xl/drawings/vmlDrawing<N>.vml`, `xl/diagrams/*.xml` and `xl/richData/*.xml`;
- `xl/externalLinks/externalLink<N>.xml`, `xl/metadata.xml`, `xl/queryTables/queryTable<N>.xml` and `xl/connections.xml`;
- `xl/media/*`, `xl/embeddings/*`, `xl/activeX/*`, `xl/ctrlProps/*` and `xl/ink/*`;
- `docProps/core.xml`, `docProps/app.xml`, `docProps/custom.xml` and `docProps/thumbnail.*`.

In these names, `<N>` stands for one or more decimal digits, except in `header<N>`, `footer<N>` and `person<N>`, where it may stand for none. A `*` after a folder stands for any name below it, folders included; `*.xml`, and the extension of `thumbnail.*`, stand for a name without folders.

The kind of the package, text document or workbook, is told by the content type that `[Content_Types].xml` declares for the main part: `application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml` or `application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml`. The main part is the target of the `officeDocument` relationship of `_rels/.rels`; a part's name never tells the kind. A package whose main part cannot be told counts as a text document.

### 10.5 Verifying a binding

The label authority MUST verify the binding of a package in this order. A step that fails ends the verification with the verdict that it names: **altered**, **untrusted**, **revoked**, **certificate status unknown** or **signed by another tool, not validated**, with the reason it gives, **unsigned** or **unlabelled**. A package that passes every step is **valid**. The steps that check the signature and the parts come before the one that checks the signing certificate, so that a package changed since signing is altered whoever signed it. Only its layout, its algorithms and its constructs are checked before its signature, since no verifier checks a signature with an algorithm, or in a form, that it does not support. The verifier reads the bindings that other tools sign in the layouts of Annex A to chapter 1 of [ADatP-4778.2] that it supports, not only the binding that Section 10.3 describes.

1. A Custom XML part (Section 4.2) that mentions the binding namespace and is not well-formed XML without a document type declaration makes the package altered ("The binding is not well-formed XML"). One that does not mention it is skipped (Section 4.2).
2. A package that holds several bindings is altered ("The package holds several document label bindings, where ADatP-4778.2 allows one"). One that holds a base label and no binding is altered ("The package has a base label but no document label binding"). One that holds neither is unlabelled.
3. A binding that has no `Signature` child is unsigned, unless a `Signature` lies inside its `MetadataBinding`, as an enveloped signature of Annex A.3.1 does: the verifier does not support that layout (step 6), and the package is signed by another tool, not validated ("The signature lies inside its MetadataBinding").
4. The verifier checks the layout of a signed binding, so that no label beside the signed `MetadataBinding` elements can be taken for the document's, and no more of its form than that. Key information and objects may hold what the signature does not cover, but a binding whose `KeyInfo`, `Object` elements or anything else outside a `MetadataBinding` holds an `originatorConfidentialityLabel` or an `alternativeConfidentialityLabel` is altered ("The binding holds a label outside its MetadataBinding"). The root element holds the `Signature`, one or more `MetadataBindingContainer` elements and, for each container of alternative labels (Section 10.7), one more `Signature`, and nothing else; each container holds one or more `MetadataBinding` elements and nothing else; each `Signature` holds `SignedInfo`, `SignatureValue`, `KeyInfo` if any, and `Object` elements, in this order, as [XMLDSig] defines it, and nothing else. A binding laid out otherwise, with more signatures than containers of alternative labels for instance, is altered ("The binding holds what its signature does not cover"). The first `Signature` is the originator's, which covers the containers other than those of alternative labels. A `Signature` that holds a `MetadataBinding`, as an enveloping signature does, and a binding whose containers, those of alternative labels aside, hold several `MetadataBinding` elements, are layouts that the verifier reads in part: it checks their signature and their parts, and does not validate them (step 8). The verification does not check the identifiers of the elements, the `Type` of the references or the `Target` of the signature properties: Section 10.3 states what the label authority writes, not what a verifier requires.
5. The signature method of `SignedInfo` MUST be one that [ADatP-4778.2] Table 4 lists as mandatory or optional, and the digest methods of the references, in `SignedInfo` and in the `Manifest` elements, ones that its Table 3 lists so, as its Annex A.3.3 requires: `ecdsa-sha256`, with which the label authority signed before the amendment of 17 December 2026 (Annex D), among them. The deployment's algorithm setting, which may narrow Tables 3 and 4 as [ADatP-4778.2] Annex B.3 lets a national or organisational policy do, MUST accept them. Otherwise the package is untrusted ("The signature algorithm is not accepted" or "A digest algorithm is not accepted"), and its signature is not checked: a method that the tables prohibit, such as SHA-1, or do not list, is not accepted either.
6. The signature MUST then use only the constructs of Annex A that the verifier supports: as canonicalization methods, Canonical XML 1.0 and Exclusive XML Canonicalization 1.0, with or without comments; as transforms of the references in `SignedInfo`, these and the enveloped signature transform; references in `SignedInfo` to an element of the binding by its `Id`, `ID` or `id` attribute (`#id`), or to the whole binding (`""`); references in a `Manifest` to a part of the package (`pack:///…`), without transforms; and a `KeyInfo` that holds the signing certificate in an `X509Data` element, beside any other key information. A binding that uses another construct, such as Canonical XML 1.1, an XPath or XPath Filter 2.0 transform, a reference to another resource or by an XPointer, or an enveloped signature, is signed by another tool, not validated, with the reason that names it ("The canonicalization method is not supported: <method>", "A transform is not supported: <transform>", "A reference is not supported: <URI>", "A part reference is not supported: <URI>", "A transform of a part is not supported: <transform>", "The signature carries no certificate" or "The signature lies inside its MetadataBinding"). Such a package is never altered, nor valid, whatever its parts: the verifier cannot tell whether its signature holds.
7. The signature MUST then hold with the key of one of the first 8 certificates that `KeyInfo` holds in its `X509Data` elements, the signing certificate, and no other key; the verifier reads no further certificate. Otherwise the package is altered ("The signature does not hold"). The references of `SignedInfo` MUST cover every `MetadataBinding` of the binding outside the containers of alternative labels: one of them references the whole binding, or the `MetadataBinding` or an element that holds it by its identifier. Otherwise the package is altered ("The binding holds what its signature does not cover").
8. The digest of every part that the `Manifest` elements the signature covers name, with the digest method of its reference, MUST be that of the part in the package, and every part that the binding references at least and that they do not name counts as changed, so that a part added since signing is found: every part of Section 10.4 for a binding whose `MetadataBinding` has the `Id` `mb-document` that the label authority gives it (Section 10.3), and every part of [ADatP-4778.2] Tables 12 and 13 that the package holds for a binding that another tool wrote, as [ADatP-4778.2] asks (Section 10.4). Otherwise the package is altered ("Parts changed since signing"), with the names of the parts that changed, sorted. The signature properties that the next steps read are those the signature covers. A binding laid out as step 4 reads in part is then signed by another tool, not validated ("The signature envelops its MetadataBinding" or "The binding holds several MetadataBindings"): its signature holds and covers every `MetadataBinding`, and its parts are unchanged, but the verifier cannot tell which label is the document's.
9. When the package is served as a document, the signature MUST name a document ("The signature names no document"), and it MUST be the one that the package is served as ("Signed for another document").
10. When the latest signature stored for the document is known, the signature's `SignatureValue` MUST be that one: a binding that is valid but is not the latest save is altered ("Not the latest signed version").
11. Each container of alternative labels (Section 10.7) MUST then be covered by exactly one of the other signatures, whose `SignedInfo` references the identifiers of its `MetadataBinding` elements, all of them and no other ("The binding holds what its signature does not cover"). That signature MUST pass steps 5 to 9 as the first one does: an algorithm that the deployment does not accept makes the package untrusted, any other failure of those steps altered ("The signature does not hold" or "Parts changed since signing"). When the portal says which policies it releases the document under, a container of a release under any other policy makes the package altered ("Released under a policy the document is no longer released under").
12. The signing certificate of every signature, the first one's, then those of the containers of alternative labels in their order, MUST then be trusted, each as follows. When the deployment trusts no trust anchor, only the certificate of the label authority's current key for the bindings of documents is trusted, whenever the signature was made: after a change of that certificate, every binding that an earlier one signed is untrusted, until a save signs it again. Otherwise a certification path MUST lead from the signing certificate to one of the deployment's trust anchors, through the other certificates that `KeyInfo` holds and those that the label authority keeps, as [RFC 5280] section 6 validates it. Each certificate on the path is issued by the next one, as its issuer name and its signature say, the last by the trust anchor, and no certificate appears twice. The verifier checks, in this order: that no certificate on the path, the trust anchor aside, marks critical an extension that it does not support ("A certificate on the certification path holds an unsupported critical extension"), as [RFC 5280] section 4.2 requires, the extensions it supports being basic constraints and key usage, which it processes, and certificate policies, extended key usage, subject and issuer alternative names, subject directory attributes, subject and authority key identifiers, CRL distribution points, freshest CRL, and authority and subject information access, which restrict nothing it checks; that each authority on the path, the trust anchor aside, may issue certificates, its basic constraints making it a certificate authority, its key usage, when it has one, allowing certificates to be signed, and its path length constraint, when it has one, counting no fewer authorities below it, self-issued ones aside, than the path holds ("An authority on the certification path may not issue certificates"); that the signing certificate's key usage, when it has one, allows digital signatures or non-repudiation ("The signing certificate may not sign"); that no source of status, among those fresh at the time of the verification as below, revokes the signing certificate ("The signing certificate was revoked"), or any authority on the path ("An authority on the certification path was revoked"), whenever the revocation happened; that the time of signing that the signed properties give lies within the signing certificate's validity ("The signature was made outside its certificate's validity") and that of every authority on the path ("The signature was made outside the validity of an authority on the certification path"), a binding that gives no time lying outside them; and that the status of each certificate on the path below the trust anchor, the signing certificate first, is known from a source of status fresh at the time of the verification: issued no more than five minutes after it, which the clocks of its issuer and of the verifier may differ by, before its next update, and, when the deployment sets a maximum age, issued within that age ("No revocation list gives the certificate status", "The revocation list that gives the certificate status is not yet valid", "The revocation list that gives the certificate status is past its next update" or "The revocation list that gives the certificate status is older than the maximum age", of the latest list of that issuer), a source that is not fresh giving no status, even for a certificate it revokes, as in [RFC 5280] section 6.3.3. The sources of status are the revocation lists that the deployment gives and, unless it forbids fetching them, those that the certificate's CRL distribution points name, over HTTP, HTTPS or LDAP ([RFC 4516]), each list signed by the certificate's issuer, when the issuer is a trust anchor or its key usage, when it has one, allows it to sign lists, complete for the certificates of its kind and naming no other distribution point, and the answers of the OCSP responders that its authority information access names over HTTP ([RFC 6960]), signed by the issuer or by a responder whose certificate the issuer signed for that purpose and that is valid when the answer is fetched, an answer without a next update counting as one whose next update comes five minutes after it. Every source is asked. A certificate that one source revokes is revoked; otherwise, one that a source says good is good. When the deployment fetches them and the sources that the certificate names give no fresh status, the reason is that of the first source the certificate names, its OCSP responders first: "The source that the certificate names could not be reached", when it gave nothing to read, "No source that the certificate names gives its status", when what it gave does not hold or does not speak of the certificate, or, for a distribution point, the reason of the latest list it gave when that list is no longer fresh; when the certificate names none, the reasons are those of the lists that the deployment gives. The reasons that a certificate was revoked give the verdict **revoked**; those of a status not known, **certificate status unknown**, with the subject, the issuer and the serial number of the certificate concerned; the others, **untrusted**. A trust anchor is trusted as the deployment configures it, whatever its own validity and extensions, and needs no status. A revocation list that gives no next update, which [RFC 5280] requires, or that marks critical an extension that the verifier does not process, such as an issuing distribution point or a delta list's indicator, cannot be taken as complete: the reference label authority does not start with one. The verifier applies neither name constraints nor policy constraints, policy mappings or the inhibition of any policy: a certificate on the path that marks one of them critical, as [RFC 5280] asks authorities to, fails the first check, and one that does not is read as if it did not hold it. It checks neither certificate policies nor extended key usage. A path holds at most 8 certificates below the trust anchor, the signing certificate included, and the verifier tries at most 64 issuers in all while it builds paths. When several paths can be built, one that holds is enough; when none holds, the verdict and the reason are those of the first path built, and when no path leads to a trust anchor, the package is untrusted ("The signing certificate is not trusted").

*Note (informative).* The portal has the policy service verify a stored file whenever it serves it. It serves the file all the same, and records in its journal a file that is altered, untrusted, revoked, of unknown certificate status, signed by another tool and not validated, or unsigned, or that holds a Sensitivity Label Information part (Section 11.4). The label authority verifies the file again, and refuses it, before it vouches for a sealed copy. An uploaded file whose binding another tool signed is uploaded as any other, with the label it carries, and the label authority signs it again; when it is not validated, the portal tells the person who uploads it.

### 10.6 Computing the document label

*Note (informative).* The label authority computes the document label itself at each save, from the base label and the portion labels in clear: in a text document the labels of the tags in `word/document.xml`, headers and footers; in a workbook, the labels of the parts that have a range (Section 5.1). A document with no base label counts as the default label of the first security policy, which the policy settings beside its SPIF may name, or else the least restrictive label of that policy. The rule is the deployment's choice (`ROLLUP_RULE`):

- `clear-parts` (the default): the document label is the base label, with the informative category that the security policy names as its rollup indicator (in the policy settings beside its SPIF, or the SPIF extension `dcs:rollupIndicator`) added when a portion is more restrictive than the base label, because it has a higher classification, or a restrictive category that the base label lacks, or, in a permissive tag set, values where the base label has none or has a value that the portion lacks. The example of Section 10.3 is a NON PROTEGE base label with a more restrictive portion;
- `high-water-mark`: the label of [ADatP-4774.1] section 4.4: the highest classification, the restrictive and informative categories of every label together, and the permissive categories they have in common.

A label in clear that names no valid label makes the computation fail: the base label's code, or the code of a portion label, which includes a code of another security policy than the base label's. The reference label authority then does not sign the save and answers 422 ("The base label designates no valid label" or "Every label code must designate a valid label"), and the portal stores that save unsigned (Section 10.2). It refuses an uploaded file for the same reason (422).

### 10.7 Alternative labels

A signed binding MAY hold, after the originator's container, containers of alternative labels: labels under another security policy that stand for the document's labels, which the label authority generates through the equivalences of a SPIF ([ADatP-4774.1] section 3.6) and binds apart from the originator's labels, as [ADatP-4774.4] section 2.4 lays out. It writes one container for each policy it gives alternative labels under, and signs each apart, after the signatures already there: adding a container, or taking one away, leaves the originator's container, its signature and the other containers as they were, and a verifier that knows only the first signature still verifies it. The containers hold alternative labels of two kinds:

- `release`: under a policy that the document is released under, through the equivalences that the SPIF of the document's policy declares toward it, applied when a label is issued (`encrypt` or `both`). The categories that an equivalence requires are added to the alternative label, and a value whose equivalence discards it is left out of it. A value without an equivalence, or a requirement that leaves the choice among several categories, gives no alternative label: the label authority refuses the release, or ends it at a save, and writes no container.
- `governing`: under the policy that governs the document's place, when the document's labels are under another, through the equivalences that the SPIF of the governing policy declares toward the document's policy, applied when a label is read (`decrypt` or `both`). A label without an equivalent there leaves the binding without this container.

A container holds, in this order, a `MetadataBinding` for the document label, whose `Id` is `mb-<kind>-<n>-document` and whose `DataReference` elements name the parts that the originator's `MetadataBinding` names; one for the base label, `mb-<kind>-<n>-base`, which names the document part (Section 10.1), when the package holds one; and one for each portion label in clear, `mb-<kind>-<n>-portion-<i>`, which names the portion's part, `<i>` counting the portions from 1 in the order of their placeholders (Section 5.1), for each portion whose part the package holds. `<kind>` is `release` or `governing`, and `<n>` the number of the container's signature. Each `Metadata` holds one `alternativeConfidentialityLabel`, in the namespace of Section 3.2 and with the content of an `originatorConfidentialityLabel`, as [ADatP-4774.4] section 2.2 asks: it names the label authority as its originator, gives the time it was generated as its `CreationDateTime`, and keeps the `ReviewDateTime` of the document label.

The container's `Signature`, whose `Id` is `alternative-signature-<n>`, follows the last signature of the binding and has the form of Section 10.3, with the identifiers `alternative-parts-<n>` for its `Manifest` and `alternative-signing-time-<n>` for its `SignatureProperties`: the first reference of its `SignedInfo` covers the container's `MetadataBinding` elements, and none other, its `Manifest` names the parts of Section 10.4 with their digests, and its properties give the time of signing and the document. A save signs the originator's container anew and gives the alternative labels again, numbered from 1; a release, or the end of one, adds or removes a single container and its signature, and leaves the originator's signature, and so the latest signature stored for the document (Section 10.5, step 10), as it was. A verifier checks the containers of alternative labels as Section 10.5, step 11, says. A container of alternative labels is one whose every `MetadataBinding` holds alternative labels alone and has an `Id` that begins with `mb-release-<n>-` or `mb-governing-<n>-`, of one kind for all; any other container is the originator's, which the first signature covers.

The label authority reads no alternative labels from a file that it uploads, and gives such a file its own. Sealed copies and envelopes carry no alternative labels.

*Note (informative).* The reference portal shows a label as its alternative label under the policy that governs the document's place, when its own policy is another and the stored file holds one, and decides who opens a document or a portion from its own labels alone.

## 11. The sealed copy

### 11.1 What a sealed copy is

A sealed copy is the stored file of a document, a DOCX or an XLSX as the platform stores it, sealed whole in one ZTDF object, for exchange outside the platform. Anyone who may download the document may export one. Its key goes only to the people whose clearance allows the document label, wherever the copy ends up, and a revocation of a clearance applies at the next key request. A recipient needs the platform: the copy names its KAS and base key, and a recipient needs a token whose clearance allows the label ([ADR 0011](../adr/0011-a-sealed-copy-carries-its-document-labels-attributes.md)).

The protected portions stay inside the copy in their own envelopes: the copy holds the stored file unchanged, with its portion parts, its document part and its signed binding. A person who opens the copy still reads only the portions that their clearance allows.

A sealed copy SHOULD be named after the document with `.tdf` appended, such as `report.docx.tdf`, so that its recipient sees what it holds. The reference portal sends it as an attachment of the media type `application/octet-stream`, from `GET /documents/<id>/export`, under the same access decision as a download, and does not offer the route when `SEALED_COPY_EXPORT` is `false`.

### 11.2 The ZTDF object

A sealed copy is a ZTDF object as Section 7.1 describes, and its manifest follows Section 7.2 with these differences:

- `payload.mimeType` is the media type of the stored file's format: `application/vnd.openxmlformats-officedocument.wordprocessingml.document` for a DOCX, `application/vnd.openxmlformats-officedocument.spreadsheetml.sheet` for an XLSX. The decrypted payload is the stored file, byte for byte.
- There is exactly one key access object, for the platform's KAS and its base key, as the platform's well-known configuration publishes them, and its `url` is the KAS at the address that readers reach. A sealed copy writer MUST check this before it gives the copy: when the well-known configuration names no base key, the SDK falls back on the KAS it was given, at an address that no reader outside the platform reaches.
- The policy carries the attribute values of the document label (Section 3.4), informative categories aside: they are the envelope attributes of the copy. With the rule `clear-parts`, they are those of the base label.
- There is exactly one assertion, the document label assertion (Section 11.3).

*Example (informative): the manifest of a sealed copy of a text document whose document label is DIFFUSION RESTREINTE with the category MORE RESTRICTIVE PORTIONS; the category is informative and gives no attribute. Annex A says where the copy comes from.*

```json
{
  "payload": {
    "type": "reference", "url": "0.payload", "protocol": "zip", "isEncrypted": true,
    "mimeType": "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
  },
  "encryptionInformation": {
    "type": "split",
    "keyAccess": [
      {
        "type": "hybrid-wrapped",
        "url": "https://tdf.dcs.localhost/kas",
        "protocol": "kas",
        "wrappedKey": "...",
        "encryptedMetadata": "...",
        "policyBinding": { "alg": "HS256", "hash": "..." },
        "schemaVersion": "1.0",
        "kid": "hybrid-1"
      }
    ],
    "method": { "algorithm": "AES-256-GCM", "isStreamable": true, "iv": "RfJEgKTcL9HsEHoo" },
    "integrityInformation": {
      "rootSignature": { "alg": "HS256", "sig": "..." },
      "segmentHashAlg": "GMAC",
      "segments": [ { "hash": "...", "segmentSize": 30485, "encryptedSegmentSize": 30513 } ],
      "segmentSizeDefault": 1048576,
      "encryptedSegmentSizeDefault": 1048604
    },
    "policy": "eyJ1dWlkIjoiNWQyOTMwNTYtOTJmYy00YmRkLTk1ODItNDMzYmIyMDkyMzQxIiwiYm9keSI6eyJkYXRhQXR0cmlidXRlcyI6W3siYXR0cmlidXRlIjoiaHR0cHM6Ly9kZW1vLWZyLmRjcy5saW5hZ29yYS5jb20vYXR0ci9jbGFzc2lmaWNhdGlvbi92YWx1ZS9kaWZmdXNpb24tcmVzdHJlaW50ZSJ9XSwiZGlzc2VtIjpbXX19"
  },
  "assertions": [
    {
      "id": "document-label",
      "type": "handling",
      "scope": "tdo",
      "appliesToState": "unencrypted",
      "statement": {
        "format": "xml-structured",
        "schema": "urn:nato:stanag:4774:confidentialitymetadatalabel:1:0",
        "value": "<slab:originatorConfidentialityLabel xmlns:slab=\"urn:nato:stanag:4774:confidentialitymetadatalabel:1:0\" ReviewDateTime=\"2031-12-06T00:00:00Z\"><slab:ConfidentialityInformation><slab:PolicyIdentifier URI=\"urn:oid:2.25.166231019600111174217682845337071458325\">DEMO-FR</slab:PolicyIdentifier><slab:Classification>DIFFUSION RESTREINTE</slab:Classification><slab:Category Type=\"INFORMATIVE\" TagName=\"Composition\" URI=\"urn:oid:2.25.166231019600111174217682845337071458325.3\"><slab:GenericValue>MORE RESTRICTIVE PORTIONS</slab:GenericValue></slab:Category></slab:ConfidentialityInformation><slab:CreationDateTime>2026-12-06T14:04:24Z</slab:CreationDateTime></slab:originatorConfidentialityLabel>"
      },
      "binding": { "method": "jws", "signature": "eyJhbGciOiJFUzI1NiJ9.<payload>.<signature>" }
    }
  ],
  "schemaVersion": "4.3.0"
}
```

*Note (informative).* The copy holds one segment, shorter than the default segment size (`segmentSizeDefault`), so the segment gives its `segmentSize` and `encryptedSegmentSize`, which the SDK leaves out for a segment of the default size (Section 7.3).

*Example (informative): the policy of that copy, once decoded: the classification gives its one attribute.*

```json
{"uuid":"5d293056-92fc-4bdd-9582-433bb2092341","body":{"dataAttributes":[{"attribute":"https://demo-fr.dcs.linagora.com/attr/classification/value/diffusion-restreinte"}],"dissem":[]}}
```

### 11.3 The document label assertion

The assertion has the same members as the portion label assertion (Section 7.5), with these differences: its `id` is `document-label`, and its statement `value` is the document label. In XML, that is the `originatorConfidentialityLabel` element that the binding of the stored file holds, as that file holds it (Section 10.3); in JSON, the same label as Section 3.5 has it written, with the originator and the dates of that element. Its binding is the JWS of Section 7.6, signed by the label authority.

A sealed copy writer MUST write no other assertion.

### 11.4 What the label authority checks

The label authority MUST NOT vouch for a stored file's label, or sign the binding of a sealed copy's assertion, unless it has itself verified the stored file's binding as Section 10.5 says. A request MUST name the document that the file is stored as, which step 9 of that verification checks (the reference status for a request that does not is 400), and MAY give the latest signature stored for the document, which step 10 checks. A package that fails the verification gets no sealed copy, and neither does one whose binding is unsigned or that holds no label. In addition, the label authority MUST refuse:

- a file that holds a Sensitivity Label Information part, the part that Microsoft 365 reads a label from, reached by a relationship of the package (`_rels/.rels`) of the type `http://schemas.microsoft.com/office/2020/02/relationships/classificationlabels`, which no signature covers and which could make Word show another label;
- a file whose binding holds no document label;
- a label that designates no valid label of a security policy (Section 3.3);
- a label that gives no attribute value, which the KAS would give to anyone signed in.

It reads the label from the file's binding, never from the word of the one that asks. To sign the binding of the assertion, it checks the stored file anew, so that a change between the two requests cannot get a label signed, and then checks that the assertion it was sent is exactly the document label assertion of that label (the members of Section 11.3, with the statement that gives the label it verified in one of the two syntaxes: `xml-structured` and the element of the file, or `json-structured` and the text that it writes itself from that element) and that the signing input is the one that binds it (Section 9.2, with the same checks of the header, the hash and `assertionSig`). It then signs as Section 9.2 says. It checks no originator and no clearance: the label is that of a file it has verified.

*Note (informative).* The reference implementation divides this work between the portal and the policy service. The portal holds the stored files and decides who may download them; the policy service holds the signing keys. The portal sends the stored file, as its media type, with the identifier of the document, the latest signature it stored and the mission whose space the document is in, if any (the header `x-document-mission`, URI-encoded), and its secret as a bearer token, to `POST /sealed-copies/label`, which answers `{"label":{"code":...,"statement":{"format":...,"schema":...,"value":...},"attributes":[...]}}`, the statement in the syntax that the mission's profile in force names, even once the mission is closed, and in XML outside any mission, or a refusal (422, with the reason and the parts that changed), and, with the assertion and the signing input in the header `x-label-assertion-request` (base64url of a JSON object), to `POST /sealed-copies/assertion-signature`, which answers `{"signature": ...}`. Only the portal holds the secret: no browser has such a label signed. A refusal is a reason for the person who asked, and the reference journal records each export and each refusal.

### 11.5 Making a copy

A sealed copy writer MUST:

1. have the label authority verify the stored file and give its document label and attribute values (Section 11.4);
2. seal the stored file with the OpenTDF SDK, as one ZTDF object as Section 11.2 says, with the label as the assertion of Section 11.3, whose binding the label authority signs;
3. check the manifest of the object it made: exactly one key access object, whose `url` is the platform's KAS (Section 11.2);
4. give the copy only then.

A writer MUST NOT seal a file whose label authority refused it. The reference portal gives the person the reason, without any copy.

## 12. Opening a sealed copy

A sealed copy reader opens a sealed copy for the person who brings it, and goes on with the file inside only when the following holds. The reference implementation opens the copy in the person's browser, on the upload form of the portal's home page, with the code that the labelling panel and the portion page share to read an envelope (Section 8). The browser asks the KAS for the key, through the portal's relay: the portal never receives the copy or its key. It receives the file inside, which the browser sends as any upload (step 8), and the code of the label that the browser read from the copy.

1. **Which files.** The reader opens a file whose name ends in `.tdf`, in any case. It does not look inside any other file, whatever it holds: the form sends it as the person chose it, as an ordinary upload.
2. **The size.** The reference page refuses a copy larger than the upload limit of the portal plus one mebibyte, before it reads the copy, so before any key request: a copy is a little larger than the file it seals, and a larger one holds a file that the portal would refuse. The reference portal takes files of up to 20 mebibytes, and gives that limit to the page.
3. **Before any key request**, the reader reads the manifest and refuses the copy, without trying again, when:
   - it holds no key access object, or any key access object has a `url` other than exactly `<platform>/kas`; or
   - it does not hold exactly one assertion whose `id` is `document-label`, or the `schema` of that statement is not the label namespace (Section 1.6).

   The reading of a portion makes neither check (Section 8.2, step 5): its SDK compares the origins of the key access objects only, and drops those it does not allow. The check above does not look at other assertions, which a writer MUST NOT write (Section 11.3).
4. **The binding.** The reader checks the binding of the `document-label` assertion as Section 8.2, steps 3 and 4, say: the reference implementation uses the same code for a portion and for a copy, with the assertion's `id` and the check of step 3 as its differences. A header other than the two of Section 8.2 makes the copy damaged.
5. **The key.** The reader asks the platform's KAS for the key, as Section 8.2, step 5, says. The KAS decides with the person's current clearance: when it does not allow the label of the copy, the copy is refused as access refused, and nothing is uploaded. A reading that fails for another reason, the policy service or the KAS not answering for instance, is reported with its reason, and nothing is uploaded either.
6. **The label.** The reader reads the bound label, which MAY be in either syntax (Section 7.5), with the policy service and checks it against the copy's envelope attributes: the attribute values that the bound label gives (Section 3.4) MUST be, as sets, the envelope attributes of the copy (Section 8.3). A copy whose bound label designates no label of the security policy, or does not give them, is refused. A copy has no label in clear to compare with the bound label, so the warning of Section 8.4 for labels that differ does not apply to it.
7. **The warning.** When the label authority did not sign the bound label, that is, its binding is envelope-key or unverified, the reader MUST warn the person (Section 8.4), and MUST NOT go on until the person decides to. The reference page shows the warning "The label authority did not sign the label bound to this sealed copy, `<marking>`: anyone able to open the copy could have bound another label with the same attribute values.", where `<marking>` is the marking of the bound label, with a button "Upload anyway", and sends nothing until the person presses it. A copy whose binding the label authority signed goes on without a warning.
8. **The file inside.** The reference page has the form send the file inside the copy in the place of the copy, named as the copy without its `.tdf` (`document` when nothing is left), with the hidden field `sealedCopyLabel` that holds the code of the bound label. The portal takes it as any upload: the label that it carries is the file's own, which is the base label part of the file, or else the document label of its binding without its informative categories, or else, when the deployment configures a label mapping, the label that its Sensitivity Label Information maps to. The person may choose another base label, and has to when the file carries none, within what their clearance allows; only an administrator whose clearance allows the file's label may lower it. The portal writes the platform's parts into the file and has its binding signed, as at a save (Section 10). The label that the copy bound does not become the label of the file.
9. **What the portal checks.** The portal refuses the upload (422) unless the document label that the binding of the file inside holds, informative categories included, is the code in `sealedCopyLabel`, whether or not the signature of that binding holds; a file whose binding holds no document label is refused too. The file inside a copy that the platform exported passes, since the label of such a copy is the one that its binding holds (Section 11.3). The portal checks nothing else about the copy: it does not receive it, and takes the form's word that a copy bound that label. The check finds a file that does not carry the label that it is said to have been sealed under, and does not prove that a copy was opened (Section 13). The protected portions of an accepted file stay in their own envelopes, which a person reads as Section 8 says.
10. **The record.** The reference journal records the upload with the message "Document uploaded from a sealed copy", which goes on with ", its label lowered" when the base label lowers the label that the file carried, or with ", and whether it was lowered is unknown" when the policy service could not tell. The code of the bound label is in the field `sealedCopyLabel`.

*Note (informative).* This section states the decision recorded for the reference implementation in its issue tracker (#232 and #235), and was checked against its code once the upload of a sealed copy was merged (#246): [`plugin/src/envelopes.ts`](../../plugin/src/envelopes.ts), [`plugin/src/sealed-copies.ts`](../../plugin/src/sealed-copies.ts), [`plugin/src/upload-page.tsx`](../../plugin/src/upload-page.tsx), [`portal/src/uploads.ts`](../../portal/src/uploads.ts) and [`policy/src/uploads.ts`](../../policy/src/uploads.ts).

## 13. Security considerations

- **The label in clear is not trusted** (Section 6). Anyone able to edit the file can change a tag, an attribute or a `dcs:label`. A reader shows what the envelope carries, and checks it against the envelope attributes, which nobody can change without the envelope's key and on which the KAS has just released the key.
- **The binding names no key.** The SDK checks a binding with the key that its header names, if it names one. A reader MUST accept only the two headers of Section 8.2, and check ES256 bindings with the label authority's keys.
- **The label authority signs blind** (Section 9.2). A person signed in can have a lower label that their clearance allows bound to an envelope they cannot open. The check of Section 8.3 makes this harmless: a label that does not give the envelope attributes refuses the portion, whoever signed it. A person whose clearance allows a label can still have bound, to its envelope, another label with the same attribute values, that names them as originator or carries other informative categories, and readers see it signed.
- **The label authority takes the caller's word for a portion label** (Section 9.2). The route that signs the binding of a portion label takes the person's e-mail address from the header `X-User-Email`, and their clearance from the issuer and subject of their identity in the headers `X-User-Issuer` and `X-User-Id`, which the portal's relay sets, from any caller that holds the client secret: in the reference deployment, the portal and the provisioning job. Such a caller can send any address and any identity, and have a label bound in the name of anyone whose clearance allows it. The reference deployment does not publish the policy service, which refuses every caller without one of its secrets, and the routes that sign the bindings of documents and of sealed copies ask for a secret that only the portal holds. A deployment that gives the client secret to a service that it does not trust lets that service have labels bound in anyone's name.
- **A sealed copy is opened in the browser** (Section 12). The portal does not receive the copy or its key, and cannot check what the browser checked: the label authority's signature, the attribute values, the KAS's decision. It takes the form's word for the code of the label that the copy bound, and for the fact that a copy was opened at all, so that the journal's entry for an upload from a sealed copy states what the form said. A person who sends a file with a code of their own gets only what any upload gets: the portal checks the label that the file carries against their clearance, and signs the file's binding anew (Section 12, step 8).
- **Readers need the policy service** to read a bound label and compute attribute values. While it cannot be reached, a portion's text stays hidden. A change of the attribute values that a security policy gives its labels refuses the portions sealed before it, until they are sealed again.
- **Someone able to edit the file** can make a portion unreadable to every reader, by binding another label to its envelope, or by damaging the envelope.
- **A previous key for bound labels** that leaks binds labels under the label authority's name until a revocation list revokes its certificate, or the deployment drops it (Section 9.1).
- **The text of a portion** reaches the Document Server only for the protection of content already in the document, which the author confirms; the placeholder and the portion page's link carry none.
- **A sealed copy** carries the label as it was when it was exported: a later change of the document's label does not change the copy's attribute values. A revocation applies at the next key request. The label authority checks the stored file, not what the portal seals: a compromised portal could seal other content under a label it had verified, as it can already have any binding signed.
- **A sealed copy's file inside** is as readable as its label allows. Its portions stay in their own envelopes, which the KAS decides on at each opening.

## Annex A. Provenance of the examples

*(Informative.)* The portion part, placeholder, workbook placeholder, envelope manifest and document part of the examples come from a DOCX and an XLSX that the platform's stack wrote in its continuous integration, and the signed binding from a DOCX that the stack wrote for the amendment of 17 December 2026 (Annex D), with fictional accounts, a fictional security policy (`DEMO-FR`) and fictional documents. Key material, digests, signatures and certificates are replaced by `...`; the envelope's text is not shown.

The sealed copy of Section 11.2 was exported by a deployment of the Helm chart of the reference implementation ([`deploy/helm/dcs`](../../deploy/helm/dcs)) at commit `4ba7390`, from a text document of the walkthrough, under the same fictional security policy, before the label authority named itself as the document label's originator. The address of its KAS was replaced by `tdf.dcs.localhost`, which the other examples show. The initialization vector, the sizes, the label and the policy are as the copy holds them; key material, digests and signatures are replaced by `...` as above.

## Annex B. Differences from the OpenTDF text

*(Informative.)* The ZTDF objects of the platform follow the OpenTDF SDK, whose manifests state `schemaVersion` `4.3.0`. They differ from [OpenTDF] at its cited commit in these places:

- the manifest is the archive entry `0.manifest.json`, where the text names `manifest.json`;
- the version is `schemaVersion` at the top level of the manifest, where the text has `tdf_spec_version` at the top level, and its JSON schema in `payload`;
- the key access `type` is `hybrid-wrapped` for a hybrid post-quantum key, where the text lists `remote`, `wrapped` and `remoteWrapped`, and its JSON schema `wrapped` and `remote`;
- the key access object carries `schemaVersion` `1.0`, which the text defines for no key access object: the text of the tag `4.3.0` lists `tdf_spec_version` there, and the text at the cited commit lists no version member;
- the statement `format` is `xml-structured`, which the description of the field in its JSON schema names, where the list in the text itself names `json-structured`, `base64binary` and `string`;
- the `value` of a statement in the format `json-structured` is a string that holds the JSON text of the label, where the text has a JSON object (Section 7.5 gives the reason);
- the payload's `mimeType` is `unknown` when the SDK is given no media type, where the text says that `application/octet-stream` should then be assumed;
- the JWS payload of an assertion's binding holds `assertionHash` and `assertionSig`, which the text does not describe: Section 7.6 does.

## Annex C. Reference implementation

*(Informative.)* Where the reference implementation does what this specification says:

- the portion part, the placeholders, the label in clear, and the writing of an envelope: [`plugin/src/portions.ts`](../../plugin/src/portions.ts), [`plugin/src/document-commands.ts`](../../plugin/src/document-commands.ts), [`plugin/src/workbook-commands.ts`](../../plugin/src/workbook-commands.ts) and [`plugin/src/envelopes.ts`](../../plugin/src/envelopes.ts);
- the reader: [`plugin/src/readings.ts`](../../plugin/src/readings.ts), [`plugin/src/envelopes.ts`](../../plugin/src/envelopes.ts) and [`plugin/src/policy.ts`](../../plugin/src/policy.ts);
- the reading of a stored file's portions by the portal: [`portal/src/document-labels.ts`](../../portal/src/document-labels.ts) and [`portal/src/binding.ts`](../../portal/src/binding.ts);
- labels, in XML and in JSON, and attribute values: [`policy/src/label-codec.ts`](../../policy/src/label-codec.ts), [`policy/src/adatp4774.ts`](../../policy/src/adatp4774.ts), [`policy/src/adatp4774-json.ts`](../../policy/src/adatp4774-json.ts), [`policy/src/bound-labels.ts`](../../policy/src/bound-labels.ts), [`policy/src/labels.ts`](../../policy/src/labels.ts) and [`policy/src/opentdf.ts`](../../policy/src/opentdf.ts);
- the label authority for portions: [`policy/src/label-assertion.ts`](../../policy/src/label-assertion.ts);
- the document label and its binding: [`policy/src/adatp4778.ts`](../../policy/src/adatp4778.ts), [`policy/src/binding-signature.ts`](../../policy/src/binding-signature.ts), [`policy/src/package-signing.ts`](../../policy/src/package-signing.ts), [`policy/src/signature-trust.ts`](../../policy/src/signature-trust.ts), [`policy/src/rollup.ts`](../../policy/src/rollup.ts) and [`policy/src/opc.ts`](../../policy/src/opc.ts);
- the alternative labels, and the releases that ask for them: [`policy/src/alternative-labels.ts`](../../policy/src/alternative-labels.ts), [`policy/src/releases.ts`](../../policy/src/releases.ts) and [`portal/src/releases.ts`](../../portal/src/releases.ts);
- the upload of a file, which the label authority prepares and signs as a save: [`policy/src/uploads.ts`](../../policy/src/uploads.ts) and [`portal/src/uploads.ts`](../../portal/src/uploads.ts);
- the sealed copy: [`portal/src/sealed-copies.ts`](../../portal/src/sealed-copies.ts), [`policy/src/sealed-copies.ts`](../../policy/src/sealed-copies.ts) and the export route of [`portal/src/server.ts`](../../portal/src/server.ts);
- the opening of a sealed copy in the browser, on the upload form of the portal's home page: [`plugin/src/upload-page.tsx`](../../plugin/src/upload-page.tsx), [`plugin/src/open-sealed-copy.ts`](../../plugin/src/open-sealed-copy.ts), [`plugin/src/sealed-copies.ts`](../../plugin/src/sealed-copies.ts) and [`plugin/src/envelopes.ts`](../../plugin/src/envelopes.ts).

## Annex D. Changes

*(Informative.)* **Version 1, 6 December 2026.** First publication. It describes the envelopes whose label statement is written in the format `xml-structured` and whose binding is signed by the label authority with ES256; the earlier statement format `xml` and the earlier binding under the envelope's own key are read as Section 7.7 says.

**Version 1, amended 17 December 2026.** The document label that the label authority signs names it as its originator, and keeps its dates while it designates the same label (Sections 3.2 and 10.3). A reader reads a label that carries a `PrivacyMark`, or elements of other namespaces in its `ConfidentialityInformation` (Section 3.3); the label authority binds no such portion label (Section 9.2). The references cite Edition A Version 2 of [ADatP-4778.2], by its chapters and tables. The label authority signs the bindings of documents with `ecdsa-sha384`, which Version 2 makes mandatory, where it signed them with `ecdsa-sha256`, and its `wsu:Created` states `ValueType` (Section 10.3); a verifier accepts every signature and digest method that Tables 3 and 4 of Version 2 list as mandatory or optional, these two among them, which the deployment's algorithm setting may narrow, and with which it may have the label authority sign (Section 10.5, step 5). The label authority signs bound labels as before, with ES256, but with a key of their own (Section 9.2): the keys of Section 9.1 are those of bound labels. The key information of a binding's signature carries the signing certificate's chain, up to and excluding the trust anchor (Section 10.3), and a verifier validates a certification path, through intermediate authorities, from the signing certificate to one of several trust anchors, where it required a certificate that a configured authority had issued itself (Section 10.5, steps 6, 7 and 11); the label authority keeps the previous certificates of Section 9.1 in the same way. These last changes concern the label authority alone: portion writers and readers, and sealed copy writers and readers, do as before. The verifier then checks the signing certificate after the parts, the document and the latest save, so that a package changed since signing is altered whoever signed it, and tells apart the verdicts untrusted, revoked and certificate status unknown, where it found every such package altered: it requires the status of each certificate on the path, from a revocation list of its issuer fresh at the time of the verification, and refuses a list without a next update (Section 10.5, step 11). It also takes that status from the distribution points and the OCSP responders that the certificate names, unless the deployment forbids fetching them, a certificate that one source revokes being revoked (Section 10.5, step 11). The label authority publishes only the keys whose certificate status it knows, which may leave none: a reader then takes a binding signed with ES256 as unverified, where it failed the reading (Section 9.1), which alone changes what readers do. A save that the label authority cannot sign, its key being out of reach, is stored with the binding that the label authority writes all the same, unsigned, which names every part of Section 10.4 that the package holds, where it kept the binding that the file held (Section 10.2). A verifier reads the bindings that other tools sign in the layouts of Annex A to chapter 1 of [ADatP-4778.2] that it supports, where it required the skeleton that the label authority writes: the signature beside the containers in either order, other key information and other objects, a `MetadataBinding` that a reference covers by any identifier or as part of the whole binding, and the parts of Tables 12 and 13 where it required those of Section 10.4; it reads one that uses a construct of Annex A that it does not support, or that holds several `MetadataBinding` elements or envelops one, as signed by another tool, not validated, with the construct named, where it found it altered, and finds altered one that holds a label outside a `MetadataBinding` (Section 10.5, steps 3, 4 and 6 to 8).

**Version 1, amended 24 December 2026.** A signed binding may hold, after the originator's container, containers of alternative labels under other security policies, each signed apart, which a release asks for or the policy that governs the document's place calls for ([ADatP-4774.4], Section 10.7); a verifier checks each of them as it checks the originator's signature, and finds altered a binding whose container of a release names a policy that the document is no longer released under (Section 10.5, steps 4, 7 and 11). The step that checks the signing certificates, step 11 in the earlier versions, is now step 12, and checks the certificate of every signature. These changes concern the label authority alone: portion writers and readers, and sealed copy writers and readers, do as before.

**Version 1, amended 25 December 2026.** The label that an envelope or a sealed copy carries may be in the JSON syntax of [ADatP-4774.7], with the statement format `json-structured` (Sections 3.5, 7.5 and 11.3); every label inside a package stays in XML. Portion readers and sealed copy readers read both syntaxes. The label authority signs a label in JSON only as it writes it itself (Section 9.2). A writer that writes labels in XML alone does as before; a reader of the earlier versions finds no bound label in an envelope that carries it in JSON, so it checks the label in clear, with a warning (Sections 8.3 and 8.4), and refuses such a sealed copy (Section 12, step 6).
