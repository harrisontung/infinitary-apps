# An account's sign-in is apart from its allowance reading

From the session audit of Jan 1, 2027, finding 3, which the captain chose to build.
The first mate asked for three sign-ins when one was lost: three failed readings left the allowance line, and their `refresh-usage` rows said `credential_unavailable` with no word on the sign-in.

- The allowance line gives each account its sign-in and when its allowance was last read, and keeps an account whose reading failed: `claude/Work unknown (signed in, last read <time>)`.
  A sign-in that changes, or a reading that fails or answers again, sends the line again.
- The heartbeat's `can_run_now` plans gain `sign_in` and `read_at`.
- The `refresh-usage` state gives each row `signIn` and `allowanceReadAt`, and so does `device-sign-in`, whose account list is now `accounts`, since it also holds signed out ones.
- The `refresh-usage` line says a failed or old reading is not a lost sign-in, in place of "unknown remains unknown". Its home is that line.
- The `provider-cut-off` wake for a lost sign-in says the app's own card asks for it, so the first mate puts up none. Its home is that wake.

The fixed context gains no words.
