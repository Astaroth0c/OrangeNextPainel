package main

import (
	"bufio"
	"math"
	"os"
	"runtime/debug"
	"runtime/metrics"
	"strconv"
	"strings"
	"sync/atomic"
	"time"
)

// Self-adjusting Go memory limit: follows what the machine (or the service's cgroup) can still give,
// re-evaluated every 15 s. NP_MEMLIMIT_MB=<number> keeps a fixed limit instead.

var (
	memLimit atomic.Int64
	memAuto  bool
)

func memInit() {
	if n, err := strconv.Atoi(strings.TrimSpace(os.Getenv("NP_MEMLIMIT_MB"))); err == nil && n > 0 {
		memLimit.Store(int64(n) << 20)
		debug.SetMemoryLimit(int64(n) << 20)
		return
	}
	memAuto = true
	memTune()
	go func() {
		for range time.Tick(15 * time.Second) {
			memTune()
		}
	}()
}

func memTune() {
	total, avail := sysMem()
	if total <= 0 {
		return
	}
	used, _ := goMem()
	reserve := max(total/10, 1<<30)         // left to the system and the other programs
	lim := min(used+avail-reserve, total/2) // never more than half of the machine
	lim = max(lim, 512<<20)
	if old := memLimit.Load(); old == 0 || math.Abs(float64(lim-old)) > float64(old)/20 {
		memLimit.Store(lim)
		debug.SetMemoryLimit(lim)
	}
}

// goMem: memory the Go runtime holds from the system, and the live heap after the last GC
func goMem() (used, live int64) {
	s := []metrics.Sample{{Name: "/memory/classes/total:bytes"}, {Name: "/memory/classes/heap/released:bytes"}, {Name: "/gc/heap/live:bytes"}}
	metrics.Read(s)
	v := func(i int) int64 {
		if s[i].Value.Kind() == metrics.KindUint64 {
			return int64(s[i].Value.Uint64())
		}
		return 0
	}
	return v(0) - v(1), v(2)
}

// sysMem: total and available memory, the tighter of the machine and this service's cgroup
func sysMem() (total, avail int64) {
	if f, err := os.Open("/proc/meminfo"); err == nil {
		sc := bufio.NewScanner(f)
		for sc.Scan() {
			k, v, _ := strings.Cut(sc.Text(), ":")
			n, _ := strconv.ParseInt(strings.TrimSuffix(strings.TrimSpace(v), " kB"), 10, 64)
			switch k {
			case "MemTotal":
				total = n << 10
			case "MemAvailable":
				avail = n << 10
			}
		}
		f.Close()
	}
	if b, err := os.ReadFile("/proc/self/cgroup"); err == nil {
		for _, l := range strings.Split(string(b), "\n") {
			if p, ok := strings.CutPrefix(l, "0::"); ok {
				dir := "/sys/fs/cgroup" + strings.TrimSpace(p)
				mx, e1 := os.ReadFile(dir + "/memory.max")
				cur, e2 := os.ReadFile(dir + "/memory.current")
				m, e3 := strconv.ParseInt(strings.TrimSpace(string(mx)), 10, 64)
				c, e4 := strconv.ParseInt(strings.TrimSpace(string(cur)), 10, 64)
				if e1 == nil && e2 == nil && e3 == nil && e4 == nil && m > 0 {
					total = min(total, m)
					avail = min(avail, m-c)
				}
			}
		}
	}
	return total, avail
}

func memStats() map[string]any {
	used, live := goMem()
	s := []metrics.Sample{{Name: "/gc/heap/goal:bytes"}, {Name: "/memory/classes/heap/objects:bytes"}, {Name: "/gc/cycles/total:gc-cycles"},
		{Name: "/sched/goroutines:goroutines"}, {Name: "/cpu/classes/gc/total:cpu-seconds"}, {Name: "/cpu/classes/total:cpu-seconds"}, {Name: "/memory/classes/heap/released:bytes"}}
	metrics.Read(s)
	u := func(i int) uint64 {
		if s[i].Value.Kind() == metrics.KindUint64 {
			return s[i].Value.Uint64()
		}
		return 0
	}
	f := func(i int) float64 {
		if s[i].Value.Kind() == metrics.KindFloat64 {
			return s[i].Value.Float64()
		}
		return 0
	}
	gcPct := 0.0
	if t := f(5); t > 0 {
		gcPct = math.Round(1000*f(4)/t) / 10
	}
	return map[string]any{"used": used, "live": live, "limit": memLimit.Load(), "auto": memAuto, "heap_goal": u(0), "heap_objects": u(1),
		"gc_cycles": u(2), "goroutines": u(3), "gc_cpu_pct": gcPct, "released": u(6), "work": workStats(), "manager": memInfo()}
}
