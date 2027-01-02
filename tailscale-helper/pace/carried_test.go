package pace

import (
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"testing"
	"time"
)

// The app names a task that fills the link by what its relay carried, the only
// count of a download on Windows (src/core/placed/relayWords.ts reads this word).
func TestARelayTellsWhatItCarriedWhileItRuns(t *testing.T) {
	folder := t.TempDir()
	path := filepath.Join(folder, fmt.Sprintf("relay-%d", os.Getpid()))
	r, err := newRelay(options{folder: folder, away: func() bool { return true }})
	if err != nil {
		t.Fatal(err)
	}
	r.meter.pay(time.Now(), 4321)
	r.start()
	whole := regexp.MustCompile(`^\d{13} 4321 -\n$`)
	deadline := time.Now().Add(10 * time.Second)
	for {
		word, _ := os.ReadFile(path)
		if whole.Match(word) {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("the relay's word is %q", word)
		}
		time.Sleep(10 * time.Millisecond)
	}
	r.carried.say(time.UnixMilli(1_798_757_023_538), 5, 430*time.Millisecond)
	if word, _ := os.ReadFile(path); string(word) != "1798757023538 5 430\n" {
		t.Fatalf("the relay's word is %q", word)
	}
	r.close()
	r.carried.say(time.Now(), 6, 0)
	if left, _ := os.ReadDir(folder); len(left) != 1 || left[0].Name() != askingFile {
		t.Fatalf("left behind: %v", left)
	}
}
