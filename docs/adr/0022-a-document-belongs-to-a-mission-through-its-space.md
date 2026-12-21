# A document belongs to a mission through its space

A mission is a value of the context tag set of the national policy, which its profile names, with the nations to which its documents may be released (ADR 0018, ADR 0021). Until now nothing tied a document to a mission: any label of the policy could carry a mission's context value, or release to any nation, whoever wrote it and wherever the document lay.

Each open mission whose context value a person's clearance holds is a space of the portal for that person, where they create and upload the mission's documents. A document belongs to a mission through the `mission` field of its metadata, which the portal sets when the document is created or uploaded in the space, and never changes. In a space, a base label holds the mission's context value, and no other value of its tag set; a portion's label holds it too, or the national context in its place, so that only nationals read the portion; and no label releases to a nation that the mission's profile does not list, while a label that releases to none is allowed. Outside any mission's space, no label holds a value of that tag set but the national context.

The policy settings name the national context, beside the SPIF, as they name the rollup indicator (ADR 0020): `nationalContext` gives its tag set and its category, which must be a category of the policy, neither obsolete nor of an informative tag set. Without it, a portion of a space holds the mission's value as its base label does, and documents outside any mission keep every label.

The panel offers only the labels that the document's place allows: the portal names the document's mission in the plugin's options, in the editor configuration it signs, and the panel asks for its label choices with that mission, of which the policy service checks that it is open and that the caller's clearance holds its value. The policy service holds the labels of every upload and every save to the terms of the document's place, as the portal names it: it refuses to read an upload, with the reason, and to sign a save, which the portal then does not store, journals, and answers the Document Server with a failure, so that the Document Server keeps the change and the editor tells that it was not saved. A document created in a space gets the least restrictive base label the space offers, which its author raises in the panel; an upload into a space gets a base label among those of the space, or keeps the label it carries when that label holds the mission's context value.

A document of a mission that the person does not see is listed as any restricted document. Once a mission is no longer open, it has no space: its documents are listed apart, under "Missions that are no longer open", each opened by its label, to be read only, without an editing session, and nothing is created there. How a mission closes is the decision of its own ticket.

## Considered Options

- **Membership read from the label alone**: a document whose base label holds a mission's value would belong to it. An author who changes the label would move the document out of its mission, or into another, without anything showing it. The metadata holds the mission, and the labels are checked against it.
- **More than one value of the context tag set in a label**: the tag set is permissive, so a label that held two missions' values would open to the members of either, and one that held a mission's value and the national context to every national. A label holds one value of it.
- **The panel's choices as the only check**: an editor changed in the browser, or a file written past the panel, would leave the space's terms. The policy service checks each upload and each save, as it checks every label it signs.
- **The refusal of a save at the portal**: the portal would need the profile's terms and the policy's rules. The policy service holds both, and the open missions, and refuses to sign; the portal names the document's mission only.
- **The national context in the SPIF**: an issued SPIF would have to be edited, and a signed one could not be (ADR 0020). It is a setting beside the SPIF.
- **A base label in the national context in a space**: a document of the mission that only nationals open would leave the mission's members outside. The national context is offered to portions only; a national document lies outside any mission.
- **The space of a mission no longer open kept for editing**: its documents would keep changing after the mission's end. They are read only.

## Consequences

- Outside any mission, the panel offers no value of the context tag set, the national context included, but an upload or a save of a label in the national context is accepted there: the national context is no mission's value.
- A national portion of a space is more restrictive than its base label, so that the document label carries the rollup indicator.
- The mission travels in the signed editor configuration and in the query of the label choices: a person who asks for the choices of a mission that is not open to them is refused.
- The demo policy, DEMO-FR, reaches version 2: a permissive Context tag set holds the national context, NATIONAL, and two fictional missions, NORTHWIND 26 and SOUTHERN CROSS 27, and Releasable To holds FRA, GBR, DEU and ITA beside NATO. Its version 1 labels keep their codes; it has 272 labels, of which 34 lie outside any mission.
- A profile import does not check that the mission's context value is of the national context's tag set: a profile could name another tag set of the policy, whose space would then hold its labels without a national context.
- The demo stack holds no mission: a profile must be imported for a space to appear.
