// CPU-only loopback fixture and load generator for ttfb.py. Standard library only.
package main

import (
	"bufio"
	"bytes"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"sync"
	"sync/atomic"
	"time"
)

const body = `{"model":"mock-model","messages":[{"role":"user","content":"benchmark"}],"stream":true,"max_tokens":16,"stream_options":{"include_usage":true}}`
const first = "data: " + `{"id":"chatcmpl-mock","object":"chat.completion.chunk","created":1,"model":"mock-model","choices":[{"index":0,"delta":{"role":"assistant","content":"hello"},"finish_reason":null}]}` + "\n\n"
const last = "data: " + `{"id":"chatcmpl-mock","object":"chat.completion.chunk","created":1,"model":"mock-model","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}` + "\n\ndata: " + `{"id":"chatcmpl-mock","object":"chat.completion.chunk","created":1,"model":"mock-model","choices":[],"usage":{"prompt_tokens":4,"completion_tokens":1,"total_tokens":5}}` + "\n\ndata: [DONE]\n\n"

func serve() {
	ln, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		log.Fatal(err)
	}
	var count atomic.Uint64
	http.HandleFunc("/count", func(w http.ResponseWriter, r *http.Request) { fmt.Fprint(w, count.Load()) })
	http.HandleFunc("/v1/chat/completions", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "POST" {
			http.Error(w, "POST required", 405)
			return
		}
		if _, err := io.Copy(io.Discard, r.Body); err != nil {
			return
		}
		count.Add(1)
		w.Header().Set("Content-Type", "text/event-stream")
		w.Header().Set("Connection", "close")
		io.WriteString(w, first)
		w.(http.Flusher).Flush()
		io.WriteString(w, last)
	})
	fmt.Println(ln.Addr())
	log.Fatal(http.Serve(ln, nil))
}

// Status, valid stream, first response byte (us), complete response (us).
type sample [4]float64

func attempt(addr string, wire []byte) (out sample) {
	start := time.Now()
	conn, err := net.DialTimeout("tcp4", addr, 5*time.Second)
	if err != nil {
		return
	}
	defer conn.Close()
	conn.SetDeadline(start.Add(10 * time.Second))
	if _, err = conn.Write(wire); err != nil {
		return
	}
	reader := bufio.NewReader(conn)
	if _, err = reader.Peek(1); err != nil {
		return
	}
	out[2] = float64(time.Since(start).Nanoseconds()) / 1000
	resp, err := http.ReadResponse(reader, nil)
	if err != nil {
		return
	}
	out[0] = float64(resp.StatusCode)
	data, err := io.ReadAll(resp.Body)
	out[3] = float64(time.Since(start).Nanoseconds()) / 1000
	resp.Body.Close()
	if err == nil && resp.StatusCode == 200 && bytes.Contains(data, []byte("hello")) && bytes.Contains(data, []byte("data: [DONE]")) {
		out[1] = 1
	}
	return
}

func main() {
	addr := flag.String("addr", "", "target address, omit to serve")
	path := flag.String("path", "/v1/chat/completions", "endpoint")
	n := flag.Int("n", 1, "total requests")
	c := flag.Int("c", 1, "workers")
	flag.Parse()
	if *addr == "" {
		serve()
		return
	}
	auth := ""
	if key := os.Getenv("BENCH_TOKEN"); key != "" {
		auth = "Authorization: Bearer " + key + "\r\n"
	}
	wire := []byte(fmt.Sprintf("POST %s HTTP/1.1\r\nHost: %s\r\n%sContent-Type: application/json\r\nContent-Length: %d\r\nConnection: close\r\n\r\n%s", *path, *addr, auth, len(body), body))
	samples := make([]sample, *n)
	var wg sync.WaitGroup
	var next atomic.Int64
	start := time.Now()
	for i := 0; i < *c; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for {
				j := int(next.Add(1)) - 1
				if j >= *n {
					return
				}
				samples[j] = attempt(*addr, wire)
			}
		}()
	}
	wg.Wait()
	json.NewEncoder(os.Stdout).Encode(map[string]any{"seconds": time.Since(start).Seconds(), "samples": samples})
}
