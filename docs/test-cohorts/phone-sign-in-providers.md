# Finishing each provider's sign-in from a phone

`tests/phone-sign-in-providers.test.ts` boots two whole cores on loopback TLS with a paired phone, and answers every provider in its own process.
Each case has a budget of 10 s: the slowest one's fastest run was 1.6 s on Linux and 1.4 s on a Mac, a second of it the fixed wait between two polls for a code.
The case whose sign-in lapses in a real turn boots a core of its own and has 25 s, from a fastest run of 4.7 s on Linux and 3.5 s on a Mac.
