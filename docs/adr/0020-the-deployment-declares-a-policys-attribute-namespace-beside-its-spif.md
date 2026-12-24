# The deployment declares a policy's attribute namespace beside its SPIF

The organisation that owns a security policy issues its SPIF without the platform's extensions, and may sign it: adding the policy's attribute namespace, or its rollup indicator, to the SPIF would change what was issued and break its signature, and a mission profile designates the SPIF by the SHA-256 digest of its bytes as issued. The deployment loads every SPIF byte for byte, and gives beside it, in a file of the same name with `.json` in place of `.xml`, the policy settings: the policy's name and OID, which must be those of the SPIF, its attribute namespace and its rollup indicator, each of the last two optional. The derivation of the attributes stays the one of ADR 0003, and so do the reasons why the namespace belongs to the policy's owner and can never change.

A SPIF that the platform extended still loads, and its extensions still count; settings that give another value than they do stop the policy service at its start, naming both. Under the clear-parts rule, a policy without a rollup indicator, or whose SPIF has no informative category to name, stops the policy service at its start, rather than leaving the saves that hold a more restrictive portion unsigned.

## Considered Options

- **The extensions in the SPIF**, as before: an issued SPIF would have to be edited, and a signed one could not be.
- **One settings file for the whole deployment**, named by a setting as the label mapping is: a SPIF and its settings would travel apart, and a settings file could name a policy that is not loaded without anything showing it.
- **Settings matched to their SPIF by file name alone**: a file put beside the wrong SPIF would apply to it. The settings name their policy, which the policy service checks.

## Consequences

- The demo SPIF is a SPIF as issued: its settings are in `deploy/spif/demo-fr.spif.json`, and its SHA-256 digest is that of the file without the extensions.
- A JSON file of the SPIF folder that answers no SPIF, as the label mapping, is no policy settings and is ignored.
- Every loaded policy must have a rollup indicator under the clear-parts rule, a policy that the platform only releases under too. Release under another policy ([ADR 0026](0026-a-release-gives-a-document-alternative-labels.md)) loads that policy whole; how a deployment loads a policy for release alone is left to [#376](https://github.com/linagora/dcs-onlyoffice/issues/376).
- The Helm chart takes the deployment's SPIFs and their settings in `policy.spifs`, in place of the image's.
- The settings name a policy's national context too, which a portion of a mission's space may hold in place of the mission's context value (ADR 0022).
