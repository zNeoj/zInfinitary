Adds an optional `account` and `default` to each of a computer's forge sign-ins, so the home reads every GitHub account signed in there and which one is its default.
Adds an optional `another` to `inf:sign-ins:forge`, so Add another account starts a second sign-in there instead of replacing the account already held.
Adds an optional `forgeAccounts` to a computer's own sign-ins view, so the home offers Add another account only for a computer that keeps several.
Adds an optional account to `inf:sign-ins:commit-identity` and to `inf:sign-ins:forge-out`, so a computer's second account keeps its own commit identity and is signed out on its own.
A computer without the change reports one row per host with no `account` or `default`, and the home reads it as that host's only account; the home never sends it `another` or an account-specific order.
A home without the change sends none of these, so the computer keeps one account per host as it did.
