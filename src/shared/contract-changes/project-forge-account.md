A project's saved view carries `forgeAccount`: the account of the host where it lives that its changes go through, with `how` saying the person chose it or the app found it, and `because` saying which fact found it. Absent while none was found.
`app_change project-settings` takes `forgeAccount`: a login to choose, or null to let the app find one from the facts.
`inf:repos:setup`'s clone takes an optional `account`, the account whose listing offered the project; the clone signs in as it and the project starts with it.
`inf:forges:projects-listed` takes an optional second element, the account whose projects to list.
An older side sends none of these: it lists with the host's default account, adds projects with it, and changes no project's account; a window on a newer side sends the account only to a home that lists this change.
