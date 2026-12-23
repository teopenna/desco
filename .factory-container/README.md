# Factory container

Runs [Karkhana](https://github.com/cbeeswax/karkhana) on this repository, one issue at a time, with these limits:

| Limit | How |
|---|---|
| Files | Works on its own clone in a Docker volume. Your checkout and home folder are not mounted. |
| Privileges | Not root, no capabilities, read-only image. |
| Network | No direct route out. A proxy allows only the hosts in `egress/allowed-domains.txt`. |
| GitHub | The short-lived App token for this repository. `main` needs your approval. |
| Spending | Caps per job, day and month in `factory/factory.config.json`. |

The existing dev containers are not changed.

## What it does not protect

- **Agents can read the token.** They run as the same user as the factory. Claude Code rules deny the obvious ways
  (`gh`, `git push`, reading the file), but code an agent writes and runs could still read it. The real limits are
  the App's permissions and the ruleset on `main`. `run.sh check` tests the repository list and the approval rule.
- **They can read the Claude sign-in** in the container's volume, too.
- **GitHub is reachable**, so it is also a way to send data out.

So put no secrets in this repository, read an issue before you label it, and stay nearby during the pilot.

## Set up, once

You need Docker 28 or newer.

1. Check the App's repository permissions: Contents, Issues and Pull requests read and write; Checks, Commit statuses
   and Metadata read. Leave **Workflows** and **Administration** off, and install it on this repository only.
2. Install Karkhana. This needs no token and shows you the files it adds:

   ```bash
   ./.factory-container/install-karkhana.sh
   ```

3. Create the labels with your own account:

   ```bash
   for l in factory factory:triage factory:running factory:needs-human; do gh label create "$l"; done
   ```

4. Review, commit and merge everything to `main`. The container clones `main`, so it has no factory before that.
5. Start the token loop on the host (`mint-agent-token.sh claude --loop`), then:

   ```bash
   cd .factory-container
   ./run.sh up
   ./run.sh check    # every line must say ok
   ./run.sh login    # type /login, sign in, then exit
   ```

## Use

1. Label an issue `factory`.
2. `./run.sh issue <n>`. The run ends when the job needs you.
3. Answer on the issue with a comment such as `/factory approve`, then run the same command again.
4. Read the pull request and merge it yourself.

Only the repository owner's comments count. If something fails for a missing host, `./run.sh net` shows it as `DENIED`:
add the name to `egress/allowed-domains.txt` and run `./run.sh up`.
