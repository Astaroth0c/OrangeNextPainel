package main

import (
	"bytes"
	"encoding/json"
	"image"
	"image/color"
	"image/draw"
	"image/png"
	"net/http"
	"strings"
	"sync"

	"golang.org/x/image/font"
	"golang.org/x/image/font/gofont/gobold"
	"golang.org/x/image/font/gofont/gomono"
	"golang.org/x/image/font/gofont/goregular"
	"golang.org/x/image/font/opentype"
	"golang.org/x/image/math/fixed"
)

// The announcement card's picture, drawn here from the admin's text (1280x720, Go fonts: Latin with accents, Greek,
// Cyrillic); every engine draws the same picture from the same text

const cardW, cardH = 1280, 720

type cardText struct {
	Title string `json:"title"`
	Body  string `json:"body"`
	Style string `json:"style"`
	Brand string `json:"brand"`
}

type cardStyle struct{ bg, band, title, body, foot, pill, accent color.NRGBA } // pill: text on the band colour; accent: names on the background

var cardStyles = map[string]cardStyle{
	"night": {rgb(0x0b1220), rgb(0x2563eb), rgb(0xffffff), rgb(0xcbd5e1), rgb(0x64748b), rgb(0xffffff), rgb(0x93c5fd)},
	"alert": {rgb(0x1c1206), rgb(0xf59e0b), rgb(0xfde68a), rgb(0xfef3c7), rgb(0xa16207), rgb(0x1c1206), rgb(0xf59e0b)},
	"light": {rgb(0xf8fafc), rgb(0x0f172a), rgb(0x0f172a), rgb(0x334155), rgb(0x64748b), rgb(0xffffff), rgb(0x1d4ed8)},
}

// the Go font faces are not safe for concurrent use: one card drawn at a time
var cardDrawMu sync.Mutex

func rgb(v uint32) color.NRGBA { return color.NRGBA{byte(v >> 16), byte(v >> 8), byte(v), 255} }

var (
	cardFontsOnce sync.Once
	cardFaces     [3]font.Face // title, body, brand
)

func cardFonts() [3]font.Face {
	cardFontsOnce.Do(func() {
		for i, f := range []struct {
			ttf  []byte
			size float64
		}{{gobold.TTF, 64}, {goregular.TTF, 40}, {gomono.TTF, 26}} {
			ft, err := opentype.Parse(f.ttf)
			if err == nil {
				cardFaces[i], _ = opentype.NewFace(ft, &opentype.FaceOptions{Size: f.size, DPI: 72, Hinting: font.HintingFull})
			}
		}
	})
	return cardFaces
}

// cardWrap: the text in lines no wider than max (a word longer than a line is cut)
func cardWrap(f font.Face, text string, max int) []string {
	var out []string
	limit := fixed.I(max)
	for _, para := range strings.Split(strings.ReplaceAll(text, "\r", ""), "\n") {
		line := ""
		for _, w := range strings.Fields(para) {
			for font.MeasureString(f, w) > limit && len(w) > 1 {
				n := len(w) - 1
				for n > 1 && font.MeasureString(f, w[:n]) > limit {
					n--
				}
				for n > 1 && !utf8Start(w[n]) {
					n--
				}
				if line != "" {
					out = append(out, line)
					line = ""
				}
				out = append(out, w[:n])
				w = w[n:]
			}
			t := w
			if line != "" {
				t = line + " " + w
			}
			if font.MeasureString(f, t) > limit && line != "" {
				out = append(out, line)
				line = w
			} else {
				line = t
			}
		}
		out = append(out, line)
	}
	return out
}

func utf8Start(b byte) bool { return b&0xc0 != 0x80 }

func renderCard(t cardText) *image.NRGBA {
	cardDrawMu.Lock()
	defer cardDrawMu.Unlock()
	s, ok := cardStyles[t.Style]
	if !ok {
		s = cardStyles["night"]
	}
	img := image.NewNRGBA(image.Rect(0, 0, cardW, cardH))
	draw.Draw(img, img.Bounds(), &image.Uniform{s.bg}, image.Point{}, draw.Src)
	draw.Draw(img, image.Rect(96, 150, 108, 450), &image.Uniform{s.band}, image.Point{}, draw.Src)
	fs := cardFonts()
	text := func(f font.Face, c color.NRGBA, x, y int, str string) {
		if f == nil {
			return
		}
		d := &font.Drawer{Dst: img, Src: &image.Uniform{c}, Face: f, Dot: fixed.P(x, y+f.Metrics().Ascent.Ceil())}
		d.DrawString(str)
	}
	tl := cardWrap(fs[0], strings.TrimSpace(t.Title), cardW-260)
	if strings.TrimSpace(t.Title) == "" {
		tl = nil
	}
	if len(tl) > 2 {
		tl = tl[:2]
	}
	for i, l := range tl {
		text(fs[0], s.title, 140, 150+i*76, l)
	}
	top := 150 + len(tl)*76
	if len(tl) > 0 {
		top += 28
	}
	bl := cardWrap(fs[1], strings.TrimSpace(t.Body), cardW-260)
	if n := max(1, (cardH-120-top)/52); len(bl) > n {
		bl = bl[:n]
	}
	for i, l := range bl {
		text(fs[1], s.body, 140, top+i*52, l)
	}
	if b := strings.TrimSpace(t.Brand); b != "" {
		text(fs[2], s.foot, 140, cardH-80, b)
	}
	return img
}

// POST /card_render {title, body, style, brand} -> the card as PNG (the panel's preview and its history)
func handleCardRender(w http.ResponseWriter, r *http.Request) {
	var t cardText
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10)).Decode(&t); err != nil {
		http.Error(w, `{"error":"bad request"}`, 400)
		return
	}
	var b bytes.Buffer
	png.Encode(&b, renderCard(t))
	w.Header().Set("Content-Type", "image/png")
	w.Write(b.Bytes())
}
