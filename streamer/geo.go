package main

import (
	"compress/gzip"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/netip"
	"os"
	"path/filepath"
	"sync/atomic"
	"time"

	"github.com/oschwald/maxminddb-golang/v2"
)

// IP -> country and network (ASN) with the free DB-IP Lite databases (CC BY 4.0, "IP Geolocation by DB-IP"), refreshed monthly
var geoCC, geoASN atomic.Pointer[maxminddb.Reader]

func geoLoop() {
	dir := filepath.Join(filepath.Dir(replicaFile()), "geo")
	os.MkdirAll(dir, 0750)
	for {
		for name, p := range map[string]*atomic.Pointer[maxminddb.Reader]{"country": &geoCC, "asn": &geoASN} {
			f := filepath.Join(dir, name+".mmdb")
			fresh := false
			if st, err := os.Stat(f); err != nil || time.Since(st.ModTime()) > 32*24*time.Hour {
				if err := geoFetch(name, f); err != nil {
					log.Printf("geoip %s: %v", name, err)
				} else {
					fresh = true
				}
			}
			if p.Load() == nil || fresh {
				if r, err := maxminddb.Open(f); err == nil {
					if old := p.Swap(r); old != nil {
						go func() { time.Sleep(time.Minute); old.Close() }()
					}
				}
			}
		}
		time.Sleep(24 * time.Hour)
	}
}

var geoClient = &http.Client{Timeout: 5 * time.Minute}

func geoFetch(name, dst string) error {
	now := time.Now().UTC()
	var last error
	for _, m := range []time.Time{now, now.AddDate(0, -1, 0)} { // this month's file appears a few days in
		resp, err := geoClient.Get(fmt.Sprintf("https://download.db-ip.com/free/dbip-%s-lite-%s.mmdb.gz", name, m.Format("2006-01")))
		if err != nil {
			last = err
			continue
		}
		if resp.StatusCode != 200 {
			resp.Body.Close()
			last = fmt.Errorf("download answered %d", resp.StatusCode)
			continue
		}
		zr, err := gzip.NewReader(resp.Body)
		if err == nil {
			tmp := dst + ".tmp"
			var f *os.File
			if f, err = os.Create(tmp); err == nil {
				_, err = io.Copy(f, io.LimitReader(zr, 512<<20))
				f.Close()
				if err == nil {
					if _, err = maxminddb.Open(tmp); err == nil {
						err = os.Rename(tmp, dst)
					}
				}
				if err != nil {
					os.Remove(tmp)
				}
			}
		}
		resp.Body.Close()
		if err == nil {
			log.Printf("geoip %s database updated", name)
			return nil
		}
		last = err
	}
	return last
}

// geoISP: the network (AS) number and its owner's name, for Lines > Lock to internet provider
func geoISP(ip string) (uint, string) {
	a, err := netip.ParseAddr(ip)
	r := geoASN.Load()
	if err != nil || r == nil {
		return 0, ""
	}
	var rec struct {
		ASN uint   `maxminddb:"autonomous_system_number"`
		Org string `maxminddb:"autonomous_system_organization"`
	}
	if r.Lookup(a.Unmap()).Decode(&rec) != nil {
		return 0, ""
	}
	return rec.ASN, rec.Org
}

// geo returns the country code and network number of an IP ("" / 0 when unknown)
func geo(ip string) (string, uint) {
	a, err := netip.ParseAddr(ip)
	if err != nil {
		return "", 0
	}
	a = a.Unmap()
	var cc string
	if r := geoCC.Load(); r != nil {
		var rec struct {
			Country struct {
				ISO string `maxminddb:"iso_code"`
			} `maxminddb:"country"`
		}
		if r.Lookup(a).Decode(&rec) == nil {
			cc = rec.Country.ISO
		}
	}
	var asn uint
	if r := geoASN.Load(); r != nil {
		var rec struct {
			ASN uint `maxminddb:"autonomous_system_number"`
		}
		if r.Lookup(a).Decode(&rec) == nil {
			asn = rec.ASN
		}
	}
	return cc, asn
}
