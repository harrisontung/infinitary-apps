The placed spec gains an optional `helperRules`: the app's consent rules for each helper a Claude crewmate starts, which the computer gives it with the working copy's instruction file and the person's own instructions.
The new request `inf:work:helper-directions` answers the standing directions that reach the crewmate as they stand, or null when none do; the computer asks it as each helper starts.
A home sends `helperRules` only to a computer whose hello lists the change; a helper on an older computer starts without them, as before.
A computer whose home lacks the change is sent no `helperRules`, so it asks nothing and gives its helpers the two files alone.
