//! The client address used for rate limiting (S18, ADR-0001 D15).
//!
//! The socket peer is the client unless the peer is a configured trusted proxy
//! (`TRUSTED_PROXIES`); only then `X-Forwarded-For` is read, from the RIGHT: each proxy appends
//! the address it saw, so the rightmost entry that is not itself a trusted proxy is the client.
//! Entries further left are attacker-controlled and never used. A header that cannot be parsed
//! falls back to the peer. IPv6 clients are bucketed by their /64 (one subscriber typically owns
//! a whole /64, so rotating the host part must not buy a fresh budget).

use std::fmt;
use std::net::{IpAddr, Ipv6Addr};
use std::str::FromStr;

/// One trusted proxy: a single address or a CIDR range.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Net {
    addr: IpAddr,
    prefix: u8,
}

impl Net {
    fn contains(&self, ip: IpAddr) -> bool {
        match (self.addr, ip) {
            (IpAddr::V4(n), IpAddr::V4(i)) => {
                masked(u128::from(n.to_bits()), self.prefix, 32)
                    == masked(u128::from(i.to_bits()), self.prefix, 32)
            }
            (IpAddr::V6(n), IpAddr::V6(i)) => {
                masked(n.to_bits(), self.prefix, 128) == masked(i.to_bits(), self.prefix, 128)
            }
            _ => false,
        }
    }
}

/// Keeps the leading `prefix` bits of a `bits`-wide address.
fn masked(value: u128, prefix: u8, bits: u8) -> u128 {
    if prefix == 0 {
        0
    } else {
        value >> (bits - prefix)
    }
}

impl FromStr for Net {
    type Err = String;

    fn from_str(s: &str) -> Result<Self, String> {
        let (addr, prefix) = match s.split_once('/') {
            Some((a, p)) => (a, Some(p)),
            None => (s, None),
        };
        let addr: IpAddr = addr
            .parse()
            .map_err(|_| format!("'{s}' is not an IP address or CIDR range"))?;
        let max = if addr.is_ipv4() { 32 } else { 128 };
        let prefix = match prefix {
            None => max,
            Some(p) => p
                .parse::<u8>()
                .ok()
                .filter(|p| *p <= max)
                .ok_or_else(|| format!("'{s}' has an invalid prefix length"))?,
        };
        Ok(Self {
            addr: addr.to_canonical(),
            prefix,
        })
    }
}

/// The configured trusted proxies. Empty by default: nobody is trusted.
#[derive(Clone, PartialEq, Eq, Default)]
pub struct TrustedProxies(Vec<Net>);

impl fmt::Debug for TrustedProxies {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "TrustedProxies({} entries)", self.0.len())
    }
}

impl TrustedProxies {
    /// Parses a comma-separated list of addresses/CIDR ranges (`10.0.0.0/8, ::1`); blank items
    /// are skipped.
    pub fn parse(list: &str) -> Result<Self, String> {
        list.split(',')
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::parse)
            .collect::<Result<Vec<Net>, _>>()
            .map(Self)
    }

    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }

    fn contains(&self, ip: IpAddr) -> bool {
        let ip = ip.to_canonical();
        self.0.iter().any(|n| n.contains(ip))
    }
}

/// The rate-limit bucket of a client address: IPv4 as is, IPv6 reduced to its /64.
pub fn bucket(ip: IpAddr) -> IpAddr {
    match ip.to_canonical() {
        IpAddr::V6(v6) => IpAddr::V6(Ipv6Addr::from_bits(v6.to_bits() & !u128::from(u64::MAX))),
        v4 => v4,
    }
}

/// Resolves the client of a request: `peer` is the socket peer, `forwarded_for` the values of
/// every `X-Forwarded-For` header in order.
pub fn client_ip(peer: IpAddr, forwarded_for: &[&str], trusted: &TrustedProxies) -> IpAddr {
    let peer = peer.to_canonical();
    if !trusted.contains(peer) {
        return peer;
    }
    for entry in forwarded_for
        .iter()
        .flat_map(|v| v.split(','))
        .rev()
        .map(str::trim)
    {
        match entry.parse::<IpAddr>() {
            Ok(ip) if trusted.contains(ip) => {}
            Ok(ip) => return ip.to_canonical(),
            Err(_) => return peer,
        }
    }
    peer
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ip(s: &str) -> IpAddr {
        s.parse().unwrap()
    }

    fn trusted(list: &str) -> TrustedProxies {
        TrustedProxies::parse(list).unwrap()
    }

    #[test]
    fn nobody_is_trusted_by_default_so_the_header_is_ignored() {
        let none = TrustedProxies::default();
        assert!(none.is_empty());
        assert_eq!(
            client_ip(ip("203.0.113.5"), &["1.2.3.4"], &none),
            ip("203.0.113.5")
        );
    }

    #[test]
    fn an_untrusted_peer_cannot_choose_its_address_with_the_header() {
        let t = trusted("10.0.0.0/8");
        assert_eq!(
            client_ip(ip("203.0.113.5"), &["1.2.3.4"], &t),
            ip("203.0.113.5")
        );
    }

    #[test]
    fn a_trusted_peer_gives_the_rightmost_untrusted_entry() {
        let t = trusted("10.0.0.0/8, 192.0.2.1");
        // client, then two proxies appended their view.
        assert_eq!(
            client_ip(ip("10.0.0.9"), &["198.51.100.7, 10.1.1.1, 192.0.2.1"], &t),
            ip("198.51.100.7")
        );
        // A forged leftmost value is never reached.
        assert_eq!(
            client_ip(ip("10.0.0.9"), &["6.6.6.6, 198.51.100.7, 10.1.1.1"], &t),
            ip("198.51.100.7")
        );
        // Several headers are one list, in order.
        assert_eq!(
            client_ip(ip("10.0.0.9"), &["6.6.6.6", "198.51.100.7, 10.1.1.1"], &t),
            ip("198.51.100.7")
        );
    }

    #[test]
    fn falls_back_to_the_peer_when_there_is_nothing_usable() {
        let t = trusted("10.0.0.0/8");
        for headers in [
            &[][..],
            &["10.2.2.2, 10.3.3.3"][..],
            &["garbage"][..],
            &["1.2.3.4, nope"][..],
        ] {
            assert_eq!(
                client_ip(ip("10.0.0.9"), headers, &t),
                ip("10.0.0.9"),
                "{headers:?}"
            );
        }
    }

    #[test]
    fn ipv6_is_bucketed_by_64_and_mapped_ipv4_is_canonical() {
        assert_eq!(
            bucket(ip("2001:db8:1:2:aaaa:bbbb:cccc:dddd")),
            ip("2001:db8:1:2::")
        );
        assert_eq!(
            bucket(ip("2001:db8:1:2::1")),
            bucket(ip("2001:db8:1:2:ffff::9"))
        );
        assert_eq!(bucket(ip("::ffff:192.0.2.1")), ip("192.0.2.1"));
        let t = trusted("127.0.0.1");
        assert_eq!(
            client_ip(ip("::ffff:127.0.0.1"), &["198.51.100.7"], &t),
            ip("198.51.100.7")
        );
    }

    #[test]
    fn cidr_and_single_addresses_parse_and_garbage_is_rejected() {
        let t = trusted("10.0.0.0/8, 2001:db8::/32, 127.0.0.1 , ,::1");
        for yes in ["10.255.255.255", "2001:db8:ffff::1", "127.0.0.1", "::1"] {
            assert!(t.contains(ip(yes)), "{yes}");
        }
        for no in ["11.0.0.1", "2001:db9::1", "127.0.0.2"] {
            assert!(!t.contains(ip(no)), "{no}");
        }
        assert!(
            trusted("0.0.0.0/0").contains(ip("8.8.8.8")),
            "/0 trusts everybody"
        );
        for bad in ["nope", "10.0.0.0/33", "::1/129", "10.0.0.0/x", "10.0.0.0/"] {
            assert!(TrustedProxies::parse(bad).is_err(), "{bad}");
        }
        assert!(TrustedProxies::parse("").unwrap().is_empty());
    }
}
