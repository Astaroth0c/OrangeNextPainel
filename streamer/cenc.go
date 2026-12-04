package main

import (
	"crypto/aes"
	"crypto/cipher"
	"encoding/hex"
	"errors"
	"strings"
	"sync/atomic"
)

// ClearKey: "KID:KEY" lines (hex, KID may contain dashes); a single KEY alone applies to every KID
type keySet struct {
	byKid map[[16]byte][]byte
	any   []byte
}

func parseKeys(s string) *keySet {
	ks := &keySet{byKid: map[[16]byte][]byte{}}
	for _, l := range strings.FieldsFunc(s, func(r rune) bool { return r == '\n' || r == ',' || r == ';' || r == ' ' }) {
		l = strings.ReplaceAll(strings.TrimSpace(l), "-", "")
		kidS, keyS, ok := strings.Cut(l, ":")
		if !ok {
			kidS, keyS = "", kidS
		}
		key, err := hex.DecodeString(keyS)
		if err != nil || len(key) != 16 {
			continue
		}
		if kid, err := hex.DecodeString(kidS); err == nil && len(kid) == 16 {
			var k [16]byte
			copy(k[:], kid)
			ks.byKid[k] = key
		} else if kidS == "" {
			ks.any = key
		}
	}
	return ks
}

func (ks *keySet) empty() bool { return ks == nil || (len(ks.byKid) == 0 && ks.any == nil) }

func (ks *keySet) key(kid [16]byte) []byte {
	if ks == nil {
		return nil
	}
	if k, ok := ks.byKid[kid]; ok {
		return k
	}
	if ks.any != nil {
		return ks.any
	}
	if len(ks.byKid) == 1 {
		for _, k := range ks.byKid {
			return k
		}
	}
	return nil
}

var errNoKey = errors.New("no ClearKey for this content (check KID:KEY)")

// trackLabel: "video", "audio fra", "subtitles eng" for the admin
func trackLabel(kind, lang string) string {
	k := map[string]string{"vide": "video", "soun": "audio", "text": "subtitles", "subt": "subtitles"}[kind]
	if k == "" {
		k = kind
	}
	if l := iso639(lang); l != "" {
		return k + " " + l
	}
	return k
}

// work counters (instrumentation): segments decrypted, HLS renditions built / served from cache
var wDecrypts, wConversions, wRendHits atomic.Int64

func workStats() map[string]int64 {
	return map[string]int64{"decrypts": wDecrypts.Load(), "conversions": wConversions.Load(), "rend_hits": wRendHits.Load()}
}

// decryptInPlace decrypts every sample of an encrypted track in its own bytes (CTR and CBCS keep the length); the key
// is checked before anything is written
func decryptInPlace(tr *mp4Track, ks *keySet, samples []mp4Sample) error {
	if tr.enc == nil {
		return nil
	}
	key := ks.key(tr.enc.kid)
	if key == nil {
		return errNoKey
	}
	wDecrypts.Add(1)
	blk, err := aes.NewCipher(key)
	if err != nil {
		return err
	}
	for i := range samples {
		s := &samples[i]
		if s.clear {
			continue
		}
		out := s.data
		iv := s.iv
		if len(iv) == 0 {
			iv = tr.enc.constIV
		}
		switch tr.enc.scheme {
		case "cbcs", "cbc1":
			decryptCBCS(blk, iv, out, s.subs, tr.enc.crypt, tr.enc.skip)
		default:
			decryptCTR(blk, iv, out, s.subs)
		}
		s.clear = true // done: never decrypted twice
	}
	return nil
}

func decryptCTR(blk cipher.Block, iv, b []byte, subs []subSample) {
	ctr := make([]byte, 16)
	copy(ctr, iv)
	st := cipher.NewCTR(blk, ctr)
	if len(subs) == 0 {
		st.XORKeyStream(b, b)
		return
	}
	pos := 0
	for _, s := range subs {
		pos += int(s.clear)
		end := min(pos+int(s.protected), len(b))
		if pos < end {
			st.XORKeyStream(b[pos:end], b[pos:end])
		}
		pos = end
	}
}

// cbcs: the CBC chain restarts with the same IV for every subsample; pattern = crypt encrypted blocks then skip clear blocks
func decryptCBCS(blk cipher.Block, iv, b []byte, subs []subSample, crypt, skip int) {
	if len(iv) < 16 {
		iv = append(append([]byte{}, iv...), make([]byte, 16-len(iv))...)
	}
	ranges := subs
	if len(ranges) == 0 {
		ranges = []subSample{{0, uint32(len(b))}}
	}
	pos := 0
	for _, s := range ranges {
		pos += int(s.clear)
		end := min(pos+int(s.protected), len(b))
		dec := cipher.NewCBCDecrypter(blk, iv[:16])
		p := pos
		for p+16 <= end {
			if crypt == 0 {
				n := (end - p) / 16 * 16
				dec.CryptBlocks(b[p:p+n], b[p:p+n])
				break
			}
			n := min(crypt*16, (end-p)/16*16)
			dec.CryptBlocks(b[p:p+n], b[p:p+n])
			p += n + skip*16
		}
		pos = end
	}
}
