//! The short label of the device behind a session («Chrome en Windows»), read from `User-Agent`.
//! Only the label is ever stored or logged, never the header.

/// Marker and name, most specific first: every Chromium browser also says `Chrome/` and `Safari/`.
const BROWSERS: [(&str, &str); 11] = [
    ("Edg/", "Edge"),
    ("EdgA/", "Edge"),
    ("EdgiOS/", "Edge"),
    ("OPR/", "Opera"),
    ("OPT/", "Opera"),
    ("SamsungBrowser/", "Samsung Internet"),
    ("Firefox/", "Firefox"),
    ("FxiOS/", "Firefox"),
    ("Chrome/", "Chrome"),
    ("CriOS/", "Chrome"),
    // Safari proper is the one that says `Version/`; in-app web views do not.
    ("Version/", "Safari"),
];

/// Most specific first: iOS says «like Mac OS X», Android and ChromeOS say «Linux».
const SYSTEMS: [(&str, &str); 9] = [
    ("iPhone", "iPhone"),
    ("iPad", "iPad"),
    ("Android", "Android"),
    ("CrOS", "ChromeOS"),
    ("Windows", "Windows"),
    ("Macintosh", "macOS"),
    ("Mac OS X", "macOS"),
    ("Linux", "Linux"),
    ("X11", "Linux"),
];

fn first(agent: &str, table: &[(&str, &'static str)]) -> Option<&'static str> {
    table
        .iter()
        .find(|(marker, _)| agent.contains(marker))
        .map(|(_, name)| *name)
}

/// «browser en system», only one of them when the other is unknown, `None` when both are.
pub fn device_label(agent: &str) -> Option<&'static str> {
    let browser =
        first(agent, &BROWSERS).filter(|name| *name != "Safari" || agent.contains("Safari/"));
    let system = first(agent, &SYSTEMS);
    match (browser, system) {
        (Some(browser), Some(system)) => Some(joined(browser, system)),
        (Some(one), None) | (None, Some(one)) => Some(one),
        (None, None) => None,
    }
}

/// Every «browser en system» is a constant, so a label can never carry text of the header.
fn joined(browser: &str, system: &str) -> &'static str {
    macro_rules! on {
        ($browser:literal) => {
            match system {
                "iPhone" => concat!($browser, " en iPhone"),
                "iPad" => concat!($browser, " en iPad"),
                "Android" => concat!($browser, " en Android"),
                "ChromeOS" => concat!($browser, " en ChromeOS"),
                "Windows" => concat!($browser, " en Windows"),
                "macOS" => concat!($browser, " en macOS"),
                _ => concat!($browser, " en Linux"),
            }
        };
    }
    match browser {
        "Edge" => on!("Edge"),
        "Opera" => on!("Opera"),
        "Samsung Internet" => on!("Samsung Internet"),
        "Firefox" => on!("Firefox"),
        "Chrome" => on!("Chrome"),
        _ => on!("Safari"),
    }
}

#[cfg(test)]
mod tests {
    use super::device_label;

    const WEBKIT: &str = "AppleWebKit/537.36 (KHTML, like Gecko)";

    #[test]
    fn each_browser_and_system_is_named() {
        let chromium = |system: &str, tail: &str| format!("Mozilla/5.0 ({system}) {WEBKIT} {tail}");
        let windows = "Windows NT 10.0; Win64; x64";
        let mac = "Macintosh; Intel Mac OS X 10_15_7";
        let iphone = "iPhone; CPU iPhone OS 17_5 like Mac OS X";
        let ipad = "iPad; CPU OS 17_5 like Mac OS X";
        for (agent, label) in [
            (
                chromium(windows, "Chrome/129.0 Safari/537.36"),
                "Chrome en Windows",
            ),
            (
                chromium(windows, "Chrome/129.0 Safari/537.36 Edg/129.0"),
                "Edge en Windows",
            ),
            (
                chromium(mac, "Chrome/129.0 Safari/537.36 OPR/114.0"),
                "Opera en macOS",
            ),
            (
                chromium(mac, "Version/17.5 Safari/605.1.15"),
                "Safari en macOS",
            ),
            (
                chromium(
                    "Linux; Android 14; SM-S918B",
                    "SamsungBrowser/25.0 Chrome/121.0 Mobile Safari/537.36",
                ),
                "Samsung Internet en Android",
            ),
            (
                chromium(
                    "Linux; Android 10; K",
                    "Chrome/129.0 Mobile Safari/537.36 EdgA/129.0",
                ),
                "Edge en Android",
            ),
            (
                chromium(iphone, "Version/17.5 Mobile/15E148 Safari/604.1"),
                "Safari en iPhone",
            ),
            (
                chromium(iphone, "CriOS/129.0 Mobile/15E148 Safari/604.1"),
                "Chrome en iPhone",
            ),
            (
                chromium(ipad, "FxiOS/130.0 Mobile/15E148 Safari/605.1.15"),
                "Firefox en iPad",
            ),
            (
                chromium(
                    iphone,
                    "EdgiOS/129.0 Version/17.0 Mobile/15E148 Safari/604.1",
                ),
                "Edge en iPhone",
            ),
            (
                chromium("X11; CrOS x86_64 14541.0.0", "Chrome/129.0 Safari/537.36"),
                "Chrome en ChromeOS",
            ),
            (
                "Mozilla/5.0 (X11; Ubuntu; Linux x86_64; rv:130.0) Gecko/20100101 Firefox/130.0"
                    .into(),
                "Firefox en Linux",
            ),
        ] {
            assert_eq!(device_label(&agent), Some(label), "{agent}");
        }
    }

    #[test]
    fn what_is_not_known_is_not_guessed() {
        for agent in ["", "curl/8.6.0", "node", "Version/4.0", "<script>"] {
            assert_eq!(device_label(agent), None, "{agent}");
        }
        assert_eq!(
            device_label("Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) Mobile/15E148"),
            Some("iPhone")
        );
        assert_eq!(device_label("Firefox/130.0"), Some("Firefox"));
    }
}
