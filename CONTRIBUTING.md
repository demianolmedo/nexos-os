# Contributing to NexOS

[Español](CONTRIBUTING.es.md)

Thanks for your interest. NexOS is a **first public preview, still in testing**, so the most valuable help right now is trying it and telling us what happened.

## Ways to help

- **Test it on your computer** and open a [bug report](https://github.com/demianolmedo/nexos-os/issues/new?template=bug_report.yml) with your hardware (model, RAM, UEFI or BIOS, GPU), the steps, what you expected and what you saw. Reports that it *works* on a given machine are useful too: share them in [Discussions](https://github.com/demianolmedo/nexos-os/discussions).
- **Propose ideas** in [Discussions](https://github.com/demianolmedo/nexos-os/discussions) or with an [idea issue](https://github.com/demianolmedo/nexos-os/issues/new?template=feature_request.yml).
- **Review the security model** in [SECURITY.md](SECURITY.md) and try to break it. Report vulnerabilities **privately** ([how](SECURITY.md#reporting-a-vulnerability)), never in a public issue.
- **Send a pull request** for fixes, tests and documentation.

## Before a pull request

1. For anything larger than a small fix, open an issue or a discussion first so we agree on the approach.
2. Read [ARCHITECTURE.md](ARCHITECTURE.md) to find where things live.
3. Add or update a test for what you change. Security-relevant changes also update the table in [SECURITY.md](SECURITY.md).
4. Run the tests ([TESTING.md](TESTING.md)); CI runs them again on your pull request.
5. Run `python3 publicar/control.py . --sin-historia`: no keys, passwords, personal data, IP addresses, local paths or emails in what you send.

## Conventions

- **Language:** the code, its comments, commit messages and the interface are in Spanish (the project is developed in Spanish). The main documents are in English with a Spanish version (`*.es.md`). Pull requests and issues are welcome in English or Spanish.
- **Spanish style:** neutral Latin American Spanish with *tú*.
- **Nix:** everything is declared in the flake; pin new inputs in `flake/flake.lock`.
- **Panel:** Node.js with TypeScript run directly (`node --test`), no npm dependencies. Processes are always started with an argument array, never through a shell.
- **Secrets:** never in the repository. The control and gitleaks run in CI.

## License

By contributing you agree that your contribution is licensed under the [Apache License 2.0](LICENSE), the same as the project. The NexOS and AgentesNexo names and marks are not licensed (see [NOTICE](NOTICE)).

## Code of conduct

This project follows the [Contributor Covenant](CODE_OF_CONDUCT.md). Be kind and constructive.
