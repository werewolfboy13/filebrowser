## Reverse Proxy With Caddy

File Browser should not be reachable from the internet as it is: it needs a reverse proxy with TLS in front of it. [`compose.caddy.yaml`](../compose.caddy.yaml) adds one to [`compose.yaml`](../compose.yaml): [Caddy](https://caddyserver.com), from a [Docker Hardened Image](https://docs.docker.com/dhi/), configured by [`docker/caddy/Caddyfile`](../docker/caddy/Caddyfile).

```sh
docker login dhi.io
docker compose -f compose.yaml -f compose.caddy.yaml up --build -d
```

With the two files together:

- Caddy answers on ports 80 and 443 of the machine. It gets a certificate for the site, renews it, and redirects HTTP to HTTPS.
- File Browser is no longer published on port 8000. It is on a Docker network without a way out, where Caddy is the only other container.
- Caddy runs like File Browser does: as a regular user, without capabilities, on a read-only root filesystem. It writes to one volume, `filebrowser_caddy_data`, which holds the certificates and their keys.
- Caddy's administration API is off.

Every `docker compose` command for this installation needs both `-f` options, `logs` and `down` included. To leave them out, put `COMPOSE_FILE=compose.yaml:compose.caddy.yaml` into the `.env` file (on Windows with a semicolon between the two names). Taking back the published port takes Docker Compose 2.18.0 or later, the first version that knows the `!reset` tag.

### What You Have to Provide

For a site on the internet:

- **A name in the DNS** that leads to the machine, such as `files.example.com`. Put it into a `.env` file next to the Compose files: `CADDY_SITE_ADDRESS=files.example.com`.
- **Ports 80 and 443 of the machine, reachable from the internet.** Caddy gets the certificate from [Let's Encrypt](https://letsencrypt.org), which checks the name by connecting to it on one of these ports.

Nothing else: Caddy creates its account at Let's Encrypt and the certificate at the first start, which takes a few seconds, and `docker compose logs caddy` says what went wrong when it does not. Keep the volume `filebrowser_caddy_data`. Without it Caddy asks for a new certificate at every start, and Let's Encrypt only gives so many for one name in a week.

The settings, all of them optional, in the environment or in the `.env` file:

| Variable | Default | What it is |
| --- | --- | --- |
| `CADDY_SITE_ADDRESS` | `localhost` | The name of the site. Several names, separated by a comma and a space, get a certificate each. |
| `CADDY_HTTP_PORT` | `80` | The port of the machine for HTTP. With an address in front, such as `127.0.0.1:8080`, Caddy is published on that address only. |
| `CADDY_HTTPS_PORT` | `443` | The same for HTTPS. |
| `FB_BASE_URL` | empty | The path File Browser is served under, such as `/files`: see [Under a Path](#under-a-path). |

`FILEBROWSER_PORT` has no use with `compose.caddy.yaml`. `FILEBROWSER_IMAGE`, `VERSION` and `GIT_SHA` work as without it.

Other ports than 80 and 443 are for trying it out, or for a machine where something else passes these two ports on. Caddy does not know which ports are published: it redirects HTTP to HTTPS on port 443 whatever `CADDY_HTTPS_PORT` says, and Let's Encrypt only connects to ports 80 and 443.

A change to the `.env` file takes `docker compose -f compose.yaml -f compose.caddy.yaml up -d` to apply, and a change to the Caddyfile takes `docker compose -f compose.yaml -f compose.caddy.yaml restart caddy`. Caddy cannot load a new configuration while it runs, because that goes through the administration API. A restart gives the transfers in progress 8 seconds to finish and cuts off the rest.

### On a Local Network or on localhost

Without `CADDY_SITE_ADDRESS` the site is `https://localhost`. Caddy cannot get a public certificate for a name that is not public, so it signs one itself, with a certificate authority that it creates at its first start. It does that for `localhost`, for an IP address, and for names that end in `.localhost`, `.local`, `.internal` or `.home.arpa`:

```sh
CADDY_SITE_ADDRESS=files.home.arpa
```

Any other name that the internet does not know, such as `files.lan`, needs the line `tls internal` in the Caddyfile, where a comment shows the place. Without it Caddy asks Let's Encrypt, which cannot reach the name.

The name has to lead to the machine for the devices that use it, through the DNS of the network or their hosts files, and it has to be the name people type: Caddy answers for the names in `CADDY_SITE_ADDRESS` and for no other.

Browsers do not know Caddy's authority and warn about its certificates until they are given the authority's certificate. Copy it out of the container, and import it as a trusted authority on each device that uses the site:

```sh
docker compose -f compose.yaml -f compose.caddy.yaml cp caddy:/data/caddy/pki/authorities/local/root.crt ~/caddy-root.crt
```

Whoever has the volume `filebrowser_caddy_data` has the key of that authority, and can sign a certificate for any name that those devices then accept. Removing the volume makes a new authority, whose certificate has to be imported again.

To try it on the machine itself, without taking ports 80 and 443:

```sh
CADDY_HTTP_PORT=127.0.0.1:8080 CADDY_HTTPS_PORT=127.0.0.1:8443 docker compose -f compose.yaml -f compose.caddy.yaml up --build -d
docker compose -f compose.yaml -f compose.caddy.yaml cp caddy:/data/caddy/pki/authorities/local/root.crt ~/caddy-root.crt
curl --cacert ~/caddy-root.crt https://localhost:8443/health
```

### Under a Path

To serve File Browser as `https://files.example.com/files/` instead of at the root of the site, set the path in the `.env` file:

```sh
FB_BASE_URL=/files
```

The path starts with a slash. One at the end makes no difference: `/files/` is the same as `/files`. Without the slash in front (`files`), File Browser fails its own health check, and Compose does not start Caddy.

`compose.caddy.yaml` gives the path to File Browser, which then makes its links with it in front. Caddy does not have to know it: it passes the path on as it is, and its health check asks File Browser for `/health`, which File Browser answers without the path in front as well.

File Browser does not refuse a request that comes without the path, and Caddy passes on every request, so the rest of the site shows File Browser as well. To keep it to its path, or to serve something else on the same name next to it, the Caddyfile has to say which requests go where. A comment at its end shows how. Whatever else is served on the same name can read File Browser's session, because a browser keeps it for the name and not for the path: serve only what you trust there, or give File Browser a name of its own.

### The Address of the Client

File Browser slows down repeated failed logins by user and by the address of the client. It has no setting for which proxy to trust: when a connection comes from a private address, as Caddy's does, it takes the last entry of the `X-Forwarded-For` header for the address of the client. The address in its log, which the [Fail2ban](#fail2ban) filter below reads, comes from `X-Forwarded-For` and `X-Real-IP`.

The Caddyfile sets both headers to the one address that the connection to Caddy came from. Whatever a client sends in them is dropped, so a client can neither take another address for every guess nor make its attempts count against someone else. And since Caddy is the only other container on File Browser's network, no other container can reach File Browser with headers of its own making. That changes with [`compose.redis.yaml`](../compose.redis.yaml): see [What It Does Not Do](#what-it-does-not-do).

That address is only as good as what Docker gives to Caddy:

- **Docker Engine on Linux**, set up as usual, passes on the address of the client. That is for clients that come over IPv4. For IPv6 it has not been tested, and it probably does not hold: the networks of these Compose files are IPv4 only, and for such a network [Docker's documentation](https://docs.docker.com/engine/network/port-publishing/) says that a port on the machine's IPv6 addresses leads to the container's IPv4 address, which is the work of Docker's own proxy. Caddy would then see one address of Docker's for every IPv6 client, with the consequence that the next point describes, until IPv6 is set up for the Docker network (`enable_ipv6`). To find out, do the test of the next point from a client that comes over IPv6.
- **Docker Desktop**, and rootless Docker as it is set up by default, connect to the container themselves, as do other setups in which Docker's own proxy carries the connection. Caddy then sees one address of Docker's for every client, and so does File Browser: a wrong password counts against everyone who logs in as that user, wherever they are. To find out, log in with a wrong password and read the address in `docker compose logs filebrowser`.
- **With another proxy or a CDN in front of Caddy**, Caddy sees that proxy's address. Name its addresses as `trusted_proxies` in the Caddyfile, with `trusted_proxies_strict`, where a comment shows the two lines. Caddy then takes the client's address from what that proxy says, and passes it on.
- **The machine that runs Docker** can connect to the container of File Browser directly, at its address on the Docker network, past Caddy. Docker gives that machine an address on every network, the ones without a way out included. A program on the machine, or a container that uses the machine's network (`network_mode: host`), can send any header that way, and File Browser takes the address of the client from it. On Linux that is open to everyone with an account on the machine. With Docker Desktop the machine is Docker's virtual machine, and the computer itself does not reach that address (tried on macOS).

  Docker Engine 28.0 and later can keep the machine off the network. [`compose.caddy.yaml`](../compose.caddy.yaml) has the two lines for it at its `caddy` network, commented out (`gateway_mode_ipv4: isolated`). Adding or removing them takes `docker compose -f compose.yaml -f compose.caddy.yaml down` and then `up -d`, which keeps the volumes. With `up -d` alone, Compose replaces the network while File Browser runs, File Browser loses its name on it, and Caddy answers `503` until the `down` and `up`. With `compose.redis.yaml` the two lines are of little use, as File Browser is then on a second network that the machine is always on.

### What It Does Not Do

- **No authentication of its own.** The [README](../README.md#security) asks for a proxy that terminates TLS and authenticates. This one does the first. Everyone who reaches the site reaches File Browser's login page.
- **Not for the [proxy header](authentication.md#proxy-header) login as it is.** With that method File Browser takes the name of the user from a header, and this Caddyfile passes on every header that a client sends. Use it only with a Caddyfile that authenticates the user and sets that header itself.
- **No way out for File Browser.** On its network it reaches Caddy and nothing else, which is all it needs, with one exception: the [reCAPTCHA](authentication.md#json-auth-default) check of the login asks Google's service, and fails. For that, File Browser needs the `default` network as well, in a Compose file of your own.
- **With [`compose.redis.yaml`](../compose.redis.yaml) as well**, File Browser is on three networks: Caddy's, Redis's and `default`, which that file names and which has a way out. It is still not published. Caddy is then not the only container that can connect to it: the Redis container shares a network with it, and so does whatever else is put on `default`, where these files put Caddy alone. The machine that runs Docker reaches it on `default`, whatever is set for the `caddy` network. The networks are what `docker compose config` shows for the three files; the stack was not run with Redis.
- **No HTTP/3.** It needs UDP port 443 published too, and Caddy would tell browsers to come back for it on port 443 whatever port is published. The Caddyfile says where it is turned off.
- **No access log, and a filtered error log.** Caddy logs its start, its certificates and its errors. An error entry carries the request it is about: Caddy writes one for every request that it answers with `502` or `503` while File Browser is down, and one for a transfer that the client breaks off. The Caddyfile filters every entry (`log default`):
  - No header is logged, of the request or of the answer. That leaves out the `X-Auth` header, which is the session of the user, the password of a share, and the `Referer`, which is the address of the page.
  - An address is cut off after the first `share` or `public` in it, however it is written. Every address of a share has one of the two words in front of the part that opens the share, so that part is not logged. An address is also cut off at its question mark, so no query string is logged, with or without a token.
  - What is logged of a request: its method, the name of the site, the path, the address and port of the client, the versions of HTTP and TLS, the status and the error. The path has the names of folders and files in it, up to the first name with `share` or `public` in it.

  An access log that is turned on with the one word `log` in the site block goes through the same filter. A `log` with a block of its own that has anything in it (`log { output ... }`) writes the access entries in a format of its own, without this filter: the headers and the addresses of shares would be in it. Give that block the `format filter` lines of the Caddyfile. The error entries stay in Caddy's own log, filtered. The filter was tried with Caddy's `debug` option for the Caddyfile as it is. Other directives may log a field that it does not know.
- **No health check for the Caddy container.** The image has no shell and no program that could ask Caddy how it is, so Docker shows it as running, never as healthy. `docker compose up --wait` therefore reports the container as healthy, and succeeds, even while Caddy starts over and over on a Caddyfile that it cannot read: `docker compose ps` then shows it as restarting, and `docker compose logs caddy` says why. Caddy asks File Browser for `/health` every 5 seconds, and answers `502` or `503` itself while File Browser is down.
- **Browsers remember HTTPS for a year.** For every name but `localhost`, Caddy sends the `Strict-Transport-Security` header, and a browser that has seen it does not use plain HTTP for that name until a year has passed.
- **The image is not pinned to a version.** `dhi.io/caddy:2` is the latest Caddy 2, like the tags that the Dockerfile builds on. `docker compose -f compose.yaml -f compose.caddy.yaml pull caddy` gets the current one.

What the Caddyfile leaves alone on purpose: there is no limit on the size of a request and none on the time an upload or a download takes, so large and resumable uploads work as without it, and the headers that File Browser sends about frames, referrers and content security pass unchanged. Pages and the answers of the API are compressed, downloads are not, and they keep their length and can be continued after a break.

## Self-Registration (Signup)

File Browser allows you to enable user self-registration (signup). This can be enabled via **Settings → Global Settings**, or with `filebrowser config set --signup`. Self-registered users inherit the configured **user defaults**, including the scope.

> [!WARNING]
>
> By default, the user scope is the server's root, so a self-registered user could read,
> modify, and delete every file File Browser serves. To prevent this, either:
>
> a. Enable `createUserDir` so each user gets their own directory; or
> b. If users are meant to share files, set the default scope to something other than the root.

## Fail2ban

File Browser slows down the guessing of passwords itself. The first five wrong passwords for a user name from one client address are answered at once. From the fifth on, each wrong one makes that user name wait before its next attempt from that address: 1 second, then twice as long each time, up to 5 minutes. A login that comes during the wait is refused with `429`, whatever its password. A successful login clears the count, and so do 30 minutes without a wrong password. No more than 4 logins from one address are checked at a time. The password of a share is guarded the same way, by share and address. The counts are kept in memory, so a restart of the server clears them, and logins by [proxy header](authentication.md#proxy-header) are not counted, as File Browser checks no password for them.

All of this goes by the address that File Browser has for the client, which behind a proxy is only right when the proxy is set up for it: see [The Address of the Client](#the-address-of-the-client).

What File Browser does not do is ban an address. [fail2ban](https://github.com/fail2ban/fail2ban) can add that, by reading the log of File Browser and banning the addresses that fail too often. For more information on how fail2ban works, please refer to their [wiki](https://github.com/fail2ban/fail2ban/wiki).

The example below has not been run with fail2ban for this version, and not with the Docker setup of this page. What is known about it:

- File Browser logs a failed login as `2026/11/29 21:51:06 /api/login: 403 203.0.113.5 <nil>`, which the filter looks for. A login that is refused during a wait is logged with `429`, and the filter does not count it.
- The address in that line is the one File Browser has for the client. Where every client arrives as one address, as with Docker Desktop, banning it bans everyone.
- In a container, File Browser writes its log to the output of the container, and Docker keeps that in a format of its own. `logpath` needs a file with the lines as `docker compose logs --no-log-prefix filebrowser` prints them.
- With its iptables actions, fail2ban puts the bans into the `INPUT` chain of the firewall unless the jail names another `chain`. Docker's documentation says that packets for a published port of a container [are diverted before they reach that chain](https://docs.docker.com/engine/network/packet-filtering-firewalls/), and it [names the `DOCKER-USER` chain](https://docs.docker.com/engine/network/firewall-iptables/) for rules about them. The jail below has not been tried with it.

### Filter Configuration

An example filter configuration targeted at matching File Browser's logs.

```ini
[INCLUDES]
before = common.conf

[Definition]
datepattern = ^%%Y\/%%m\/%%d %%H:%%M:%%S
failregex   = \/api\/login: 403 <HOST> *
```

### Jail Configuration

An example jail configuration. You should fill it with the path of the logs of File Browser, as well as the port where it is running at.

```ini
[filebrowser]

enabled = true
port = [your_port]
filter = filebrowser
logpath = [your_log_path]
maxretry = 10
bantime = 10m
findtime = 10m
banaction = iptables-allports
banaction_allports = iptables-allports
```
