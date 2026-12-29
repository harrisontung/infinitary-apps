# Plural forms are recorded

The plural forms each language's messages give are recorded in `LANGUAGE_FORMS` in `scripts/generate-messages.ts`, not read from the running Node.
The check therefore answers the same whichever language data (CLDR) that Node carries.
When newer data puts a count in a form the messages do not give, as CLDR 49 does with Vietnamese `one`, the count takes `other`.
