//! What a test concludes from its readings (S27-S31). Pure: no I/O.

use std::collections::{BTreeMap, BTreeSet};

use vantegrate_core_types::agent_lab_tests::{
    LAB_TEST_CONFIRMATIONS, LAB_TEST_MIN_INVOICES, LAB_TEST_READINGS, LabFieldFailuresDto,
    LabVerdict, LabVerdictReason, LabVersionResultDto,
};

use crate::lab_grading::Failure;

/// One-tail level of every test of the decision, shared by the models tried (S37).
const ALPHA: f64 = 0.025;
/// Tail of the limit of the invoices a cheaper model may lose, shared too.
const MARGIN_TAIL: f64 = 0.05;

/// A reading that came.
#[derive(Debug, Clone, Default)]
pub(crate) struct Measured {
    /// Nothing that counts is wrong.
    pub passed: bool,
    /// A serious datum is wrong.
    pub serious_datum: bool,
    pub sent_to_review: bool,
    pub failures: Vec<Failure>,
    pub latency_ms: Option<i32>,
}

#[derive(Debug, Clone)]
pub(crate) enum Outcome {
    /// Not read yet.
    Open,
    /// It never came.
    Lost,
    Read(Measured),
}

#[derive(Debug, Clone)]
pub(crate) struct Trial {
    /// From 1; past 3 it is a confirmation.
    pub number: i32,
    pub outcome: Outcome,
    /// Charged, and nobody said how much.
    pub unknown_cost: bool,
    pub cost_micro_usd: Option<i64>,
}

#[derive(Debug, Clone)]
pub(crate) struct Case {
    pub invoice: String,
    /// Marked serious: failing it at all is a serious failure.
    pub severe: bool,
    pub used: Vec<Trial>,
    pub tried: Vec<Trial>,
}

#[derive(Debug, Clone, Copy)]
pub(crate) struct Rules {
    /// The cases are the ones to improve.
    pub improve_group: bool,
    /// Everything that had to be read was.
    pub finished: bool,
    pub margin_points: i32,
    /// The cases were picked: nothing is recommended for or against but a serious failure.
    pub picked: bool,
    /// Models tried in the test: every limit of error is divided by them.
    pub models: usize,
}

/// What one version did with one case, over the first rounds.
#[derive(Debug, Clone, Default, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CaseTally {
    pub passed: i32,
    pub read: i32,
    /// What failed in some reading, confirmations too.
    pub failed: Vec<String>,
}

#[derive(Debug, Clone)]
pub(crate) struct Decision {
    pub verdict: LabVerdict,
    pub reason: LabVerdictReason,
    pub comparable: i32,
    pub won: i32,
    pub lost: i32,
    /// Without the model, which the caller knows.
    pub used: LabVersionResultDto,
    pub tried: LabVersionResultDto,
    pub fields: Vec<LabFieldFailuresDto>,
    /// Indexes of the cases that fail something: the ones lost first, then won, then the rest.
    pub shown: Vec<usize>,
    /// Indexes of the cases whose serious failure was confirmed (`true`) or has to be looked at.
    pub serious: Vec<(usize, bool)>,
    pub lost_invoices: BTreeSet<String>,
    pub won_invoices: BTreeSet<String>,
}

/// A marked case fails seriously with any datum that counts.
fn serious(case: &Case, m: &Measured) -> bool {
    m.serious_datum || (case.severe && !m.passed)
}

fn first_rounds(trials: &[Trial]) -> impl Iterator<Item = &Trial> {
    trials.iter().filter(|t| t.number <= LAB_TEST_READINGS)
}

/// All three rounds came.
fn complete(trials: &[Trial]) -> bool {
    first_rounds(trials)
        .filter(|t| matches!(t.outcome, Outcome::Read(_)))
        .count()
        == LAB_TEST_READINGS as usize
}

fn passed_every_time(trials: &[Trial]) -> bool {
    complete(trials)
        && first_rounds(trials).all(|t| matches!(&t.outcome, Outcome::Read(m) if m.passed))
}

fn invoices(cases: &[Case]) -> BTreeMap<&str, Vec<&Case>> {
    let mut out: BTreeMap<&str, Vec<&Case>> = BTreeMap::new();
    for case in cases {
        out.entry(&case.invoice).or_default().push(case);
    }
    out
}

/// Readings of the first rounds that failed seriously.
fn serious_readings(case: &Case, trials: &[Trial]) -> usize {
    first_rounds(trials)
        .filter(|t| matches!(&t.outcome, Outcome::Read(m) if serious(case, m)))
        .count()
}

fn failed_more_at_first(case: &Case) -> bool {
    serious_readings(case, &case.tried) > serious_readings(case, &case.used)
}

/// Every copy of the invoices, read whole by both, where the new version had more readings with a
/// serious failure than the one in use.
pub(crate) fn candidates(cases: &[Case]) -> Vec<usize> {
    let found: BTreeSet<&str> = invoices(cases)
        .into_iter()
        .filter(|(_, copies)| {
            let of = |tried: bool| -> usize {
                copies
                    .iter()
                    .map(|c| serious_readings(c, if tried { &c.tried } else { &c.used }))
                    .sum()
            };
            let whole = copies
                .iter()
                .all(|c| complete(&c.used) && complete(&c.tried));
            whole && of(true) > of(false)
        })
        .map(|(invoice, _)| invoice)
        .collect();
    cases
        .iter()
        .enumerate()
        .filter(|(_, c)| found.contains(c.invoice.as_str()))
        .map(|(i, _)| i)
        .collect()
}

pub(crate) fn tally(trials: &[Trial]) -> CaseTally {
    let mut out = CaseTally::default();
    for t in trials {
        let Outcome::Read(m) = &t.outcome else {
            continue;
        };
        if t.number <= LAB_TEST_READINGS {
            out.read += 1;
            out.passed += i32::from(m.passed);
        }
        for f in &m.failures {
            if !out.failed.contains(&f.field) {
                out.failed.push(f.field.clone());
            }
        }
    }
    out
}

/// `(serious failures, readings)` of the confirmations; `None` while one is still to be read.
fn confirmations(case: &Case, trials: &[Trial]) -> Option<(usize, usize)> {
    let (mut failed, mut read, mut ended) = (0, 0, 0);
    for t in trials.iter().filter(|t| t.number > LAB_TEST_READINGS) {
        match &t.outcome {
            Outcome::Open => return None,
            Outcome::Lost => {}
            Outcome::Read(m) => {
                failed += usize::from(serious(case, m));
                read += 1;
            }
        }
        ended += 1;
    }
    (ended >= LAB_TEST_CONFIRMATIONS).then_some((failed, read))
}

/// `(serious failures, readings)` of the tried one and of the one in use in the ten.
type Again = ((usize, usize), (usize, usize));

/// The candidates that count against the new version, and whether each is confirmed: by one exact
/// test over all of them together. When it does not prove it, each invoice is looked at: where the
/// new one did not fail more times than the one in use in the ten, it is left out. Fewer than ten
/// clear nothing: what was lost could have failed.
fn confirmed(cases: &[Case], alpha: f64) -> Vec<(usize, bool)> {
    let again: Vec<(usize, Option<Again>)> = candidates(cases)
        .into_iter()
        .map(|i| {
            let c = &cases[i];
            let both = confirmations(c, &c.tried).zip(confirmations(c, &c.used));
            (i, both)
        })
        .collect();
    let strata: Option<Vec<_>> = again
        .iter()
        .map(|(_, both)| both.map(|(t, u)| (t.0, u.0, t.1, u.1)))
        .collect();
    let proven = strata.is_some_and(|s| stratified_tail(&s) <= alpha);
    let whole = |(t, u): Again| t.1.min(u.1) >= LAB_TEST_CONFIRMATIONS as usize;
    let with_losses: BTreeSet<&str> = again
        .iter()
        .filter(|(_, both)| both.is_some_and(|b| !whole(b)))
        .map(|(i, _)| cases[*i].invoice.as_str())
        .collect();
    // Per invoice, over its copies: `None` while some confirmation is still to be read.
    let mut totals: BTreeMap<&str, Option<Again>> = BTreeMap::new();
    for (i, both) in &again {
        let total = totals
            .entry(&cases[*i].invoice)
            .or_insert(Some(((0, 0), (0, 0))));
        *total = total
            .zip(*both)
            .map(|((t, u), (a, b))| ((t.0 + a.0, t.1 + a.1), (u.0 + b.0, u.1 + b.1)));
    }
    again
        .into_iter()
        .filter_map(|(i, both)| {
            let case = &cases[i];
            if proven && both.is_some_and(|(t, u)| t.0 * u.1 > u.0 * t.1) {
                return Some((i, true));
            }
            let stays = match totals.get(case.invoice.as_str()).copied().flatten() {
                Some((t, u)) => {
                    let losses = with_losses.contains(case.invoice.as_str());
                    (losses || t.0 > u.0)
                        && both.is_some_and(|b| {
                            b.0.0 > b.1.0 || (!whole(b) && failed_more_at_first(case))
                        })
                }
                None => failed_more_at_first(case),
            };
            stays.then_some((i, false))
        })
        .collect()
}

/// The middle value, or the mean of the two.
fn median(sorted: &[i64]) -> Option<i64> {
    let n = sorted.len();
    (n > 0).then(|| (sorted[(n - 1) / 2] + sorted[n / 2]) / 2)
}

fn count(n: usize) -> i32 {
    i32::try_from(n).unwrap_or(i32::MAX)
}

fn version(cases: &[Case], compared: &[Vec<&Case>], tried: bool) -> LabVersionResultDto {
    fn of(c: &Case, tried: bool) -> &[Trial] {
        if tried { &c.tried } else { &c.used }
    }
    let mut out = LabVersionResultDto {
        model: String::new(),
        passed: 0,
        readings: 0,
        connection_errors: 0,
        sent_to_review: 0,
        silent_errors: 0,
        silent_invoices: 0,
        silent_upper_per_mille: 0,
        median_cost_micro_usd: None,
        median_latency_ms: None,
        slow_latency_ms: None,
    };
    let (mut costs, mut latencies, mut unknown) = (Vec::new(), Vec::new(), false);
    for case in cases {
        for t in first_rounds(of(case, tried)) {
            unknown |= t.unknown_cost;
            costs.extend(t.cost_micro_usd);
            match &t.outcome {
                Outcome::Open => {}
                Outcome::Lost => out.connection_errors += 1,
                Outcome::Read(m) => {
                    out.readings += 1;
                    out.sent_to_review += i32::from(m.sent_to_review);
                    out.silent_errors += i32::from(m.serious_datum && !m.sent_to_review);
                    latencies.extend(m.latency_ms.map(i64::from));
                }
            }
        }
    }
    for copies in compared {
        out.passed += i32::from(copies.iter().all(|c| passed_every_time(of(c, tried))));
        let silent = copies.iter().any(|c| {
            first_rounds(of(c, tried)).any(
                |t| matches!(&t.outcome, Outcome::Read(m) if m.serious_datum && !m.sent_to_review),
            )
        });
        out.silent_invoices += i32::from(silent);
    }
    let upper = upper_bound(out.silent_invoices, count(compared.len()));
    out.silent_upper_per_mille = (upper * 1000.0).round() as i32;
    costs.sort_unstable();
    latencies.sort_unstable();
    out.median_cost_micro_usd = median(&costs).filter(|_| !unknown);
    let ms = |v: i64| i32::try_from(v).unwrap_or(i32::MAX);
    out.median_latency_ms = median(&latencies).map(ms);
    // Nearest rank: the slowest 5 % takes this or more.
    out.slow_latency_ms = latencies
        .get((latencies.len() * 95).div_ceil(100).saturating_sub(1))
        .map(|v| ms(*v));
    out
}

/// The mean of a measure over the first readings of every copy of an invoice, as `(sum, readings)`.
fn invoice_mean(copies: &[&Case], tried: bool, measure: fn(&Trial) -> Option<i64>) -> (i128, i128) {
    copies
        .iter()
        .flat_map(|c| first_rounds(if tried { &c.tried } else { &c.used }))
        .filter_map(measure)
        .fold((0, 0), |(sum, n), v| (sum + i128::from(v), n + 1))
}

/// Whether a measure is a fifth lower: its median, and in more invoices than chance would give
/// (sign test over each invoice's mean).
fn lower(
    compared: &[Vec<&Case>],
    medians: Option<(i64, i64)>,
    measure: fn(&Trial) -> Option<i64>,
    alpha: f64,
) -> bool {
    let median_falls = medians.is_some_and(|(used, tried)| used > 0 && tried * 100 <= used * 80);
    let falls = compared
        .iter()
        .filter(|copies| {
            let (used, n) = invoice_mean(copies, false, measure);
            let (tried, m) = invoice_mean(copies, true, measure);
            used > 0 && m > 0 && tried * n * 100 <= used * m * 80
        })
        .count();
    median_falls && sign_tail(count(falls), count(compared.len())) <= alpha
}

/// Cheaper or quicker by a fifth, and the other measure's median not a fifth higher. With a cost
/// nobody knows in either version the rule is not used at all: it could turn out dearer.
fn cheaper(
    cases: &[Case],
    compared: &[Vec<&Case>],
    used: &LabVersionResultDto,
    tried: &LabVersionResultDto,
    // For each of cost and time: either one is enough to say «cheaper».
    alpha: f64,
) -> bool {
    let unknown = cases
        .iter()
        .any(|c| c.used.iter().chain(&c.tried).any(|t| t.unknown_cost));
    if unknown {
        return false;
    }
    let cost = used.median_cost_micro_usd.zip(tried.median_cost_micro_usd);
    let time = used
        .median_latency_ms
        .map(i64::from)
        .zip(tried.median_latency_ms.map(i64::from));
    let higher = |m: Option<(i64, i64)>| {
        m.is_some_and(|(used, tried)| used > 0 && tried * 100 >= used * 120)
    };
    let latency = |t: &Trial| match &t.outcome {
        Outcome::Read(m) => m.latency_ms.map(i64::from),
        _ => None,
    };
    (lower(compared, cost, |t| t.cost_micro_usd, alpha) && !higher(time))
        || (lower(compared, time, latency, alpha) && !higher(cost))
}

fn fields(cases: &[Case]) -> Vec<LabFieldFailuresDto> {
    // `[counting used, counting tried, informing used, informing tried]`, and whether serious.
    let mut seen: BTreeMap<&str, ([i32; 4], bool)> = BTreeMap::new();
    for case in cases {
        for (side, trials) in [&case.used, &case.tried].into_iter().enumerate() {
            for t in first_rounds(trials) {
                let Outcome::Read(m) = &t.outcome else {
                    continue;
                };
                for f in &m.failures {
                    let entry = seen.entry(&f.field).or_default();
                    entry.0[side + 2 * usize::from(f.only_informs)] += 1;
                    entry.1 |= f.serious;
                }
            }
        }
    }
    let mut out: Vec<LabFieldFailuresDto> = seen
        .into_iter()
        .map(|(field, (n, serious))| {
            let only_informs = n[0] + n[1] == 0;
            let at = 2 * usize::from(only_informs);
            LabFieldFailuresDto {
                field: field.to_string(),
                used: n[at],
                tried: n[at + 1],
                serious,
                only_informs,
            }
        })
        .collect();
    out.sort_by(|a, b| {
        (a.only_informs, -(a.used + a.tried), &a.field).cmp(&(
            b.only_informs,
            -(b.used + b.tried),
            &b.field,
        ))
    });
    out
}

/// The cases as this comparison takes them (S37): the one in use also reads again for the other
/// models of the test, and those readings are not part of it.
fn own(cases: &[Case]) -> Vec<Case> {
    let mine = candidates(cases);
    let mut out = cases.to_vec();
    for (i, case) in out.iter_mut().enumerate() {
        if !mine.contains(&i) {
            case.used.retain(|t| t.number <= LAB_TEST_READINGS);
        }
    }
    out
}

pub(crate) fn decide(cases: &[Case], rules: Rules) -> Decision {
    let cases = &own(cases);
    let compared: Vec<Vec<&Case>> = invoices(cases)
        .into_values()
        .filter(|copies| {
            copies
                .iter()
                .all(|c| complete(&c.used) && complete(&c.tried))
        })
        .collect();
    let (mut won, mut lost) = (BTreeSet::new(), BTreeSet::new());
    for copies in &compared {
        let used = copies.iter().all(|c| passed_every_time(&c.used));
        let tried = copies.iter().all(|c| passed_every_time(&c.tried));
        match (used, tried) {
            (false, true) => won.insert(copies[0].invoice.as_str()),
            (true, false) => lost.insert(copies[0].invoice.as_str()),
            _ => false,
        };
    }
    let comparable = count(compared.len());
    let (won_n, lost_n) = (count(won.len()), count(lost.len()));
    let used = version(cases, &compared, false);
    let tried = version(cases, &compared, true);
    let shares = rules.models.max(1) as f64;
    let alpha = ALPHA / shares;
    let serious = confirmed(cases, alpha);

    let enough = comparable >= LAB_TEST_MIN_INVOICES;
    // Over the first three rounds of either version, more than 5 % never came.
    let lossy = [&used, &tried]
        .iter()
        .any(|v| v.connection_errors * 20 > v.readings + v.connection_errors);
    let clearly = |a: i32, b: i32| sign_tail(a, a + b) <= alpha;
    use LabVerdict::{Better, NoDifference, Undecided, Worse};
    use LabVerdictReason as Why;
    let (verdict, reason) = if serious.iter().any(|(_, proven)| *proven) {
        (Worse, Why::SeriousFailure)
    } else if rules.finished && !rules.picked && enough && clearly(lost_n, won_n) {
        (Worse, Why::LosesMore)
    } else if !rules.finished {
        (Undecided, Why::NotFinished)
    } else if rules.picked {
        (Undecided, Why::PickedCases)
    } else if rules.improve_group {
        (Undecided, Why::ImproveGroup)
    } else if lossy {
        (Undecided, Why::ConnectionErrors)
    } else if !enough {
        (Undecided, Why::FewInvoices)
    } else if !serious.is_empty() {
        (NoDifference, Why::SeriousToReview)
    } else if clearly(won_n, lost_n) {
        (Better, Why::WinsMore)
    } else if upper_bound_at(lost_n, comparable, MARGIN_TAIL / shares)
        <= f64::from(rules.margin_points) / 100.0
        && cheaper(cases, &compared, &used, &tried, alpha / 2.0)
    {
        (Better, Why::Cheaper)
    } else {
        (NoDifference, Why::NotProven)
    };

    let fails = |trials: &[Trial]| {
        trials
            .iter()
            .any(|t| matches!(&t.outcome, Outcome::Read(m) if !m.passed || !m.failures.is_empty()))
    };
    let mut shown: Vec<usize> = (0..cases.len())
        .filter(|i| fails(&cases[*i].used) || fails(&cases[*i].tried))
        .collect();
    shown.sort_by_key(|i| {
        let invoice = cases[*i].invoice.as_str();
        (!lost.contains(invoice), !won.contains(invoice), *i)
    });
    Decision {
        verdict,
        reason,
        comparable,
        won: won_n,
        lost: lost_n,
        fields: fields(cases),
        used,
        tried,
        shown,
        serious,
        lost_invoices: lost.into_iter().map(str::to_string).collect(),
        won_invoices: won.into_iter().map(str::to_string).collect(),
    }
}

/// One tail of the sign test: `P(X >= successes)` for `X ~ Binomial(trials, 1/2)`.
fn sign_tail(successes: i32, trials: i32) -> f64 {
    let mut pmf = 0.5f64.powi(trials);
    let mut tail = if successes <= 0 { pmf } else { 0.0 };
    for i in 1..=trials {
        pmf *= f64::from(trials - i + 1) / f64::from(i);
        if i >= successes {
            tail += pmf;
        }
    }
    tail.min(1.0)
}

fn choose(n: usize, k: usize) -> f64 {
    (0..k).fold(1.0, |c, i| c * (n - i) as f64 / (i + 1) as f64)
}

/// One tail of the exact test stratified by case: with the failures of each stratum fixed, the
/// chance that the first side gets as many or more of them. Each stratum is
/// `(failures of the first, of the second, readings of the first, of the second)`.
fn stratified_tail(strata: &[(usize, usize, usize, usize)]) -> f64 {
    let mut total = vec![1.0f64];
    let mut observed = 0;
    for (a, b, n, m) in strata {
        let (failures, readings) = (a + b, n + m);
        observed += a;
        let all = choose(readings, *n);
        let mut next = vec![0.0; total.len() + failures.min(*n)];
        for x in failures.saturating_sub(*m)..=failures.min(*n) {
            let p = choose(failures, x) * choose(readings - failures, n - x) / all;
            for (sum, so_far) in total.iter().enumerate() {
                next[sum + x] += so_far * p;
            }
        }
        total = next;
    }
    total.iter().skip(observed).sum::<f64>().min(1.0)
}

/// Comparable invoices a model tried among `models` needs, losing none, to be recommended for
/// being cheaper.
pub(crate) fn invoices_for_cheaper(margin_points: i32, models: usize) -> i32 {
    let tail = MARGIN_TAIL / models.max(1) as f64;
    let margin = f64::from(margin_points.max(1)) / 100.0;
    (LAB_TEST_MIN_INVOICES..10_000)
        .find(|n| upper_bound_at(0, *n, tail) <= margin)
        .unwrap_or(10_000)
}

/// [`upper_bound_at`] at 95 %.
fn upper_bound(events: i32, trials: i32) -> f64 {
    upper_bound_at(events, trials, MARGIN_TAIL)
}

/// Upper limit of Clopper-Pearson, one tail: the largest rate that would still give `events` or
/// fewer out of `trials` with probability `tail`.
fn upper_bound_at(events: i32, trials: i32, tail: f64) -> f64 {
    if events >= trials {
        return 1.0;
    }
    // In logarithms: the first terms vanish as plain numbers for large rates.
    let at_most = |p: f64| {
        let mut log = f64::from(trials) * (1.0 - p).ln();
        let mut sum = log.exp();
        for i in 1..=events {
            log += (f64::from(trials - i + 1) / f64::from(i) * p / (1.0 - p)).ln();
            sum += log.exp();
        }
        sum
    };
    let (mut low, mut high) = (0.0f64, 1.0f64);
    for _ in 0..50 {
        let middle = (low + high) / 2.0;
        if at_most(middle) > tail {
            low = middle;
        } else {
            high = middle;
        }
    }
    high
}

#[cfg(test)]
#[path = "lab_deciding_tests.rs"]
mod tests;
