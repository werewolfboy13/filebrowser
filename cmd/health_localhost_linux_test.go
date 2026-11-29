package cmd

import (
	"errors"
	"net"
	"slices"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"
)

// silenceIPv6Loopback has connections to [::1]:port go unanswered until the
// test ends, as where the packets to ::1 are dropped. It is a listener there
// that takes no connection, and has no room left for one that waits to be
// taken: Linux then drops what asks for another one. The test is skipped
// where that cannot be arranged.
func silenceIPv6Loopback(t *testing.T, port int) {
	t.Helper()

	fd, err := syscall.Socket(syscall.AF_INET6, syscall.SOCK_STREAM|syscall.SOCK_CLOEXEC, 0)
	if err != nil {
		t.Skipf("no IPv6 here: %v", err)
	}
	t.Cleanup(func() { syscall.Close(fd) })

	// Not the IPv4 side of the port, where the server of the test listens.
	if err := syscall.SetsockoptInt(fd, syscall.IPPROTO_IPV6, syscall.IPV6_V6ONLY, 1); err != nil {
		t.Skipf("no listener for IPv6 alone here: %v", err)
	}
	if err := syscall.Bind(fd, &syscall.SockaddrInet6{Port: port, Addr: [16]byte{15: 1}}); err != nil {
		t.Skipf("no ::1 to listen on here: %v", err)
	}
	if err := syscall.Listen(fd, 0); err != nil {
		t.Skipf("no listener on ::1 here: %v", err)
	}

	address := net.JoinHostPort("::1", strconv.Itoa(port))

	// The one connection that there is room for, which is never taken.
	waiting, err := net.DialTimeout("tcp", address, time.Second)
	if err != nil {
		t.Skipf("no connection to ::1 here: %v", err)
	}
	t.Cleanup(func() { waiting.Close() })

	// From now on ::1 does not answer at this port: a connection is neither
	// made nor refused.
	conn, err := net.DialTimeout("tcp", address, 250*time.Millisecond)
	if err == nil {
		conn.Close()
		t.Skip("::1 still takes connections here")
	}
	var timeout net.Error
	if !errors.As(err, &timeout) || !timeout.Timeout() {
		t.Skipf("::1 does not stay silent here: %v", err)
	}
}

// Where IPv6 is set up and does not work, ::1 does not refuse a connection:
// it does not answer at all. A server on [::] is up and answers on 127.0.0.1
// there. The check must go on to that address while it still has the time
// to, and not wait for ::1 until it runs into its time limit.
func TestHealthIsNotHeldUpByAnIPv6LoopbackThatDoesNotAnswer(t *testing.T) {
	// Not the machine's own configuration.
	t.Setenv("HOME", t.TempDir())
	t.Setenv(envConfig, "")
	t.Setenv(envHealthFile, "")

	// The IPv4 side of the server.
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	conns := serveHealthCounted(t, listener, "/health", false)
	silenceIPv6Loopback(t, listener.Addr().(*net.TCPAddr).Port)

	asked := watchLocalhost(t, "")

	begin := time.Now()
	if err := runHealthTestCmd("--address", "[::]", "--port", conns.port); err != nil {
		t.Errorf("the check of a server that answers on 127.0.0.1 failed after %s: %v", time.Since(begin), err)
	}

	// Where localhost has no ::1, the check never met the silent address,
	// and the above says nothing about it.
	if !slices.Contains(asked.asked(), net.JoinHostPort("::1", conns.port)) {
		t.Skipf("localhost is not ::1 here: the check went to %q", asked.asked())
	}

	made := conns.soFar(t)
	if len(made) != 1 || !strings.HasPrefix(made[0], "127.0.0.1:") {
		t.Errorf("the server got the connections %q, want one from 127.0.0.1", made)
	}
}
