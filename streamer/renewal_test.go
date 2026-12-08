package main

import (
	"bytes"
	"encoding/base64"
	"image"
	"image/color"
	"image/png"
	"testing"
	"time"
)

func testLogo(t *testing.T, w, h int) string {
	img := image.NewNRGBA(image.Rect(0, 0, w, h))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			img.Set(x, y, color.NRGBA{0, 200, 0, 255})
		}
	}
	var b bytes.Buffer
	if err := png.Encode(&b, img); err != nil {
		t.Fatal(err)
	}
	return base64.StdEncoding.EncodeToString(b.Bytes())
}

func testRenewDef(t *testing.T) *renewDef {
	d := &renewDef{Ver: 7, Title: "Renew now", Body: "Keep watching without a break", Style: "night", Secs: 12, DaysLang: "en", QR: 1, Logo: testLogo(t, 640, 220),
		Contacts: []renewContact{{Kind: "website", Value: "example.com"}, {Kind: "whatsapp", Value: "+1 (514) 555-0100"}, {Kind: "telegram", Value: "@shop"},
			{Kind: "other", Label: "Discord", Value: "shop#1"}}}
	if err := d.prepare(); err != nil {
		t.Fatal(err)
	}
	return d
}

func TestRenewalLinks(t *testing.T) {
	for _, c := range []struct {
		in   renewContact
		want string
	}{
		{renewContact{Kind: "website", Value: "example.com"}, "https://example.com"},
		{renewContact{Kind: "website", Value: "https://x.io/a"}, "https://x.io/a"},
		{renewContact{Kind: "phone", Value: "+1 (514) 555-0100"}, "tel:+15145550100"},
		{renewContact{Kind: "phone", Value: "514 555 0100"}, "tel:5145550100"},
		{renewContact{Kind: "whatsapp", Value: "+1 514-555-0100"}, "https://wa.me/15145550100"},
		{renewContact{Kind: "telegram", Value: "@shop"}, "https://t.me/shop"},
		{renewContact{Kind: "facebook", Value: "myshop"}, "https://facebook.com/myshop"},
		{renewContact{Kind: "messenger", Value: "myshop"}, "https://m.me/myshop"},
		{renewContact{Kind: "instagram", Value: "@myshop"}, "https://instagram.com/myshop"},
		{renewContact{Kind: "tiktok", Value: "@myshop"}, "https://www.tiktok.com/@myshop"},
		{renewContact{Kind: "email", Value: "a@b.c"}, "mailto:a@b.c"},
		{renewContact{Kind: "other", Label: "Signal", Value: "https://signal.me/x"}, "https://signal.me/x"},
	} {
		if got := contactLink(c.in); got != c.want {
			t.Errorf("%v: %q, want %q", c.in, got, c.want)
		}
	}
	if contactName(renewContact{Kind: "other", Label: "Discord"}) != "Discord" || contactName(renewContact{Kind: "whatsapp", Label: "Mon WhatsApp"}) != "Mon WhatsApp" || contactName(renewContact{Kind: "whatsapp"}) != "WhatsApp" {
		t.Fatal("contact names")
	}
}

func TestRenewalDrawing(t *testing.T) {
	d := testRenewDef(t)
	if b := d.logo.Bounds(); b.Dx() != 320 || b.Dy() != 110 {
		t.Fatalf("logo kept at %v", b)
	}
	img := renderRenewal(d, 3)
	if img.Bounds().Dx() != cardW || img.Bounds().Dy() != cardH {
		t.Fatalf("size %v", img.Bounds())
	}
	if c := img.NRGBAAt(96+100, 64+50); c.G != 200 || c.R != 0 {
		t.Fatalf("logo not drawn: %v", c)
	}
	// the QR code: black and white modules in its box on the right
	black, white := 0, 0
	for y := 150; y < 480; y++ {
		for x := cardW - 420; x < cardW-90; x++ {
			switch c := img.NRGBAAt(x, y); {
			case c.R == 0 && c.G == 0 && c.B == 0:
				black++
			case c.R == 255 && c.G == 255 && c.B == 255:
				white++
			}
		}
	}
	if black < 5000 || white < 5000 {
		t.Fatalf("qr code: %d black, %d white", black, white)
	}
	// the days left in the band colour
	band := cardStyles["night"].band
	found := false
	for x := 96; x < 400 && !found; x++ {
		found = img.NRGBAAt(x, 64+110+28+5) == band
	}
	if !found {
		t.Fatal("days left not drawn")
	}
	nq := *d
	nq.QR = -1
	if c := renderRenewal(&nq, 3).NRGBAAt(cardW-200, 300); c != cardStyles["night"].bg {
		t.Fatalf("no QR code: the right side is not empty (%v)", c)
	}
}

func TestRenewalBadLogo(t *testing.T) {
	for name, b64 := range map[string]string{"not base64": "%%%", "not a picture": base64.StdEncoding.EncodeToString([]byte("hello world")),
		"too big": testLogo(t, 2100, 20), "too small": testLogo(t, 4, 4)} {
		d := &renewDef{Logo: b64}
		if err := d.prepare(); err == nil || d.logo != nil {
			t.Errorf("%s: accepted", name)
		}
	}
}

func TestRenewalExpiring(t *testing.T) {
	setMu.Lock()
	old := set
	set.Videos = nil
	setMu.Unlock()
	defer func() { setMu.Lock(); set = old; setMu.Unlock() }()
	now := time.Now().Unix()
	s := &Settings{ExpDays: 7, RenewVer: map[string]int64{"40": 9}}
	mine := &rLine{ID: 9001, O: 40, Exp: now + 2*86400 + 60}
	if rn, clip := expiringNow(mine, "live", "m3u8", s); clip || rn == nil || rn.Owner != 40 || rn.Days != 3 || rn.Ver != 9 {
		t.Fatalf("reseller card on HLS: %+v %v", rn, clip)
	}
	if rn, clip := expiringNow(mine, "live", "ts", s); rn == nil || clip {
		t.Fatal("the card again until its viewer had it on his screen (renewalCard, renewMark)")
	}
	other := &rLine{ID: 9002, O: 41, Exp: now + 86400}
	if rn, clip := expiringNow(other, "live", "m3u8", s); rn != nil || clip {
		t.Fatal("no card, HLS: nothing (the clip is TS only)")
	}
	if rn, clip := expiringNow(other, "live", "ts", s); rn != nil || !clip {
		t.Fatal("no card, TS: the server's clip")
	}
	far := &rLine{ID: 9003, O: 40, Exp: now + 30*86400}
	if rn, clip := expiringNow(far, "live", "ts", s); rn != nil || clip {
		t.Fatal("not ending soon")
	}
	rs := &rLine{ID: 9004, O: 40, Exp: now + 86400, Rs: true}
	if rn, clip := expiringNow(rs, "live", "ts", s); rn != nil || clip {
		t.Fatal("restreamer line")
	}
}

// the card on the connection once a day, its pictures encoded once for every viewer of the same size
func TestRenewalOnConnection(t *testing.T) {
	in, sps := cardTestTS(t)
	d := testRenewDef(t)
	renewMu.Lock()
	renewDefs[77] = d
	renewMu.Unlock()
	res := &AuthResult{LineID: 5001, Renew: &renewReq{Owner: 77, Days: 2, Ver: 7}}
	c1, c2 := &conn{}, &conn{}
	renewalCard(c1, res)
	j := c1.card.Load()
	if j == nil || j.id >= 0 || j.secs != 12 || j.cache == nil || j.lead != renewDelay {
		t.Fatalf("job %+v", j)
	}
	renewalCard(c1, res)
	if c1.card.Load() != j {
		t.Fatal("the same viewer asking again: a second card")
	}
	var seen int64
	if c1.cardFor(&seen) != j {
		t.Fatal("the card is taken with the channel's first bytes (it waits on the channel's clock)")
	}
	// gone before it was shown (zapping): the line's next channel gets it; once seen, not again that day
	jm := &cardJob{added: time.Now(), stat: map[string]int{}}
	c1.killed = true
	renewMark(c1, jm, 5001, 0, 5*time.Millisecond)
	if renewSeenToday(5001) {
		t.Fatal("counted while not shown")
	}
	c1.killed = false
	jm.count("shown")
	c1.refs = 1
	renewMark(c1, jm, 5001, 0, 5*time.Millisecond)
	if !renewSeenToday(5001) {
		t.Fatal("seen, not counted")
	}
	renewalCard(c2, res)
	if c2.card.Load() != nil {
		t.Fatal("the same line got the card twice the same day")
	}
	c2 = &conn{}
	renewalCard(c2, &AuthResult{LineID: 5002, Renew: &renewReq{Owner: 77, Days: 2, Ver: 7}})
	j2 := c2.card.Load()
	if j2 == nil || j2.cache != j.cache || j2.id == j.id {
		t.Fatal("another line: the same pictures, its own card")
	}
	p1, p2 := j.picture(320, 240, 1, 1, int(sps[3])), j2.picture(320, 240, 1, 1, int(sps[3]))
	<-p1.ready
	if p1 != p2 || p1.err != nil || len(j.cache.pics) != 2 {
		t.Fatalf("pictures not shared: %v", p1.err)
	}
	var cur time.Time
	s := &cardState{job: j, vpid: 0x100, now: func() time.Time { return cur }, pic: p1, last: -1, lastTS: -1}
	first := int64(-1)
	base := time.Unix(1000, 0)
	for i := 0; i+188 <= len(in); i += 188 {
		p := append([]byte(nil), in[i:i+188]...)
		if int(p[1]&0x1f)<<8|int(p[2]) == 0x100 && p[1]&0x40 != 0 {
			if ts, ok := pesTime(p); ok {
				if first < 0 {
					first = ts
				}
				cur = base.Add(time.Duration(ts-first) * time.Second / 90000)
			}
		}
		s.filter(p)
	}
	if j.stat["shown"] != 1 {
		t.Fatalf("stats %v", j.stat)
	}
}

// the card on the channel's clock, as the viewer sees it: a prebuffer sent at once (one instant) still gives renewDelay
// of the channel, then the card's seconds, then the channel at its next keyframe
func TestRenewalOnChannelClock(t *testing.T) {
	in, sps := cardTestTS(t)
	now := time.Now()
	j := &cardJob{id: -900, secs: 4, img: redCard(), added: now, start: now, lead: renewDelay, pics: map[string]*cardPic{}, stat: map[string]int{}}
	pmt, vp := tsLayout(in)
	s := cardStateFor(j, pmt, vp, func(int) []byte { return sps })
	if s == nil {
		t.Fatalf("no card: %v", j.stat)
	}
	<-s.pic.ready
	s.now = func() time.Time { return now }
	first, on, off := int64(-1), int64(-1), int64(-1)
	for i := 0; i+188 <= len(in); i += 188 {
		p := append([]byte(nil), in[i:i+188]...)
		ts, ok := int64(0), false
		if int(p[1]&0x1f)<<8|int(p[2]) == s.vpid && p[1]&0x40 != 0 {
			if ts, ok = pesTime(p); ok && first < 0 {
				first = ts
			}
		}
		s.filter(p)
		if ok && s.on && on < 0 {
			on = ts - first
		}
		if ok && s.done && off < 0 {
			off = ts - first
		}
	}
	if on < 3*90000 || on > 3*90000+3600 || off < 7*90000 || off > 8*90000+3600 || j.stat["shown"] != 1 || j.stat["ended"] != 1 {
		t.Fatalf("card from %.2f s to %.2f s of the channel, stats %v", float64(on)/90000, float64(off)/90000, j.stat)
	}
}

func TestRenewalLanguages(t *testing.T) {
	for lang, want := range map[string][2]string{"en": {"Your subscription ends in 1 day", "Your subscription ends in 4 days"},
		"fr": {"Votre abonnement se termine dans 1 jour", "Votre abonnement se termine dans 4 jours"}, "es": {"Su suscripción termina en 1 día", "Su suscripción termina en 4 días"},
		"pt": {"Sua assinatura termina em 1 dia", "Sua assinatura termina em 4 dias"}, "de": {"Ihr Abonnement endet in 1 Tag", "Ihr Abonnement endet in 4 Tagen"}, "off": {"", ""}} {
		if a, b := daysLeftText(lang, 1), daysLeftText(lang, 4); a != want[0] || b != want[1] {
			t.Errorf("%s: %q %q", lang, a, b)
		}
	}
	if scanText("fr", "WhatsApp") != "Scannez : WhatsApp" || scanText("off", "WhatsApp") != "WhatsApp" {
		t.Fatal("QR caption")
	}
	// no days line: the title comes first under the logo
	d := testRenewDef(t)
	d.DaysLang = "off"
	if c := renderRenewal(d, 3).NRGBAAt(100, 64+110+28+5); c == cardStyles["night"].band {
		t.Fatal("days line drawn while off")
	}
}

func TestCardJanitorFreesPictures(t *testing.T) {
	j := &cardJob{id: 991, secs: 5, img: redCard(), added: time.Now().Add(-(cardPendTTL + 2*time.Minute)), pics: map[string]*cardPic{}, stat: map[string]int{}}
	cardMu.Lock()
	cardJobs[j.id] = j
	cardJobs[992] = &cardJob{id: 992, added: time.Now().Add(-2 * time.Hour), pics: map[string]*cardPic{}, stat: map[string]int{}}
	cardMu.Unlock()
	cardSweep()
	cardMu.Lock()
	_, kept := cardJobs[991]
	_, old := cardJobs[992]
	cardMu.Unlock()
	if !kept || old || j.img != nil || j.pics != nil {
		t.Fatalf("kept %v old %v img %v", kept, old, j.img != nil)
	}
	if p := j.picture(320, 240, 1, 1, 30); p.err == nil {
		t.Fatal("a picture after the card's time")
	}
}

// made ahead: one card per day left, encoded for the sizes in use; a viewer then gets a picture already made
// a server without viewers (the main) makes no card ahead, and drops the ones it had
func TestRenewalNotMadeWithoutViewers(t *testing.T) {
	if connCount() != 0 {
		t.Skip("connections open")
	}
	setMu.Lock()
	old := set
	set.ExpDays, set.RenewVer = 7, map[string]int64{"79": 7}
	setMu.Unlock()
	defer func() { setMu.Lock(); set = old; setMu.Unlock() }()
	renewMu.Lock()
	renewDefs[79] = testRenewDef(t)
	renewMu.Unlock()
	renewTemplate(79, 7, 2)
	renewTick()
	renewMu.Lock()
	n := len(renewTpl)
	renewMu.Unlock()
	if n != 0 {
		t.Fatalf("%d cards kept on a server without viewers", n)
	}
}

func TestRenewalMadeAhead(t *testing.T) {
	setMu.Lock()
	old := set
	set.ExpDays, set.RenewVer = 7, map[string]int64{"78": 7}
	setMu.Unlock()
	defer func() { setMu.Lock(); set = old; setMu.Unlock() }()
	cardSizesMu.Lock()
	cardSizes = map[[4]int]time.Time{}
	cardSizesMu.Unlock()
	d := testRenewDef(t)
	renewMu.Lock()
	renewDefs[78] = d
	renewMu.Unlock()
	start := time.Now()
	renewPrepare()
	took := time.Since(start)
	var bytes, n int
	renewMu.Lock()
	for k, j := range renewTpl {
		if k.owner != 78 {
			continue
		}
		n++
		if j.img != nil || len(j.pics) != 2 {
			t.Fatalf("days %d: picture kept %v, encodings %d", k.days, j.img != nil, len(j.pics))
		}
		for _, p := range j.pics {
			for _, au := range p.aus {
				bytes += len(au)
			}
		}
	}
	renewMu.Unlock()
	if n != 7 {
		t.Fatalf("%d cards made ahead", n)
	}
	t.Logf("7 days x 2 sizes in %v, %d KB kept", took, bytes/1024)
	j := renewTemplate(78, 7, 3)
	before := len(j.pics)
	at := time.Now()
	p := j.picture(1280, 720, 1, 1, 41)
	<-p.ready
	if p.err != nil || time.Since(at) > 50*time.Millisecond || len(j.pics) != before+1 {
		t.Fatalf("not ready at once: %v %v %d", p.err, time.Since(at), len(j.pics))
	}
	if lv := spsLevel(p.aus[0]); lv != 41 {
		t.Fatalf("level %d", lv)
	}
	if base := j.pics["1280x720@1:1"]; spsLevel(base.aus[0]) == 41 {
		t.Fatal("the shared encoding was changed")
	}
	// turned off: it leaves the memory
	setMu.Lock()
	set.RenewVer = map[string]int64{}
	setMu.Unlock()
	renewSweep()
	renewMu.Lock()
	_, def := renewDefs[78]
	left := 0
	for k := range renewTpl {
		if k.owner == 78 {
			left++
		}
	}
	renewMu.Unlock()
	if def || left != 0 {
		t.Fatalf("still kept: def %v, %d cards", def, left)
	}
}

func spsLevel(au []byte) int {
	for k := 0; k+6 < len(au); k++ {
		if au[k] == 0 && au[k+1] == 0 && au[k+2] == 1 && au[k+3]&0x1f == 7 {
			return int(au[k+6])
		}
	}
	return -1
}
