package cmd

import (
	"context"
	"errors"
	"io"
	"log"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"
)

// localhostAsked is what the check of a server at localhost asked about
// before it connected.
type localhostAsked struct {
	mu        sync.Mutex
	addresses []string
}

func (a *localhostAsked) asked() []string {
	a.mu.Lock()
	defer a.mu.Unlock()

	return slices.Clone(a.addresses)
}

// watchLocalhost records, for the rest of the test, the addresses of
// localhost that the health check is about to connect to.
//
// With elsewhere, each of them is taken for that address, as on a machine
// where localhost stands for it. The connection itself would still go to the
// address that localhost really has here, so nothing reaches another machine,
// whatever the check makes of it.
func watchLocalhost(t *testing.T, elsewhere string) *localhostAsked {
	t.Helper()

	asked := &localhostAsked{}
	original := localhostControl
	t.Cleanup(func() { localhostControl = original })
	localhostControl = func(ctx context.Context, network, address string, conn syscall.RawConn) error {
		asked.mu.Lock()
		asked.addresses = append(asked.addresses, address)
		asked.mu.Unlock()

		if elsewhere != "" {
			_, port, err := net.SplitHostPort(address)
			if err != nil {
				return err
			}
			address = net.JoinHostPort(elsewhere, port)
		}
		return original(ctx, network, address, conn)
	}

	return asked
}

// servedConnections are the connections that a test server got.
type servedConnections struct {
	mu sync.Mutex
	// remotes are the addresses that they came from, in the order in which
	// the server took them.
	remotes []string
	port    string
}

// serveHealthCounted answers like the server's health endpoint on listener,
// until the test ends, and counts the connections that are made to it.
func serveHealthCounted(t *testing.T, listener net.Listener, path string, withTLS bool) *servedConnections {
	t.Helper()

	_, port, err := net.SplitHostPort(listener.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	conns := &servedConnections{port: port}

	srv := httptest.NewUnstartedServer(healthyHandler(path))
	// It comes with a listener of its own.
	srv.Listener.Close()
	srv.Listener = listener
	srv.Config.ConnState = func(conn net.Conn, state http.ConnState) {
		if state == http.StateNew {
			conns.mu.Lock()
			conns.remotes = append(conns.remotes, conn.RemoteAddr().String())
			conns.mu.Unlock()
		}
	}
	// A connection that is closed unused is an error to a server with TLS,
	// and soFar makes such connections.
	srv.Config.ErrorLog = log.New(io.Discard, "", 0)
	if withTLS {
		srv.StartTLS()
	} else {
		srv.Start()
	}
	t.Cleanup(srv.Close)

	return conns
}

// soFar returns where the connections that the server got came from, in the
// order in which it took them.
//
// The server takes a connection some time after it was made, and one that a
// check made and did not use could still be waiting. So one more connection
// is made here, and waited for: the server takes them in the order in which
// they were made, and has every earlier one by then. That last one is left
// out of what is returned, now and later.
func (c *servedConnections) soFar(t *testing.T) []string {
	t.Helper()

	var (
		last net.Conn
		err  error
	)
	for _, host := range []string{"127.0.0.1", "::1"} {
		last, err = net.DialTimeout("tcp", net.JoinHostPort(host, c.port), time.Second)
		if err == nil {
			break
		}
	}
	if err != nil {
		t.Fatalf("no connection to the test server: %v", err)
	}
	defer last.Close()
	own := last.LocalAddr().String()

	deadline := time.Now().Add(10 * time.Second)
	for {
		c.mu.Lock()
		if i := slices.Index(c.remotes, own); i >= 0 {
			c.remotes = slices.Delete(c.remotes, i, i+1)
			remotes := slices.Clone(c.remotes)
			c.mu.Unlock()
			return remotes
		}
		c.mu.Unlock()

		if time.Now().After(deadline) {
			t.Fatal("the test server has not taken the last connection")
		}
		time.Sleep(time.Millisecond)
	}
}

// Only a loopback address is this machine for certain, whatever name led to
// it.
func TestOnlyLoopback(t *testing.T) {
	tests := map[string]bool{
		"127.0.0.1:80":          true,
		"127.0.1.1:80":          true,
		"[::1]:80":              true,
		"[::ffff:127.0.0.1]:80": true,

		// Other machines, and the addresses of this one that others reach.
		"192.0.2.1:80":          false,
		"172.17.0.2:80":         false,
		"[2001:db8::1]:80":      false,
		"[fd00::2]:80":          false,
		"[fe80::1%eth0]:80":     false,
		"[::ffff:192.0.2.1]:80": false,
		// Every address, which is not one to connect to.
		"0.0.0.0:80": false,
		"[::]:80":    false,
		// Not an address at all.
		"localhost:80": false,
		"127.0.0.1":    false,
		"":             false,
	}

	for address, want := range tests {
		err := onlyLoopback(context.Background(), "tcp", address, nil)
		if got := err == nil; got != want {
			t.Errorf("onlyLoopback(%q) = %v, want allowed = %v", address, err, want)
		}
	}

	err := onlyLoopback(context.Background(), "tcp4", "192.0.2.1:80", nil)
	if !errors.Is(err, errNotLoopback) || !strings.Contains(err.Error(), "192.0.2.1") {
		t.Errorf("onlyLoopback of another machine = %v, want errNotLoopback with its address", err)
	}
}

func TestIsLocalhostURL(t *testing.T) {
	tests := map[string]bool{
		"http://localhost:8080/health":        true,
		"https://localhost:443/files/health":  true,
		"http://LocalHost:8080/health":        true,
		"http://localhost.:8080/health":       true,
		"http://localhost/health":             true,
		"http://127.0.0.1:8080/health":        false,
		"http://[::1]:8080/health":            false,
		"http://localhost.example:80/health":  false,
		"http://my-localhost:8080/health":     false,
		"http://fbhost:8080/localhost/health": false,
		"http://local host:8080/health":       false,
	}

	for rawURL, want := range tests {
		if got := isLocalhostURL(rawURL); got != want {
			t.Errorf("isLocalhostURL(%q) = %v, want %v", rawURL, got, want)
		}
	}
}

// Go looks localhost up like any other name: in the hosts file, and when
// that has no line for it, in DNS, with the search domains of the machine
// first. A hosts file that maps the name elsewhere, or a search domain whose
// name server answers for every name, made it another machine, and the check
// of a server on every address, on [::] or on localhost went there: a server
// that was down was healthy when that machine answered, and the request left
// the container. The check connects to the loopback addresses of the name
// now, and to no other.
func TestHealthConnectsOnlyToTheLoopbackAddressesOfLocalhost(t *testing.T) {
	// Not the machine's own configuration.
	t.Setenv("HOME", t.TempDir())
	t.Setenv(envConfig, "")

	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	conns := serveHealthCounted(t, listener, "/health", false)

	// An address of another machine. It is never connected to.
	const elsewhere = "192.0.2.1"

	tests := []struct {
		name string
		// address is where the server listens, as a flag of the check, or
		// else in the server's record.
		address string
		flag    bool
	}{
		{name: "flag for every address", address: "", flag: true},
		{name: "flag for every IPv6 address", address: "[::]", flag: true},
		{name: "flag for localhost", address: "localhost", flag: true},
		{name: "flag for localhost in capitals", address: "LOCALHOST", flag: true},
		{name: "record of every address", address: ""},
		{name: "record of every IPv6 address", address: "[::]"},
		{name: "record of localhost", address: "localhost"},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			var args []string
			if tt.flag {
				t.Setenv(envHealthFile, "")
				args = []string{"--address", tt.address, "--port", conns.port}
			} else {
				path := filepath.Join(t.TempDir(), "health.json")
				t.Setenv(envHealthFile, path)
				writeRecordFile(t, path, listenRecord{
					PID:       os.Getpid(),
					StartTime: processStartTime(os.Getpid()),
					Address:   tt.address,
					Port:      conns.port,
				})
			}

			start := len(conns.soFar(t))

			// As the machine is: localhost is this machine.
			asked := watchLocalhost(t, "")
			if err := runHealthTestCmd(args...); err != nil {
				t.Errorf("unexpected error: %v", err)
			}
			if len(asked.asked()) == 0 {
				t.Error("the check connected to localhost without asking what it stands for")
			}
			for _, address := range asked.asked() {
				if err := onlyLoopback(context.Background(), "tcp", address, nil); err != nil {
					t.Errorf("the check went to %s: %v", address, err)
				}
			}
			before := conns.soFar(t)
			if made := before[start:]; len(made) != 1 {
				t.Errorf("the check made %d connections to the server, want 1: %q", len(made), made)
			}

			// As on a machine where localhost is another one.
			asked = watchLocalhost(t, elsewhere)
			err := runHealthTestCmd(args...)
			if !errors.Is(err, errNotLoopback) {
				t.Errorf("error = %v, want the check refused: localhost is not a loopback address", err)
			}
			if err != nil && !strings.Contains(err.Error(), elsewhere) {
				t.Errorf("error = %v, want it to name %s", err, elsewhere)
			}
			if len(asked.asked()) == 0 {
				t.Error("the check did not ask what localhost stands for")
			}
			if made := conns.soFar(t)[len(before):]; len(made) != 0 {
				t.Errorf("the check connected all the same: the server got %q", made)
			}
		})
	}
}

// A server on [::] listens for both IP versions, and localhost has an address
// of each. The check must make one connection all the same, and not one to
// each address: a server with TLS logs a connection that is closed unused as
// an error, and that for every check, every few seconds.
func TestHealthOfAServerOnBothIPVersionsConnectsOnce(t *testing.T) {
	// Not the machine's own configuration.
	t.Setenv("HOME", t.TempDir())
	t.Setenv(envConfig, "")
	t.Setenv(envHealthFile, "")

	for name, withTLS := range map[string]bool{"http": false, "https": true} {
		t.Run(name, func(t *testing.T) {
			// As the server opens it for --address [::].
			listener, err := net.Listen("tcp", "[::]:0")
			if err != nil {
				t.Skipf("no listener for both IP versions here: %v", err)
			}
			conns := serveHealthCounted(t, listener, "/files/health", withTLS)

			args := []string{"--address", "[::]", "--port", conns.port, "--baseURL", "/files"}
			if withTLS {
				// The check only looks at whether the two are set.
				args = append(args, "--cert", "cert.pem", "--key", "key.pem")
			}

			const checks = 10
			for i := range checks {
				if err := runHealthTestCmd(args...); err != nil {
					t.Fatalf("check %d: unexpected error: %v", i+1, err)
				}
			}

			if made := conns.soFar(t); len(made) != checks {
				t.Errorf("%d checks made %d connections, want one each: %q", checks, len(made), made)
			}
		})
	}
}
