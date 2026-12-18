package services

import (
	"bufio"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

const progressInterval = 200 * time.Millisecond

var progressPercent = regexp.MustCompile(`(\d{1,3})%\|`)

type CommandProgress struct {
	Command string `json:"command"`
	Text    string `json:"text"`
	Percent int    `json:"percent"`
}

type commandOutputReader struct {
	onLine      func(string)
	onProgress  func(text string, percent int)
	interval    time.Duration
	mu          sync.Mutex
	lastSent    time.Time
	lastPercent int
}

func newCommandOutputReader(onLine func(string), onProgress func(string, int)) *commandOutputReader {
	return &commandOutputReader{onLine: onLine, onProgress: onProgress, interval: progressInterval, lastPercent: -2}
}

func ProgressPercent(text string) int {
	match := progressPercent.FindStringSubmatch(text)
	if match == nil {
		return -1
	}
	percent, err := strconv.Atoi(match[1])
	if err != nil || percent > 100 {
		return -1
	}
	return percent
}

func (r *commandOutputReader) progress(text string) {
	text = strings.TrimSpace(text)
	if text == "" || r.onProgress == nil {
		return
	}
	percent := ProgressPercent(text)
	r.mu.Lock()
	now := time.Now()
	send := percent != r.lastPercent || now.Sub(r.lastSent) >= r.interval
	if send {
		r.lastSent = now
		r.lastPercent = percent
	}
	r.mu.Unlock()
	if send {
		r.onProgress(text, percent)
	}
}

func (r *commandOutputReader) read(reader *bufio.Reader) {
	var segment strings.Builder
	flushLine := func() {
		if segment.Len() > 0 {
			r.onLine(segment.String())
			segment.Reset()
		}
	}
	for {
		char, err := reader.ReadByte()
		if err != nil {
			flushLine()
			return
		}
		switch char {
		case '\n':
			flushLine()
		case '\r':
			if reader.Buffered() > 0 {
				if next, _ := reader.Peek(1); len(next) == 1 && next[0] == '\n' {
					continue
				}
			}
			r.progress(segment.String())
			segment.Reset()
		default:
			segment.WriteByte(char)
		}
	}
}
