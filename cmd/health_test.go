package cmd

import (
	"context"
	"errors"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	"github.com/spf13/cobra"

	fbhttp "github.com/werewolfboy13/filebrowser/v3/http"
	"github.com/werewolfboy13/filebrowser/v3/settings"
	"github.com/werewolfboy13/filebrowser/v3/storage"
)

// newHealthTestCmd returns a command that runs the health check with its own
// flags, so no flag state is shared through the package's commands.
func newHealthTestCmd() *cobra.Command {
	cmd := &cobra.Command{
		Use:           "health",
		Args:          cobra.NoArgs,
		RunE:          runHealth,
		SilenceUsage:  true,
		SilenceErrors: true,
	}
	cmd.Flags().StringP("config", "c", "", "config file path")
	addListenFlags(cmd.Flags())

	return cmd
}

func runHealthTestCmd(args ...string) error {
	cmd := newHealthTestCmd()
	cmd.SetArgs(args)

	return cmd.ExecuteContext(context.Background())
}

func healthTargetForArgs(t *testing.T, args ...string) healthTarget {
	t.Helper()

	cmd := newHealthTestCmd()
	if err := cmd.ParseFlags(args); err != nil {
		t.Fatal(err)
	}

	v, err := newViper(cmd)
	if err != nil {
		t.Fatal(err)
	}
	// As in the command, a missing configuration file is fine.
	_ = v.ReadInConfig()

	return healthTargetFrom(v)
}

// healthyHandler answers like the server's health endpoint, at path.
func healthyHandler(path string) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc(path, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != path {
			http.NotFound(w, r)
			return
		}
		_, _ = w.Write([]byte(`{"status":"OK"}`))
	})

	return mux
}

func hostAndPort(t *testing.T, srv *httptest.Server) (host, port string) {
	t.Helper()

	host, port, err := net.SplitHostPort(srv.Listener.Addr().String())
	if err != nil {
		t.Fatal(err)
	}

	return host, port
}

func TestHealthTargetFrom(t *testing.T) {
	// Not the machine's own configuration.
	t.Setenv("HOME", t.TempDir())
	t.Setenv(envConfig, "")

	tests := map[string]struct {
		args []string
		want healthTarget
	}{
		"the server's defaults": {
			args: nil,
			want: healthTarget{url: "http://127.0.0.1:8080/health"},
		},
		"every address": {
			args: []string{"--address", "", "--port", "80"},
			want: healthTarget{url: "http://localhost:80/health"},
		},
		"every IPv4 address": {
			args: []string{"--address", "0.0.0.0", "--port", "80"},
			want: healthTarget{url: "http://127.0.0.1:80/health"},
		},
		"every IPv6 address": {
			args: []string{"--address", "[::]", "--port", "80"},
			want: healthTarget{url: "http://localhost:80/health"},
		},
		"an IPv6 address": {
			args: []string{"--address", "[fd00::1]", "--port", "80"},
			want: healthTarget{url: "http://[fd00::1]:80/health"},
		},
		"a host name": {
			args: []string{"--address", "files.internal", "--port", "8443"},
			want: healthTarget{url: "http://files.internal:8443/health"},
		},
		"a base URL": {
			args: []string{"--baseURL", "/files"},
			want: healthTarget{url: "http://127.0.0.1:8080/files/health"},
		},
		"a base URL with a trailing slash": {
			args: []string{"--baseURL", "/files/"},
			want: healthTarget{url: "http://127.0.0.1:8080/files/health"},
		},
		"the root as base URL": {
			args: []string{"--baseURL", "/"},
			want: healthTarget{url: "http://127.0.0.1:8080/health"},
		},
		"TLS": {
			args: []string{"--cert", "cert.pem", "--key", "key.pem"},
			want: healthTarget{url: "https://127.0.0.1:8080/health"},
		},
		"a certificate without a key is not TLS": {
			args: []string{"--cert", "cert.pem"},
			want: healthTarget{url: "http://127.0.0.1:8080/health"},
		},
		"a socket": {
			args: []string{"--socket", "/run/fb.sock", "--baseURL", "/files"},
			want: healthTarget{socket: "/run/fb.sock", url: "http://localhost/files/health"},
		},
	}

	for name, tt := range tests {
		t.Run(name, func(t *testing.T) {
			if got := healthTargetForArgs(t, tt.args...); got != tt.want {
				t.Errorf("target = %+v, want %+v", got, tt.want)
			}
		})
	}
}

// TestHealthTargetPrecedence ensures the health check finds the server where
// the server itself listens: flags, then environment, then config file.
func TestHealthTargetPrecedence(t *testing.T) {
	configPath := filepath.Join(t.TempDir(), "settings.json")
	writeTestFile(t, configPath, `{"port": 1111, "address": "", "baseURL": "/from-file"}`)
	t.Setenv(envConfig, configPath)

	t.Run("config file", func(t *testing.T) {
		want := healthTarget{url: "http://localhost:1111/from-file/health"}
		if got := healthTargetForArgs(t); got != want {
			t.Errorf("target = %+v, want %+v", got, want)
		}
	})

	t.Run("environment over config file", func(t *testing.T) {
		t.Setenv("FB_PORT", "2222")
		t.Setenv("FB_ADDRESS", "0.0.0.0")
		t.Setenv("FB_BASE_URL", "/from-env")

		want := healthTarget{url: "http://127.0.0.1:2222/from-env/health"}
		if got := healthTargetForArgs(t); got != want {
			t.Errorf("target = %+v, want %+v", got, want)
		}
	})

	t.Run("flags over environment", func(t *testing.T) {
		t.Setenv("FB_PORT", "2222")
		t.Setenv("FB_ADDRESS", "0.0.0.0")
		t.Setenv("FB_BASE_URL", "/from-env")

		want := healthTarget{url: "http://192.0.2.1:3333/from-flag/health"}
		got := healthTargetForArgs(t, "--port", "3333", "--address", "192.0.2.1", "--baseURL", "/from-flag")
		if got != want {
			t.Errorf("target = %+v, want %+v", got, want)
		}
	})

	t.Run("--config over FB_CONFIG", func(t *testing.T) {
		flagPath := filepath.Join(t.TempDir(), "flag.json")
		writeTestFile(t, flagPath, `{"port": 4444}`)

		want := healthTarget{url: "http://127.0.0.1:4444/health"}
		if got := healthTargetForArgs(t, "--config", flagPath); got != want {
			t.Errorf("target = %+v, want %+v", got, want)
		}
	})
}

func TestHealthCommand(t *testing.T) {
	// Not the machine's own configuration, nor a server that runs on it.
	t.Setenv("HOME", t.TempDir())
	t.Setenv(envConfig, "")
	t.Setenv(envHealthFile, "")

	t.Run("succeeds against a healthy server", func(t *testing.T) {
		srv := httptest.NewServer(healthyHandler("/health"))
		defer srv.Close()
		host, port := hostAndPort(t, srv)

		if err := runHealthTestCmd("--address", host, "--port", port); err != nil {
			t.Errorf("unexpected error: %v", err)
		}
	})

	t.Run("finds the server through the config file", func(t *testing.T) {
		srv := httptest.NewServer(healthyHandler("/health"))
		defer srv.Close()
		_, port := hostAndPort(t, srv)

		// As in the Docker image's default settings, the address is empty.
		configPath := filepath.Join(t.TempDir(), "settings.json")
		writeTestFile(t, configPath, `{"port": `+port+`, "address": ""}`)
		t.Setenv(envConfig, configPath)

		if err := runHealthTestCmd(); err != nil {
			t.Errorf("unexpected error: %v", err)
		}
	})

	t.Run("finds the server through the environment", func(t *testing.T) {
		srv := httptest.NewServer(healthyHandler("/health"))
		defer srv.Close()
		host, port := hostAndPort(t, srv)
		t.Setenv("FB_ADDRESS", host)
		t.Setenv("FB_PORT", port)

		if err := runHealthTestCmd(); err != nil {
			t.Errorf("unexpected error: %v", err)
		}
	})

	t.Run("fails when nothing listens", func(t *testing.T) {
		srv := httptest.NewServer(healthyHandler("/health"))
		host, port := hostAndPort(t, srv)
		srv.Close()

		if err := runHealthTestCmd("--address", host, "--port", port); err == nil {
			t.Error("expected an error")
		}
	})

	t.Run("fails when the answer is not 200", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			w.WriteHeader(http.StatusInternalServerError)
		}))
		defer srv.Close()
		host, port := hostAndPort(t, srv)

		if err := runHealthTestCmd("--address", host, "--port", port); err == nil {
			t.Error("expected an error")
		}
	})

	// The health check runs in the container of a server that may have been
	// started with --config: the file that FB_CONFIG names, which the check
	// gets too, was then never created. The check goes on without it, where
	// the server itself would refuse to start.
	t.Run("goes on without the config file that FB_CONFIG names", func(t *testing.T) {
		srv := httptest.NewServer(healthyHandler("/health"))
		defer srv.Close()
		host, port := hostAndPort(t, srv)
		t.Setenv(envConfig, filepath.Join(t.TempDir(), "missing.json"))
		t.Setenv("FB_ADDRESS", host)
		t.Setenv("FB_PORT", port)

		if err := runHealthTestCmd(); err != nil {
			t.Errorf("unexpected error: %v", err)
		}
	})

	// The server answers 200 with the web client's page for every path it
	// does not know, so a check that only looked at the status passed
	// against anything that was not the health endpoint.
	t.Run("fails when the answer is 200 but not the health endpoint's", func(t *testing.T) {
		answers := map[string]string{
			"the web client's page": "<!doctype html><html><body>File Browser</body></html>",
			"nothing":               "",
			"another status":        `{"status":"starting"}`,
			"other JSON":            `{"ok":true}`,
			"a long page":           strings.Repeat("<p>File Browser</p>", 1000),
		}

		for name, answer := range answers {
			t.Run(name, func(t *testing.T) {
				srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
					_, _ = w.Write([]byte(answer))
				}))
				defer srv.Close()
				host, port := hostAndPort(t, srv)

				if err := runHealthTestCmd("--address", host, "--port", port); err == nil {
					t.Error("expected an error")
				}
			})
		}
	})

	t.Run("succeeds against the answer of the server's own health endpoint", func(t *testing.T) {
		server := &settings.Server{Root: t.TempDir()}
		handler, err := fbhttp.NewHandler(nil, nil, nil, &storage.Storage{}, server, fstest.MapFS{
			"index.html": &fstest.MapFile{Data: []byte("<html></html>")},
		})
		if err != nil {
			t.Fatal(err)
		}
		srv := httptest.NewServer(handler)
		defer srv.Close()
		host, port := hostAndPort(t, srv)

		if err := runHealthTestCmd("--address", host, "--port", port); err != nil {
			t.Errorf("unexpected error: %v", err)
		}
	})

	// A redirect means that the request did not reach the health endpoint,
	// wherever it leads. Here it leads to the answer of a healthy server,
	// which a check that followed it would take.
	t.Run("fails on a redirect, and does not follow it", func(t *testing.T) {
		followed := make(chan struct{}, 1)
		mux := http.NewServeMux()
		mux.HandleFunc("/health", func(w http.ResponseWriter, r *http.Request) {
			http.Redirect(w, r, "/elsewhere", http.StatusMovedPermanently)
		})
		mux.HandleFunc("/elsewhere", func(w http.ResponseWriter, _ *http.Request) {
			followed <- struct{}{}
			_, _ = w.Write([]byte(`{"status":"OK"}`))
		})
		srv := httptest.NewServer(mux)
		defer srv.Close()
		host, port := hostAndPort(t, srv)

		if err := runHealthTestCmd("--address", host, "--port", port); err == nil {
			t.Error("expected an error")
		}
		select {
		case <-followed:
			t.Error("the redirect was followed")
		default:
		}
	})

	t.Run("requests the health endpoint under the base URL", func(t *testing.T) {
		srv := httptest.NewServer(healthyHandler("/files/health"))
		defer srv.Close()
		host, port := hostAndPort(t, srv)

		if err := runHealthTestCmd("--address", host, "--port", port, "--baseURL", "/files"); err != nil {
			t.Errorf("unexpected error: %v", err)
		}
		if err := runHealthTestCmd("--address", host, "--port", port); err == nil {
			t.Error("expected an error without the base URL")
		}
	})

	t.Run("speaks TLS when the server has a certificate and a key", func(t *testing.T) {
		srv := httptest.NewTLSServer(healthyHandler("/health"))
		defer srv.Close()
		host, port := hostAndPort(t, srv)

		// The files are not read: the server's certificate is not checked.
		err := runHealthTestCmd("--address", host, "--port", port, "--cert", "cert.pem", "--key", "key.pem")
		if err != nil {
			t.Errorf("unexpected error: %v", err)
		}
		if err := runHealthTestCmd("--address", host, "--port", port); err == nil {
			t.Error("expected an error without TLS")
		}
	})

	t.Run("connects to a unix socket", func(t *testing.T) {
		socket := filepath.Join(t.TempDir(), "fb.sock")
		listener, err := net.Listen("unix", socket)
		if err != nil {
			t.Fatal(err)
		}
		srv := httptest.NewUnstartedServer(healthyHandler("/health"))
		srv.Listener = listener
		srv.Start()
		defer srv.Close()

		if err := runHealthTestCmd("--socket", socket); err != nil {
			t.Errorf("unexpected error: %v", err)
		}
		if err := runHealthTestCmd("--socket", socket+".missing"); err == nil {
			t.Error("expected an error for a missing socket")
		}
	})

	t.Run("fails on a config file that cannot be parsed", func(t *testing.T) {
		srv := httptest.NewServer(healthyHandler("/health"))
		defer srv.Close()
		host, port := hostAndPort(t, srv)

		configPath := filepath.Join(t.TempDir(), "settings.json")
		writeTestFile(t, configPath, `{"port": `)
		t.Setenv(envConfig, configPath)

		if err := runHealthTestCmd("--address", host, "--port", port); err == nil {
			t.Error("expected an error")
		}
	})

	t.Run("does not create the config file", func(t *testing.T) {
		srv := httptest.NewServer(healthyHandler("/health"))
		defer srv.Close()
		host, port := hostAndPort(t, srv)

		dir := t.TempDir()
		templatePath := filepath.Join(dir, "template.json")
		configPath := filepath.Join(dir, "settings.json")
		writeTestFile(t, templatePath, `{"port": 80}`)
		t.Setenv(envConfig, configPath)
		t.Setenv(envConfigTemplate, templatePath)

		if err := runHealthTestCmd("--address", host, "--port", port); err != nil {
			t.Errorf("unexpected error: %v", err)
		}
		assertNoFile(t, configPath)
	})
}

// TestHealthCommandIsRegistered ensures the Docker image's health check,
// "filebrowser health", exists with the server's listen flags and defaults.
func TestHealthCommandIsRegistered(t *testing.T) {
	cmd, _, err := rootCmd.Find([]string{"health"})
	if err != nil {
		t.Fatal(err)
	}
	if cmd != healthCmd {
		t.Fatalf("health resolved to %q", cmd.Name())
	}

	for _, name := range []string{"address", "port", "cert", "key", "socket", "baseURL"} {
		flag := healthCmd.Flags().Lookup(name)
		if flag == nil {
			t.Errorf("health has no --%s flag", name)
			continue
		}
		if want := rootCmd.Flags().Lookup(name).DefValue; flag.DefValue != want {
			t.Errorf("--%s default = %q, want the server's %q", name, flag.DefValue, want)
		}
	}
}

// A server that takes the connection and then says nothing must not keep the
// check waiting: the check has to give up by itself.
func TestHealthGivesUpOnAServerThatDoesNotAnswer(t *testing.T) {
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()

	// Take every connection, and never answer on it.
	held := make(chan net.Conn, 16)
	go func() {
		for {
			conn, err := listener.Accept()
			if err != nil {
				close(held)
				return
			}
			held <- conn
		}
	}()
	defer func() {
		listener.Close()
		for conn := range held {
			conn.Close()
		}
	}()

	const timeout = 200 * time.Millisecond
	target := healthTarget{url: "http://" + listener.Addr().String() + "/health"}

	begin := time.Now()
	result := make(chan error, 1)
	go func() { result <- checkHealth(context.Background(), target, timeout) }()

	select {
	case err := <-result:
		if !errors.Is(err, context.DeadlineExceeded) {
			t.Errorf("error = %v, want the deadline to have passed", err)
		}
		if elapsed := time.Since(begin); elapsed < timeout {
			t.Errorf("gave up after %s, before its %s", elapsed, timeout)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("the check is still waiting for an answer")
	}
}

// A server on [::] listens for IPv4 as well: Go opens such a listener for
// both. Where this machine has no ::1 (a container started with
// net.ipv6.conf.all.disable_ipv6=1), or where ::1 does not answer, the server
// is up and answers on 127.0.0.1. The check went to ::1 alone, and reported
// such a server as unhealthy for as long as it ran. The listener here is the
// side of such a server that is left: nothing listens on ::1 at its port.
func TestHealthOfAServerOnEveryIPv6AddressReachesItsIPv4Side(t *testing.T) {
	// Not the machine's own configuration.
	t.Setenv("HOME", t.TempDir())
	t.Setenv(envConfig, "")

	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	srv := &http.Server{Handler: healthyHandler("/health"), ReadHeaderTimeout: 5 * time.Second}
	go func() { _ = srv.Serve(listener) }()
	defer srv.Close()

	_, port, err := net.SplitHostPort(listener.Addr().String())
	if err != nil {
		t.Fatal(err)
	}

	if err := runHealthTestCmd("--address", "[::]", "--port", port); err != nil {
		t.Errorf("the check of a server on [::] that answers on 127.0.0.1 failed: %v", err)
	}

	// And it still fails when the server is gone.
	srv.Close()
	if err := runHealthTestCmd("--address", "[::]", "--port", port); err == nil {
		t.Error("expected an error: the server no longer listens")
	}
}

// Docker kills a health check that runs into the HEALTHCHECK's timeout, and
// records no output for it. The command must give up first, so that its own
// message says what went wrong.
func TestHealthTimeoutIsBelowTheImagesHealthcheckTimeout(t *testing.T) {
	dockerfile, err := os.ReadFile(filepath.Join("..", "Dockerfile"))
	if err != nil {
		// The Dockerfile is not among the files that the image is built from,
		// where these tests run too.
		t.Skipf("no Dockerfile to compare with: %v", err)
	}

	match := regexp.MustCompile(`(?m)^HEALTHCHECK\b.*--timeout=(\S+)`).FindSubmatch(dockerfile)
	if match == nil {
		t.Fatal("the Dockerfile's HEALTHCHECK has no --timeout")
	}
	dockerTimeout, err := time.ParseDuration(string(match[1]))
	if err != nil {
		t.Fatal(err)
	}

	if healthTimeout >= dockerTimeout {
		t.Errorf("healthTimeout = %s, want less than the HEALTHCHECK's %s", healthTimeout, dockerTimeout)
	}

	// Before its request, the command may look up the name of the host in
	// the server's record, which takes time of its own.
	if longest := hostLookupTimeout + healthTimeout; longest >= dockerTimeout {
		t.Errorf("hostLookupTimeout + healthTimeout = %s, want less than the HEALTHCHECK's %s", longest, dockerTimeout)
	}
}
