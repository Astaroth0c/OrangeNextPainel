package main

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/http"
	"strconv"
	"syscall"
	"time"
)

// statusErr: the source answered with an HTTP error (Retry-After kept for 429 / 503)
type statusErr struct {
	code int
	wait time.Duration
}

func (e *statusErr) Error() string { return fmt.Sprintf("HTTP %d", e.code) }

func newStatusErr(resp *http.Response) error {
	e := &statusErr{code: resp.StatusCode}
	if s, err := strconv.Atoi(resp.Header.Get("Retry-After")); err == nil && s > 0 {
		e.wait = time.Duration(s) * time.Second
	}
	return e
}

func httpCode(err error) int {
	var se *statusErr
	if errors.As(err, &se) {
		return se.code
	}
	return 0
}

// hardErr: the source clearly refuses or does not exist (401, 403, 404, 410, connection refused, unknown domain, missing ClearKey)
func hardErr(err error) bool {
	if errors.Is(err, errNoKey) {
		return true // no ClearKey for this content: asking again does not help until the keys are fixed
	}
	switch httpCode(err) {
	case 401, 403, 404, 410:
		return true
	}
	var de *net.DNSError
	if errors.As(err, &de) && de.IsNotFound {
		return true
	}
	return errors.Is(err, syscall.ECONNREFUSED) || errors.Is(err, syscall.EHOSTUNREACH) || errors.Is(err, syscall.ENETUNREACH)
}

// transient: worth asking again (timeout, reset, overloaded or rate-limited source), not a refused or missing file
func transient(err error) bool {
	c := httpCode(err)
	return !hardErr(err) && (c == 0 || c == 408 || c == 425 || c == 429 || c >= 500)
}

func backoff(try int, err error) time.Duration {
	var se *statusErr
	if errors.As(err, &se) && se.wait > 0 {
		return min(se.wait, 10*time.Second)
	}
	return time.Duration(500<<try) * time.Millisecond
}

// getRetry asks a playlist / segment / key again on transient failures (0.5 s, 1 s, 2 s, or the source's Retry-After)
// so a hiccup at the provider never cuts the channel
func getRetry(ctx context.Context, get func(string) ([]byte, string, error), u string) ([]byte, string, error) {
	var err error
	for try := 0; ; try++ {
		var b []byte
		var final string
		if b, final, err = get(u); err == nil || !transient(err) || ctx.Err() != nil || try == 2 {
			return b, final, err
		}
		sleepCtx(ctx, backoff(try, err))
	}
}
