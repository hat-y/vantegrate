//! `filterLogic=AND(1,OR(2,3))` (TS `parse-filter-logic`, `parse-filter-pipeline`): a boolean tree
//! over the 1-based ordinals of the `filter[...]` parameters. Root plus one nested level (TS
//! `MAX_DEPTH`). On by default (S29: Salesforce supports filter logic; the TS feature flag is gone).
//! Every error is a 422 whose code is the TS code (`MALFORMED`, `TRAILING`, ...) and whose message
//! starts with it, as in TS.

use super::ListError;

/// Root + 1 nested level.
pub const MAX_DEPTH: usize = 2;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Logic {
    And,
    Or,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Node {
    /// A 1-based ordinal of a `filter[...]` parameter.
    Leaf(usize),
    Group(Logic, Vec<Node>),
}

fn fail(code: &'static str, message: String) -> ListError {
    ListError::unprocessable(code, format!("{code}: {message}"))
}

struct Parser<'a> {
    src: &'a [u8],
    pos: usize,
}

impl Parser<'_> {
    fn skip_ws(&mut self) {
        while self.src.get(self.pos).is_some_and(u8::is_ascii_whitespace) {
            self.pos += 1;
        }
    }

    fn peek(&self) -> String {
        self.src
            .get(self.pos)
            .map_or_else(|| "EOF".to_string(), |b| (*b as char).to_string())
    }

    fn group(&mut self, depth: usize) -> Result<Node, ListError> {
        if depth > MAX_DEPTH {
            return Err(fail(
                "MAX_DEPTH",
                format!("exceeds max depth of {MAX_DEPTH} (root + 1 nested level)"),
            ));
        }
        self.skip_ws();
        let start = self.pos;
        while self.src.get(self.pos).is_some_and(u8::is_ascii_alphabetic) {
            self.pos += 1;
        }
        let head = String::from_utf8_lossy(&self.src[start..self.pos]).to_uppercase();
        let logic = match head.as_str() {
            "AND" => Logic::And,
            "OR" => Logic::Or,
            _ => {
                let shown = if head.is_empty() { "(empty)" } else { &head };
                return Err(fail(
                    "UNKNOWN_LOGIC",
                    format!("unknown operator \"{shown}\" (expected AND or OR)"),
                ));
            }
        };
        self.skip_ws();
        if self.src.get(self.pos) != Some(&b'(') {
            return Err(fail(
                "MALFORMED",
                format!("expected '(' after {head} (got \"{}\")", self.peek()),
            ));
        }
        self.pos += 1;
        let mut clauses = Vec::new();
        loop {
            self.skip_ws();
            if self.src.get(self.pos) == Some(&b')') {
                self.pos += 1;
                break;
            }
            if !clauses.is_empty() {
                if self.src.get(self.pos) != Some(&b',') {
                    return Err(fail(
                        "MALFORMED",
                        format!(
                            "expected ',' between clauses in {head}(...) (got \"{}\")",
                            self.peek()
                        ),
                    ));
                }
                self.pos += 1;
                self.skip_ws();
            }
            if self.pos >= self.src.len() {
                return Err(fail(
                    "MALFORMED",
                    format!("unexpected end of input inside {head}(...)"),
                ));
            }
            if self.src[self.pos].is_ascii_alphabetic() {
                clauses.push(self.group(depth + 1)?);
            } else {
                clauses.push(self.leaf()?);
            }
        }
        if clauses.is_empty() {
            return Err(fail(
                "EMPTY_GROUP",
                format!("{head}() must contain at least one clause"),
            ));
        }
        Ok(Node::Group(logic, clauses))
    }

    fn leaf(&mut self) -> Result<Node, ListError> {
        if !self.src.get(self.pos).is_some_and(u8::is_ascii_digit) {
            return Err(fail(
                "BAD_LEAF",
                format!(
                    "expected a 1-based ordinal (digit) at position {}, got \"{}\"",
                    self.pos,
                    self.peek()
                ),
            ));
        }
        let start = self.pos;
        while self.src.get(self.pos).is_some_and(u8::is_ascii_digit) {
            self.pos += 1;
        }
        let raw = String::from_utf8_lossy(&self.src[start..self.pos]).to_string();
        if raw.len() > 1 && raw.starts_with('0') {
            return Err(fail(
                "BAD_LEAF",
                format!("leaf ids must not have leading zeros: \"{raw}\""),
            ));
        }
        // A number too large for usize is out of range (reported by `tree`), not malformed.
        match raw.parse::<usize>() {
            Ok(0) => Err(fail(
                "BAD_LEAF",
                format!("invalid leaf id: \"{raw}\" (must be a 1-based ordinal)"),
            )),
            Ok(n) => Ok(Node::Leaf(n)),
            Err(_) => Ok(Node::Leaf(usize::MAX)),
        }
    }
}

/// Parses the expression (TS `parseFilterLogic`).
pub fn parse(input: &str) -> Result<Node, ListError> {
    let src = input.trim();
    if src.is_empty() {
        return Err(fail("MALFORMED", "filterLogic is empty".into()));
    }
    let mut p = Parser {
        src: src.as_bytes(),
        pos: 0,
    };
    let tree = p.group(1)?;
    while p.pos < p.src.len() {
        if !p.src[p.pos].is_ascii_whitespace() {
            return Err(fail(
                "TRAILING",
                format!(
                    "unexpected trailing chars at position {}: \"{}\"",
                    p.pos,
                    String::from_utf8_lossy(&p.src[p.pos..])
                ),
            ));
        }
        p.pos += 1;
    }
    Ok(tree)
}

fn cite(node: &Node, n: usize, seen: &mut Vec<bool>) -> Result<(), ListError> {
    match node {
        Node::Leaf(i) if *i < 1 || *i > n => Err(fail(
            "OUT_OF_RANGE",
            format!("leaf {i} is outside the valid range 1..{n}"),
        )),
        Node::Leaf(i) if seen[*i - 1] => Err(fail(
            "DUPLICATE_LEAF",
            format!("leaf {i} is cited more than once"),
        )),
        Node::Leaf(i) => {
            seen[*i - 1] = true;
            Ok(())
        }
        Node::Group(_, clauses) => clauses.iter().try_for_each(|c| cite(c, n, seen)),
    }
}

/// The tree of a request with `n` filters (TS `buildFilterPipeline`, exact citation): without
/// `filterLogic` every filter is ANDed; with it every ordinal 1..=n must appear exactly once
/// (`OUT_OF_RANGE`, `DUPLICATE_LEAF`, `UNCITED_LEAF`).
pub fn tree(filter_logic: Option<&str>, n: usize) -> Result<Node, ListError> {
    let Some(expr) = filter_logic else {
        return Ok(Node::Group(Logic::And, (1..=n).map(Node::Leaf).collect()));
    };
    let tree = parse(expr)?;
    let mut seen = vec![false; n];
    cite(&tree, n, &mut seen)?;
    if let Some(missing) = seen.iter().position(|s| !s) {
        return Err(fail(
            "UNCITED_LEAF",
            format!("leaf {} is not cited in filterLogic", missing + 1),
        ));
    }
    Ok(tree)
}
