> [!WARNING]
>
> **This fork is archived and no longer maintained.** It gets no further changes, releases or security fixes, and no image was ever published from it. For an actively developed File Browser, use [FileBrowser Quantum](https://github.com/gtsteffaniak/filebrowser) instead.

> [!NOTE]
>
> **This is a community-maintained fork of [File Browser](https://github.com/filebrowser/filebrowser).** It continues from v2.63.23, the last release of the original project, which was archived on 2026-09-01 and gets no further releases or fixes. Nothing here is published by that project, and its downloads, such as the `filebrowser/filebrowser` images on Docker Hub, do not have the changes made here. The fork lives at [github.com/werewolfboy13/filebrowser](https://github.com/werewolfboy13/filebrowser): its issues, its releases and its security reports belong there.

<p align="center">
  <img src="./branding/banner.png" width="550"/>
</p>

File Browser provides a file managing interface within a specified directory and it can be used to upload, delete, preview and edit your files. It is a **create-your-own-cloud**-kind of software where you can just install it on your server, direct it to a path and access your files through a nice web interface.

**Background:** [Goodbye File Browser, for Real This Time](https://hacdias.com/2026/07/28/filebrowser/), July 2026, by the author of the original project.

## Security

Report a vulnerability privately, as [SECURITY.md](SECURITY.md) describes, and not in a public issue. The [advisories of the original project](https://github.com/filebrowser/filebrowser/security/advisories) stay where they are: they describe that project's releases, and not everything in them still holds for this fork.

Two classes of issue are known and not fixed. [SECURITY.md](SECURITY.md#known-limitations) has these and the other known limitations:

- **Command execution, runner, and hooks.** The original project published many advisories about this feature, and it would need a full rewrite to be made safe. It is disabled by default; if you re-enable it with `--disableExec=false`, treat the ability to run commands as equivalent to shell access on the host. In this fork's Docker image it cannot work, because the image has nothing in it to run. Background: [#5199](https://github.com/filebrowser/filebrowser/issues/5199) of the original project.
- **Session and JWT handling.** Sessions are self-contained JWTs rather than server-side identifiers. Sessions are revoked on password, permission and scope changes; there is no server-side logout. Assume a leaked token is valid until it expires, or until the user's sessions are revoked in one of those ways. Background: [#5216](https://github.com/filebrowser/filebrowser/issues/5216) of the original project.

However you run File Browser:

- **Do not expose it directly to the internet.** Put it behind a reverse proxy that terminates TLS and performs its own authentication. [`compose.caddy.yaml`](compose.caddy.yaml) adds Caddy as that proxy, for the TLS part and not for the authentication: see [Reverse Proxy With Caddy](docs/deployment.md#reverse-proxy-with-caddy).
- **Keep the command runner disabled.** It is off by default, so leave it off. See [`docs/command-execution.md`](docs/command-execution.md).
- **Run it unprivileged, inside a container**, with only the directory you intend to serve mounted into it.

## Docker

A released version of this fork has its image on Docker Hub, as `werewolfboy13/filebrowser`, to be pulled with `docker pull werewolfboy13/filebrowser:<tag>` and without a login. There is no release yet, and anything newer than a release is built from the [Dockerfile](Dockerfile) in this repository, on [Docker Hardened Images](https://docs.docker.com/dhi/), which take a `docker login dhi.io` to pull:

```sh
docker login dhi.io
docker compose up --build
```

That builds the image, runs the tests of the client and the server in the build, and serves File Browser on `http://127.0.0.1:8000`. The password of the user `admin` is in the log of the first start (`docker compose logs`).

`docker compose up --build` builds on the base images that are already on the machine, and does not look for newer ones. To rebuild with their latest security patches, run `docker compose build --pull` first.

Or without Compose:

```sh
docker build --pull -t filebrowser:local .
docker run --stop-timeout 15 -v filebrowser_data:/srv -v filebrowser_database:/database -v filebrowser_config:/config -p 8080:80 filebrowser:local
```

What to know about the image:

- It holds the server and nothing else: no shell, no init system, no `PUID` and `PGID`. The server runs as the user 1000, or as the one that `--user` names, to whom every mount, volumes included, then has to belong already: see [User and Permissions](docs/installation.md#user-and-permissions).
- It needs no capability and no writable root filesystem, and [`compose.yaml`](compose.yaml) runs it that way.
- It is configured with `FB_` environment variables, such as `FB_PORT`, or with `/config/settings.json`, which the server creates on its first start.
- It checks its own health with `filebrowser health`. A health check from a Compose file that was written for the original image, with `/healthcheck.sh` or a shell command, has to go.
- The Command Runner cannot run anything in it.
- It can be built for `linux/amd64` and `linux/arm64` only.

[`docs/installation.md`](docs/installation.md#docker) has the details, and what changes for an installation that used the original image.

## Documentation

Documentation on how to install, configure, and build this project lives in [`docs`](docs) in this repository.

[CONTRIBUTING.md](CONTRIBUTING.md) documents how to build and develop it.

## Maintainer Notes: Releasing

The repository is public, with its issue tracker and private vulnerability reporting open, and it has the tags of the original project up to `v2.63.23`, which came with the fork. No version of the fork has been released from it yet. Its workflows run on one self-hosted runner and on no runner of GitHub, and they run nothing until that runner is set up: every job is skipped.

That holds for the workflow files since the commit `a9022817`. Older copies, at the original project's tags and at this fork's commits before that one, name GitHub's runners, and would still run there if someone who may push pushed a tag that points at one of them, moved a branch back to one, or ran an old run again. Steps 2 to 4 close most of that. They do not stop a new `v3` tag on one of the fork's own older commits, so tag with the release tasks only: they tag a new commit.

GitHub's own advice is that self-hosted runners should almost never be used for public repositories, because code from outside that gets to run on one can stay on it ([Hardening for self-hosted runners](https://docs.github.com/en/actions/reference/security/secure-use#hardening-for-self-hosted-runners)). This repository uses one all the same, and on a machine that also does other work, so step 1 is not optional, and step 5 says what that choice costs. [The Runner](CONTRIBUTING.md#the-runner) has the reasons.

This is what a release takes by hand, in the repository's settings on GitHub, on the runner's machine and on Docker Hub, in this order:

1. **Require approval for the workflow runs of all outside contributors, before there is a runner, and never give that approval** (Settings, Actions, General, "Approval for running fork pull request workflows from contributors": "Require approval for all external contributors"). With the workflow files as they are, a pull request from a fork runs nothing, so an approval can only ever run workflow code that the pull request has changed, and it would run on the runner. The other choices ask only first-time contributors for approval, and this repository came with the original project's history: its past authors may count as contributors here already.
2. **Require actions to be pinned to a full-length commit SHA** (the same page). The workflows here are pinned that way. The original project's workflows are not, so GitHub then refuses their actions if one of them is ever started.
3. **Add two rulesets** (Settings, Rules, Rulesets). One for tags, with nobody on its bypass list, that restricts creations, updates and deletions of `v0.*`, `v1.*` and `v2.*`: the original project's tags and the workflows at them then stay as they are, and no new tag is added to them. The release job refuses such a tag as well, and takes a v3 or later only, but a tag runs the workflow of the commit it points at, and that check is there only in the commits that have `fab52c4b` in their history: for a tag on one of those commits the ruleset is the second of two checks. The fork's other commits since `a9022817`, which are the ones before `fab52c4b` and a few that were made beside it and merged later, run on the same runner, with a release job that takes any version tag: for a `v2.63.24` on one of them it would publish the image and move `latest` to it. For a tag on those older commits the ruleset is the only safeguard, so it has to exist before the runner is registered in step 6. One for the branches `master` and `modernize` that blocks force pushes and restricts deletions: a branch then cannot be moved back to an older workflow. The owner of the repository can still change a ruleset. Once others may push, a rule that leaves the creation of `v*` tags to administrators keeps releasing with them: a tag is what releases.
4. **Delete the workflow runs from before `a9022817`, or never run them again** (Actions, then the menu of each run): those of 2026-11-18 and 2026-11-19. A run can be run again for 30 days, and it then uses the workflow file of its commit, so these would go to GitHub's runners.
5. **Decide where the runner goes, and know what a shared machine costs.** The safe choice is a machine or a virtual machine of its own, not one that also runs the deploys of another repository, and ideally runners that take one job and are then thrown away. This fork's runner is not that: its owner has put it on a machine that also does other work, knowingly and against the advice above, and that cuts both ways. Every job has Docker, and with it root on that machine, the runner keeps its disk from one job to the next, and the jobs run the code of the project's dependencies: what gets to run in a job reaches everything else on the machine. And whatever else runs there as root, or as the runner's account, can change what the runner publishes: the binaries of a release are built on the machine itself, and the image by its Docker daemon, so a release is only as trustworthy as everything else on that machine. On a shared machine: an operating system user of its own for this runner, with rootless Docker, and with its socket in `DOCKER_HOST` in the runner's environment, which narrows the first risk and not the second. [The Runner](CONTRIBUTING.md#the-runner) says more about both, and lists what the machine needs.
6. **Register the runner for this repository, with the labels `self-hosted`, which it gets by default, and `dal-1`, and only then set the repository variable `BUILD_RUNNER` to `dal-1`** (Settings, Actions, Runners, then Settings, Secrets and variables, Actions, Variables). Keep to this order: with the variable set and no runner that has the label, the jobs wait for one instead of being skipped.
7. **Push a commit, and check that its jobs ran on the runner**: the log of each job names the runner under "Set up job". The "Build Docker image" job is green in a few seconds, with a notice that the image was not built, because the secrets of the next step are not there yet.
8. **Set the repository variable `IMAGE_NAME`** to `werewolfboy13/filebrowser`, **add the secrets `DOCKERHUB_USERNAME` and `DOCKERHUB_TOKEN`, and push again.** The secrets are a Docker Hub account and a personal access token of it with the permission "Read & Write", not "Read, Write, Delete". Docker Hub does not limit such a token to one repository: it may push to every repository of the account. The release job pushes the image with them, and the same two are the login to `dhi.io`, where the base images come from, in the release job and in the "Build Docker image" job. So the token that may write is on the runner for every push and every pull request that is built, where one that may only read would do, and as a secret of the repository it can be read by a workflow on any branch, which means by everyone who may push: a ruleset for tags does not protect it. That is acceptable for as long as the owner is the only one who may push. Before anyone else may: give the logins to `dhi.io` a token of their own that may only read (whether Docker Hub's "Read-only" permission is enough for `dhi.io` has not been tried), move the token that may write into an environment (Settings, Environments) that only `v*` tags may use, and change the workflow to match, with other names for the secrets of the `dhi.io` logins and the environment named in the release job. Images are published to Docker Hub and to no other registry, and the release job refuses a name anywhere else. Without the variable, a tag releases nothing. Without the secrets, the release job fails at its login, before it has pushed anything. Neither the variables nor the secrets start a run by themselves: the next push does. Get one green "Build Docker image" job on `master` or `modernize` in which the build step of that name ran, before pushing the first tag: the Dockerfile has not been built on the runner yet.
9. **Tag `v3.0.0-rc.1` first**, with `task release:rc VERSION=3.0.0`: [CONTRIBUTING.md](CONTRIBUTING.md#release) has the procedure. The release job has never run, and for a prerelease it moves neither `latest` nor the major tag of the image. Until there is a tag of the fork's own, a build calls itself by the original project's last tag and what came after it, such as `2.63.23-214-g57dab95d`.
10. **Check that the image is public after the first push.** The repository `werewolfboy13/filebrowser` on Docker Hub is meant to be public, so that everyone can pull the image without a login. Look at its visibility there once (the repository's Settings on Docker Hub), and pull the image after a `docker logout`.
11. **After the first release, remove what it makes untrue:** the sentences that say there is no release yet, here under [Docker](#docker), twice in [`docs/installation.md`](docs/installation.md) and under the table in [SECURITY.md](SECURITY.md).

Pushes are built and tested on the branches `master` and `modernize`, and so is every pull request that the owner, a member or a collaborator of this repository opens from one of its branches. A pull request from a fork runs nothing, and neither does one that an app or a bot opens: [Continuous Integration](CONTRIBUTING.md#continuous-integration) says what its author can check instead. Another branch to build on has to be added to [`.github/workflows/ci.yaml`](.github/workflows/ci.yaml), in `on.push.branches` and in the condition of the `docker` job.

## License

[Apache License 2.0](LICENSE) © File Browser Contributors
