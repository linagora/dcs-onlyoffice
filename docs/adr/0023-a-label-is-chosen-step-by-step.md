# A label is chosen step by step

The panel offered every label of the policy in one list, which the policy service gave it. Each category can double the number of labels: the demo policy has 272, and the policy service lists none for a policy of more than twelve categories, so that nothing could be labelled in the panel under a policy that releases to a few dozen nations.

The panel now builds a label: a menu gives its classification, then boxes give the values of each tag set, or round buttons where a tag set takes one value only. After each choice, the panel asks the policy service what may still be chosen, with the choices so far, the label in force, and where the label goes: the base label or a portion, in a mission's space or outside any mission (ADR 0022). The policy service answers the classifications and the values that can still complete a valid label, those a label must hold, what is still missing, and the label that the choices form, if they form one. It never lists the labels: it reads the rules of the policy, of the person's clearance, of the document's place and of the label in force as sets of categories, and looks for one label that holds each choice, by adding a value for each rule that asks for one. The validation of a whole label, the same for every label the platform writes, has the last word on the label formed.

A value that the policy forbids beside the choices stays shown, greyed, with the rule it breaks. One that the person may never give there, because of their clearance or of the document's place, is not shown. A value that the label must hold is checked and cannot be left out, and the panel says why. A classification that forbids values already chosen leaves them out, and the panel names them. Nothing is written before the author saves the label. Who may give which label does not change: an author only raises a label, unless they are an administrator whose clearance allows the label in force; a portion's label is one that the author's clearance allows; and a base label may go beyond it, with a warning that the document then closes to its author.

A document without a base label counted as the least restrictive label, the first of the list. The policy settings may now name that label, the default label: `defaultLabel` gives its classification and its categories, beside the SPIF as the other settings (ADR 0020). It counts as the label in force of such a document: only an administrator whose clearance allows it may give the document a less restrictive one, which the journal records as a lowering. A policy of more than twelve categories must have one: without it, the policy service does not start. Nor does it with a default label that the policy does not allow, or that holds the rollup indicator, which only a document label holds, or a value of the tag set of the national context, which only a mission's space gives to a base label. A smaller policy without the setting keeps its least restrictive label.

## Considered Options

- **The list of the labels, with a search field**: the policy service would still have to list them, and a policy of twenty categories can have a million.
- **The rules applied in the panel**: the panel would hold a second reading of the policy's rules, and the person's clearance. The policy service decides, and the panel shows its answer.
- **The list kept for small policies**: authors would meet two forms, and each would need its tests and its pages of the walkthrough.
- **Every refused value hidden, or every one greyed**: a value that vanishes without a word does not teach the rule that removes it, and a value beyond a person's clearance is never theirs to give. The first is greyed, the second left out.
- **The default label of a large policy computed**, as the least restrictive one is for a new document of a mission's space: it decides who opens every document without a base label, which a deployment should state rather than get from the order of its SPIF.

## Consequences

- The panel asks the policy service after each choice, and again every few seconds while a form is open. The policy service reads the person's clearance each time, so a change of clearance shows without a choice.
- The panel names the tag sets as the SPIF does, in one language, while the values have their markings in the deployment's.
- The portal's upload form still offered the labels in a list, which the policy service cannot give for a policy of more than twelve categories: it builds its label step by step too, and the routes that listed the labels a person may give are gone (ADR 0024).
- A new document of a mission's space gets the least restrictive base label of the space without a list, so that a mission may rely on a large policy.
- In a mission's space, a new portion has no value chosen in advance between the mission's context value and the national context: its author says which of the two reads it.
