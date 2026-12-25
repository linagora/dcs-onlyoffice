# Demo walkthrough

The demo scenario, step by step, on the standalone stack and its fictional accounts: in a text document, then, from step 12, in a workbook, in step 21 on a portion page, in step 22 with a forged label, in step 23 with a sealed copy, in step 24 with a copy in clear, and last, from step 25, in a mission's space. Alice Martin, a French officer and an administrator, is cleared for every label of the demo security policy that the scenario uses; Bob Walker, an allied officer, for every one but DIFFUSION RESTREINTE – SPÉCIAL FRANCE and, in step 27, DIFFUSION RESTREINTE – NATIONAL; Chloe Bernard, who comes in at step 28, for NON PROTÉGÉ alone. The documents, their portions and every text below are fictional.

`pnpm --filter @dcs/e2e demo` replays the same scenario and records a video of each person's browser, `alice.webm`, `bob.webm` and, from step 28, `chloe.webm`, under `e2e/test-results/demo`; the CI replays it after the end-to-end suite on each Document Server and keeps the videos for 14 days, as an artefact of each run named after the Document Server, such as `demo-videos-onlyoffice`. [Hosted mode](hosting.md#demo-replay) says how to replay it on a hosted stack. On a stack under another domain than `.localhost`, the machine must resolve its host names too, for instance in `/etc/hosts`: the replay sends the forms that open an editor again through Playwright's own client, which does not use the browsers' resolution rules. The pictures below come from the same scenario, taken with `pnpm --filter @dcs/e2e captures` on a fresh stack.

## Before you start

Start the stack with `deploy/scripts/start.sh`, as the [README](../README.md#run-the-stack-locally) shows, on the Document Server of your choice: ONLYOFFICE Docs by default, which the pictures show, or one of its forks, Euro-Office or ElixirOffice ([Choose the Document Server](../README.md#choose-the-document-server)). Open the portal in two browsers, or in a normal and a private window: one for Alice, signed in as `alice`, one for Bob, signed in as `bob`; step 28 signs Chloe in, as `chloe`. The password is the login.

## 1. A base label

Alice creates a document from the `exercise-northwind.docx` template, on the portal's home page. In the labelling panel, on the right of the editor, she clicks **Change the base label**, chooses the classification DIFFUSION RESTREINTE and saves the base label, which decides who may open the document. Below the classification, the panel offers the values of the security policy's tag sets, for the rest of the label: after each choice, it shows the label that the choices form, and greys what the policy forbids beside them ([ADR 0023](adr/0023-a-label-is-chosen-step-by-step.md)). The document label follows the base label, and so does the page marking at the top and the bottom of every page.

![The editor, with the labelling panel and the document label DIFFUSION RESTREINTE](screenshots/walkthrough/01-base-label.png)

## 2. Protected portions

Under **New protected portion**, Alice chooses the classification DIFFUSION RESTREINTE, types a text in **Portion text**, never in the document itself, and inserts it: the document only shows a locked placeholder with the portion's marking, and the text goes, encrypted, into the portion's envelope. The Document Server never receives it. She inserts a second portion the same way.

![Two protected portions, listed in the panel with their texts](screenshots/walkthrough/02-portions.png)

## 3. Co-editing

Bob finds the document on his home page and opens it: the two of them now edit it together, and his panel reads both portions, whose labels his clearance allows.

![Bob's panel, which reads both portions](screenshots/walkthrough/03-co-editing.png)

## 4. A change the co-author sees

Alice clicks **Change** on the first portion. She holds its portion lock while she types the new text: Bob's panel shows the portion being changed, and by whom. Once she saves the change, Bob reads the new text.

![Bob's panel, which shows the portion being changed by Alice Martin](screenshots/walkthrough/04-being-changed.png)

## 5. A raise to SPÉCIAL FRANCE

Alice changes the first portion again, and raises its label to DIFFUSION RESTREINTE – SPÉCIAL FRANCE: she checks SPÉCIAL FRANCE, and the panel greys every value of Releasable To, which the policy does not allow beside it. The portion's envelope now carries that label, and OpenTDF refuses Bob the key to it: his panel shows "Access denied" next to the portion's marking. The rest of the document stays open to him, and the document label now reads DIFFUSION RESTREINTE – CONTIENT DES PORTIONS PLUS RESTRICTIVES: the base label, and an indicator that a portion is more restrictive.

![Bob's panel, where the portion raised to SPÉCIAL FRANCE shows "Access denied"](screenshots/walkthrough/05-access-denied.png)

## 6. A deletion

Alice clicks **Delete** on the second portion and confirms: it leaves both panels, with its placeholder and its part. The document label stays as it was, since the portion raised to SPÉCIAL FRANCE remains.

![The confirmation of a portion's deletion](screenshots/walkthrough/06-deletion.png)

## 7. The page markings

The page marking follows the document label, in a locked control of its own at the top and the bottom of every page.

![The top of the first page, with the page marking](screenshots/walkthrough/07-page-marking.png)

## 8. The signed binding

Once both leave the editor, the Document Server stores the document. At that save, the policy service computed the document label again from the labels in clear, bound it to the file's parts as ADatP-4778.2 prescribes, and signed that binding. To check it with `xmlsec1`, an independent verifier, download the document from the list and follow the check of [docs/hosting.md](hosting.md#checks) with the certificate of the stack's demo authority, the first of the `BINDING_TRUST_ANCHORS` of `deploy/.env`: the line `Manifests References (ok/all)` shows every part as matching. The portal also checks the signature whenever it serves the stored file: in `deploy`, `docker compose logs portal | grep 'Stored file'` shows a file changed outside the platform. No page of the platform shows the binding, so this step has no picture.

## 9. A revocation

Bob opens the document again. Alice, an administrator, opens **Clearances** from the portal's header, and ends Bob's clearance: its last valid day becomes yesterday. The portal ends Bob's editing session at once, as it would for every co-author: his editor says the file cannot be accessed. When he opens the document again, the portal refuses it, and shows only its base label's marking. The journal records the change, with Alice, Bob and his clearance before and after it, and the editing session it ended. The replay then gives Bob his clearance back; by hand, set its last valid day to 2035-12-31 again.

![The clearance administration page, once Bob's clearance ended](screenshots/walkthrough/09-revocation.png)

![Bob's editor, whose editing session the revocation ended](screenshots/walkthrough/09-session-ended.png)

![The portal's refusal, which Bob gets for the document](screenshots/walkthrough/09-refused.png)

## 10. An upload

On the home page, Alice chooses a Word file that a Microsoft 365 tenant labelled, [`deploy/demo/uploads/fictional-report-labelled-in-microsoft-365.docx`](../deploy/demo/uploads/fictional-report-labelled-in-microsoft-365.docx), in the upload form, which reads the file's label at once and shows it before any choice. The file's sensitivity label belongs to the fictional tenant of the example label mapping (`deploy/spif/demo-fr.label-mapping.json`), which pairs it with DIFFUSION RESTREINTE – DIFFUSION OTAN: Alice keeps that label, which **Change the base label** would let her raise step by step, as in the panel ([ADR 0024](adr/0024-an-upload-builds-its-label-step-by-step.md)), and the document opens with that base label. A file labelled in a real tenant needs a label mapping of that tenant's own, as [docs/hosting.md](hosting.md) describes.

![The upload form, with the file and the label the file carries](screenshots/walkthrough/10-upload.png)

![The uploaded document, with the base label DIFFUSION RESTREINTE – DIFFUSION OTAN](screenshots/walkthrough/10-uploaded.png)

## 11. A paragraph already written, protected

The report's paragraph on transport turns out to be for French eyes only. Alice selects it, picks DIFFUSION RESTREINTE – SPÉCIAL FRANCE and presses **Protect the selection**, rather than retype its text into a new portion. The panel shows the plain text of the whole paragraphs the selection touches, and warns that it already went through the Document Server in clear: it is protected from now on only, and copies made before, such as the editor's working files of this session, keep it. Once she confirms, the text goes, encrypted, into a new portion's envelope, and the portion's placeholder takes the paragraph's place. The document label reads DIFFUSION RESTREINTE – DIFFUSION OTAN – CONTIENT DES PORTIONS PLUS RESTRICTIVES. The editor's context menu offers the same action.

![The panel's confirmation, with the label picked, the warning and the paragraph's text](screenshots/walkthrough/11-paragraph-protection.png)

## 12. A workbook

The same scenario goes on in a workbook. Alice creates one from the `exercise-northwind-logistics.xlsx` template, which opens in the Document Server's spreadsheet editor with the same labelling panel, and gives it the base label DIFFUSION RESTREINTE. Above and below the editor, the portal's page shows the document label in its colour, the workbook's screen marking, which follows each label the panel computes.

![The spreadsheet editor, with the labelling panel and the document label DIFFUSION RESTREINTE](screenshots/walkthrough/12-workbook-base-label.png)

## 13. Portions in cells

Alice selects empty cells, picks a label and types a text in the panel, as in the text document: the panel merges the cells into a placeholder that shows the portion's marking in its label's colour, and locks it, so that no one can type into it. The text goes, encrypted, into the portion's envelope. She inserts a second portion into other empty cells.

![Two portions in cells, listed in the panel with their texts](screenshots/walkthrough/13-workbook-portions.png)

## 14. Co-editing a workbook

Bob opens the workbook: his panel reads both portions. When he selects a placeholder, with the keyboard or a long press, the panel highlights its portion, and a bubble shows him its text over the placeholder; a short click on it opens the portion's page, as step 21 shows.

![Bob's editor, where the bubble shows the portion whose placeholder he selected](screenshots/walkthrough/14-workbook-co-editing.png)

## 15. A change the co-author sees

Alice changes the first portion under its portion lock, as in the text document: Bob's panel shows the portion being changed, and by whom, then its new text.

![Bob's panel, which shows the portion being changed by Alice Martin](screenshots/walkthrough/15-workbook-being-changed.png)

## 16. A raise to SPÉCIAL FRANCE

Alice raises the first portion to DIFFUSION RESTREINTE – SPÉCIAL FRANCE: its placeholder shows the new marking, and Bob's panel shows "Access denied". The document label reads DIFFUSION RESTREINTE – CONTIENT DES PORTIONS PLUS RESTRICTIVES.

![Bob's editor, where the placeholder shows SPÉCIAL FRANCE and the panel "Access denied"](screenshots/walkthrough/16-workbook-access-denied.png)

## 17. A deletion

Alice deletes the second portion: it leaves both panels, and its cells are empty again, for anyone to type into.

![The confirmation of a portion's deletion in a workbook](screenshots/walkthrough/17-workbook-deletion.png)

## 18. Rows already filled, protected

The last two rows of supplies turn out to be for French eyes only. Alice selects them, cells already filled that a portion's insertion refuses, picks DIFFUSION RESTREINTE – SPÉCIAL FRANCE and presses **Protect the selection**. The panel shows their values as the portion will hold them, rows of tab-separated cells, and warns that they already went through the Document Server in clear: they are protected from now on only, and copies made before, such as the editor's working files of this session, keep them. Once she confirms, the values go, encrypted, into a new portion's envelope, and the rows become its placeholder: Bob's panel shows "Access denied". The editor's context menu offers the same action, as for a paragraph in [step 11](#11-a-paragraph-already-written-protected). The journal records the protection, never the values.

![The panel's confirmation, with the label picked, the warning and the values of the two rows](screenshots/walkthrough/18-workbook-protection.png)

## 19. The page marking of a workbook

A workbook's page marking goes into the centre of every sheet's headers and footers, first and even pages included: the spreadsheet editor shows it only when printing, in the print preview (**File**, **Print**) and in a PDF, while the screen marking shows the document label on screen.

![The print preview, with the page marking at the top and the bottom of the page](screenshots/walkthrough/19-workbook-print-preview.png)

## 20. The signed binding of a workbook

Once both leave the editor, the stored workbook carries the page marking and a binding signed as a text document's, over the parts that ADatP-4778.2 lists for a workbook and those that can hold its content beyond them: `xmlsec1` verifies it the same way, as [step 8](#8-the-signed-binding) tells. This step has no picture.

## 21. A portion page

Each placeholder links to its portion's page on the portal, in the stored file and in any copy of it. The replay takes the link of the paragraph that step 5 raised to SPÉCIAL FRANCE from the stored file, and opens it, as a reader would from a copy of the file: by hand, download the document from the list, open it, and follow the link of its placeholder; a reader who is not signed in signs in first. Alice, cleared for SPÉCIAL FRANCE, reads the paragraph there, decrypted in her browser. Bob, who may open the document but not read the paragraph, gets "Access denied": OpenTDF decides at each opening. The page shows the portion as the platform stores it, and reading it leaves the journal unchanged.

![The portion page, where Alice reads the paragraph raised to SPÉCIAL FRANCE](screenshots/walkthrough/21-portion-page.png)

![The same portion page, which shows "Access denied" to Bob](screenshots/walkthrough/21-portion-page-refused.png)

## 22. A forged label

The label authority binds a label to an envelope without seeing the envelope: for anyone the label names as its originator and whose clearance allows it ([ADR 0010](adr/0010-readers-check-the-bound-label-against-the-envelope-attributes.md)). The replay has Bob, who may open the text document but not read its paragraph raised to SPÉCIAL FRANCE, copy that paragraph's envelope from the stored file into a new DIFFUSION RESTREINTE document of his own, under that label, which his clearance allows and which the label authority binds to the envelope for him. Alice opens Bob's document: her panel marks the portion "Refused label" and shows neither its text nor that label, which does not give the envelope attributes, on which OpenTDF released her the envelope's key. Nobody can copy an envelope this way in the editor: for a demo played by hand, `pnpm --filter @dcs/e2e forged-label` prepares the step on a stack just reset, with the replay's settings, and prints the address of Bob's document for Alice to open. Alice's DIFFUSION RESTREINTE document, whose paragraph it seals at SPÉCIAL FRANCE, stays in the list too. The journal shows the base label Bob gives his document, not his portion: he writes it bypassing the panel, and a save records what changed in the base label and in the portions the file already held, not new ones. This step has no picture.

## 23. A sealed copy

Back in the text document of the first steps, which holds the paragraph raised to SPÉCIAL FRANCE alone since step 6, Alice clicks **Export sealed copy** in the document list: the portal seals the stored file, whole, in one file named after the document with `.tdf` appended, the paragraph in its own envelope inside it ([ADR 0011](adr/0011-a-sealed-copy-carries-its-document-labels-attributes.md)). The copy says what it is without anyone opening it: its manifest holds the document label in clear, as ADatP-4774 XML, which reads as DIFFUSION RESTREINTE – CONTIENT DES PORTIONS PLUS RESTRICTIVES, with the attribute values on which OpenTDF decides who gets the copy's key, and the label authority signed the binding of that label to the copy. The replay reads the label from the manifest and checks that signature with the keys that the policy service publishes, which it asks through the portal as the labelling panel does, so it reads nothing of the stack's own settings, `deploy/.env` included. By hand, `unzip -p <copy>.tdf 0.manifest.json | jq -r '.assertions[] | select(.id == "document-label") | .statement.value'` prints the label's XML. The portal has no page for what a copy holds: the replay shows it on a page of its own, which is no part of the platform.

![Alice's document list, where each document offers Export sealed copy](screenshots/walkthrough/23-sealed-copy-export.png)

![The replay's page of what the copy's manifest holds: the document label, its XML, the attribute values and the signed binding](screenshots/walkthrough/23-sealed-copy-label.png)

Bob then chooses the copy in the upload form of his home page. His browser opens the copy at once, with the key that OpenTDF releases to him, since his clearance allows the attribute values of the copy's label, and checks the label authority's signature too; the form shows the base label of the file inside, DIFFUSION RESTREINTE, which Bob keeps, then sends that file, as for any upload, and the document opens for him. His panel shows one portion, the paragraph raised to SPÉCIAL FRANCE, with "Access denied": it stays in its own envelope, shut to him, as in step 5, and step 6 left no other portion for him to read. Nothing needs preparing for a demo played by hand: the export and the upload are the portal's own pages.

![Bob's upload form, with the sealed copy and the label the file carries](screenshots/walkthrough/23-sealed-copy-upload.png)

![Bob's panel, where the paragraph raised to SPÉCIAL FRANCE shows "Access denied"](screenshots/walkthrough/23-sealed-copy-uploaded.png)

## 24. A copy in clear

Back in the text document of the first steps, Alice tries to copy the paragraph raised to SPÉCIAL FRANCE out of her panel, to quote it in the body. The copy guard refuses: the panel says "Copying is blocked: a copy would hold this portion's text in clear.", and the clipboard keeps what it held. The guard refuses the same copy, cut or drag from the panel's text fields, from the bubble and from the portion page of step 21; selecting the text, typing in the panel's fields and pasting into them work as before. Alice then types the paragraph into a paragraph of its own at the end of the document: from then on the document holds it in clear, where anyone who opens it reads it, Bob included.

![Alice's panel, which refuses to copy the portion's text and says why](screenshots/walkthrough/24-copy-blocked.png)

Within a reread of the document, every three seconds, her panel finds the copy: it holds the text of the portion, which Alice may read, and a paragraph of the body holds it too, whereas the portion is more restrictive than the document's base label, DIFFUSION RESTREINTE. It warns "A paragraph of the document holds text of a DIFFUSION RESTREINTE – SPÉCIAL FRANCE portion in clear, where anyone who opens the document can read it.", with **Show**, which selects the paragraph, and **Protect**. A run of 40 consecutive characters of the portion's text makes a copy, whatever the case, the spaces and the line breaks, and so does the whole text of a portion of 20 to 39 characters. Alice presses **Protect**: the panel selects the paragraph and goes through the protection of existing content, as in [step 11](#11-a-paragraph-already-written-protected), under the label of the portion she copied, DIFFUSION RESTREINTE – SPÉCIAL FRANCE, which the confirmation shows and she cannot change. Once she confirms, the paragraph is a SPÉCIAL FRANCE portion beside the first one, and the warning goes. Cancelling the confirmation changes nothing and keeps the warning.

![The panel's warning of the copy in clear, with Show and Protect](screenshots/walkthrough/24-copy-in-clear.png)

![The panel's confirmation, under the label of the portion copied, with the paragraph's text](screenshots/walkthrough/24-copy-protection.png)

The panel also told the portal, which wrote the journal entry "Copy in clear found by the panel", in the label changes: the person whose panel found the copy, Alice Martin, the portion, its label and the editor's identifier of the paragraph, and never the text. The replay opens the journal as Alice, and checks that the entry holds those and none of the text.

![The journal, with the entry "Copy in clear found by the panel"](screenshots/walkthrough/24-journal.png)

The copy guard is a courtesy of the pages it covers, not an access control. It stops neither a screenshot nor a photograph of the screen, nor the browser's developer tools, nor text typed into another document, nor text typed from memory, and Protect takes nothing back of what the Document Server received when Alice typed the paragraph: it protects it from now on only, as the warning of step 11 says. In a text document, the panel finds a copy only in the paragraphs of the body, of its tables and of the content controls that hold no portion, and offers **Show** only for one in a table or in a content control; in a workbook, it looks in the rows of every sheet, across their cells. It does not see a reworded copy, nor one in a header, a footer, a note or a comment. [SECURITY.md](../SECURITY.md#known-limitations) gives the guard's reach and its limits. `COPY_GUARD=false` turns the guard off, as the [hosting guide](hosting.md#configuration) says, which stops the replay at this step.

## 25. A mission profile

The last steps work in a mission. The demo policy's Context tag set holds the national context, NATIONAL, and two fictional missions, NORTHWIND 26 and SOUTHERN CROSS 27: a mission is a value of it, once its profile says so. The stack starts without any mission: a mission's profile comes from outside, signed by a mission authority and endorsed by an endorsing authority ([ADR 0018](adr/0018-a-mission-profile-is-signed-by-its-mission-authority-then-endorsed.md)). Alice, an administrator, opens **Missions** in the portal's header and imports the profile of Exercise NORTHWIND 26. The policy service checks both signatures up to the stack's demo authorities, which certified their signers, then the policy, the context value and the release nations that the profile gives ([ADR 0021](adr/0021-an-instance-checks-the-policies-a-profile-designates.md)). The page then shows the profile in force, field by field: the mission is open, its context value is NORTHWIND 26, and its documents may be released to France and the United Kingdom only.

![The Missions page, with the profile of Exercise NORTHWIND 26 in force](screenshots/walkthrough/25-mission-profile.png)

The replay signs a profile for the occasion, with the keys of the demo authorities that `deploy/scripts/init-env.sh` generated. By hand, `pnpm --filter @dcs/e2e mission-profile` writes one, with the newer version that [step 29](#29-labels-in-json) imports, and prints where each is: choose the first under **Mission profile**, and press **Import**. The stack keeps every version of a mission's profile, and only imports one newer than those it holds: the replay and the command number theirs by the time, so that each run brings a newer one. It keeps the mission from one demo to the next, as it keeps the documents, until it is reset.

## 26. A mission's space

Alice's and Bob's clearances hold NORTHWIND 26, the mission's context value: each of them now finds on their home page the space of Exercise NORTHWIND 26, above the documents outside any mission, with its own documents, templates and upload form ([ADR 0022](adr/0022-a-document-belongs-to-a-mission-through-its-space.md)). Alice creates a document there, from the `exercise-northwind.docx` template. In a mission's space, a document's base label holds the mission's context value, which the panel shows chosen, and offers no other: the document starts with the least restrictive of these labels, which Alice raises to DIFFUSION RESTREINTE – NORTHWIND 26. Bob finds the document in his space.

![Alice's home page, with the space of Exercise NORTHWIND 26](screenshots/walkthrough/26-mission-space.png)

![The editor, with the base label DIFFUSION RESTREINTE – NORTHWIND 26](screenshots/walkthrough/26-mission-document.png)

![Bob's home page, with the document in the mission's space](screenshots/walkthrough/26-mission-space-allied.png)

## 27. A portion for the mission, and one for nationals

Bob opens the document and seals a portion at DIFFUSION RESTREINTE – NORTHWIND 26: Alice's panel reads it. She then seals one at DIFFUSION RESTREINTE – NATIONAL: in a mission's document, a portion may hold the national context in the mission's place, so that only nationals read it, and the panel leaves the choice between the two to its author. Bob's clearance holds the mission, but not the national context: OpenTDF refuses him that portion's key, and his panel shows "Access denied". A national portion is more restrictive than the document's base label, so the document label reads DIFFUSION RESTREINTE – NORTHWIND 26 – CONTIENT DES PORTIONS PLUS RESTRICTIVES.

![Alice's panel, which reads both portions](screenshots/walkthrough/27-mission-portions.png)

![Bob's panel, where the national portion shows "Access denied"](screenshots/walkthrough/27-national-portion-refused.png)

When Alice and Bob leave the editor, the policy service checks the document's labels against the mission's terms before it signs them: it would refuse a save whose base label left the mission's context, and the portal would not store it.

## 28. Outside the mission

Chloe Bernard signs in, whose clearance holds NON PROTÉGÉ alone, neither the mission nor the document's level. The portal shows them no mission space, only a list of documents, where the mission's document is a restricted one: without its name, by the marking of its base label, DIFFUSION RESTREINTE – NORTHWIND 26. The pages of its two portions, the mission's and the national one, are shut to them as the document is: the portal refuses both, and shows that marking alone.

![Chloe's home page, without any mission space, where the document is a restricted one](screenshots/walkthrough/28-outside-mission.png)

![The portal's refusal of the page of a portion](screenshots/walkthrough/28-outside-mission-refused.png)

## 29. Labels in JSON

A mission's profile also names the syntax of the labels bound in the mission's envelopes and sealed copies, XML or JSON ([ADR 0028](adr/0028-a-missions-profile-names-the-syntax-of-its-bound-labels.md)): the profile of step 25 names XML. For partners whose tools read JSON, Alice imports a newer version of it, which names JSON and changes nothing else: the Missions page now shows `json` as its `LabelSyntax`.

![The Missions page, where the profile in force names JSON](screenshots/walkthrough/29-mission-profile.png)

She then exports a sealed copy of the mission's document, as in [step 23](#23-a-sealed-copy). The document label in the copy's manifest is now in JSON, in the syntax of ADatP-4774.7, and the label authority signed its binding to the copy as it signs one in XML. It is the label that the stored file holds, which reads as DIFFUSION RESTREINTE – NORTHWIND 26 – CONTIENT DES PORTIONS PLUS RESTRICTIVES: inside an Office file, labels stay in XML.

![Alice's home page, where the mission's document offers Export sealed copy](screenshots/walkthrough/29-sealed-copy-export.png)

![The replay's page of what the copy's manifest holds: the document label in JSON, the attribute values and the signed binding](screenshots/walkthrough/29-sealed-copy-label.png)

What was sealed before keeps its label as it was, such as the two portions of step 27, whose labels are in XML; a portion that someone seals or changes in the mission from now on has its label in JSON. The panel, the portion pages and the upload form read both. By hand, import the second file that the command of step 25 wrote; `unzip -p <copy>.tdf 0.manifest.json | jq '.assertions[] | select(.id == "document-label") | .statement.value | fromjson'` prints the copy's label, indented. The mission keeps JSON until a newer version of its profile names XML again, as the one of the next replay's step 25 does.

## The journal

Every step that changes a label is in the journal, which never holds a portion's text, and so are the clearance change of step 9 and the editing session it ended, the exports of steps 23 and 29 and the upload of step 23, as a sealed copy exported, with who exported it, the document label it carries and the KAS keys of the copy and of its portions, and a document uploaded from a sealed copy, the copy in clear that the panel found in step 24, with the person whose panel found it, the portion and its label, the imports of the mission's profile in steps 25 and 29, with its version and its signers, and the document created in the mission's space in step 26, with the mission: Alice, an administrator, opens **Journal** in the portal's header, and filters it by document, person, period or category. The portal also writes the journal to its log: in `deploy`, `docker compose logs portal | grep -E 'Base label|Portion|Document uploaded|Existing content|Sealed copy|Copy in clear|Mission profile|Document created'`.
