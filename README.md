<div align="center">

<img src="docs/linagora-logo.png" alt="LINAGORA" height="48">

# DCS ONLYOFFICE

**Data-centric security for ONLYOFFICE Docs and its forks: portion-level confidentiality labels following NATO STANAG 4774 and 4778, with each protected portion encrypted for the readers whose clearance allows its label.**

[![CI](https://github.com/linagora/dcs-onlyoffice/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/linagora/dcs-onlyoffice/actions/workflows/ci.yml)
[![License: AGPL-3.0](https://img.shields.io/badge/license-AGPL--3.0-blue.svg)](LICENSE)
[![ONLYOFFICE Docs 9.4 Community Edition](https://img.shields.io/badge/ONLYOFFICE%20Docs-9.4%20Community%20Edition-ff6f3d.svg)](https://github.com/ONLYOFFICE/DocumentServer)
[![OpenTDF platform 0.27](https://img.shields.io/badge/OpenTDF%20platform-0.27-2f6fb3.svg)](https://github.com/opentdf/platform)
[![NATO STANAG 4774 / 4778](https://img.shields.io/badge/NATO-STANAG%204774%20%2F%204778-004990.svg)](#standards)
[![Node.js 22](https://img.shields.io/badge/Node.js-22-5fa04e.svg?logo=node.js&logoColor=white)](https://nodejs.org)
[![Labelling panel: English, French](https://img.shields.io/badge/labelling%20panel-English%20%7C%20French-c8102e.svg)](#features)

[Features](#features) · [Microsoft 365](#microsoft-365) · [Screenshots](#screenshots) · [Architecture](#architecture) · [Getting started](#getting-started) · [Configuration](#configuration) · [Tests](#tests) · [Roadmap](#roadmap) · [Contributing](#contributing)

</div>

<br>

![The editor and its labelling panel: a document releasable to NATO that holds a portion for French eyes only](docs/screenshots/editor.png)

## Overview

A document often mixes information of different sensitivity: a report releasable to partner nations may hold a few paragraphs restricted to one nation. Office suites label and handle such a document as a whole, so the restrictive parts are either removed or the whole document inherits the strictest marking and can no longer be shared.

DCS ONLYOFFICE lets authors insert protected portions into a document edited in ONLYOFFICE Docs, or in Euro-Office or ElixirOffice, two of its forks. Each portion carries its own ADatP-4774 label, chosen among the labels that the security policy and the author's clearance allow. Its text is typed in a side panel, the labelling panel, and never reaches the document body, which only shows a locked, coloured placeholder. The author's browser encrypts that text with [OpenTDF](https://opentdf.io), wrapping its key with hybrid post-quantum key encapsulation, and OpenTDF only hands the key to readers whose clearance allows the label.

The document carries a label computed from its content, stored as the standard ADatP-4778.2 OOXML binding so that other labelling tools can read it, signed by the platform at each save, and marked at the top and the bottom of every page. The security policy is never hard-coded: it is read from an Open XML SPIF file.

The stack runs with Docker Compose: a Document Server that runs the editors (ONLYOFFICE Docs Community Edition by default), the OpenTDF platform, a portal that signs people in and stores the documents, a policy service and PostgreSQL, plus a local reverse proxy and identity provider for standalone use.

> [!IMPORTANT]
> This is a **demonstrator**, not a product. It uses fictional data and a fictional policy only, and is not hardened for production or for real classified information.

## Features

### For authors

- **Protected portions.** The author builds a label that their clearance allows and types the text in the labelling panel, never in the document body. The portion goes after the paragraph that holds the cursor, as a locked placeholder that shows its marking, and holds at most 20,000 characters. The editor's context menu and **Insert** tab also start an insertion.
- **Labelling panel.** It shows the signed-in person, the document label and every protected portion, and highlights the portion that holds the cursor. It speaks English or French, following the editor's language.
- **Labels step by step.** The panel builds a label rather than listing them all, whatever the number of categories of the security policy: a menu gives its classification, then boxes give the values of each tag set, with a search field beyond ten of them. After each choice, the policy service answers what may still be chosen, and the label the choices form, which the panel shows before anything is written. A value that the security policy forbids beside those choices is greyed, with the rule it breaks; one that the author may never give there is not shown; one that the label must hold stays checked, and the panel says why ([ADR 0023](docs/adr/0023-a-label-is-chosen-step-by-step.md)).
- **Base label.** The author gives the document's unprotected content a base label, which decides who may open the document. The panel shows the label in force, and **Change the base label** opens the choice of another. Anyone may raise it, even beyond their own clearance, with a warning that the document will then close to them; only cleared administrators are offered lower ones.
- **Changing a portion.** An author who can read a protected portion changes its text and its portion label from the panel, under a portion lock that one author holds at a time. The panel takes the lock from the policy service, renews it while its edit form stays open, and releases it once the change is saved or dropped. The form starts from the current label, and offers the labels that the author's clearance allows and that do not lower it; lower ones only to an administrator cleared for it. Co-authors see the portion being changed, with the author's name, then its new version. The file keeps only the latest envelope, and the portion version counts the changes.
- **Deleting a portion.** Under the same lock, an author who can read a protected portion deletes it from the panel once they confirm. One editor command removes its placeholder and its part, and writes the document label and the page marking again without it; co-authors' panels drop it.
- **Protecting existing content.** An author who finds content that calls for a restrictive label, paragraphs of a text document or cells of a workbook, selects it, builds a label and presses **Protect the selection**, in the panel or in the editor's context menu, or presses **Protect** in the warning of a copy in clear, which selects the paragraph, or the cells of a workbook's row, that hold the copy and protects them under the label of the portion it came from, with no other to choose. The panel shows the content as the portion will hold it, the plain text of the whole paragraphs the selection touches, or the cells' displayed values in rows of tab-separated cells as a copy from the grid gives them, and warns that it already went through the Document Server in clear: it is protected from then on only, and copies made before, such as the editor's working files of the session, keep it. Once the author confirms, the panel encrypts it as the text of a new portion, and one editor command puts the portion's placeholder where the paragraphs stood, or clears the cells and makes them its placeholder, as an insertion does. Paragraphs that hold a table, an image or a shape, part of a portion, a page marking or another locked content control, a comment, which would stay in clear, or a note, which would be lost, are refused; the paragraphs leave the document even while changes are tracked, since a tracked deletion would keep their text. Cells that hold a comment, a formula, which the author turns into its value first, a merge, a portion, a table or a pivot table, which clearing them would break, are refused, as is a selection of several blocks of cells. Nothing is written when the content changed since the panel read it. The journal records the protection, never the content.
- **Page marking.** The document label's marking, centred, in bold and in its colour, at the top and the bottom of every page. The panel writes it with the document label, after an insertion, a change, a deletion or a new base label, in a locked content control of its own that opens every header and closes every footer, first page and even pages included; the rest of a template's header and footer stays. An author whose panel finds the page marking missing, moved, changed by hand or stale, in a document labelled before page markings existed for instance, writes it again.
- **Co-editing.** Portions and the document label reach co-authors in real time, and concurrent insertions converge to the right label.
- **Workbooks.** A workbook, created from the workbook template, opens in the Document Server's spreadsheet editor with the labelling panel, which gives it its base label and shows its document label as in a text document, and in its read-only viewer, on the left, as in the text viewer. The portal decides who opens a workbook, signs its binding, writes its sensitivity label, checks its signature and journals its base label changes as a text document's, and downloads it as XLSX. A protected portion goes into empty cells the author selects: the panel merges them into a placeholder that shows the portion's marking in its label's colour, bold and bordered, locked by an ONLYOFFICE user protected range that lets no one type into it through the editor ([ADR 0006](docs/adr/0006-a-workbook-portion-is-a-user-protected-range.md)); cells that hold a value, a merge or another portion are refused. The page marking goes into the centre of every sheet's headers and footers, first and even pages included, bold and in the label's colour, keeping their left and right sections within Microsoft Excel's 255 characters; the spreadsheet editor shows it only when printing, in print preview and in PDF. On screen, the portal's page shows the document label above and below the editor, in its colour, as the workbook's screen marking: the label the stored file names as the page opens, then each one the panel computes, in the editor and in the viewer. Any author who can read a workbook's portion changes its text and its label, or deletes it, from the panel and under its portion lock, as in a text document; a deletion unmerges and clears its cells. The panel follows the selection, in the editor and in the viewer: it highlights the portion whose placeholder holds the active cell, the bubble shows that portion's text over the placeholder until the selection leaves it or Escape closes it, and a click on a portion in the panel selects its placeholder. ONLYOFFICE tells plugins nothing of its File menu, so the bubble stays over that menu and its print preview. Co-editing works as in a text document: portions, the document label and the page marking reach co-authors in real time, concurrent insertions converge to the right label, and a base label that excludes a co-author ends the editing session. While an author types in a cell, the spreadsheet editor holds back what they write and what reaches them until they leave the cell, so the panel writes nothing meanwhile and says why. The panel also looks in the rows of every sheet for text of a portion that someone retyped into cells, and warns of it as in a text document (see Copies in clear). An undo takes back a whole portion command; in co-editing, ONLYOFFICE takes back only a change of a portion's text, and leaves an insertion, a change of label or a deletion whole. A workbook is uploaded as a text document is, and keeps its portions.

### For readers

- **Portion next to the cursor.** When the cursor enters a portion that its reader may read, a window next to the cursor, the bubble, shows the portion's marking and text. Its page runs on the portal's origin and gets the text from the panel inside the browser, never through the Document Server. It closes when the cursor leaves the portion or on Escape, and comes back on a click in the portion.
- **Access denied.** OpenTDF refuses a portion's key to a reader whose clearance does not allow its label: the panel then shows "Access denied" next to the portion's marking.
- **Bound label check.** For every portion it opens, the panel checks the label in clear against the label bound to the envelope, and shows the bound one, with a warning, when they differ. The policy service signs each label's binding to its envelope as label authority, and the panel warns about a binding it did not sign. The panel, the bubble and the portion page also check the label they show against the envelope attributes, on which OpenTDF released the key: a label that gives other attribute values refuses the portion: its text stays hidden, and its marking reads "Refused label" in place of that label ([ADR 0010](docs/adr/0010-readers-check-the-bound-label-against-the-envelope-attributes.md)).
- **Portion page.** Each protected portion of a stored document has a page on the portal, `/documents/<document>/portions/<portion>`, which shows its marking and text outside the editor. Every placeholder the panel writes links to it, when it inserts a portion, protects existing content or changes a portion: the text of a text document's placeholder, and the cells of a workbook's, so that a reader in Word or Excel follows the link to read the portion. A portion written before links gets its link at its next change. In ONLYOFFICE, Ctrl+click, or Cmd+click on a Mac, follows a text document's placeholder link; in the spreadsheet editor, as in Excel, a short click on a placeholder opens its portion page in a new tab, while a long press or the keyboard selects it, which shows the bubble. The portal first decides, as it does to open the document, and refuses in the same way; it then hands the page the portion's part as it stores it, and the reader's browser opens the envelope through the portal's relay, as the panel does: OpenTDF decides at each opening, and a reader whose clearance does not allow the portion's label gets "Access denied". The page shows the portion as the platform stores it now, and says when the stored document no longer holds it.
- **Copy guard.** In the panel, the bubble and the portion page, a copy, a cut or a drag that would take a protected portion's text out of the page is refused, and a short message says why: a copy would hold the text in clear. It covers the panel's list, its text fields, where a change or a new portion is typed, the bubble and the portion page, and a copy from one portion to another as any copy. Selecting the text, typing in the panel's fields and pasting into them work as before. The guard is a courtesy of those pages, not an access control, and it stops none of these: a screenshot or a photograph of the screen, the browser's developer tools, a copy typed into another document, text typed from memory, and what the Document Server already received, since what a reader types into a document is stored in clear ([SECURITY.md](SECURITY.md) gives its limits). `COPY_GUARD=false` turns it off.
- **Copies in clear.** In a text document or a workbook, the panel looks for text of a protected portion that the document's own content holds in clear, as when someone retypes in the body, or into cells, what a portion says: anyone who may open the document reads it there. It looks for the portions whose label is more restrictive than the base label, since a portion that is no more restrictive says nothing that those people may not read already, and only for those whose text its reader may read, since it compares the content with the text it holds itself. At each reread of the document, every three seconds, it reads each paragraph of a text document's body, of its tables and of the content controls that hold no portion, or each row of each sheet of a workbook, with the cells of the row that no portion holds side by side, the portions' placeholders aside, and compares them with those texts in the browser: the content never leaves the panel. A copy is a run of 40 consecutive characters of a portion's text found in a paragraph or, across its cells, in a row, or the whole text of a portion of 20 to 39 characters; case, spaces and line breaks do not count, and a run made only of digits, punctuation and symbols is no copy. The panel warns of each copy, among its other warnings, with the portion's marking, and offers **Show**, which selects the paragraph that holds it, or, in a workbook, the cells of the row that hold it, on their sheet. To an author whose paragraph or cells a protection of existing content would take as they stand, and who may give the label of the portion the copy came from, it offers **Protect** too: that selects them and goes through the protection of existing content, with its reading, its refusals, its confirmation, its warning and its journal entry, under the label of the portion the copy came from, which the confirmation shows and the author cannot change. Cancelling the confirmation changes nothing and keeps the warning; the warning goes once the copy is removed or protected. A copy in a table or in a content control, in a paragraph that holds an image, a shape, a comment, a note or a content control locked against edits, or in one of more than 20,000 characters, a copy in a row whose cells, from the first that holds text to the last, hold a comment, a formula, a merge, a portion, a table or a pivot table, a copy of a portion whose label the author may not give, and any copy that a reader who cannot edit finds, offers **Show** only. A workbook is read sheet after sheet and row after row, up to 50,000 cells at each reread, which bounds the time a reread takes in the editor, and the rows too short to hold a copy are left out. While the author types in a cell, the panel reads nothing in a workbook and selects nothing, since a selection would end their typing: the warnings it had stay meanwhile, and **Show**, asked for then, says why it selects nothing. Each panel that finds a copy also reports it to the portal, which records it in the journal with the person whose panel found it, the portion and its label, and where the copy stands, by the editor's identifier of its paragraph or, in a workbook, by the position of its sheet and the number of its row, such as `2:14`, never by the sheet's name, and never the text: once while the copy stays, and again if it comes back after it was gone, as when a panel is opened again, so that two panels that read the portion write one entry each, and the journal may name one copy in several entries. The panel does not prevent the copy, nor remove it by itself, and it does not see a reworded one, nor one in a header, a footer, a note, a comment, a shape or a chart, nor one in another document ([SECURITY.md](SECURITY.md)). `COPY_GUARD=false` turns it off.
- **Read-only viewer.** A document also opens read-only: the panel shows its portions and the bubble follows the cursor, but nothing can be inserted or changed, and the viewer writes nothing, not even the page marking.

### For administrators

- **Clearance administration.** Members of the administrators' group, `dcs-maquette-admin` unless `ADMINISTRATORS_GROUP` names another, see and edit every clearance on a portal page, among the choices the security policy offers, and find people by part of their name or e-mail address. The page shows each clearance's person by the issuer of their identity and their subject, or as waiting for their first sign-in, and where the clearance came from: the seed files, or an administrator once one has changed it there. A change goes into the journal, and applies at once: OpenTDF reads it at the next key request, a revocation made there ends the editing sessions of the documents it no longer lets its holder open, for every co-author, and the labelling panel forgets within seconds what a revocation no longer lets its person read. An expiry, or a change made in the clearance directory itself, ends those sessions within a minute, at the portal's periodic check.
- **Lowering a label.** Only administrators whose clearance allows the current base label, or the current portion label, are offered lower ones.
- **Journal.** The portal records every change of a base label or a portion, every deletion of a portion and every protection of existing content made in the panel, with the person who made it, the labels and, for a portion, its versions; every copy in clear that a panel finds, with the person whose panel found it, the portion and its label, and the identifier of the paragraph or of the workbook's row that holds the copy; every document created in a mission's space, with its author, the template, the base label and the mission; every upload, with the person, the document, the label the file carried and where it came from, whether the file's binding signature matched, the base label kept, marked as a lowering when it is one, the mission whose space it went into, and, for a file that came in a sealed copy, the document label bound to the copy; every save that lowers a label in clear or removes a portion, with the people who held a configuration for the editing session; every save refused because its labels take the document out of its mission's space, or into one, or because the policy service could not check those of a document of a mission's space, with the mission, the reason and the people of the editing session; every clearance change made on the administration page, with the administrator, the person and the clearance before and after it; every pending clearance attached at a sign-in, or left waiting, with the person and why; every editing session ended because a base label or a revocation excludes someone; every alert on a stored file served; every sealed copy exported, with the person and the document label it carries, or refused, with its reason; and every mission profile imported or refused, with the mission, the version, the signers and the reason. Administrators read it on the portal's **Journal** page, filtered by document, person, period and category. The portal keeps it in the stack's database, where it may add entries but neither change nor delete them ([ADR 0007](docs/adr/0007-the-portal-keeps-the-journal-where-it-may-only-add.md)), and also writes it to its log. The journal never holds a document's text.

### Portal

- **Single sign-on.** OpenID Connect, with the authorization code flow and PKCE. Tokens stay on the server, but for an ID token that came in clear, which the logout sends back to the provider: the browser only holds a session cookie, and during a sign-in a cookie that ties it to the browser that started it.
- **Documents.** A document list, new text documents and workbooks from templates or from uploaded files, editing and read-only sessions, and saving through the Document Server's callbacks.
- **Uploads.** A person brings a DOCX or an XLSX of up to 20 MB into the portal. Its base label is the label the file carries: the base label the platform wrote in it, else the document label of an ADatP-4778 binding another tool wrote, else, with a label mapping, the label it pairs with the file's sensitivity label. The form reads it as soon as the person chooses the file, and shows it, or why the file is refused, before any choice; it then builds the base label step by step, as the panel does. The person may raise the label the file carries, and lower it only as an administrator whose clearance allows it; a file that carries none counts as the default label, and its uploader builds its label from nothing chosen, among those their clearance allows ([ADR 0024](docs/adr/0024-an-upload-builds-its-label-step-by-step.md)). The policy service refuses a file that Microsoft Purview or a password encrypted, a legacy Office document, anything else that holds neither a Word document nor a workbook, and a label of another security policy or one the security policy does not define, each with its reason; otherwise it writes the base label's part and the binding, and signs it as at a save, sensitivity label included. The protected portions the file holds stay as they are. The new document keeps the uploaded file's name, with the extension of its format, which its main part gives whatever the name says, and opens in the matching editor. A file may also come in a sealed copy, the `.tdf` that **Export sealed copy** gives: the person chooses it on the same form, and their browser opens it at once with the key OpenTDF delivers for their clearance, by the code that opens a portion's envelope, so that the portal sees neither the copy nor a key, and a person whose clearance does not allow the copy's label is refused as such, with nothing uploaded. The browser takes a copy only if it names the platform's KAS, at exactly its address and no other, holds exactly one document label assertion, and carries a label that gives the attribute values the copy carries ([ADR 0010](docs/adr/0010-readers-check-the-bound-label-against-the-envelope-attributes.md)); a label that the label authority did not sign is taken after a warning that the person confirms. The form then sends the file inside the copy as any upload, with the document label bound to the copy, and the portal refuses it when its own binding holds another document label; otherwise the file is stored like any upload, and the journal says that it came in a sealed copy. The demo generator writes a Word file and a workbook that the example tenant labelled, under [`deploy/demo/uploads`](deploy/demo/uploads).
- **Document access.** The portal opens a document only for people whose clearance allows its base label, which covers its content in clear; a document without one counts as the default label, the least restrictive one unless the policy settings name another. The others see it listed as a restricted document, with its marking but not its name.
- **Downloads.** A stored document leaves the platform through the portal's **Download** link only, or **Export sealed copy**, which decides again, as for opening the document, and has the policy service check the file's signature. The editors and viewers offer no download of their own, which the Document Server would serve around both. Printing stays, as does copying what the editor shows: [SECURITY.md](SECURITY.md) lists the ways content can still leave.
- **Sealed copies.** Beside **Download**, anyone who may download a document, text document or workbook, can **Export sealed copy**: the stored file, sealed whole in one ZTDF object named after the document with `.tdf` appended, for exchange outside the platform. The object names the platform's KAS and its base key, and its policy carries the attribute values of the document label, informative categories aside, so that OpenTDF releases the key to the people whose clearance allows that label only. Its one handling assertion carries the document label, which the policy service, as label authority, binds to the object with its signature. The portal seals the copy, and the policy service signs only the label of a binding it verified itself: a stored file that no longer matches its signature, that holds none, that was signed for another document, or whose certificate is not trusted is refused, with its reason ([ADR 0011](docs/adr/0011-a-sealed-copy-carries-its-document-labels-attributes.md)). `SEALED_COPY_EXPORT=false` hides the export, and its address answers 404. The portal's upload form takes a sealed copy back, as **Uploads** tells, whatever that setting says.
- **Editing sessions.** The portal decides again for whoever joins a document's editing session as an editor, and disconnects the people the base label excludes. When a new base label excludes someone who holds an editor configuration for the session, it ends the session for everyone, so that the Document Server refuses the earlier configurations.

### The document and the standards

- **ADatP-4774 labels.** Each portion label sits in the file in clear, for everyone and for other labelling tools, and bound in the portion's envelope.
- **Document label.** Computed from the base label and the portion labels, with one of two rules: `clear-parts` (the base label plus an indicator when a portion is more restrictive) or `high-water-mark` (the ADatP-4774.1 dominant label).
- **ADatP-4778.2 binding.** The document label is stored as the standard OOXML binding, which references the package parts it covers: those of ADatP-4778.2 Tables 12 and 13 that the package holds, WordprocessingML ones for a text document and SpreadsheetML ones for a workbook, whose chart styles count under the table's name and under the one Microsoft Excel and ONLYOFFICE write. The binding also references the parts the tables leave out that can hold content, such as a text document's glossary, charts and embedded objects, or a workbook's threaded comments, drawings, pivot caches and tables, but not the theme or the settings; the Custom XML parts that hold the base label and the portions, but not the binding's own; and the relationship parts and content types. A part added after signing is reported. The policy service brings that list of parts up to date at every save it signs.
- **Signed binding.** At each save it stores, the portal has the policy service compute the document label again from the labels in clear, replace a different one, which the portal logs, write the binding again and sign it as Annexes A and B to chapter 1 of ADatP-4778.2 Edition A Version 2 lay out: an XML signature first in the binding, ECDSA with SHA-384 by an EC P-384 key over SHA-384 digests, exclusive canonicalization, the certificate in `KeyInfo`, the package parts in a `Manifest`, and the signing time, typed `xsd:dateTime`, and the document signed for in `SignatureProperties` ([ADR 0004](docs/adr/0004-the-policy-service-signs-the-document-label-binding.md), [ADR 0013](docs/adr/0013-the-label-authority-signs-bindings-and-bound-labels-with-a-key-each.md)). The files signed before, with ECDSA and SHA-256, still verify. The signature proves that the platform computed the label from the labels in clear and bound it to those parts when it stored the file, not who wrote the content; [SECURITY.md](SECURITY.md) tells what it leaves out. The tests check it with `xmlsec1`, an independent verifier. The policy service verifies, against the same trust anchors, the bindings that other tools sign in the layouts of Annex A it supports, with the parts of Tables 12 and 13 referenced, and reads one that uses a construct it does not support, such as Canonical XML 1.1 or an XPath transform, as signed by another tool, not validated, never as altered; an upload that holds one goes ahead, signed again, and the editor says so to the person who uploaded it. The tests sign such bindings with `xmlsec1` too.
- **Signature check.** Whenever the portal serves a stored file, to the Document Server or for a download, the policy service checks that its signature uses algorithms the algorithm setting accepts, any that ADatP-4778.2 Edition A Version 2 lists as mandatory or optional by default, and holds with a certificate from which a certification path leads to a configured trust anchor, through intermediate authorities if need be, with no certificate on it revoked and every one valid when it signed, and digests the signed parts again. The portal logs a file that no longer matches its signature, or holds anything beside what it covers, with the parts that changed; a file signed with an algorithm the platform does not accept, or with a certificate it does not trust, a revoked one included, or whose status is unknown; a file that another tool signed in a way the platform cannot validate; a file signed for another document, or for none, as the files signed before signatures named one, or whose signature is not the latest the portal stored for the document, as an earlier version put back in its place; and a file stored before signing existed, until its next save signs it. It serves them all the same.
- **Microsoft Purview sensitivity label.** At each save it stores, the policy service also writes the sensitivity label that a label mapping pairs with the document label, leaving out its informative categories, as the seven `MSIP_Label_*` custom document properties that Office reads, before it signs the binding, which covers them ([ADR 0005](docs/adr/0005-a-document-sensitivity-label-follows-its-document-label.md)). A DIFFUSION RESTREINTE document that holds SPECIAL FRANCE portions carries the DIFFUSION RESTREINTE sensitivity label; [Interoperability with Microsoft 365](docs/microsoft-365.md) tells what Office shows of it. The label mapping of the standalone profile names a fictional tenant.
- **Security policy from a SPIF.** The policy service reads Open XML SPIF 2.1 files: valid labels and their rules, markings in several languages, ADatP-4774 serialization and the ADatP-4778.2 binding part. No policy name, label or rule is hard-coded.

### Encryption

- **OpenTDF envelopes.** The author's browser encrypts each portion's text into a ZTDF envelope, which also carries the portion label, bound to it, and the attribute values OpenTDF decides access with. The envelope sits in the file next to the label in clear.
- **Hybrid post-quantum key wrapping.** The browser wraps each portion's key for OpenTDF's hybrid key, ECDH P-384 combined with ML-KEM-1024 (`hpqt:secp384r1-mlkem1024`), with a build of the OpenTDF web SDK that adds hybrid key wrapping, proposed upstream in [opentdf/web-sdk#1049](https://github.com/opentdf/web-sdk/pull/1049). The key lives in OpenTDF's key registry, where the provisioning job creates it when the stack first starts.
- **Clearance directory.** Each person's clearance is kept in a clearance directory, apart from the identity provider, and OpenTDF reads it at every key request ([ADR 0002](docs/adr/0002-clearances-in-a-directory-read-by-opentdf.md)). The directory knows a person by the issuer of their identity, exactly as the tokens give it, and the subject it names them by, which stay unique when people come from more than one provider; a clearance granted before the person's first sign-in waits under their issuer and e-mail address, and the portal attaches it to their subject at that sign-in ([ADR 0019](docs/adr/0019-clearances-are-keyed-by-the-issuer-and-subject-of-an-identity.md)).
- **Mission profiles.** A mission's rules come in a mission profile that its mission authority signs and the national authority endorses ([format](docs/specification/mission-profiles.md)). Administrators import profiles on the portal's Missions page: the policy service verifies both signatures from the anchors of each role, refuses a version that is not newer than the one it holds, keeps every version, and shows the profile in force of each mission to administrators whose clearance allows its label; every import and refusal is journaled ([ADR 0018](docs/adr/0018-a-mission-profile-is-signed-by-its-mission-authority-then-endorsed.md)). It also refuses a profile that designates a policy it does not load with the version and the SPIF's digest designated, or a signed SPIF whose policy authority it does not trust, or whose mission's context value or release nations are no categories of the governing policy, or whose context value another mission, not closed, holds; it gives each person the open missions whose context value their clearance holds ([ADR 0021](docs/adr/0021-an-instance-checks-the-policies-a-profile-designates.md)).
- **Mission spaces.** Each open mission whose context value a person's clearance holds is a space of the portal's home page for them, with its documents, its templates and its upload form; the documents outside any mission are listed apart, and those of missions that are no longer open apart again, to be read only. A document created or uploaded in a space belongs to the mission for good: its base label holds the mission's context value, its portions that value or the national context, which only nationals read, and none of its labels releases to a nation the profile does not list. The panel offers only the labels of the document's place, and the policy service refuses an upload or a save that leaves it, which the portal does not store and journals; it refuses a save of a space whose labels it could not check too ([ADR 0022](docs/adr/0022-a-document-belongs-to-a-mission-through-its-space.md)).
- **OpenTDF provisioned from the security policy.** The policy service derives OpenTDF's attributes, and the subject mappings that grant them to clearances, from the SPIF, loaded as issued, and the policy settings beside it; a one-shot job applies them when the stack starts ([ADR 0003](docs/adr/0003-attribute-namespace-declared-by-the-security-policy.md), [ADR 0020](docs/adr/0020-the-deployment-declares-a-policys-attribute-namespace-beside-its-spif.md)).
- **No token in the browser.** The plugin's OpenTDF calls go through a relay on the portal, which adds the access token the portal keeps and refreshes ([ADR 0001](docs/adr/0001-opentdf-calls-through-a-portal-relay.md)).

### What the project proves

- **No portion text reaches the Document Server.** Every portion text the tests write carries a marker. A test looks for it in the editor's co-editing exchanges and in the saved file, and the CI, on each Document Server, in the Document Server's working files and, on a fork, in the log of the database where it keeps co-editing changes, in clear, URL-encoded or in base64, as UTF-8 or UTF-16, archives included. Unencrypted portions, whose text goes through the Document Server by design, carry a canary instead, which the same searches must find. Protected existing content went through the Document Server before its author protected it, so the tests protect content that carries no marker.
- **OpenTDF decides as the security policy does.** A test checks that OpenTDF's decision is the policy's access decision for every demo account and label.
- **Hybrid keys in both browsers.** A test checks, on Chromium and Firefox, that a new portion's key is wrapped for the hybrid key and read back.
- **End-to-end tests in CI.** The CI starts the whole stack on each of the three Document Servers, runs the end-to-end tests against it, and keeps a trace, a screenshot and the saved DOCX files of every test.

## Microsoft 365

The platform and Microsoft 365 exchange the classification of documents, both ways. With a label mapping for a Microsoft 365 tenant, every Word document and Excel workbook the platform stores carries the matching Microsoft Purview sensitivity label, which Office shows, and a file labelled in Office gets the matching base label when it is uploaded to the portal. Portions more restrictive than their document stay encrypted inside the file: a reader in Word or Excel sees the document's label, its content in clear and the placeholders of the protected portions, never their text, which only the platform opens, for the people whose clearance allows their labels. A test with a Microsoft 365 tenant checked it in Word and Excel for the web and in Word for Mac. [Interoperability with Microsoft 365](docs/microsoft-365.md) tells what crosses over, what stays in the platform, the conditions on both sides and what was checked.

## Screenshots

**Documents.** An allied officer's list: the documents their clearance opens, and a document for French eyes only, listed with its marking but not its name.

![Document list of an allied officer, with a restricted document](docs/screenshots/documents.png)

**Portion next to the cursor.** The bubble shows the marking and text of the portion that holds the cursor; the document body only holds its placeholder.

![The bubble next to the cursor, showing a protected portion](docs/screenshots/bubble.png)

**Page marking.** The document label's marking opens every header, in the label's colour.

![Page marking at the top of a page](docs/screenshots/page-marking.png)

**Access denied.** In the allied officer's panel, the portion released to NATO shows its text, and the portion for French eyes only shows "Access denied".

![Labelling panel of an allied officer, with a portion shown as Access denied](docs/screenshots/access-denied.png)

**Changing a portion.** The author changes a portion's text in the panel, under its portion lock; co-authors see who is changing it, then its new version.

![Change of a protected portion in the labelling panel](docs/screenshots/portion-change.png)

**Clearances.** Administrators edit every clearance of the clearance directory, among the choices of the security policy, which the page words as the markings do, in their language.

![Clearance administration page](docs/screenshots/clearances.png)

The screenshots are taken from the local stack, with fictional accounts and data, by `pnpm --filter @dcs/e2e captures` (see [e2e/captures](e2e/captures/captures.spec.ts)).

## Architecture

```mermaid
flowchart LR
    browser["Browser<br>portal, editor, labelling panel"]

    subgraph compose["Docker Compose"]
        subgraph standalone["standalone profile"]
            proxy["proxy<br>Caddy, local certificate authority"]
            idp["idp<br>LemonLDAP::NG"]
        end
        portal["portal<br>sign-in, documents, relays"]
        onlyoffice["onlyoffice<br>Document Server"]
        policy["policy<br>policy service"]
        opentdf["opentdf<br>OpenTDF platform"]
        postgres[("postgres<br>PostgreSQL")]
        subgraph jobs["one-shot jobs"]
            initjob["init<br>demo documents, local CA"]
            dbsetup["database-setup<br>roles and schemas"]
            provision["opentdf-provisioning<br>KAS key, attributes"]
        end
    end

    browser -->|"HTTPS"| proxy
    proxy -->|"portail.dcs.localhost"| portal
    proxy -->|"docs.dcs.localhost"| onlyoffice
    proxy -->|"tdf.dcs.localhost"| opentdf
    proxy -->|"idp.dcs.localhost"| idp
    portal -->|"relayed calls, access decisions"| policy
    portal -->|"relayed calls, with the access token"| opentdf
    portal -->|"commands, saved files"| onlyoffice
    onlyoffice -->|"documents, save callbacks"| portal
    portal -->|"OpenID Connect"| idp
    opentdf -->|"token keys"| idp
    opentdf -->|"platform data, clearances"| postgres
    policy -->|"clearance directory"| postgres
    initjob -.->|"demo documents, CA certificate"| portal
    initjob -.->|"local CA"| proxy
    dbsetup -.->|"roles and schemas"| postgres
    provision -.->|"derived attributes"| policy
    provision -.->|"KAS key, attributes, subject mappings"| opentdf
```

Each public service has a host name of its own under `DOMAIN`, `dcs.localhost` by default: `portail.`, `docs.` and `tdf.`, plus `idp.` for the local identity provider. In the `standalone` profile, the local reverse proxy also answers these names inside the Compose network, so that the portal, OpenTDF and the provisioning job reach the identity provider at the address browsers use. In the hosted mode, an existing reverse proxy and an external OpenID Connect provider take the place of the `standalone` profile's services ([docs/hosting.md](docs/hosting.md)).

The policy service, PostgreSQL and the local identity provider publish no port. The portal, the Document Server and OpenTDF publish one port each on `BIND_ADDRESS`, loopback by default, for the reverse proxy of the hosted mode; the local reverse proxy listens on port 443 of `PROXY_BIND`. Both reverse proxies refuse the portal's `/internal/` path, which only the Document Server may call from the Compose network, and the portal answers it only to requests that name its internal address and carry no proxy forwarding header.

### Stack

| Component | Role | Technology |
| --- | --- | --- |
| `portal` | Sign-in, document list and storage, editor configuration, relays to the policy service and to OpenTDF, clearance administration page; serves the plugin | Node.js 22, [Fastify](https://fastify.dev) 5, [openid-client](https://github.com/panva/openid-client) 6 |
| `plugin` | Labelling panel and bubble inside the editor | [Preact](https://preactjs.com) 10, [Vite](https://vite.dev) 8, ONLYOFFICE plugin API, [OpenTDF web SDK](https://github.com/opentdf/web-sdk) 0.21 with hybrid key wrapping ([`plugin/vendor`](plugin/vendor/README.md)) |
| `policy` | Reads SPIF files, validates labels, renders markings, computes the document label and its ADatP-4778.2 part, signs that part at each save, holds portion locks, keeps the clearance directory, makes access decisions and derives OpenTDF's attributes | Node.js 22, Fastify 5, PostgreSQL, [xml-crypto](https://github.com/node-saml/xml-crypto) 6 |
| `opentdf-provisioning` | One-shot job: creates the KAS's hybrid key in OpenTDF's key registry, then applies to OpenTDF the attributes and subject mappings that the policy service derives, with an IdP client that OpenTDF makes an administrator | Node.js 22, in the policy service's image |
| `init`, `database-setup` | One-shot jobs: the demo documents and the local certificate authority; the roles and schemas of PostgreSQL | Shell scripts |
| `onlyoffice` | The Document Server: document editing and co-editing | [ONLYOFFICE Docs](https://github.com/ONLYOFFICE/DocumentServer) 9.4 Community Edition, with one change ([`deploy/onlyoffice/Dockerfile`](deploy/onlyoffice/Dockerfile)); or [Euro-Office](https://github.com/Euro-Office/DocumentServer) 9.3, or [ElixirOffice](https://github.com/leag1234/elixiroffice) 0.9, with their changes ([`deploy/euro-office/Dockerfile`](deploy/euro-office/Dockerfile)) |
| `opentdf` | Key access and attribute-based access control; resolves each person's clearances from the clearance directory | [OpenTDF platform](https://github.com/opentdf/platform) 0.27 |
| `postgres` | OpenTDF's database and the clearance directory | [PostgreSQL](https://www.postgresql.org) 17 |
| `proxy`, `idp` | Local TLS and fictional accounts in the `standalone` profile | [Caddy](https://caddyserver.com) 2, [LemonLDAP::NG](https://lemonldap-ng.org) 2.24 |

ONLYOFFICE Docs' one change: its editors load ONLYOFFICE's analytics module, which the stack never enables, under a name that ad blockers allow, so that the editor also starts in a browser with an ad blocker. Euro-Office's and ElixirOffice's editors start the labelling panel once their scripts have loaded, as ONLYOFFICE's do, their editors keep the plugins' buttons when they set their side menus up, as ONLYOFFICE's also do, so that the labelling panel can take its place back once the spreadsheet editor has shown its cell settings there, and ElixirOffice's text editor opens its right panel, where the labelling panel docks, for a new user. Each change goes once a release fixes the problem; [ADR 0008](docs/adr/0008-the-stack-runs-on-onlyoffice-docs-or-a-fork-of-it.md) gives what else differs between the three Document Servers.

Third-party images are pinned to exact versions in [`deploy/docker-compose.yml`](deploy/docker-compose.yml), the forks' Compose files and the Dockerfiles. ONLYOFFICE Docs, Euro-Office, ElixirOffice, the OpenTDF platform and the BusyBox that runs OpenTDF's health check are also pinned by digest, in [`deploy/onlyoffice/Dockerfile`](deploy/onlyoffice/Dockerfile), [`deploy/euro-office/Dockerfile`](deploy/euro-office/Dockerfile), [`deploy/docker-compose.elixiroffice.yml`](deploy/docker-compose.elixiroffice.yml) and [`deploy/opentdf/Dockerfile`](deploy/opentdf/Dockerfile).

Docker Compose builds the stack's own images from the checkout. Each merge to `main` also publishes them, for linux/amd64, to the GitHub Container Registry as `ghcr.io/linagora/dcs-onlyoffice/<component>`, where the component is `onlyoffice`, `euro-office`, `elixiroffice`, `portal`, `policy`, `opentdf` or `init`, tagged `sha-<short hash>` with the commit that built them, and `main` for the last merge ([`.github/workflows/images.yml`](.github/workflows/images.yml)). The `policy` image also runs the provisioning job. The `onlyoffice`, `euro-office` and `elixiroffice` images are the Document Servers of ONLYOFFICE Docs, Euro-Office and ElixirOffice, for the Helm chart.

### What the document holds

[Protected Portions in Office Open XML](docs/specification/protected-portions-in-ooxml.md), version 1, specifies these files: how a text document and a workbook hold each portion, its envelope and its label, what a reader checks, the document label's binding and the sealed copy, so that another implementation can read and write them. Its text is under CC BY 4.0.

- **Each portion** is a locked content control whose tag names the portion and its label, and whose content is a placeholder with the portion's marking. Its envelope, a ZTDF archive holding the encrypted text and the label as a bound assertion, and its ADatP-4774 label in clear sit in **one Custom XML part per portion** (`urn:linagora:dcs:portion:1`). Portions written before encryption keep their text in clear there; the panel still shows them, with a warning.
- **The document label** is stored as an ADatP-4778.2 `BindingInformation` part that references the package parts it covers, alongside a small part (`urn:linagora:dcs:document:1`) that keeps the base label. Its first child is the XML signature the policy service adds at each save.
- **The page marking** is a locked content control, first in every header and last in every footer, whose tag names the document label it shows and whose paragraph holds its marking. The first section has all three kinds of header and footer (default, first page, even pages); a later section only keeps the page marking in the ones of its own, the others showing the previous section's.
- **In a workbook**, a portion's placeholder is a merged range of cells that shows its marking, and an ONLYOFFICE user protected range over them, titled with the portion's id, that lists no editor; its Custom XML part is the same as in a text document, with the label in clear and the envelope. A portion counts when both its range and its part are there.
- **A workbook's page marking** is the centre section of each sheet's six header and footer strings, for odd, even and first pages, with the flags that make the last two count: `&"-,Bold"&K`, the label's colour and its marking. The strings' left and right sections stay as long as each string fits within 255 characters, the right one giving way first.
- Custom XML parts survive saving to DOCX and XLSX and reopening, and propagate to co-authors; the end-to-end tests prove both.

## Getting started

### Run the stack locally

Requirements: Docker with Compose v2, and OpenSSL, which generates the secrets. The tests also need Node.js 22.18 or later and pnpm 10. The `standalone` stack runs entirely on your machine, with fictional accounts, a fictional security policy and fictional documents.

```sh
git clone https://github.com/linagora/dcs-onlyoffice.git
cd dcs-onlyoffice
deploy/scripts/start.sh
```

The script writes `deploy/.env` from `deploy/.env.example` with fresh secrets on its first run; later runs reuse it, and only set the secrets an upgrade brings, or remove the signing key that earlier versions kept there. Then it builds the stack's images, starts the stack, waits until it is healthy, and prints the addresses and the accounts. The configuration enables the `standalone` profile, the only one the script starts: a local reverse proxy with its own certificate authority, and a local LemonLDAP::NG identity provider with fictional accounts, on the domain `dcs.localhost`. Chrome and Firefox reach its host names without any change; with another browser, such as Safari, point them to your machine, for example in `/etc/hosts`:

```text
127.0.0.1 portail.dcs.localhost docs.dcs.localhost idp.dcs.localhost tdf.dcs.localhost
```

| Service | Address |
| --- | --- |
| Portal | <https://portail.dcs.localhost> |
| Document Server | <https://docs.dcs.localhost> |
| OpenTDF platform | <https://tdf.dcs.localhost> |
| Local identity provider | <https://idp.dcs.localhost> |

Your browser warns about the local certificate authority the first time. The stack's proxy therefore sends no HSTS, which would keep you from going past the warning; the [reverse proxy](docs/hosting.md#reverse-proxy) of a hosted stack sends it. To stop the stack and delete its data: `docker compose down -v`, in `deploy`.

The stack runs on ONLYOFFICE Docs unless `deploy/.env` names another Document Server, as the next section shows.

Sign in with one of the fictional accounts below: the password is the login.

| Account | Name | Nationality | Role | Clearance under the demo policy |
| --- | --- | --- | --- | --- |
| `alice` | Alice Martin | FRA | Administrator (`dcs-maquette-admin`) | DIFFUSION RESTREINTE, with SPECIAL FRANCE, the Context values NATIONAL and NORTHWIND 26, and Releasable To NATO and FRA |
| `bob` | Bob Walker | GBR | User | DIFFUSION RESTREINTE, with the Context value NORTHWIND 26, and Releasable To NATO and GBR |
| `chloe` | Chloe Bernard | FRA | User | NON PROTEGE |
| `dan` | Dan Moreau | | User, for the tests | None |
| `erin` | Erin Petit | FRA | User, for the tests | DIFFUSION RESTREINTE, with SPECIAL FRANCE and Releasable To NATO, ended at the end of 2025 |

`alice` reads every label of the demo policy whose Context value, if any, is NATIONAL or NORTHWIND 26, and whose release, if any, names NATO or FRA; `bob` those of NORTHWIND 26 or none, released to NATO or GBR or to no nation, without SPECIAL FRANCE; and `chloe` only NON PROTÉGÉ. A mission's profile, once imported, gives the members of NORTHWIND 26 its space ([ADR 0022](docs/adr/0022-a-document-belongs-to-a-mission-through-its-space.md)); the stack starts without any, and [step 25 of the walkthrough](docs/walkthrough.md#25-a-mission-profile) imports one. `dan` and `erin`, who hold no valid clearance, open no document. The accounts come from [`deploy/idp/users.json`](deploy/idp/users.json), their clearances from [`deploy/directory/seeds/demo.json`](deploy/directory/seeds/demo.json).

### Choose the Document Server

The Document Server runs the editors and co-editing: ONLYOFFICE Docs by default, or Euro-Office or ElixirOffice, two of its forks, for an organisation that prefers, or must use, one of them. The portal, the labelling panel and what a document holds are the same on the three, and the CI runs the end-to-end tests on each. To run the stack on a fork, set `COMPOSE_FILE` in `deploy/.env`, as the commented lines of [`deploy/.env.example`](deploy/.env.example) show, then start the stack as above; before the first start, create `deploy/.env` with `deploy/scripts/init-env.sh`, which `start.sh` would otherwise run:

| Document Server | `COMPOSE_FILE` |
| --- | --- |
| ONLYOFFICE Docs | unset |
| Euro-Office | `docker-compose.yml:docker-compose.euro-office.yml` |
| ElixirOffice | `docker-compose.yml:docker-compose.elixiroffice.yml` |

- **Platforms.** ElixirOffice is published for linux/amd64 only: on an arm64 machine, such as a Mac with Apple silicon, Docker runs it under emulation, more slowly.
- **Data.** Each Document Server keeps its data folder and its logs in volumes of its own; the documents stay in the portal's storage, whichever runs. The forks run PostgreSQL, Redis and RabbitMQ inside their container, and keep co-editing changes in that database until the save ([SECURITY.md](SECURITY.md#known-limitations)).
- **Docker Compose.** The forks' Compose files replace the service's build and volumes with Docker Compose's `!override` tag: if `docker compose config`, in `deploy`, does not accept it, update Docker Compose.
- **Kubernetes.** The Helm chart of [docs/kubernetes.md](docs/kubernetes.md) runs each of the three: its value `documentServer.engine` picks the Document Server, and ElixirOffice runs on amd64 nodes only ([Document Server](docs/kubernetes.md#document-server)).

[ADR 0008](docs/adr/0008-the-stack-runs-on-onlyoffice-docs-or-a-fork-of-it.md) gives what differs between the three, and what adding or dropping a fork takes.

### Walk through the demo

[docs/walkthrough.md](docs/walkthrough.md) follows the demo scenario step by step, with pictures: a base label, portions, co-editing, a change the co-author sees, a raise to SPÉCIAL FRANCE that shuts the allied officer out, a deletion, the page markings, the signed binding, a revocation, an upload and the protection of a paragraph already written, then, in a workbook, the steps from the base label to the signed binding, with the protection of rows already filled, its page marking showing in the print preview, a portion read on the portion page that its placeholder links to, a forged label that the panel refuses, a sealed copy that the French officer exports and the allied officer uploads, a copy of a portion that the panel refuses to make, which the French officer retypes into the body, where the panel finds it in clear and she protects it, and last, the space of a mission whose profile she imports, where both officers work on a document that holds a portion for nationals alone, and which a person outside the mission does not see. `pnpm --filter @dcs/e2e demo` replays it with a video of each person's browser, and the CI keeps each run's videos for 14 days.

### Deploy

[docs/hosting.md](docs/hosting.md) describes the hosted mode, behind an existing reverse proxy that terminates TLS and with your own OpenID Connect provider: DNS and TLS, the two clients to register at the provider, the settings of `deploy/.env`, the Document Server, the hosted accounts' clearances, the nginx site of [`deploy/nginx`](deploy/nginx/dcs.conf.template), and the checks once the stack runs. [docs/kubernetes.md](docs/kubernetes.md) runs the hosted mode on a Kubernetes cluster with the Helm chart of [`deploy/helm/dcs`](deploy/helm/dcs).

## Configuration

The stack reads `deploy/.env`, created from [`deploy/.env.example`](deploy/.env.example), which documents every setting. After an upgrade, run `deploy/scripts/init-env.sh` again: it adds the secrets a new version introduces and changes nothing else, but for the signing key that earlier versions kept in `deploy/.env`, which it removes: the label authority's token generates its keys, and the certificate of the key removed joins the previous signing certificates ([hosting guide](docs/hosting.md#configuration)).

The label authority's two keys live in a PKCS#11 token with their certificates, and never leave it ([ADR 0012](docs/adr/0012-the-label-authority-keeps-its-key-in-a-pkcs11-token.md), [ADR 0013](docs/adr/0013-the-label-authority-signs-bindings-and-bound-labels-with-a-key-each.md)): an EC P-384 key signs document label bindings, with ECDSA and SHA-384, and an EC P-256 key signs the labels bound to envelopes and to sealed copies, with ES256. The stack provides the token: the `label-authority-token` job initialises SoftHSM's token in the `dcs_label-authority-token` volume whenever the stack starts, generates both keys in it and has the demo certificate authority certify them. To use another token, such as a hardware security module or a smart card, name its PKCS#11 library in `PKCS11_MODULE`, in an image built from `policy/Dockerfile` with the library added, its label in `PKCS11_TOKEN_LABEL` and its user PIN in `PKCS11_PIN`. To have your own PKI certify the keys, leave `BINDING_AUTHORITY_KEY` empty: the job names the public key of each, and the certificates your authority issues for them go in `BINDING_SIGNING_CERTIFICATE` and `BOUND_LABEL_SIGNING_CERTIFICATE`. A token that an earlier version readied holds a single EC P-256 key, which the job refuses to use for bindings: it says what to set, and gives that key's certificate. The [hosting guide](docs/hosting.md#configuration) gives each step.

| Setting | Purpose |
| --- | --- |
| `DOMAIN` | Public domain: host names are `portail.`, `docs.` and `tdf.` under it |
| `COMPOSE_PROFILES` | `standalone` for the local proxy and IdP, empty for the hosted mode |
| `COMPOSE_FILE` | The Document Server: unset for ONLYOFFICE Docs, or the Compose files of a fork ([Choose the Document Server](#choose-the-document-server)) |
| `OIDC_ISSUER`, `OIDC_CLIENT_ID`, `OIDC_SCOPES` | OpenID Connect provider and client; the clearance directory gives the issuer, exactly as its tokens spell it, to the seed entries that name none and to the entries it kept from before it knew issuers |
| `OIDC_TOKEN_ENDPOINT_AUTH_METHOD` | How the portal authenticates at the provider's token endpoint: `private_key_jwt` (default), with an assertion that the portal's key signs; `client_secret_jwt`, for a provider that cannot verify a signature, with an assertion that the shared secret `OIDC_CLIENT_SECRET` authenticates; or, for a provider that cannot do better, the secret itself with `client_secret_basic`, or `client_secret_post` for a provider that does not decode the client id and secret that HTTP Basic carries form-encoded ([hosting guide](docs/hosting.md#the-portals-key)) |
| `OIDC_CLIENT_SECRET` | The secret of the portal's client, for a shared secret method, generated by `init-env.sh` and shared with the local IdP; at least 32 bytes with `client_secret_jwt` |
| `OIDC_SIGNED_AUTHORIZATION_REQUEST` | Whether the portal sends the parameters of its authorization requests in a JWS, so that the browser that carries them cannot change them, and the local IdP then refuses them otherwise: `false` (default), or `true`, with `private_key_jwt` or `client_secret_jwt` only ([hosting guide](docs/hosting.md#signed-authorization-requests)) |
| `PORTAL_PKCS11_MODULE`, `PORTAL_PKCS11_TOKEN_LABEL` | The PKCS#11 library of the portal's token and the token's label: SoftHSM's and `DCS portal` by default |
| `CLIENT_ASSERTION_KEY_LABEL`, `CLIENT_ASSERTION_PUBLISHED_KEY_LABELS` | The label of the key the portal signs its client assertions with, `portal-client` by default, and those of the keys it publishes beside, separated with blanks: the next key before a change of key, which the `portal-token` job readies, then the previous one ([hosting guide](docs/hosting.md#the-portals-key)) |
| `PORTAL_PKCS11_PIN`, `PORTAL_PKCS11_SO_PIN` | The portal's token's user PIN and its security officer's PIN, generated by `init-env.sh`; never change them once the token exists |
| `CLIENT_ASSERTION_CERTIFICATE` | The certificates that your own authority issued for the portal's keys, as base64-encoded PEM; empty, the demo authority certifies them |
| `TOKEN_DECRYPTION_KEY_LABEL`, `TOKEN_DECRYPTION_PREVIOUS_KEY_LABELS` | The label of the key the portal decrypts encrypted ID tokens with and publishes for encryption, `portal-decryption` by default, which the `portal-token` job readies, and those of the keys that still decrypt after a change of key, separated with blanks, which it no longer publishes ([hosting guide](docs/hosting.md#encrypted-id-tokens)) |
| `TOKEN_DECRYPTION_CERTIFICATE` | The certificate that your own authority issued for the key the portal decrypts with, as base64-encoded PEM; empty, the demo authority certifies it |
| `IDP_ID_TOKEN_ENCRYPTION_ALG`, `IDP_ID_TOKEN_ENCRYPTION_ENC` | The algorithms with which the local IdP encrypts the ID tokens it issues to the portal, with `private_key_jwt` only: of the key management, such as `ECDH-ES`, empty by default for ID tokens in clear; and of the content, `A256GCM` by default ([hosting guide](docs/hosting.md#encrypted-id-tokens)) |
| `OIDC_RESOURCE` | The resource the portal asks tokens for (RFC 8707): OpenTDF's audience by default, `OIDC_AUDIENCE`, else `https://tdf.<DOMAIN>` |
| `OIDC_CLAIM_NAMES`, `OIDC_NAME_CLAIM`, `OIDC_EMAIL_CLAIM`, `OIDC_USERNAME_CLAIM`, `OIDC_GROUPS_CLAIM` | The names of the claims the portal reads: `standard` (default), those of OpenID Connect, or `uri`, those of WS-Federation's claim types; each claim setting names its claim instead |
| `TESTS_CLIENT_SECRET` | Secret of the local IdP's client `dcs-tests`, with which the end-to-end tests ask a person's token with the password grant, generated by `init-env.sh` |
| `OIDC_AUDIENCE` | Audience OpenTDF expects in access tokens (default `https://tdf.<DOMAIN>`) |
| `USERS_GROUP`, `ADMINISTRATORS_GROUP` | The provider's groups whose members use the platform, which OpenTDF gives its standard role, and administer it (default `dcs-maquette` and `dcs-maquette-admin`, the local IdP's) |
| `PROVISIONER_CLIENT_ID` | The IdP client of the provisioning job, which OpenTDF makes an administrator (default `dcs-provisioner`, the local IdP's) |
| `EDITOR_LANGUAGE` | Language of the editor, the labelling panel and the portion pages: `en` (default) or `fr`; `?lang=` in a document's address overrides it for one session, and in a portion page's address for that page |
| `MARKING_LANGUAGE` | Language of the rendered markings: `fr` (default) or `en`, the two languages of the demo SPIF |
| `ROLLUP_RULE` | Document label rule: `clear-parts` (default), which needs a rollup indicator for every policy and stops the policy service at its start without one, or `high-water-mark`, under which a policy that names a national context stops it too |
| `CLEARANCE_CHECK_SECONDS` | How often the portal checks the clearances of the people who hold an editing session's configuration, and ends the sessions an expiry, or a change made in the clearance directory itself, excludes them from: 60 by default; `deploy/.env.example` sets 10 for the standalone profile's tests |
| `SEALED_COPY_EXPORT` | Whether the document list offers **Export sealed copy** beside **Download**: `true` (default), or `false`, which hides it and makes its address answer 404; the upload form takes sealed copies either way |
| `COPY_GUARD` | Whether the labelling panel, the bubble and the portion pages refuse to copy, cut or drag a protected portion's text out of the page, and the panel looks in a text document or a workbook for copies in clear of it: `true` (default), or `false`, which does neither |
| `PORTION_LOCK_LEASE_SECONDS` | How long an author keeps a portion lock without renewing it: 300 by default; `deploy/.env.example` sets 20 for the standalone profile's tests |
| `LABEL_MAPPING_FILE` | The label mapping of a Microsoft 365 tenant, in the policy service's container: `deploy/.env.example` sets the example of the demo policy, which names a fictional tenant; empty, no sensitivity label is written |
| `PROXY_BIND` | Address the local reverse proxy of the `standalone` profile listens on (default `127.0.0.1`) |
| `PROXY_TLS_MINIMUM_VERSION` | The oldest TLS version the local reverse proxy accepts: `1.3` (default), or `1.2`, which adds TLS 1.2 with ECDHE key exchange and AES-GCM only |
| `BIND_ADDRESS`, `PORTAL_PORT`, `DOCS_PORT`, `TDF_PORT` | Published ports in the hosted mode |
| `ONLYOFFICE_JWT_SECRET` | Secret the portal and the Document Server share to sign editor configurations, callbacks and the Document Server's downloads, generated by `init-env.sh` |
| `OPENTDF_DB_PASSWORD` | Password of the stack's PostgreSQL superuser, which only the database setup job uses, generated by `init-env.sh` |
| `OPENTDF_PLATFORM_DB_PASSWORD` | Password of the OpenTDF platform's database role, which may create schemas and owns the platform's, but has no right on the clearance directory, generated by `init-env.sh` |
| `DIRECTORY_DB_PASSWORD`, `DIRECTORY_READER_PASSWORD` | Passwords of the clearance directory's database roles, generated by `init-env.sh` |
| `JOURNAL_DB_PASSWORD` | Password of the database role with which the portal adds entries to the journal and reads them, and may do nothing else, generated by `init-env.sh` |
| `DIRECTORY_ADMINISTRATION_SECRET` | Secret the portal shares with the policy service, which lets the portal alone change the clearance directory and import mission profiles, generated by `init-env.sh` |
| `PKCS11_MODULE`, `PKCS11_TOKEN_LABEL` | The PKCS#11 library of the label authority's token and the token's label: SoftHSM's and `DCS label authority` by default |
| `BINDING_SIGNING_KEY_LABEL`, `BOUND_LABEL_SIGNING_KEY_LABEL` | The labels of the token's two keys: the EC P-384 key that signs document label bindings, `binding-signer` by default, and the EC P-256 key that signs bound labels, `bound-label-signer` by default; they differ, and a new key label gives a new key ([hosting guide](docs/hosting.md#configuration)) |
| `PKCS11_PIN`, `PKCS11_SO_PIN` | The token's user PIN, which the policy service opens it with, and its security officer's PIN, with which the `label-authority-token` job initialises it, generated by `init-env.sh`; never change them once the token exists |
| `BINDING_SIGNING_CERTIFICATE`, `BOUND_LABEL_SIGNING_CERTIFICATE` | The certificates that your own authority issued for the key that signs document label bindings and for the key that signs bound labels, each followed by the chain of the authorities above it as your PKI delivers it, as base64-encoded PEM: the job keeps each certificate beside its key, and the chain in the token too; empty, the demo authority certifies the key |
| `BINDING_TRUST_ANCHORS`, `BINDING_REVOCATION_LISTS` | The certificates of the trust anchors, from which certification paths lead to signing certificates, directly or through intermediate authorities, and the revocation lists of the anchors and of the authorities whose certificates the token keeps, as base64-encoded PEM, several one after the other: each certificate on a path needs a fresh list of its issuer, or the signature is not verified ([ADR 0014](docs/adr/0014-certificate-status-fails-closed.md)); `init-env.sh` puts the demo authority's certificate first, and its list, fresh ten years; without anchors, the certificate of the key that signs document label bindings alone is trusted ([hosting guide](docs/hosting.md#configuration)) |
| `BINDING_STATUS_MAX_AGE_HOURS` | How many hours old a revocation list may be, from its issue, to give certificate status, besides its next update; empty: no limit but the next update |
| `BINDING_STATUS_FETCH` | Whether the policy service also fetches the status of certificates from the distribution points and the OCSP responders they name; `false` fetches nothing; empty: `true` ([hosting guide](docs/hosting.md#configuration)) |
| `ALGORITHMS` | The algorithm setting, JSON on one line, which narrows by use the signature and digest algorithms of ADatP-4778.2 Version 2's Tables 3 and 4: for binding signatures, those that sign and those accepted; empty: bindings are signed with ecdsa-sha384 and SHA-384, and every algorithm of the tables is accepted ([hosting guide](docs/hosting.md#configuration)) |
| `BINDING_PREVIOUS_CERTIFICATES` | The previous certificates of the key that signs bound labels, as base64-encoded PEM, several one after the other: the panels still check with their keys the bound labels of the portions sealed before a change of that key, as long as a certification path leads from them to a trust anchor, through the certificates the token keeps, and fresh lists give the status of each certificate on it, revoking none; a certificate whose key is not an EC P-256 key is set aside ([hosting guide](docs/hosting.md#configuration)) |
| `BINDING_AUTHORITY_KEY` | The demo authority's key, which certifies the keys the tokens generate, the label authority's and the portal's; only the `label-authority-token` and `portal-token` jobs read it |
| `MISSION_AUTHORITY_TRUST_ANCHORS`, `ENDORSING_AUTHORITY_TRUST_ANCHORS`, `MISSION_REVOCATION_LISTS` | The certificates of the trust anchors of mission authorities and of endorsing authorities, to which a mission profile's two signatures must lead, each from the anchors of its own role, and the revocation lists of the certificates on those paths, as base64-encoded PEM, several one after the other; `BINDING_STATUS_MAX_AGE_HOURS` and `BINDING_STATUS_FETCH` apply to them; without the anchors of both roles, the instance imports no mission profile; `init-env.sh` puts a demo authority of each role here, with lists fresh ten years ([ADR 0018](docs/adr/0018-a-mission-profile-is-signed-by-its-mission-authority-then-endorsed.md)) |
| `POLICY_AUTHORITY_TRUST_ANCHORS` | The certificates of the trust anchors of policy authorities, which issue SPIFs, as base64-encoded PEM, several one after the other, empty by default: a signed SPIF that a mission profile designates counts only when its signature over the whole SPIF leads to one of them at the SPIF's creation date, with the status that `MISSION_REVOCATION_LISTS` gives; without them, a profile that designates a signed SPIF is refused, and an unsigned SPIF needs none; `init-env.sh` puts no demo authority here ([ADR 0021](docs/adr/0021-an-instance-checks-the-policies-a-profile-designates.md)) |
| `MISSION_AUTHORITY_KEY`, `ENDORSING_AUTHORITY_KEY` | The keys of the demo authorities of mission profiles, which no service reads: the end-to-end tests and the demo certify the signers of their profiles with them; empty them with a PKI of your own |
| `BINDING_SIGNATURE_SECRET` | Secret the portal shares with the policy service to have bindings signed, generated by `init-env.sh` |
| `POLICY_CLIENT_SECRET` | Secret that the portal and the provisioning job send with their other calls to the policy service, which answers no one else ([SECURITY.md](SECURITY.md#who-may-call-the-policy-service)), generated by `init-env.sh` |
| `OPENTDF_PROVISIONER_CLIENT_SECRET` | Secret of the IdP client of the provisioning job (client credentials grant only), generated by `init-env.sh` and shared with the local IdP |
| `OPENTDF_KAS_ROOT_KEY` | Root key of OpenTDF's key registry, which wraps the KAS's private keys in OpenTDF's database, generated by `init-env.sh`; without it, no envelope can be read |
| `KAS_KEY_ID` | The KAS key that new envelopes and sealed copies are sealed for, `hybrid-1` unless set; a new identifier rotates the key at the next start, and the key it replaces still opens what it sealed ([KAS keys](docs/hosting.md#kas-keys)) |

The clearance directory starts from the JSON files of [`deploy/directory/seeds`](deploy/directory/seeds), which give the local IdP's fictional accounts their clearances, by e-mail address: each waits for the account's first sign-in at the portal, which attaches it to the account's subject. An entry that already exists is kept as it is. Files named `local-*.json` there are ignored by Git, for accounts with real addresses; the [hosting guide](docs/hosting.md#accounts-and-clearances) describes their format.

The demo policy is [`deploy/spif/demo-fr.spif.xml`](deploy/spif/demo-fr.spif.xml): a fictional French policy, in its version 3, whose fifteen categories are more than its labels can be listed for, and whose default label is NON PROTÉGÉ ([ADR 0024](docs/adr/0024-an-upload-builds-its-label-step-by-step.md)). Outside any mission's space, its labels are NON PROTÉGÉ, DIFFUSION RESTREINTE, DIFFUSION RESTREINTE – SPÉCIAL FRANCE, and DIFFUSION RESTREINTE released to any of NATO, FRA, GBR, DEU, ITA, ESP, POL, NLD, BEL, CAN and USA; in a mission's space, they hold the mission's Context value, one of the fictional missions NORTHWIND 26 and SOUTHERN CROSS 27, and a portion may hold the national context, NATIONAL, in its place. Drop other SPIF files in `deploy/spif`, as issued, to use other policies, each with its policy settings beside it: a file of the same name with `.json` in place of `.xml`, such as [`deploy/spif/demo-fr.spif.json`](deploy/spif/demo-fr.spif.json), which names the policy and gives its attribute namespace (the demo policy's is `demo-fr.dcs.linagora.com`), its rollup indicator and its national context ([ADR 0003](docs/adr/0003-attribute-namespace-declared-by-the-security-policy.md), [ADR 0020](docs/adr/0020-the-deployment-declares-a-policys-attribute-namespace-beside-its-spif.md)); the [hosting guide](docs/hosting.md#security-policies) describes the file. Without a namespace, the policy's labels cannot be provisioned in OpenTDF. Its example label mapping, [`deploy/spif/demo-fr.label-mapping.json`](deploy/spif/demo-fr.label-mapping.json), pairs each of the four labels of its first version with a sensitivity label of a fictional tenant; the [hosting guide](docs/hosting.md#configuration) describes its format.

## Tests

| Command | Scope |
| --- | --- |
| `pnpm typecheck` | Type checks of every package |
| `pnpm test` | Policy service API tests, and tests of the panel's reading of portions, of the portal's handling of errors and of its sign-in client, in process with `node:test`: no stack needed |
| `pnpm e2e` | End-to-end tests with [Playwright](https://playwright.dev) against the running `standalone` stack, on Chromium; the browser-specific checks also run on Firefox |
| `pnpm --filter @dcs/e2e search-document-server` | After the end-to-end tests: no portion text among the Document Server's working files, where the canaries must be found |
| `pnpm --filter @dcs/e2e check-internal-route` | The portal's internal route answers neither a request for its public host nor a forwarded one, and serves a document only to a Document Server token for that document |
| `pnpm --filter @dcs/e2e captures` | Screenshots of this README |

Install the browsers once with `pnpm --filter @dcs/e2e exec playwright install chromium firefox`. The end-to-end tests need the `standalone` stack running, on the `DOMAIN` of `deploy/.env`, and no hosts file: under `.localhost`, their browsers resolve the host names by themselves, which the tests thus check; under another domain, the test configuration leads the names to the local reverse proxy. On a fork, the search also reads the log of the database where the fork keeps co-editing changes, which must log the statements that change data from before the end-to-end tests: [CONTRIBUTING.md](CONTRIBUTING.md#development-environment) says how.

The CI runs the type checks, the API tests, the plugin's tests and the portal's, then the end-to-end job once for each Document Server, in parallel, and passes only when the three pass. Each run starts the `standalone` stack on its Document Server and checks, in order: on a fork, that its database's `log_statement` is `none` as the stack runs it, before having it log the statements that change data; that provisioning OpenTDF again changes nothing; that OpenTDF connects with a database role that cannot reach the clearance directory; the portal's internal route; the end-to-end tests, on Chromium and Firefox; the Document Server's working files, and a fork's database log, searched for portion texts; the demo's replay; and that the database setup hands the platform's objects over to its role, ignoring what that role plants in its search path. The CI also installs the Helm chart on a throwaway kind cluster, once for each Document Server, with the Document Server's image that the change builds, and fails when the Document Server does not become ready.

## Repository layout

| Path | Content |
| --- | --- |
| [`portal/`](portal) | Host portal: sign-in, documents, editor configuration, relays, clearance administration page |
| [`plugin/`](plugin) | ONLYOFFICE labelling plugin: panel and bubble, the build of the OpenTDF web SDK it uses, and the tests of its reading of portions |
| [`policy/`](policy) | Policy service and its API tests, and the OpenTDF provisioning job |
| [`e2e/`](e2e) | Playwright end-to-end tests, the searches of the Document Server, the README's screenshot captures |
| [`deploy/`](deploy) | Docker Compose stack, proxies, local IdP, OpenTDF configuration, PostgreSQL setup, demo SPIF, clearances and documents |
| [`docs/`](docs) | Hosting guide, format specification, architecture decisions, research notes on the standards, ONLYOFFICE, LemonLDAP::NG and OpenTDF, screenshots |
| [`CONTEXT.md`](CONTEXT.md) | Glossary of the project's domain |

## Roadmap

Iterations 6 to 9 are done: workbooks, uploaded or created on the platform, with their protected portions, page and screen markings; the protection of existing content; a binding signature that covers every part through which a stored file can change, names its document and its latest save, and is trusted through certificate authorities and their revocation lists; and the administrators' journal, with revocations that apply at once. Iteration 10 is under way: portion pages, which every placeholder links to, are done, and Microsoft 365's protection was tried on platform documents in a demo tenant (#159), where a second trial of sensitivity labels with encryption, and the links in Protected View, on Windows, remain. Iteration 11 builds on portion pages and on DLP rules that act on the sensitivity labels the platform writes, while sensitivity labels with encryption wait for that second trial ([ADR 0009](docs/adr/0009-microsoft-365-protection-rests-on-dlp-rules-and-portion-pages.md)). Two other checks by hand remain: the platform's workbooks in Microsoft Excel (#105), and the demo walkthrough on a hosted stack with corporate accounts (#142).

| Iteration | Scope | Status |
| --- | --- | --- |
| 1 | Stack, single sign-on, portal, labelling panel, policy service | Done |
| 2 | Protected portions without encryption, document label and ADatP-4778.2 binding, co-editing | Done |
| 3 | Encryption of portions with OpenTDF and hybrid post-quantum key encapsulation, clearance directory, access decisions | Done |
| 4 | Editing existing portions, portion versions, header and footer markings, signed ADatP-4778 binding | Done |
| 5 | Microsoft Purview sensitivity labels, uploads, one-command start, demo walkthrough | Done |
| 6 | Workbooks in the spreadsheet editor: base label, protected portions in cells, page marking, co-editing | Done |
| 7 | Workbook uploads, protection of existing content, screen marking, binding of every part that can hold content | Done |
| 8 | Binding signature: every part through which a file can change, its document and latest save, certificate authorities and revocation lists | Done |
| 9 | Administrators' journal, revocations that apply at once | Done |
| 10 | Portion pages linked from placeholders, Microsoft 365 protection tried | In progress |
| 11 | Microsoft 365 protection with DLP rules and portion pages | Planned |

Beside the iterations, five pieces of work are done, each from its own issue: Euro-Office and ElixirOffice, two forks of ONLYOFFICE Docs, as Document Servers; labels bound to portions, which the label authority signs and readers check against the envelope attributes ([ADR 0010](docs/adr/0010-readers-check-the-bound-label-against-the-envelope-attributes.md)); markings in English as well as French; whole documents exchanged as ZTDF sealed copies ([ADR 0011](docs/adr/0011-a-sealed-copy-carries-its-document-labels-attributes.md)), with the specification of the files, [Protected Portions in Office Open XML](docs/specification/protected-portions-in-ooxml.md), where only the walkthrough's pictures of the sealed copy remain (#244); and the copy guard, which keeps a portion's text from being copied out of the panel and finds the copies in clear that a document holds.

| Issue | Scope | Status |
| --- | --- | --- |
| #179 | Euro-Office and ElixirOffice as Document Servers beside ONLYOFFICE Docs, in the CI and the Helm chart | Done |
| #193 | Bound labels signed by the label authority and checked against the envelope attributes, with the label authority's previous keys | Done |
| #218 | Markings in English or French, from the SPIF | Done |
| #232 | Whole documents exchanged as ZTDF sealed copies, and the format specification, version 1 | Done, but for the walkthrough's pictures of the sealed copy (#244) |
| #237 | Copy guard: copies of a portion's text refused, copies in clear found, protected and journaled, in text documents and workbooks | Done |

## Standards

- **STANAG 4774 / ADatP-4774.** Confidentiality metadata label syntax.
- **STANAG 4778 / ADatP-4778.** Metadata binding, with its OOXML profile ADatP-4778.2.
- **Open XML SPIF 2.1.** Security policy information files ([xmlspif.org](http://www.xmlspif.org/)).
- **OpenTDF / ZTDF.** Trusted data format and key access ([opentdf.io](https://opentdf.io)).
- **Protected Portions in Office Open XML.** This project's own specification, version 1, of how a document holds its protected portions, their envelopes and labels, and of the sealed copy, which cites the standards above ([docs/specification](docs/specification/protected-portions-in-ooxml.md)).

The tests compare the label and binding outputs with reference documents validated against the standards' schemas, and label verdicts with the spiffing reference implementation. The notes in [docs/research](docs/research) cite the sections they rely on.

## Contributing

Contributions are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md) for the development environment, the checks and the conventions. Everything in this repository is written in English; the labelling panel's texts exist in English and French.

## Security

Please do not report vulnerabilities in public issues: see [SECURITY.md](SECURITY.md), which also lists the demonstrator's known limitations. Among them, the reach and the limits of the copy guard: it refuses a reader's copies, cuts and drags of a portion's text from the panel, the bubble and the portion pages, and the panel warns of a copy in clear that it finds in the body of a text document or in the cells of a workbook, offers to protect it and reports it to the journal; but nothing stops a screenshot or a photograph, the browser's developer tools, a copy typed into another document or text typed from memory, and what a reader types into a document is stored in clear and has gone through the Document Server.

## License

Copyright © 2026 [LINAGORA](https://linagora.com).

DCS ONLYOFFICE is free software, released under the [GNU Affero General Public License v3.0](LICENSE). If you run a modified version on a server, you must offer its source code to the users of that server.

The texts of the format specifications, of [protected portions](docs/specification/protected-portions-in-ooxml.md) and of [mission profiles](docs/specification/mission-profiles.md) with its schema, are the exceptions: they are licensed under [Creative Commons Attribution 4.0 International](https://creativecommons.org/licenses/by/4.0/) (CC BY 4.0), as each states at its top, so that other implementations can build on them. The code that implements them stays under the AGPL.

## Acknowledgements

Built on [ONLYOFFICE Docs](https://github.com/ONLYOFFICE/DocumentServer), [OpenTDF](https://github.com/opentdf/platform), [LemonLDAP::NG](https://lemonldap-ng.org) and [Caddy](https://caddyserver.com). Label verdicts in the tests were checked against [spiffing](https://github.com/surevine/spiffing).
