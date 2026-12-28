# krelbot
A bot (actually several sub-bots) for interacting with gituhb.

The first bot reviews pull requests with Claude Code. It is in development:

- [Design](docs/design.md)
- [Milestone 1: prove the GitHub identity](docs/milestone-1.md)
- [Milestone 2: prove the review](docs/milestone-2.md)
- [Milestone 3: build the proxy](docs/milestone-3.md)
- [Milestone 4: connect the workflow](docs/milestone-4.md)
- [Milestone 5: a setup script, a demo and a second repository](docs/milestone-5.md) (in progress)

To set a repository up for it, run this until nothing is left to do. It asks before each change:

```sh
node setup/main.ts REPOSITORY
```
