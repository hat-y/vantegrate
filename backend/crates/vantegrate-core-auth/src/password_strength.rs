//! Password strength estimator (user-onboarding S6, S7). One rule for the backend and the web:
//! `apps/web/src/core/auth/passwordStrength.ts` is a line-by-line port and both are pinned to the
//! same vectors (`backend/tests/fixtures/password_strength_vectors.json`).
//!
//! The score is an estimate of guessing effort in 1/100 bit, computed with integer arithmetic only
//! so the two implementations cannot disagree through float rounding. It rises with length, the
//! mix of character classes and several words; it drops for the embedded list of common passwords
//! (also in leet spelling), keyboard rows and consecutive sequences, repeats, years and the
//! person's email name or the client name. Every character is accepted (S7): anything that is not
//! an ASCII letter or digit (spaces, accents, emoji) counts as a symbol.

use std::collections::HashSet;

/// Shortest accepted new password, in Unicode scalar values.
pub const MIN_LENGTH: usize = 8;
/// Lowest accepted level: «Media».
pub const MIN_LEVEL: u8 = 2;
/// Spanish names of the levels 0..=4.
pub const LEVEL_NAMES: [&str; 5] = ["Muy débil", "Débil", "Media", "Fuerte", "Muy fuerte"];

const COMMON_SOURCE: &str = include_str!("common_passwords.txt");

/// log2(pool) * 100 for each combination of classes: bit 0 lowercase (26), bit 1 uppercase (26),
/// bit 2 digit (10), bit 3 symbol (33).
const POOL_BITS_X100: [i64; 16] = [
    0, 470, 470, 570, 332, 517, 517, 595, 504, 588, 588, 641, 543, 611, 611, 657,
];
const ROWS: [&str; 5] = [
    "qwertyuiop",
    "asdfghjklñ",
    "zxcvbnm",
    "1234567890",
    "qazwsx",
];
const SEPARATORS: [char; 10] = [' ', '\t', '\n', '\r', '\u{a0}', '-', '_', '.', ',', ';'];

/// Who is choosing the password: the email and the client (slug or name) feed the «personal» check.
#[derive(Debug, Clone, Copy, Default)]
pub struct PasswordContext<'a> {
    pub email: &'a str,
    pub tenant: &'a str,
}

/// Result of [`estimate`]: `level` 0..=4 and the machine hint codes in a fixed order.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Strength {
    pub level: u8,
    /// Length in Unicode scalar values.
    pub length: usize,
    pub hints: Vec<&'static str>,
}

impl Strength {
    /// The one rule for a NEW password: at least [`MIN_LENGTH`] characters and level «Media».
    pub fn is_acceptable(&self) -> bool {
        self.length >= MIN_LENGTH && self.level >= MIN_LEVEL
    }
}

fn lower_char(c: char) -> char {
    if c.is_ascii() {
        return c.to_ascii_lowercase();
    }
    let mut it = c.to_lowercase();
    match (it.next(), it.next()) {
        (Some(l), None) => l,
        _ => c,
    }
}

fn unleet(c: char) -> char {
    match c {
        '0' => 'o',
        '1' => 'i',
        '3' => 'e',
        '4' => 'a',
        '5' => 's',
        '7' => 't',
        '@' => 'a',
        '$' => 's',
        '!' => 'i',
        other => other,
    }
}

fn find_all(hay: &[char], needle: &[char]) -> Vec<usize> {
    let n = needle.len();
    if n == 0 || hay.len() < n {
        return Vec::new();
    }
    (0..=hay.len() - n)
        .filter(|&i| hay[i..i + n] == *needle)
        .collect()
}

fn common_words() -> impl Iterator<Item = Vec<char>> {
    COMMON_SOURCE
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .map(|l| l.chars().collect())
}

fn is_name_char(c: char) -> bool {
    c.is_ascii_lowercase() || c.is_ascii_digit() || "ñáéíóú".contains(c)
}

/// Lower-cased name pieces (3+ characters) of the client and of the email's local part, plus each
/// whole name, without duplicates.
fn personal_tokens(ctx: &PasswordContext) -> Vec<Vec<char>> {
    let local = ctx.email.split('@').next().unwrap_or("");
    let mut out: Vec<Vec<char>> = Vec::new();
    for source in [ctx.tenant, local] {
        let lc: Vec<char> = source.chars().map(lower_char).collect();
        let mut pieces: Vec<Vec<char>> = lc
            .split(|c| !is_name_char(*c))
            .map(<[char]>::to_vec)
            .collect();
        pieces.push(lc.clone());
        for p in pieces {
            if p.len() >= 3 && !out.contains(&p) {
                out.push(p);
            }
        }
    }
    out
}

/// Estimates the strength of `password` for the person described by `ctx`.
pub fn estimate(password: &str, ctx: &PasswordContext) -> Strength {
    let chars: Vec<char> = password.chars().collect();
    let n = chars.len();
    if n == 0 {
        return Strength {
            level: 0,
            length: 0,
            hints: vec!["add_length"],
        };
    }
    let lc: Vec<char> = chars.iter().map(|c| lower_char(*c)).collect();
    let plain: Vec<char> = lc.iter().map(|c| unleet(*c)).collect();
    let mut covered = vec![false; n];
    let (mut personal, mut common, mut sequence, mut repeat, mut year) =
        (false, false, false, false, false);
    let mut mark = |i: usize, len: usize| {
        for slot in covered.iter_mut().skip(i).take(len) {
            *slot = true;
        }
    };

    for tk in personal_tokens(ctx) {
        for i in find_all(&lc, &tk) {
            mark(i, tk.len());
            personal = true;
        }
    }
    for w in common_words().filter(|w| w.len() >= 5) {
        for hay in [&lc, &plain] {
            for i in find_all(hay, &w) {
                mark(i, w.len());
                common = true;
            }
        }
    }
    // Consecutive runs (abc, 123, cba) of 3+ characters.
    let code = |i: usize| i64::from(u32::from(lc[i]));
    let mut i = 0;
    while i + 2 < n {
        let d = code(i + 1) - code(i);
        let mut j = i + 1;
        if d == 1 || d == -1 {
            while j < n && code(j) - code(j - 1) == d {
                j += 1;
            }
            if j - i >= 3 {
                mark(i, j - i);
                sequence = true;
                i = j;
                continue;
            }
        }
        i += 1;
    }
    for row in ROWS {
        let row: Vec<char> = row.chars().collect();
        for s in 0..=row.len() - 3 {
            let fwd = row[s..s + 3].to_vec();
            let mut back = fwd.clone();
            back.reverse();
            for pat in [fwd, back] {
                for x in find_all(&lc, &pat) {
                    mark(x, 3);
                    sequence = true;
                }
            }
        }
    }
    // Repeats (aaa).
    let mut i = 0;
    while i < n {
        let mut j = i;
        while j < n && lc[j] == lc[i] {
            j += 1;
        }
        if j - i >= 3 {
            mark(i, j - i);
            repeat = true;
        }
        i = j;
    }
    // Years 1900-2099.
    for i in 0..n.saturating_sub(3) {
        let w = &lc[i..i + 4];
        if w.iter().all(char::is_ascii_digit) && matches!((w[0], w[1]), ('1', '9') | ('2', '0')) {
            mark(i, 4);
            year = true;
        }
    }

    let (mut low, mut up, mut dig, mut sym) = (false, false, false, false);
    for c in &chars {
        if c.is_ascii_lowercase() {
            low = true;
        } else if c.is_ascii_uppercase() {
            up = true;
        } else if c.is_ascii_digit() {
            dig = true;
        } else {
            sym = true;
        }
    }
    let class_mask =
        usize::from(low) | usize::from(up) << 1 | usize::from(dig) << 2 | usize::from(sym) << 3;
    let per = POOL_BITS_X100[class_mask];
    let free = covered.iter().filter(|c| !**c).count() as i64;
    // Maximal covered runs: each one is a single pattern the guesser has to pick (~4 bits).
    let runs = covered
        .iter()
        .enumerate()
        .filter(|(i, c)| **c && (*i == 0 || !covered[*i - 1]))
        .count() as i64;
    let mut bits = free * per * 13 / 20 + runs * 400;
    let words = chars
        .split(|c| SEPARATORS.contains(c))
        .filter(|w| w.len() >= 3)
        .count() as i64;
    if words >= 2 {
        bits += (words - 1).min(4) * 400;
    }
    let uniq = lc.iter().collect::<HashSet<_>>().len();
    if uniq * 2 < n {
        bits = bits * 7 / 10;
    }
    // The whole password is a common one, or one with a tail of digits or symbols.
    let trim_tail = |s: &[char]| -> Vec<char> {
        let end = s
            .iter()
            .rposition(char::is_ascii_lowercase)
            .map_or(0, |p| p + 1);
        s[..end].to_vec()
    };
    let bases = [lc.clone(), trim_tail(&lc), plain.clone(), trim_tail(&plain)];
    let is_common_whole = common_words().any(|w| {
        bases
            .iter()
            .enumerate()
            .any(|(k, b)| (k % 2 == 0 || b.len() >= 4) && *b == w)
    });
    if is_common_whole {
        bits = bits.min(1000);
        common = true;
    }
    let mut level: u8 = match bits {
        b if b < 2600 => 0,
        b if b < 3400 => 1,
        b if b < 4400 => 2,
        b if b < 5600 => 3,
        _ => 4,
    };
    if n < MIN_LENGTH {
        level = 0;
    }

    let mut hints: Vec<&'static str> = Vec::new();
    if common {
        hints.push("avoid_common");
    }
    if personal {
        hints.push("avoid_personal");
    }
    if sequence {
        hints.push("avoid_sequence");
    }
    if repeat {
        hints.push("avoid_repeat");
    }
    if year {
        hints.push("avoid_year");
    }
    if n < MIN_LENGTH || level < 3 {
        hints.push("add_length");
        if words < 2 {
            hints.push("add_words");
        }
        if !(up && low) {
            hints.push("add_mixcase");
        }
        if !dig {
            hints.push("add_digit");
        }
        if !sym {
            hints.push("add_symbol");
        }
    }
    Strength {
        level,
        length: n,
        hints,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde::Deserialize;

    #[derive(Deserialize)]
    struct Vector {
        password: String,
        #[serde(default)]
        email: String,
        #[serde(default)]
        tenant: String,
        level: u8,
        hints: Vec<String>,
    }

    /// The same file drives `apps/web/src/core/auth/__tests__/passwordStrength.test.ts`.
    #[test]
    fn matches_the_shared_vectors_used_by_the_web_port() {
        let raw = include_str!("../../../tests/fixtures/password_strength_vectors.json");
        let vectors: Vec<Vector> = serde_json::from_str(raw).unwrap();
        assert!(vectors.len() >= 20);
        for v in vectors {
            let ctx = PasswordContext {
                email: &v.email,
                tenant: &v.tenant,
            };
            let got = estimate(&v.password, &ctx);
            assert_eq!(
                (
                    got.level,
                    got.hints.iter().map(|h| h.to_string()).collect::<Vec<_>>()
                ),
                (v.level, v.hints.clone()),
                "vector {:?}",
                v.password
            );
        }
    }

    #[test]
    fn the_rule_is_eight_characters_and_level_media() {
        let ctx = PasswordContext::default();
        assert!(estimate("Zq7!mK2p", &ctx).is_acceptable());
        assert!(!estimate("Zq7!mK2", &ctx).is_acceptable(), "7 characters");
        assert!(!estimate("12345678", &ctx).is_acceptable(), "common");
        // Length counts Unicode scalar values, not bytes: 8 emoji are over 28 bytes.
        let emoji = "😀🚀🌵🎸🍕🦊⚡🐙";
        assert_eq!(estimate(emoji, &ctx).length, 8);
        assert!(
            estimate(emoji, &ctx).level >= 1,
            "accepted characters count, short of Media"
        );
    }

    #[test]
    fn the_email_name_and_the_client_pull_the_level_down() {
        let plain = PasswordContext::default();
        let mine = PasswordContext {
            email: "laura.benitez@x.test",
            tenant: "bravik",
        };
        let pw = "benitezXk9!Qz";
        assert!(estimate(pw, &plain).level > estimate(pw, &mine).level);
        assert!(estimate(pw, &mine).hints.contains(&"avoid_personal"));
    }
}
