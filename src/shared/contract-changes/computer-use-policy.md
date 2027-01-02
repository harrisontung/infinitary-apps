Adds the optional managed policy key `disableComputerUse` to `ManagedPolicyValues` and `EffectivePolicy` (`docs/managed-policy.md`), carried by `inf:policy:get`, `inf:policy` and `inf:work:policy`.
An older side drops the key it does not know, so its view lists no row for it, and it has no computer use to turn off.
A newer side reads a report without the key as the key off.
