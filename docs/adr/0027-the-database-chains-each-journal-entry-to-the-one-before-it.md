# The database chains each journal entry to the one before it

The portal may only add entries to the journal (ADR 0007), but nothing showed whether someone else had rewritten it: an entry held no link to the one before, and a database administrator could change, delete or insert entries unseen.

Each entry now holds two digests: its own, and that of the entry before it. An entry's digest is the SHA-384 of its serialisation, which ends with the previous digest, so that an entry changed, deleted or inserted breaks the chain from there on. A trigger that belongs to the owner of the journal's schema, the database's superuser, computes them in the statement that adds the entry, and gives the entry its number and its time. The portal's role still adds the content of an entry only, and reads the rest.

A table of a single row, `journal.chain`, holds the number of the chain's first entry, that of its latest and the latest's digest. Each new entry locks the row until its transaction ends, then moves it, so that entries written at once follow one another and their numbers leave no gap. At PostgreSQL's default isolation level, which the portal writes at, a transaction that waited chains its entry to the latest one; at a higher level, one whose snapshot is older than the latest entry is refused.

The serialisation is the text that PostgreSQL gives a `jsonb` array, in UTF-8: the entry's number, its time in UTC, its category, message, document, people and fields, then the previous digest in hexadecimal, or `null` for the entry that starts the chain:

```json
[2, "2026-12-24T18:30:15.250117", "label", "Base label changed in the panel", "3f0c", [{"id": "bob", "name": "Bob Walker", "role": "author", "email": "bob@dcs.test"}], {"after": "DEMO-FR:2", "before": "DEMO-FR:1"}, "23d0c8…"]
```

PostgreSQL writes a `jsonb` value one way only: the members of an object by the length of their names, then by their bytes, and the time without its trailing zeros, whatever the session's settings. Its versions 15 to 18 write the same text. Whoever holds an entry's serialisation can compute its digest with `sha384sum`.

The setup job of the database starts the chain once, in the transaction that upgrades the journal, with an entry of a category of its own, `journal`. The entries recorded before keep empty digests: they predate the chain, which vouches for none of them.

A verifier, a library and a command in a package of its own (`journal`), reads the journal in one read-only transaction, with the portal's role, and computes each digest again. It reports the journal intact up to its latest entry, or names the first entry that is not as the chain recorded it: changed, deleted when no entry has its number any more, or inserted when the chain never gave that number. It counts the entries that predate the chain. The journal page shows each entry's number, by which the verifier names it.

## Considered Options

- **Digests computed by the portal**: its role would need the right to set them, and whoever took over the portal could give an entry a link of their choosing. Two entries written at once would need a lock shared by its connections.
- **A canonical JSON serialisation (RFC 8785)**: PostgreSQL has no function for it, and the trigger would need one of our own, as careful as the standard about numbers and the order of names.
- **An advisory lock instead of the row**: the chain's end would then be the latest entry the table holds, and nothing would show that the latest entries were deleted.
- **Numbers from a sequence**, as before: an insert that fails leaves a gap, which the verifier could not tell from a deletion.
- **A digest of the earlier entries in the one that starts the chain**: it would show a change made to them after the upgrade, not one made before. The verifier says that they predate the chain instead.
- **A database role for the verifier**: one more password in every deployment, when the portal's role already reads the journal and can change nothing in it. The checkpoint job ([#278](https://github.com/linagora/dcs-onlyoffice/issues/278)) will have a role of its own.

## Consequences

- Whoever holds the superuser's password can still change an entry, then replace its digest, every later one and the one in `journal.chain`: nothing inside the database shows it. Checkpoints signed and kept outside it will ([#278](https://github.com/linagora/dcs-onlyoffice/issues/278)). They can also add an entry, which the trigger chains after the others with the time of its writing.
- The database stores the entries one after another: each waits for the transaction that adds the one before it. The portal answers without waiting for the journal, as before.
- Deleting entries breaks the chain: the journal keeps every one, whatever its age.
- A backup is restored whole, into an empty database: the setup job then finds the chain and goes on with it. The journal's data alone cannot go back into a journal already started: the trigger chains the entries again as new ones, and refuses every entry once `journal.chain` holds two rows.
- A portal from before the chain does not know the category of the entry that starts it, and cannot show the page of the journal that holds it, as with every category added since the journal exists.
