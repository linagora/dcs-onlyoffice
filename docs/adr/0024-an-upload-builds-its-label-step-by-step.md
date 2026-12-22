# An upload builds its label step by step

The portal's upload form offered, in one list, the labels that the uploader's clearance allows, which the policy service gave it, and the label the file carries as one more choice, which the portal read only at the upload. The policy service lists no label of a policy of more than twelve categories (ADR 0023): nothing could be uploaded under such a policy.

The form now reads the file's label as soon as the person chooses the file: the page sends the file to a route of the portal that has the policy service read its label, as at an upload, and keeps nothing. Before any choice, the form shows the label the file carries, or why the file is refused: one that Microsoft Purview or a password encrypted, a label of another security policy, a label beyond the person's clearance, a label that leaves the form's mission space. A sealed copy is opened in the browser as soon as it is chosen, and the file inside is read the same way. The label is then built with the panel's form (ADR 0023), whose steps the policy service answers for an upload: within the person's clearance, as before, and within the form's place, a mission's space or outside any mission (ADR 0022).

A file that carries a label is uploaded under it, unless the person changes it: **Change the base label** opens the steps from the label the file carries, which they only raise, unless they are an administrator whose clearance allows it. A file that carries no label counts as the default label, as a document without a base label does: the person builds its label from nothing chosen, its classification first, and only an administrator whose clearance allows the default label may give a less restrictive one, which the journal records as a lowering. A mission's space has no default label: there, the label holds the mission's context value, which the form shows checked. At the upload, the portal asks the policy service again whether the person may give the label sent, and refuses it otherwise, so that a form that the page's script did not fill gets the same answer.

The policy service no longer lists the labels a person may give: the routes that listed them, for a base label, a portion and an upload, are gone. `POST /policies/:policy/labels/offered` says instead, for each label code sent, whether the person may give it, as a base label, a portion's label or an upload's, in a place and from the label in force; the list of every label of a small policy stays. The demo policy, DEMO-FR, reaches version 3: Releasable To gains ESP, POL, NLD, BEL, CAN and USA, which make fifteen categories, more than can be listed, and its settings name NON PROTÉGÉ as its default label. The tests and the demo run under it, so that no part of the platform relies on a list of labels.

## Considered Options

- **The label read at the upload**, as before, and the steps on a page of their own after it: the person would learn only after sending the file that it is refused, or which label it carries, and the form could not start from that label.
- **The label read in the browser**: the page would hold a second reader of the labels and sensitivity labels of DOCX and XLSX files, and of the label mapping, which the policy service already reads. A sealed copy is opened in the browser because its key never reaches the portal; the file inside goes to the portal as any other.
- **A file without a label counted as no label**: its uploader could give it any label their clearance allows, below the default label that decides who opens a document without a base label.
- **The default label chosen in advance** for a file that carries none: the file would be uploaded under a label that nobody chose for it.
- **The list kept for small policies**: uploaders would meet two forms, as authors would in the panel (ADR 0023).

## Consequences

- A file goes to the portal twice: once to be read when it is chosen, and once at the upload, which alone stores it.
- Uploading needs JavaScript: without the page's script, the form has no label to send.
- A mission profile designates a policy by its version and digest (ADR 0021): a mission whose profile designates version 2 of the demo policy has no profile in force under version 3, until a profile that designates version 3 is imported.
