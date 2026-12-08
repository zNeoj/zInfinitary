Adds the optional `account` and `default` fields to a forge sign-in view: the login that account is signed in as, in lower case, and whether it is the account the app uses when nothing names one. A view from before this change reads one sign-in per host as it always did.
Adds the optional fifth element of `inf:forges:commit-identity`, the account whose identity is saved; without it the default account's identity is.
Adds the optional third element of `inf:forges:sign-out`, the account to sign out; without it the default account goes and every other account on that host stays.
Lets the computer's element of those two requests be `null` when the caller names no computer, which is how a window sends an argument it leaves out before the account.
Adds the request `inf:forges:default-account`, which names the account the app uses when nothing names another. No file moves, so the host's own `sign-in.json` keeps holding the first account.
A home without this change keeps one sign-in per host and reads no account, so a view sends it none.
