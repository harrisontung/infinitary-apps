# A computer's network use

- `src/core/placed/networkReader.integration.test.ts` reads this computer's own counts while it sends 2 MB to an address set aside for documentation,
  and writes nothing.
  It runs on macOS and Linux with the other integration tests,
  and on Windows in the Windows check's tests job (`.github/windows-tests/network-use.yml`).
