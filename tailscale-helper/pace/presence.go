package pace

import (
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
)

// The app and a relay meet in one folder (src/core/placed/downloadPresence.ts):
// a relay touches askingFile while it runs, and the app keeps writing
// presenceFile while that is fresh. Each relay also keeps writing what it
// carried to a file of its own, for the app's reading of this computer's network
// (src/core/placed/relayWords.ts). Both sides read the same computer's clock.
const (
	askingFile   = "asking"
	presenceFile = "presence"
	// presenceKept is how old the app's word may be. An app that quit, froze or
	// never answered leaves an older one, or none, which counts as in use.
	presenceKept = 6 * time.Second
)

// nobodyThere reads the app's word. Only a whole, fresh "away" says so.
func nobodyThere(text string, now time.Time) bool {
	stamp, ok := strings.CutPrefix(text, "away ")
	if !ok {
		return false
	}
	stamp, ok = strings.CutSuffix(stamp, "\n")
	if !ok {
		return false
	}
	at, err := strconv.ParseInt(stamp, 10, 64)
	if err != nil {
		return false
	}
	age := now.UnixMilli() - at
	return age >= 0 && age <= presenceKept.Milliseconds()
}

func readAway(folder string, now time.Time) bool {
	if folder == "" {
		return false
	}
	text, err := os.ReadFile(filepath.Join(folder, presenceFile))
	return err == nil && nobodyThere(string(text), now)
}

func ask(folder string, now time.Time) {
	if folder == "" {
		return
	}
	path := filepath.Join(folder, askingFile)
	if os.Chtimes(path, now, now) != nil {
		_ = os.WriteFile(path, nil, 0o600)
	}
}

// carried is the file a relay tells the app in, named for its own process.
type carried struct {
	path string
	mu   sync.Mutex
	gone bool
}

func newCarried(folder string) *carried {
	return &carried{
		path: filepath.Join(folder, fmt.Sprintf("relay-%d", os.Getpid())),
		gone: folder == "",
	}
}

// say writes the bytes brought so far and how late answers come; a negative
// time is one nobody knows.
func (c *carried) say(now time.Time, bytes int64, late time.Duration) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.gone {
		return
	}
	lateness := "-"
	if late >= 0 {
		lateness = strconv.FormatInt(late.Milliseconds(), 10)
	}
	// Renamed into place, so a reader never meets half a word.
	word := fmt.Sprintf("%d %d %s\n", now.UnixMilli(), bytes, lateness)
	if os.WriteFile(c.path+".new", []byte(word), 0o600) == nil {
		_ = os.Rename(c.path+".new", c.path)
	}
}

// end takes the file away: the download is over.
func (c *carried) end() {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.gone {
		return
	}
	c.gone = true
	_ = os.Remove(c.path + ".new")
	_ = os.Remove(c.path)
}
