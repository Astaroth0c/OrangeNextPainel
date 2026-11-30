package main

// Settings > Security > Block hosting servers / Block VPNs, like XC VM: the viewer's network (ASN) is compared with
// well-known data-centre and VPN networks. Admins can block more networks in System > Blocks (ASN).
var hostingASNs = map[uint]bool{
	16509: true, 14618: true, 8987: true, // Amazon AWS
	396982: true, 19527: true, // Google Cloud
	8075:  true,                             // Microsoft Azure
	16276: true,                             // OVHcloud
	24940: true, 213230: true, 212317: true, // Hetzner
	14061: true, 393406: true, 63949: true, 20473: true, 51167: true, 12876: true, // DigitalOcean, Linode/Akamai, Vultr, Contabo, Scaleway
	60781: true, 16265: true, 28753: true, 30633: true, 59253: true, // Leaseweb
	8560: true, 31898: true, 45102: true, 37963: true, 132203: true, 45090: true, 136907: true, // IONOS, Oracle, Alibaba, Tencent, Huawei Cloud
	47583: true, 36352: true, 8100: true, 40676: true, 7979: true, 54825: true, 26496: true, 398101: true, // Hostinger, ColoCrossing, QuadraNet, Psychz, Servers.com, Equinix Metal, GoDaddy
	29802: true, 46844: true, 53667: true, 21859: true, 199524: true, 202422: true, 49505: true, 9123: true, 210644: true, // Hivelocity, Sharktech, FranTech, Zenlayer, Gcore, Selectel, Timeweb, Aeza
	44477: true, 62240: true, 197540: true, 51396: true, 36007: true, 23470: true, 25369: true, 42831: true, // Stark, Clouvider, netcup, Pfcloud, Kamatera, ReliableSite, Hydra, UKServers
	206264: true, 43350: true, 50673: true, 57043: true, 39572: true, 34549: true, 3214: true, 200651: true, // Amarutu, NFOrce, Serverius, Hostkey, AdvancedHosters, meerfarbig, xTom, FlokiNET
}

var vpnASNs = map[uint]bool{
	9009: true, 60068: true, 212238: true, 147049: true, 136787: true, // M247, Datacamp/CDN77, PacketHub, Tefincom (NordVPN)
	39351: true, 31173: true, 51852: true, 137409: true, // 31173 Services (Mullvad), Services2Go, Private Layer, GSL Networks
	13335: true, 209242: true, // Cloudflare WARP
}

func netKind(asn uint) string {
	switch {
	case asn == 0:
		return ""
	case vpnASNs[asn]:
		return "vpn"
	case hostingASNs[asn]:
		return "hosting"
	}
	return ""
}

func anyStr(v any) string {
	s, _ := v.(string)
	return s
}
