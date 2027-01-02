A sampled computer reading may carry `network`: how fast the computer receives and sends over its own network ports, in bytes a second.
Its `link` says what a share of the link is measured against, what the computer received while its link was full for a minute, and what it receives now as a share of that; it is absent until that was seen.
Its `filledBy` names the one task that for a whole minute took at least half of what arrived on a computer someone uses, while answers came at least 100 ms late.
An older reader ignores it, so it shows no network figure and its home sends no `download-fills-link` wake for that computer; an older sender leaves it absent, which means unknown and never 0.
