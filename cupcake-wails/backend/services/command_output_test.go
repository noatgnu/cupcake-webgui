package services

import (
	"bufio"
	"reflect"
	"strings"
	"testing"
	"time"
)

type recordedOutput struct {
	lines    []string
	progress []string
	percents []int
}

func readAll(input string, interval time.Duration) recordedOutput {
	var got recordedOutput
	reader := newCommandOutputReader(
		func(line string) { got.lines = append(got.lines, line) },
		func(text string, percent int) {
			got.progress = append(got.progress, text)
			got.percents = append(got.percents, percent)
		},
	)
	reader.interval = interval
	reader.read(bufio.NewReader(strings.NewReader(input)))
	return got
}

func TestProgressBarRedrawsAreProgressNotLines(t *testing.T) {
	var bar strings.Builder
	bar.WriteString("Loading UBERON\n")
	for done := 0; done <= 200; done++ {
		bar.WriteString("\rLoading terms: " + strings.Repeat(" ", 0))
		bar.WriteString(map[bool]string{true: "50%|#####     | ", false: "0%|          | "}[done >= 100])
		bar.WriteString(strings.Repeat("x", done%3))
	}
	bar.WriteString("\rLoading terms: 100%|##########| 200/200\n")
	got := readAll(bar.String(), time.Hour)
	want := []string{"Loading UBERON", "Loading terms: 100%|##########| 200/200"}
	if !reflect.DeepEqual(got.lines, want) {
		t.Fatalf("lines = %q, want %q", got.lines, want)
	}
	if !reflect.DeepEqual(got.percents, []int{0, 50}) {
		t.Fatalf("progress percents = %v, want one update per change", got.percents)
	}
}

func TestWindowsLineEndingsStayLines(t *testing.T) {
	got := readAll("first\r\nsecond\r\n", time.Hour)
	if !reflect.DeepEqual(got.lines, []string{"first", "second"}) || len(got.progress) != 0 {
		t.Fatalf("lines = %q, progress = %q", got.lines, got.progress)
	}
}

func TestProgressWithoutPercentIsThrottled(t *testing.T) {
	got := readAll("\rworking 1\rworking 2\rworking 3\rdone\n", time.Hour)
	if !reflect.DeepEqual(got.progress, []string{"working 1"}) {
		t.Fatalf("progress = %q, want only the first update within the interval", got.progress)
	}
	if !reflect.DeepEqual(got.lines, []string{"done"}) {
		t.Fatalf("lines = %q", got.lines)
	}
	if !reflect.DeepEqual(readAll("\ra\rb\rc\n", 0).progress, []string{"a", "b"}) {
		t.Fatal("with no interval every update should be sent")
	}
}

func TestProgressPercent(t *testing.T) {
	cases := map[string]int{
		"Loading NCBI Taxonomy:  37%|███▋      | 1000/2700": 37,
		"Downloaded 10MB/40MB (25.0%)":                      -1,
		"no progress here":                                  -1,
	}
	for text, want := range cases {
		if got := ProgressPercent(text); got != want {
			t.Errorf("ProgressPercent(%q) = %d, want %d", text, got, want)
		}
	}
}
