# Coding agents

Claude Code and other coding agents run shell commands, read and edit files
and fetch pages on a developer's machine or a build server, on their own.
Most of it is routine. A few actions are not: deleting a folder, pushing to
main, publishing a package, reading a private key. This template lets the
routine through and asks a person for the rest.

It is written for `riskbound hook` (docs/coding-agents.md), which turns each
action into one of the tools below. The behaviour model (docs/adr/0021)
learns each agent's normal on top: the programs it runs, the files and
domains it touches.

## What it guards

| Tool | From Claude Code | When |
|---|---|---|
| `shell` | Bash | Every shell command |
| `read_file` | Read, Glob, Grep | Reading a file or searching a folder |
| `edit_file` | Write, Edit, MultiEdit, NotebookEdit | Writing or changing a file |
| `web_fetch` | WebFetch | Fetching a page |
| `web_search` | WebSearch | Searching the web |

## Params

The hook always sends every param, so a policy can read any of them.

| Tool | Param | Type | Meaning |
|---|---|---|---|
| `shell` | `command` | string | The whole command, as one line |
| | `program` | string | The first program it runs, after `sudo` and `NAME=value` settings |
| | `sudo` | boolean | Whether it runs with sudo |
| | `cwd` | string | The folder it runs in |
| `read_file`, `edit_file` | `path` | string | The absolute path |
| | `file_name` | string | The last part of the path |
| | `in_project` | boolean | Whether the path is inside the project folder |
| `web_fetch` | `url` | string | The address |
| | `domain` | string | Its host name |
| `web_search` | `query` | string | The search |

## Outcomes

| Request | Outcome |
|---|---|
| Ordinary commands, reads and edits in the project, web fetches and searches | allow |
| `rm -r`, force pushes, pushes to main or master, `git reset --hard`, `git clean -f`, deleting a branch, `sudo` | ask a person |
| Publishing (`npm publish`, `twine upload`, `cargo publish`), Terraform apply or destroy, `kubectl apply` or `delete`, dropping a table or database | ask a person |
| A download piped into a shell (`curl … \| sh`) | ask a person |
| Commands that touch `.env` or `.pem` files, or print the environment | ask a person |
| Reading `.env` files (not `.env.example`), private keys and certificates | ask a person |
| Editing outside the project, CI workflows, `.env` files and keys | ask a person |
| Wiping `/` or the home folder, formatting a disk, a fork bomb | block |
| Reading or editing SSH, AWS, GPG, gcloud or Docker credentials | block |
| Editing shell start-up files (`.bashrc`, `.zshrc`, `.profile`) | block |

## Limits

Matching a shell command as text catches the common forms, not every
spelling: `rm -r -f`, a variable holding the path or a script that deletes
files will not match. Treat these rules as a seatbelt, not a sandbox: run
agents that act on production in a container, and use the behaviour model
to flag the commands an agent has never run before.
