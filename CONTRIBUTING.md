# Building File Browser

This is a community-maintained fork of File Browser, at [github.com/werewolfboy13/filebrowser](https://github.com/werewolfboy13/filebrowser). The original project, [github.com/filebrowser/filebrowser](https://github.com/filebrowser/filebrowser), was archived on 2026-09-01 and takes no changes. Issues and pull requests for this fork belong in the fork's repository, and a vulnerability is reported as [SECURITY.md](SECURITY.md) describes.

## Project Structure

The backend side of the application is written in [Go](https://golang.org/), while the frontend (located on a subdirectory of the same name) is written in [Vue.js](https://vuejs.org/). Due to the tight coupling required by some features, basic knowledge of both Go and Vue.js is recommended.

* Learn Go: [https://github.com/golang/go/wiki/Learn](https://github.com/golang/go/wiki/Learn)
* Learn Vue.js: [https://vuejs.org/guide/introduction.html](https://vuejs.org/guide/introduction.html)

To build the fork, clone the fork's repository, not the original one, which does not have the changes made here:

```bash
git clone https://github.com/werewolfboy13/filebrowser
```

The Go module is `github.com/werewolfboy13/filebrowser/v3`.

`go install github.com/werewolfboy13/filebrowser/v3@latest` is not a way to install File Browser. It builds the server only: the web client is not in the repository, it is built from [`frontend`](frontend) and embedded in the binary by `task build` and by the Dockerfile. A binary from `go install` answers every page with `404 Not Found`, serves only the API, and calls itself `v(untracked)/(unknown)`. `@latest` is the newest release, or the newest release candidate for as long as there is no release. Before the fork's first v3 tag it is the tip of the default branch: the tags that came with the fork, up to `v2.63.23`, are the original project's and belong to its module path.

We use [Taskfile](https://taskfile.dev/) to manage the different processes (building, releasing, etc) automatically.

## Build

You can fully build the project in order to produce a binary by running:

```bash
task build
```

## Development

For development, there are a few things to have in mind.

### Frontend

We use [Node.js](https://nodejs.org/en/) on the frontend to manage the build process. Prepare the frontend environment:

```bash
# From the root of the repo, go to frontend/
cd frontend

# Install the dependencies
pnpm install
```

If you just want to develop the backend, you can create a static build of the frontend:

```bash
pnpm run build
```

If you want to develop the frontend, start a development server which watches for changes:

```bash
pnpm run dev
```

Please note that you need to access File Browser's interface through the development server of the frontend.

### Backend

First prepare the backend environment by downloading all required dependencies:

```bash
go mod download
```

You can now build or run File Browser as any other Go project:

```bash
# Build
go build

# Run
go run .
```

## Documentation

Documentation lives in [`docs`](docs) as plain Markdown and is no longer built into a site. The command line reference in [`docs/cli`](docs/cli) is generated from the commands themselves:

```bash
task docs:cli:generate
```

## Continuous Integration

The workflows in [`.github/workflows`](.github/workflows) lint, test and build every push to `master` and `modernize`, and pull requests from a branch of this repository, whose title they check as well. They run on one self-hosted runner, and only for a push, or for a pull request that the repository's owner, a member or a collaborator opened from one of its branches. A pull request that an app or a bot opened, such as Dependabot, runs nothing.

**A pull request from a fork runs nothing.** It gets no result from the workflows until a maintainer has read it, pushed its branch to this repository and opened a pull request from there, so check it yourself before you open it:

```bash
# The server, as the Lint Backend and Test jobs do. The linter is golangci-lint v2.15.0.
golangci-lint run
go test --race ./...

# The web client, as the Lint Frontend and Test Frontend jobs do.
cd frontend
pnpm install --frozen-lockfile
pnpm run lint
pnpm run test
cd ..

# The whole build, as the Build job does.
task build

# The image, as the Build Docker image job does. It needs Docker, and a login to dhi.io with a
# Docker Hub account (`docker login dhi.io`): the base images are Docker Hardened Images. It
# runs the tests of the server and the web client in the build, but neither linter.
task build:docker
```

The title of a pull request follows [Conventional Commits](https://www.conventionalcommits.org), as in `fix: keep the session after a rename`.

### The Runner

This part is for maintainers. Every job of both workflows runs on the self-hosted runner whose label is in the repository variable `BUILD_RUNNER`, and on no runner of GitHub. While the variable is not set, every job is skipped. That holds for the workflow files since the commit `a9022817`: the [README](README.md#maintainer-notes-releasing) says what the older copies in the repository's history would still do, and lists the settings and the steps that set the runner up, in order.

A job also runs only for a push, or for a pull request from a branch of this repository that the repository's owner, a member or a collaborator opened. What counts is who opened the pull request, not who pushed to its branch since. The title of a pull request is checked by the copy of [`lint-pr.yaml`](.github/workflows/lint-pr.yaml) on the default branch, whichever branch the pull request is for.

**The conditions do not protect the runner by themselves.** They are in the workflow files, and a pull request from a fork runs the workflow files as it has changed them. What keeps such a pull request off the runner is the repository's setting that a maintainer approves the workflow runs of all outside contributors (Settings, Actions, General, "Approval for running fork pull request workflows from contributors": "Require approval for all external contributors"), together with never giving that approval: with the workflow files as they are, a pull request from a fork runs nothing, so an approval can only ever run workflow code that the pull request has changed.

That setting covers [`ci.yaml`](.github/workflows/ci.yaml) only. `lint-pr.yaml` starts on `pull_request_target`, which GitHub runs without asking for an approval, whatever that setting says, and always from the copy of the file on the default branch. For that workflow the condition in the copy on `master` is the only gate. A change to it that loosens the condition would put pull requests from forks on the runner with no approval at all, and with a token that may write to pull requests. A change that adds a checkout of the pull request's code would not do that by itself, as the condition still skips a pull request from a fork, but it brings that code into a job that holds that token, where a later step may run it. Review every change to that file with both in mind.

Read a contributor's changes before pushing their branch to this repository too: there its jobs run on the runner, with the Docker Hub token.

**Nor does the runner protect the machine it is on.** GitHub's own advice is that self-hosted runners should almost never be used for public repositories ([Hardening for self-hosted runners](https://docs.github.com/en/actions/reference/security/secure-use#hardening-for-self-hosted-runners)). Every job here has Docker, and with it root on the machine. The runner keeps its disk from one job to the next. And the jobs run the code of the project's dependencies: the linters, the test runners and the build tools, and what those depend on. So whatever gets to run in one job, through a dependency or a wrong approval, can stay for the jobs after it, and reaches everything else on the machine.

**The machine does not protect the releases either.** The risk runs the other way as well: whatever else runs on that machine as root, or as the runner's account, can change what this runner publishes. GoReleaser builds the binaries of a release on the machine itself, with the Go toolchain, the module cache and the build cache that stay there between jobs. The image is built in a builder that runs as a privileged container of the machine's Docker daemon. And the Docker Hub token is on the machine while a Docker job or the release job runs. So a release of this fork, its binaries and its images under `werewolfboy13/filebrowser`, is only as trustworthy as everything else on the machine of its runner.

The safe setup is a machine or a virtual machine of its own for this repository's runner, not one that also runs the deploys of another repository, and ideally runners that take one job and are then thrown away. This fork's runner is not set up that way: its owner has put it on a machine that also does other work. That is a trade-off the owner has taken knowingly, not a recommendation. It saves a machine, and it costs both of the above: a job of this repository can reach the other work, and the other work can reach what this repository releases. On a shared machine, give this runner an operating system user of its own that nothing else uses, with rootless Docker and its socket in `DOCKER_HOST` (see the list below), so that a job has no root on the machine, and keep whatever else takes code from outside off it. That narrows the first risk. It does nothing against the machine's root, or against anything else that gets to run as the runner's user. Whether the release job can register its emulator under rootless Docker has not been tried: where it cannot, an administrator installs the emulator on the machine, and the "Set up QEMU" step is taken out.

The runner needs:

- **Linux**, and the GitHub Actions runner in a current version: the actions run on Node.js 24, which comes with it. The jobs were written for x86-64. It is registered for this repository, with the label `self-hosted`, which it gets by default, and with the label that `BUILD_RUNNER` names.
- **`bash`, `git`, `tar`, `gzip` and `find`.**
- **A C compiler and the headers of the C library**, such as the `gcc` and `libc6-dev` packages: `go test --race` needs them.
- **Docker, which the runner's account may use**, through the default socket or the one in `DOCKER_HOST`. The jobs keep Docker's settings in a directory of their own, which the runner empties, so that no login stays in `~/.docker/config.json`. They start that directory with settings that keep Docker from handing a login to a credential helper of the runner's account instead, such as `docker-credential-pass` or `docker-credential-secretservice`, whose store the runner does not empty. A Docker context chosen in `~/.docker/config.json` is not seen, and Buildx has to be installed for every user, as the `docker-buildx-plugin` package does, not only in `~/.docker/cli-plugins`. Rootless Docker is reached through such a context: its setup tool creates one called `rootless` and selects it in that file. So a runner that uses rootless Docker needs the socket in `DOCKER_HOST`, in the runner's own environment, such as a line `DOCKER_HOST=unix:///run/user/<uid>/docker.sock` in the `.env` file of the runner's directory, with the number of the runner's user for `<uid>`, and a restart of the runner after it. Without it the jobs go to the machine's default socket, the Docker that runs as root, or find no Docker at all. This has not been tried here either.
- **Permission to start privileged containers.** Buildx's builder is one. The release job builds the image for `linux/amd64` and `linux/arm64`, and registers the QEMU emulator for `arm64`, the platform that is not the runner's own, with the kernel, from another one. The workflow pins the images of both to a digest. The emulator is registered for the whole machine, not for the job, and stays registered until the machine restarts: from the first release job on, every `arm64` binary that any account or container on that machine starts runs through it, which matters on a machine that does other work.
- **Access to the internet**: GitHub, Docker Hub, `dhi.io`, the Go module proxy, the npm registry, and the places that Go and Node.js are downloaded from.

Go, Node.js, pnpm, Task, golangci-lint and GoReleaser do not have to be installed: the jobs fetch the versions they need.

What an account that may use Docker can do on a machine, a job can do: treat the runner's account as one with root. The jobs leave no login behind, and remove the Buildx builder they start, which is named `filebrowser-ci-` and the number of the run. The release job does leave its `arm64` emulator registered with the kernel, as said above.

A job that is killed, by a crash of the runner or a restart of the machine during a build, does not get to remove its builder. The runner then empties the directory that Buildx knew the builder from, so `docker buildx ls` no longer lists it and `docker buildx rm` cannot remove it, while its container, which is privileged, keeps running, with its cache in a volume. Look for both after a job was killed, and while no job runs, since the builder of a running job has such a name too:

```bash
docker ps -a --filter name=buildx_buildkit_filebrowser-ci-
docker rm -f <name>
docker volume ls --filter name=buildx_buildkit_filebrowser-ci-
docker volume rm <name>
```

The jobs keep what makes the next job faster, in the runner's directories and in the home directory of its account: the versions of Go and Node.js, the Go modules and the build cache, the pnpm store, the linter's cache, and the images of BuildKit and of the emulators. These grow with every new version, so clear them from time to time.

The log of every run is public. It shows the name of the runner, the host name of the machine and the paths of the runner's directories. In the jobs that build the image it also shows what `docker version` and `docker info` say about the machine's Docker daemon, such as its version, how many containers and images it has, its registry mirrors and its proxy settings: the Docker actions print that, and have no setting to leave it out. The record of the build that they would attach to every run, and their summary of it, are turned off in the workflow.

## Release

A version is released by pushing its tag. The release job in [`.github/workflows/ci.yaml`](.github/workflows/ci.yaml) then builds the binaries and puts them on the fork's [releases page](https://github.com/werewolfboy13/filebrowser/releases), and builds the Docker image and pushes it to Docker Hub, under the name in the repository variable `IMAGE_NAME`, which is `werewolfboy13/filebrowser`. Without that variable the job publishes nothing, and like every job it runs on the self-hosted runner only: see [The Runner](#the-runner). The [README](README.md#maintainer-notes-releasing) lists what has to be set up in the repository first.

The tag is made with Task, which runs [commit-and-tag-version](https://github.com/absolute-version/commit-and-tag-version) 13.3.0. It needs Go and pnpm. Only the tool itself is pinned: `pnpm dlx` fetches it without a lockfile, and it names most of what it depends on by a range, so every run takes the newest versions of those packages that fit, on the machine that holds the signing key. The release job does not use the tool. Run it on the branch that is released, with everything committed:

```bash
# A release candidate. The first one of a version names the version: this tags v3.0.0-rc.1.
task release:rc VERSION=3.0.0

# Every further candidate of that version: v3.0.0-rc.2, and so on.
task release:rc

# The release itself: v3.0.0.
task release
```

An exported `VERSION` or `FLAGS` environment variable is picked up by these tasks as if it had been given to them, `VERSION` by `task release:rc` and `FLAGS` by `task release`, so unset them first.

Each of these:

1. generates the command line reference in [`docs/cli`](docs/cli) again, and commits it if it changed;
2. shows what it is about to do, without doing it: the new section of [`CHANGELOG.md`](CHANGELOG.md) and the tag;
3. asks `Do you wish to proceed?`;
4. writes the section to `CHANGELOG.md`, commits it as `chore(release): 3.0.0-rc.1`, and tags that commit `v3.0.0-rc.1`.

The tag and its commit are signed, so Git has to be able to sign where the task runs: with a GPG key, which takes `gpg` and a key for the committer's address or the one named in `user.signingkey`, or with an SSH key, which takes `gpg.format` set to `ssh` and `user.signingkey` set to the public key's file. To release unsigned instead, set `SIGN` to `''` at the top of [`Taskfile.yml`](Taskfile.yml), the one place that decides it. The task checks for Go, pnpm and a working signature before it writes anything, and it does not run while `CHANGELOG.md` has changes that are not committed, which a run that failed at its commit leaves behind: `git restore --staged --worktree CHANGELOG.md` undoes them. Nor does it run when the last commit is a release commit without a tag, which a run that failed at its tag leaves behind: tag that commit by hand, as the task's message shows, or take it back with `git reset --keep HEAD~1`. If Git then says that a file is not up to date, which happens when the task ran in a container and the command is typed outside it, run `git status` and repeat the command.

The tool reads the tags and the commits from `git log`, which the maintainer's own Git settings change. The tasks run it with two of them fixed, `log.showSignature` off and `format.pretty` at Git's default, so neither changes the version or the changelog: with the first one set, a signed `feat:` commit would not be read as one, and with a format of one's own that leaves the tags out, the tool would find no tag at all. A third one, `log.excludeDecoration`, cannot be overruled that way, so the tasks do not run while it, or anything else, hides a version tag of the branch from the tool: take the setting out for the release. All of this needs Git 2.31 or later, and the tasks refuse to run with an older one.

Nothing is pushed. To publish, push the branch and the tag to the fork, for example `git push --follow-tags origin master` where `origin` is the fork. In a checkout where `origin` is the archived original project, name the fork's remote instead, as in `git push --follow-tags fork master`: the command that the tool prints at its end always says `origin`.

What decides the version:

- **The fork's first tag is `v3.0.0-rc.1`**, made with `task release:rc VERSION=3.0.0`. `task release` refuses to run for as long as the last version tag is one of the original project's: the commits since `v2.63.23` hold a breaking change, so it would tag `v3.0.0` at once, a full release, for which the release job moves the image tags `latest` and `v3`. It also refuses in a clone that has no tags, where it would tag `v2.0.0`: fetch the tags first, with `git fetch --tags`, or in a shallow clone with `git fetch --tags --unshallow`, which also fetches the commits that the tags are on. And it refuses after a tag that starts with a `v` and is not a version to the tool, such as `v3.0.0-rc.01` or a moving `v3`: the tool would pass over that tag and go on from the one before it.
- **`task release:rc VERSION=x.y.z`** tags `vx.y.z-rc.1`. It refuses a `VERSION` that is not three numbers, one before `3.0.0`, and one whose first candidate exists.
- **`task release:rc`** without `VERSION` tags the candidate after the last one, and refuses when the last version tag is not a candidate of a v3 or later: the tool would number the first candidate of a version `rc.0`.
- **`task release`** after candidates tags their version without the suffix. Otherwise the version follows from the [Conventional Commits](https://www.conventionalcommits.org) since the last release: `v3.0.1` after fixes only, `v3.1.0` after a `feat`, `v4.0.0` after a breaking change (`feat!:`, or a `BREAKING CHANGE:` footer).
- The section of a release in the changelog lists every change since the release before it, the ones that its candidates listed included. The section of a candidate lists the changes since the tag before it.

The links in a new section of the changelog, to commits, comparisons and issues, go to the fork whatever the remotes of the clone are called and wherever they point: [`.versionrc`](.versionrc) sets them. (A clone without a remote called `origin` gets no links to commits, only their hashes.) A `#123` in a commit message becomes a link to issue 123 of the fork, and so does `filebrowser/filebrowser#123`. To refer to an issue of the original project, write its address in full.

The release job only takes a tag that is a version of this fork, a v3 or later: `v`, three numbers without leading zeros, the first of them 3 or more, and for a prerelease a hyphen and its name, in which a number has no leading zero either, such as `v3.0.0` or `v3.0.0-rc.1`. The versions before v3 are the original project's: the job refuses a tag such as `v2.63.24` or `v1.0.0` before it builds anything, so it publishes nothing for one and does not move `latest`, and the release tasks hold to the same rule. A tag runs the release job of the commit it points at, though, and the job has this rule only in the commits that have `fab52c4b` in their history. The fork's other commits since `a9022817`, which are the ones before it and a few that were made beside it and merged later, have a release job that takes any version tag, so for a `v0`, `v1` or `v2` tag that points at one of them the tag ruleset of the [README](README.md#maintainer-notes-releasing)'s step 3 is the only safeguard: it has to exist before the runner is registered. For a prerelease it pushes the image under that one tag and marks the GitHub release as a prerelease. For a full release it also moves the image tags `v3` and `latest`.

It moves them without looking at what they point to. **Never run the run of an older release again once a newer one is out**, which GitHub allows for 30 days, and do not tag a version below the newest release, such as a `v3.0.1` after `v3.1.0`: either moves `latest` and `v3` back to the older version. The image is pushed before GoReleaser runs, so a run that is started again does this even though GoReleaser then fails on the release that exists already. If it happened, put the tags back on the newest release, as in `docker buildx imagetools create -t werewolfboy13/filebrowser:latest -t werewolfboy13/filebrowser:v3 werewolfboy13/filebrowser:v3.1.0`.

## Translations

The Transifex integration stopped on 2026-09-01 and translations submitted there no longer reach this repository. Locale files live in [`frontend/src/i18n`](frontend/src/i18n) and can be edited directly.

## Authentication Provider

To build a new authentication provider, you need to implement the [Auther interface](auth/auth.go), whose method will be called on the login page after the user has submitted their login data.

```go
// Auther is the authentication interface.
type Auther interface {
    // Auth is called to authenticate a request.
    Auth(r *http.Request, s *users.Storage, root string) (*users.User, error)
}
```

After implementing the interface you should:

1. Add it to [`auth` directory](auth).
2. Add it to the [configuration parser](cmd/config.go) for the CLI.
3. Add it to the [`authBackend.Get`](storage/bolt/auth.go).

If you need to add more flags, please update the function `addConfigFlags`.

