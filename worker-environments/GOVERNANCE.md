# Changes and versions

This draft defines a driver contract, not an Infinitary release. The README's specification, the JSON schemas and the conformance kit describe one protocol version. The reference drivers are examples of that contract; their own versions are independent.

## Changing the contract

1. Propose a change in the repository that maintains this draft. State the interoperability problem, the affected wire messages or semantics, and what happens when an old driver meets a new orchestrator (and the reverse).
2. For a normative change, update the specification, affected schemas and conformance checks together. Show which case the updated kit accepts or rejects and how an existing implementation can migrate. For editorial changes, explain why the wire contract is unchanged.
3. A maintainer reviews the compatibility claim and the evidence before accepting the change. Before calling a version stable, publish reviewable results for the same kit revision against a container, a virtual machine and a live cloud sandbox. Name each driver's version, the base image or template, and any unclaimed checks. A stand-in can support review but cannot substitute for a live provider. An optional profile that no real agent has used stays marked unproven.

## Numbering versions

- The wire version is `MAJOR.MINOR`, the value sent in `initialize`. The current draft is `0.2`. Treat version 0 drafts as unstable: a normative change gets a new minor number and may be incompatible. List incompatible changes even in drafts.
- From `1.0`, use a new major number for any change that breaks a conforming peer. Use a new minor number for compatible additions. Use capabilities for optional behavior; do not infer a capability from the minor number alone. The current kit requires an exact wire version; a peer supports a different version only if it explicitly implements it.
- Editorial corrections, packaging fixes and driver-only changes do not change the wire version. To distinguish two snapshots of the same wire version, cite the source revision. Record a dated change summary for each released wire version, pin the kit and schemas to that source revision, and keep older releases available.

## What each draft changed

### 0.2, 2027-01-01

- Defines the optional `environment/stop`, which 0.1 named without a schema or a meaning. It ends every process of a `ready` environment, keeps every file and returns the environment as `stopped`. Repeating it succeeds.
- A driver that answers `environment/stop` must answer `environment/start` too.
- The kit checks stop then start on a driver that claims `environment/stop`, and reports `not-claimed` for one that does not.

Incompatible with 0.1: a driver that claimed `environment/stop` with another meaning, or without `environment/start`, no longer conforms.

To migrate, a 0.1 driver that does not claim `environment/stop` changes only the version it answers to `initialize`. One that claims it also meets the rules above. Until both sides speak one version they do not work together: the kit, and an orchestrator that requires an exact version, refuse a driver that answers the other one to `initialize`.
