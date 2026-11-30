package main

import "testing"

func TestSameIPSubnet(t *testing.T) {
	cases := []struct {
		a, b   string
		subnet bool
		want   bool
	}{
		{"203.0.113.5", "203.0.113.5", false, true},
		{"203.0.113.5", "203.0.113.9", false, false},
		{"203.0.113.5", "203.0.113.9", true, true},
		{"203.0.113.5", "203.0.114.5", true, false},
		{"2001:db8:1:2::1", "2001:db8:1:2::ff", true, true},
		{"2001:db8:1:2::1", "2001:db8:1:3::1", true, false},
		{"203.0.113.5", "2001:db8::1", true, false},
	}
	for _, c := range cases {
		if got := sameIP(c.a, c.b, c.subnet); got != c.want {
			t.Errorf("sameIP(%s, %s, %v) = %v", c.a, c.b, c.subnet, got)
		}
	}
}

func TestCountriesNetworksOneIP(t *testing.T) {
	s := Settings{AllowCC: "CA, us;FR"}
	if !s.ccAllowed("US") || !s.ccAllowed("ca") || s.ccAllowed("DE") || !s.ccAllowed("") {
		t.Fatal("allowed countries")
	}
	if !(Settings{}).ccAllowed("DE") {
		t.Fatal("empty list allows every country")
	}
	if netKind(16509) != "hosting" || netKind(9009) != "vpn" || netKind(577) != "" || netKind(0) != "" {
		t.Fatal("network kinds")
	}
	b := Settings{BlockHosting: true}
	if b.netBlocked("hosting") == "" || b.netBlocked("vpn") != "" {
		t.Fatal("hosting blocking")
	}
	o := Settings{No2ndIP: true, No2ndMax: 2, RsMultiIP: true}
	if !o.no2nd(&rLine{Max: 2}) || o.no2nd(&rLine{Max: 3}) || o.no2nd(&rLine{Max: 1, Rs: true}) {
		t.Fatal("one IP per line up to N connections")
	}
	if (Settings{}).ispLock() != true {
		t.Fatal("ISP lock on by default")
	}
}
