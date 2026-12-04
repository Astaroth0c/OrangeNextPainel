package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strconv"
	"sync"
	"time"
)

// Where each created channel is in its list, kept on disk: after an engine update (handover) or a restart the channel
// goes on with the item that was playing (from its start: no position inside a file), or the next one when it was
// nearly over, instead of item 1.

type plPos struct {
	Src   string  `json:"src"`
	Index int     `json:"index"`
	Start int64   `json:"start"` // unix
	Dur   float64 `json:"dur"`   // seconds, 0 = unknown
}

var (
	posMu  sync.Mutex
	posAll map[int64]plPos // read from the file on first use
)

func posFile() string { return filepath.Join(filepath.Dir(replicaFile()), "created_pos.json") }

func posLoadLocked() {
	if posAll != nil {
		return
	}
	posAll = map[int64]plPos{}
	if b, err := os.ReadFile(posFile()); err == nil {
		json.Unmarshal(b, &posAll)
	}
}

func loadPos(id int64) plPos {
	posMu.Lock()
	defer posMu.Unlock()
	posLoadLocked()
	return posAll[id]
}

func savePos(id int64, p plPos) {
	posMu.Lock()
	defer posMu.Unlock()
	posLoadLocked()
	posAll[id] = p
	old := time.Now().Add(-60 * 24 * time.Hour).Unix() // deleted channels
	for k, v := range posAll {
		if v.Start < old {
			delete(posAll, k)
		}
	}
	b, _ := json.Marshal(posAll)
	tmp := posFile() + ".tmp" + strconv.Itoa(os.Getpid()) // the old and the new engine both write during a handover
	if os.WriteFile(tmp, b, 0o600) == nil {
		os.Rename(tmp, posFile())
	}
}

// from: the index to start at; 0 when the item is no longer in the list
func (p plPos) from(items []plItem) int {
	if p.Src == "" {
		return 0
	}
	at := -1
	if p.Index >= 0 && p.Index < len(items) && items[p.Index].src == p.Src {
		at = p.Index
	} else {
		for i, it := range items {
			if it.src == p.Src {
				at = i
				break
			}
		}
	}
	if at < 0 {
		return 0
	}
	if p.Dur > 0 && float64(time.Now().Unix()-p.Start) >= 0.9*p.Dur {
		return (at + 1) % len(items)
	}
	return at
}
