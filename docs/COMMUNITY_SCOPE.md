# Futureox Design Community

The [desktop editor](../README.md) and the [public protocol reference](https://github.com/luckyzifan/futureox-design-protocol) are available under [AGPL-3.0-only](../LICENSE). See the [project notice](../NOTICE) for historical terms.

## What belongs here

- Local editing, geometry, performance, native and GPU rendering, layout, history, recovery, and document compatibility fixes.
- The existing import and export tools, local automation transactions, plugin hosts, user-configured providers, and basic developer handoff.
- Public specifications and synthetic interoperability samples. The separate protocol project documents token exchange and MCP arguments. Availability and permissions come from the running desktop app.

## Separate work

New paid workflows such as enterprise migration, private rule sets, large-scale production automation, team administration and managed AI orchestration have their own development and release paths. The community build must work without private packages, commercial keys, or a hosted service. Web collaboration stays outside this desktop repository. File access, recovery, ordinary export and rendering quality remain independent of paid services.

No purchase is required to use this edition commercially under its license. For custom services and other licensing inquiries, see [commercial services](../README.md#commercial-licensing-and-services). Do not attach confidential files to public issues.

## Before publication

Run `node scripts/check-community-boundary.mjs` **after staging** and before committing or pushing. The repository contract suite runs the same index check in CI. It detects reserved product directories, marked commercial source and certain private dependencies. It cannot identify unmarked copied logic or determine copyright ownership. Review the actual diff, rights, fixtures and package contents as well.

Contributions here are public under [the contribution terms](../CONTRIBUTING.md#contribution-license). Do not assume that an AGPL contribution can also be included in a proprietary distribution.
