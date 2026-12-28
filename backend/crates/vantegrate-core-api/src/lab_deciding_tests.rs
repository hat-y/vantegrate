use std::collections::BTreeSet;

use super::*;

#[test]
fn the_sign_test_matches_known_values() {
    let close = |a: f64, b: f64| assert!((a - b).abs() < 1e-9, "{a} {b}");
    close(sign_tail(5, 5), 1.0 / 32.0);
    close(sign_tail(6, 6), 1.0 / 64.0);
    close(sign_tail(9, 11), 67.0 / 2048.0);
    close(sign_tail(0, 4), 1.0);
    close(sign_tail(0, 0), 1.0);
    assert!(sign_tail(400, 500) < 1e-30);
}

#[test]
fn the_stratified_hypergeometric_tail_matches_known_values() {
    let close = |a: f64, b: f64| assert!((a - b).abs() < 1e-9, "{a} {b}");
    // Fisher's: 3 of 3 against 0 of 3 is 1 in C(6,3).
    close(stratified_tail(&[(3, 0, 3, 3)]), 1.0 / 20.0);
    close(stratified_tail(&[(10, 0, 10, 10)]), 1.0 / 184_756.0);
    // Two strata add up: both extreme, 1/20 each.
    close(stratified_tail(&[(3, 0, 3, 3), (3, 0, 3, 3)]), 1.0 / 400.0);
    // A stratum where everything failed on both sides says nothing.
    close(stratified_tail(&[(3, 0, 3, 3), (3, 3, 3, 3)]), 1.0 / 20.0);
    close(stratified_tail(&[(0, 0, 10, 10)]), 1.0);
}

#[test]
fn the_upper_bound_of_clopper_pearson_matches_known_values() {
    assert!((upper_bound(0, 30) - 0.0950).abs() < 0.0001);
    // The fewest comparable invoices within 10 points for each number lost.
    for (lost, invoices) in [(0, 29), (1, 46), (2, 61), (3, 76)] {
        assert!(upper_bound(lost, invoices) <= 0.10, "{lost} of {invoices}");
        assert!(
            upper_bound(lost, invoices - 1) > 0.10,
            "{lost} of {invoices}"
        );
    }
    assert!((upper_bound(3, 3) - 1.0).abs() < 1e-9);
    assert!((upper_bound(0, 0) - 1.0).abs() < 1e-9);
}

const RULES: Rules = Rules {
    improve_group: false,
    finished: true,
    margin_points: 10,
    picked: false,
    models: 1,
};

#[derive(Clone, Copy)]
enum R {
    Pass,
    /// Fails a datum that counts.
    Fail,
    Serious,
    Lost,
}

fn trial(number: i32, r: R, cost: i64, latency: i32) -> Trial {
    let outcome = match r {
        R::Lost => Outcome::Lost,
        _ => Outcome::Read(Measured {
            passed: matches!(r, R::Pass),
            serious_datum: matches!(r, R::Serious),
            latency_ms: Some(latency),
            ..Default::default()
        }),
    };
    let cost_micro_usd = (!matches!(r, R::Lost)).then_some(cost);
    Trial {
        number,
        outcome,
        unknown_cost: false,
        cost_micro_usd,
    }
}

fn readings(r: [R; 3]) -> Vec<Trial> {
    (1..).zip(r).map(|(n, r)| trial(n, r, 1000, 1000)).collect()
}

fn case(invoice: usize, used: [R; 3], tried: [R; 3]) -> Case {
    Case {
        invoice: invoice.to_string(),
        severe: false,
        used: readings(used),
        tried: readings(tried),
    }
}

const GOOD: [R; 3] = [R::Pass; 3];
const BAD: [R; 3] = [R::Fail; 3];

/// `n` invoices both pass.
fn good(n: usize) -> Vec<Case> {
    (0..n).map(|i| case(i, GOOD, GOOD)).collect()
}

fn confirm(c: &mut Case, used: R, tried: R) {
    for n in 4..14 {
        c.used.push(trial(n, used, 1000, 1000));
        c.tried.push(trial(n, tried, 1000, 1000));
    }
}

fn said(cases: &[Case], rules: Rules) -> (LabVerdict, LabVerdictReason) {
    let d = decide(cases, rules);
    (d.verdict, d.reason)
}

use LabVerdict::{Better, NoDifference, Undecided, Worse};
use LabVerdictReason as Why;

#[test]
fn a_reading_fails_a_case_and_a_case_fails_its_invoice() {
    let mut cases = good(3);
    // One reading of three fails the case; one copy of two fails the invoice.
    cases[0].tried = readings([R::Pass, R::Fail, R::Pass]);
    cases.push(case(1, GOOD, GOOD));
    cases[1].used = readings([R::Fail, R::Pass, R::Pass]);
    let d = decide(&cases, RULES);
    assert_eq!((d.comparable, d.won, d.lost), (3, 1, 1));
    assert_eq!((d.used.passed, d.tried.passed), (2, 2));
    assert_eq!((d.used.readings, d.tried.readings), (12, 12));
    assert_eq!(d.shown, [0, 1], "lost first, then won");
}

#[test]
fn an_invoice_with_a_reading_that_never_came_is_not_compared() {
    let mut cases = good(3);
    cases[0].used = readings([R::Pass, R::Lost, R::Pass]);
    cases[1].tried[2].outcome = Outcome::Open;
    let d = decide(&cases, RULES);
    assert_eq!(
        (d.comparable, d.used.connection_errors, d.used.readings),
        (1, 1, 8)
    );
}

#[test]
fn a_candidate_is_where_the_new_one_failed_seriously_more_readings() {
    let serious = [R::Serious, R::Pass, R::Pass];
    let mut cases = good(3);
    cases[0].tried = readings(serious);
    cases[1].used = readings([R::Pass, R::Serious, R::Pass]);
    cases[1].tried = readings(serious);
    cases[2].severe = true;
    cases[2].tried = readings([R::Fail, R::Pass, R::Pass]);
    assert_eq!(
        candidates(&cases),
        [0, 2],
        "a marked case fails seriously with any datum"
    );
    // Every copy of a candidate invoice is read again. A copy the one in use failed seriously as
    // often takes the invoice out; a minor failure does not.
    cases.push(case(0, BAD, GOOD));
    assert_eq!(candidates(&cases), [0, 2, 3]);
    cases[3].used = readings([R::Serious, R::Pass, R::Pass]);
    assert_eq!(candidates(&cases), [2]);
}

#[test]
fn the_confirmations_decide_with_any_number_of_cases() {
    let mut cases = good(2);
    cases[0].tried = readings([R::Serious; 3]);
    assert_eq!(
        said(&cases, RULES),
        (Undecided, Why::FewInvoices),
        "not confirmed yet"
    );
    confirm(&mut cases[0], R::Pass, R::Serious);
    assert_eq!(said(&cases, RULES), (Worse, Why::SeriousFailure));
    assert_eq!(decide(&cases, RULES).serious, [(0, true)]);
    let stopped = Rules {
        finished: false,
        improve_group: true,
        ..RULES
    };
    assert_eq!(said(&cases, stopped), (Worse, Why::SeriousFailure));
}

#[test]
fn without_thirty_invoices_both_tables_and_a_finish_nothing_is_said() {
    let cheap = |n: usize| {
        let mut cases = good(n);
        for t in cases.iter_mut().flat_map(|c| c.tried.iter_mut()) {
            t.cost_micro_usd = Some(500);
        }
        cases
    };
    assert_eq!(said(&cheap(29), RULES), (Undecided, Why::FewInvoices));
    let improve = Rules {
        improve_group: true,
        ..RULES
    };
    assert_eq!(said(&cheap(30), improve), (Undecided, Why::ImproveGroup));
    let stopped = Rules {
        finished: false,
        ..RULES
    };
    assert_eq!(said(&cheap(30), stopped), (Undecided, Why::NotFinished));
    // 5 % of 90 readings is 4.5: five lost are too many, four are not.
    let mut cases = cheap(34);
    for c in cases.iter_mut().take(4) {
        c.tried[0] = trial(1, R::Lost, 0, 0);
    }
    assert_eq!(said(&cases, RULES), (Better, Why::Cheaper), "4 of 102");
    for c in cases.iter_mut().skip(4).take(2) {
        c.used[0] = trial(1, R::Lost, 0, 0);
        c.used[1] = trial(2, R::Lost, 0, 0);
        c.used[2] = trial(3, R::Lost, 0, 0);
    }
    assert_eq!(said(&cases, RULES), (Undecided, Why::ConnectionErrors));
}

#[test]
fn winning_or_losing_clearly_is_said_and_losing_comes_first() {
    let mut cases = good(30);
    for c in cases.iter_mut().take(6) {
        c.used = readings(BAD);
    }
    assert_eq!(said(&cases, RULES), (Better, Why::WinsMore));
    cases[5].used = readings(GOOD);
    assert_eq!(
        said(&cases, RULES),
        (NoDifference, Why::NotProven),
        "5 of 5"
    );
    let mut cases = good(30);
    for c in cases.iter_mut().take(6) {
        c.tried = readings(BAD);
    }
    assert_eq!(said(&cases, RULES), (Worse, Why::LosesMore));
    let improve = Rules {
        improve_group: true,
        ..RULES
    };
    assert_eq!(said(&cases, improve), (Worse, Why::LosesMore));
}

/// S30: the same quality for a fifth less money or time, the other not a fifth more.
#[test]
fn cheaper_with_the_same_quality_is_better() {
    let with = |cost: i64, latency: i32| {
        let mut cases = good(30);
        for t in cases.iter_mut().flat_map(|c| c.tried.iter_mut()) {
            t.cost_micro_usd = Some(cost);
            if let Outcome::Read(m) = &mut t.outcome {
                m.latency_ms = Some(latency);
            }
        }
        cases
    };
    for (cost, latency) in [(800, 1000), (1000, 800), (500, 1199), (1199, 500)] {
        assert_eq!(
            said(&with(cost, latency), RULES),
            (Better, Why::Cheaper),
            "{cost} {latency}"
        );
    }
    for (cost, latency) in [(801, 1000), (500, 1200), (1200, 500), (1000, 1000)] {
        assert_eq!(
            said(&with(cost, latency), RULES),
            (NoDifference, Why::NotProven)
        );
    }
    let tight = Rules {
        margin_points: 9,
        ..RULES
    };
    assert_eq!(
        said(&with(500, 1000), tight),
        (NoDifference, Why::NotProven)
    );
    // With a cost nobody knows, the rule is not used.
    let mut unknown = with(500, 1000);
    unknown[0].used[0].unknown_cost = true;
    unknown[0].used[0].cost_micro_usd = None;
    assert_eq!(said(&unknown, RULES), (NoDifference, Why::NotProven));
    // Nor time: it could turn out dearer.
    let mut unknown_and_quicker = with(1000, 500);
    unknown_and_quicker[0].tried[0].unknown_cost = true;
    unknown_and_quicker[0].tried[0].cost_micro_usd = None;
    assert_eq!(
        said(&unknown_and_quicker, RULES),
        (NoDifference, Why::NotProven)
    );
    assert_eq!(decide(&unknown, RULES).used.median_cost_micro_usd, None);
}

/// Fifty invoices with a version that costs half.
fn half_price() -> Vec<Case> {
    let mut cases = good(50);
    for t in cases.iter_mut().flat_map(|c| c.tried.iter_mut()) {
        t.cost_micro_usd = Some(500);
    }
    cases
}

/// The `n`th confirmation of a version failing seriously.
fn slips(trials: &mut [Trial], n: usize) {
    trials[2 + n] = trial(trials[2 + n].number, R::Serious, 500, 1000);
}

#[test]
fn an_error_of_the_one_in_use_too_does_not_hide_a_worse_one() {
    let mut cases = good(2);
    cases[0].used = readings([R::Serious, R::Pass, R::Pass]);
    cases[0].tried = readings([R::Serious; 3]);
    assert_eq!(candidates(&cases), [0]);
    confirm(&mut cases[0], R::Pass, R::Serious);
    assert_eq!(said(&cases, RULES), (Worse, Why::SeriousFailure));
}

#[test]
fn an_error_that_does_not_happen_again_stops_nothing() {
    let mut cases = half_price();
    cases[0].tried = readings([R::Serious, R::Pass, R::Pass]);
    assert_eq!(
        decide(&cases, RULES).serious,
        [(0, false)],
        "not read again yet"
    );
    confirm(&mut cases[0], R::Pass, R::Pass);
    assert_eq!(said(&cases, RULES), (Better, Why::Cheaper));
    assert!(decide(&cases, RULES).serious.is_empty());
    // As many times as the one in use is not more.
    slips(&mut cases[0].tried, 1);
    slips(&mut cases[0].used, 4);
    assert_eq!(said(&cases, RULES), (Better, Why::Cheaper));
}

#[test]
fn an_error_that_happens_again_has_to_be_looked_at() {
    let mut cases = half_price();
    cases[0].tried = readings([R::Serious, R::Pass, R::Pass]);
    confirm(&mut cases[0], R::Pass, R::Pass);
    slips(&mut cases[0].tried, 7);
    assert_eq!(said(&cases, RULES), (NoDifference, Why::SeriousToReview));
    assert_eq!(decide(&cases, RULES).serious, [(0, false)]);
}

#[test]
fn an_error_whose_confirmations_did_not_end_has_to_be_looked_at() {
    let mut cases = half_price();
    cases[0].tried = readings([R::Serious, R::Pass, R::Pass]);
    confirm(&mut cases[0], R::Pass, R::Pass);
    cases[0].used[12].outcome = Outcome::Open;
    let stopped = Rules {
        finished: false,
        ..RULES
    };
    assert_eq!(decide(&cases, stopped).serious, [(0, false)]);
    // Nor can it be cleared by readings that never came.
    for t in cases[0].tried.iter_mut().skip(3) {
        t.outcome = Outcome::Lost;
    }
    cases[0].used[12] = trial(13, R::Pass, 1000, 1000);
    assert_eq!(decide(&cases, RULES).serious, [(0, false)]);
}

#[test]
fn the_copies_of_an_invoice_are_told_apart_and_cleared_together() {
    let slip = [R::Serious, R::Pass, R::Pass];
    let mut cases = half_price();
    cases[0].used = readings(slip);
    cases.push(case(0, GOOD, slip));
    assert!(candidates(&cases).is_empty(), "one reading of each");
    cases[50].tried = readings([R::Serious, R::Serious, R::Pass]);
    assert_eq!(candidates(&cases), [0, 50]);
    confirm(&mut cases[0], R::Pass, R::Pass);
    confirm(&mut cases[50], R::Pass, R::Pass);
    slips(&mut cases[0].used, 1);
    slips(&mut cases[50].tried, 1);
    assert!(
        decide(&cases, RULES).serious.is_empty(),
        "once each in the invoice"
    );
    slips(&mut cases[50].tried, 2);
    assert_eq!(decide(&cases, RULES).serious, [(50, false)]);
}

#[test]
fn an_invoice_the_one_in_use_did_not_finish_is_no_candidate() {
    let mut cases = good(1);
    cases[0].used[0].outcome = Outcome::Lost;
    cases[0].tried = readings([R::Serious; 3]);
    assert!(candidates(&cases).is_empty());
}

/// S30: each invoice got cheaper on average, and the reading in the middle did not.
#[test]
fn a_median_that_does_not_fall_is_not_cheaper() {
    let cases: Vec<Case> = (0..30)
        .map(|i| {
            let used = [(1000, 1000), (1000, 1000), (5000, 1000)];
            measured(i, used, [(1000, 1000); 3])
        })
        .collect();
    assert_eq!(said(&cases, RULES), (NoDifference, Why::NotProven));
}

/// A minor slip of the one in use must not hide what the new one gets seriously wrong there.
#[test]
fn a_serious_failure_where_the_one_in_use_slipped_on_a_minor_datum_is_looked_at() {
    let mut cases = good(33);
    for c in cases.iter_mut().take(3) {
        c.used = readings([R::Fail, R::Pass, R::Pass]);
        c.tried = readings([R::Serious; 3]);
    }
    for c in cases.iter_mut().skip(3).take(10) {
        c.used = readings(BAD);
    }
    assert_eq!(candidates(&cases), [0, 1, 2]);
    assert_eq!(said(&cases, RULES), (NoDifference, Why::SeriousToReview));
    // When none of it happens again, it was chance.
    let mut passing = cases.clone();
    for c in passing.iter_mut().take(3) {
        confirm(c, R::Pass, R::Pass);
    }
    assert_eq!(said(&passing, RULES), (Better, Why::WinsMore));
    for c in cases.iter_mut().take(3) {
        confirm(c, R::Pass, R::Serious);
    }
    assert_eq!(said(&cases, RULES), (Worse, Why::SeriousFailure));
}

/// Without a finish, the invoices lost so far say nothing: who stops chose when.
#[test]
fn losing_is_said_only_of_a_finished_test() {
    let mut cases = good(40);
    for c in cases.iter_mut().take(8) {
        c.tried = readings(BAD);
    }
    assert_eq!(said(&cases, RULES), (Worse, Why::LosesMore));
    let stopped = Rules {
        finished: false,
        ..RULES
    };
    assert_eq!(said(&cases, stopped), (Undecided, Why::NotFinished));
}

#[test]
fn an_invoice_counts_only_when_all_its_copies_were_read() {
    let mut cases = good(3);
    for (used_lost, tried_lost) in [(true, false), (false, true)] {
        let mut copy = case(0, GOOD, GOOD);
        if used_lost {
            copy.used[1].outcome = Outcome::Lost;
        }
        if tried_lost {
            copy.tried[1].outcome = Outcome::Open;
        }
        cases.push(copy);
        let d = decide(&cases, RULES);
        assert_eq!((d.comparable, d.used.passed, d.tried.passed), (2, 2, 2));
        cases.pop();
    }
    cases.push(case(0, GOOD, GOOD));
    assert_eq!(decide(&cases, RULES).comparable, 3);
}

/// A case with the cost and the time of each of the three readings of each version.
fn measured(invoice: usize, used: [(i64, i32); 3], tried: [(i64, i32); 3]) -> Case {
    let of = |r: [(i64, i32); 3]| {
        (1..)
            .zip(r)
            .map(|(n, (cost, latency))| trial(n, R::Pass, cost, latency))
            .collect()
    };
    Case {
        invoice: invoice.to_string(),
        severe: false,
        used: of(used),
        tried: of(tried),
    }
}

/// S30: with two speeds, a few more quick readings on one side move the median from one to the
/// other.
#[test]
fn equal_versions_with_two_speeds_are_not_told_apart() {
    let (slow, fast) = ((1000, 4000), (1000, 1000));
    let (quick, late) = ([slow, fast, fast], [fast, slow, slow]);
    let mut cases: Vec<Case> = (0..15).map(|i| measured(i, late, quick)).collect();
    cases.extend((15..29).map(|i| measured(i, quick, late)));
    cases.push(measured(29, [slow; 3], [fast, fast, slow]));
    let d = decide(&cases, RULES);
    // 46 quick readings of 90 against 43, and 16 invoices quicker of 30.
    assert_eq!(d.used.median_latency_ms, Some(4000));
    assert_eq!(d.tried.median_latency_ms, Some(1000));
    assert_eq!(said(&cases, RULES), (NoDifference, Why::NotProven));
}

/// More invoices have to drop than not, told apart from chance, for each measure.
#[test]
fn a_median_that_falls_is_cheaper_only_when_most_invoices_fall() {
    let (dear, cheap) = ([(1000, 1000); 3], [(500, 1000); 3]);
    let with = |fall: usize| {
        let cases: Vec<Case> = (0..30)
            .map(|i| measured(i, dear, if i < fall { cheap } else { dear }))
            .collect();
        said(&cases, RULES)
    };
    // P(at least 22 of 30) = 0.0081; at least 21 of 30 = 0.0214, above 0.0125.
    assert_eq!(with(22), (Better, Why::Cheaper));
    assert_eq!(with(21), (NoDifference, Why::NotProven));
    let slower: Vec<Case> = (0..30)
        .map(|i| {
            measured(
                i,
                [(1000, 4000); 3],
                [(1000, if i < 22 { 1000 } else { 4000 }); 3],
            )
        })
        .collect();
    assert_eq!(said(&slower, RULES), (Better, Why::Cheaper));
}

#[test]
fn each_version_is_told_with_its_figures() {
    let mut cases = good(30);
    cases[0].tried = readings([R::Serious, R::Fail, R::Pass]);
    if let Outcome::Read(m) = &mut cases[0].tried[1].outcome {
        m.sent_to_review = true;
    }
    for (i, t) in cases.iter_mut().flat_map(|c| c.used.iter_mut()).enumerate() {
        if let Outcome::Read(m) = &mut t.outcome {
            m.latency_ms = Some(i32::try_from(i).unwrap() + 1);
        }
    }
    let d = decide(&cases, RULES);
    assert_eq!(
        (
            d.tried.sent_to_review,
            d.tried.silent_errors,
            d.tried.silent_invoices
        ),
        (1, 1, 1)
    );
    assert_eq!(d.used.silent_upper_per_mille, 95, "0 of 30 is up to 9.5 %");
    assert_eq!(
        (d.used.median_latency_ms, d.used.slow_latency_ms),
        (Some(45), Some(86))
    );
    assert_eq!(d.used.median_cost_micro_usd, Some(1000));
}

#[test]
fn the_data_that_failed_are_counted_the_most_failed_first() {
    let failure = |field: &str, only_informs: bool| Failure {
        field: field.into(),
        kind: crate::lab_grading::Kind::Wrong,
        serious: field == "totalAmount",
        only_informs,
    };
    let mut cases = good(1);
    let failing = |t: &mut Trial, failures: Vec<Failure>| {
        if let Outcome::Read(m) = &mut t.outcome {
            m.failures = failures;
        }
    };
    failing(&mut cases[0].used[0], vec![failure("lines", true)]);
    failing(
        &mut cases[0].tried[0],
        vec![failure("lines", false), failure("totalAmount", false)],
    );
    failing(&mut cases[0].tried[1], vec![failure("totalAmount", false)]);
    let fields: Vec<_> = decide(&cases, RULES)
        .fields
        .into_iter()
        .map(|f| (f.field, f.used, f.tried, f.serious, f.only_informs))
        .collect();
    assert_eq!(
        fields,
        [
            ("totalAmount".to_string(), 0, 2, true, false),
            ("lines".to_string(), 0, 1, false, false),
        ]
    );
}

// ── S34: thousands of simulated tests through the real decision ────────────────────────────────

/// SplitMix64, with a fixed seed.
struct Random(u64);

impl Random {
    fn unit(&mut self) -> f64 {
        self.0 = self.0.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        ((z ^ (z >> 31)) >> 11) as f64 / (1u64 << 53) as f64
    }

    fn reading(&mut self, number: i32, failure: f64) -> Trial {
        let r = if self.unit() < failure {
            R::Serious
        } else {
            R::Pass
        };
        trial(number, r, 1000, 1000)
    }
}

/// One whole test as the engine runs it: three rounds, then ten more of the candidates.
fn run(random: &mut Random, rates: &[(f64, f64)]) -> (LabVerdict, LabVerdictReason) {
    run_at_price(random, rates, 1000)
}

/// [`run`] with the cost of each reading of the version tried; the one in use costs 1000.
fn run_at_price(
    random: &mut Random,
    rates: &[(f64, f64)],
    price: i64,
) -> (LabVerdict, LabVerdictReason) {
    let mut cases: Vec<Case> = rates
        .iter()
        .enumerate()
        .map(|(i, (used, tried))| Case {
            invoice: i.to_string(),
            severe: false,
            used: (1..=3).map(|n| random.reading(n, *used)).collect(),
            tried: (1..=3).map(|n| random.reading(n, *tried)).collect(),
        })
        .collect();
    for i in candidates(&cases) {
        for n in 4..14 {
            let used = random.reading(n, rates[i].0);
            let tried = random.reading(n, rates[i].1);
            cases[i].used.push(used);
            cases[i].tried.push(tried);
        }
    }
    for t in cases.iter_mut().flat_map(|c| c.tried.iter_mut()) {
        t.cost_micro_usd = Some(price);
    }
    said(&cases, RULES)
}

const RATES: [f64; 5] = [0.01, 0.03, 0.05, 0.10, 0.20];
const RUNS: u32 = 2000;

#[test]
fn two_equal_versions_are_told_apart_less_than_one_in_twenty_times() {
    let mut random = Random(20_261_231);
    for invoices in [30usize, 50, 100, 150] {
        for level in 0..=RATES.len() {
            let (mut better, mut worse) = (0u32, 0u32);
            for _ in 0..RUNS {
                let rates: Vec<(f64, f64)> = (0..invoices)
                    .map(|i| {
                        let rate = *RATES.get(level).unwrap_or(&RATES[i % RATES.len()]);
                        (rate, rate)
                    })
                    .collect();
                match run(&mut random, &rates).0 {
                    Better => better += 1,
                    Worse => worse += 1,
                    _ => {}
                }
            }
            let share = |n: u32| f64::from(n) * 100.0 / f64::from(RUNS);
            let rate = RATES.get(level).map_or("mixed".into(), |r| r.to_string());
            println!(
                "{invoices} invoices, failure {rate}: better {:.2} %, worse {:.2} %",
                share(better),
                share(worse)
            );
            assert!(
                share(better) < 5.0 && share(worse) < 5.0,
                "{invoices} {rate}"
            );
        }
    }
}

/// An error by chance now and then, in both alike, must not hide that one costs much less.
#[test]
fn a_much_cheaper_version_that_slips_as_often_is_recommended() {
    let mut random = Random(32);
    let rates = vec![(0.01, 0.01); 100];
    let better = (0..RUNS)
        .filter(|_| run_at_price(&mut random, &rates, 400).0 == Better)
        .count();
    let share = better as f64 * 100.0 / f64::from(RUNS);
    println!("100 invoices, failure 0.01, 60 % cheaper: better {share:.1} %");
    assert!(share >= 60.0, "{share}");
}

#[test]
fn a_version_broken_on_purpose_is_worse() {
    let mut random = Random(7);
    // Five invoices of thirty it always reads wrong.
    let rates: Vec<(f64, f64)> = (0..30)
        .map(|i| (0.01, if i < 5 { 1.0 } else { 0.01 }))
        .collect();
    let mut worse = 0;
    for _ in 0..500 {
        worse += u32::from(run(&mut random, &rates).0 == Worse);
    }
    assert!(worse >= 495, "{worse} of 500");
}

// ── S30/S34: the same versions, with cost and time that vary ─────────────────────────────────

/// How the cost and the time of one reading vary.
#[derive(Clone, Copy, Debug)]
enum Noise {
    /// Two values, the low one with this probability.
    Two(f64),
    /// Log-normal with this sigma.
    Long(f64),
}

impl Random {
    fn value(&mut self, noise: Noise, typical: f64) -> f64 {
        match noise {
            Noise::Two(low) => typical * if self.unit() < low { 1.0 } else { 3.0 },
            Noise::Long(sigma) => {
                let (a, b) = (1.0 - self.unit(), self.unit());
                let normal = (-2.0 * a.ln()).sqrt() * (std::f64::consts::TAU * b).cos();
                typical * (sigma * normal).exp()
            }
        }
    }

    /// Three readings; `slips` is how often one fails a minor datum. `price` scales the cost.
    fn noisy(&mut self, noise: Noise, price: f64, slips: f64) -> Vec<Trial> {
        (1..=3)
            .map(|n| {
                let r = if self.unit() < slips {
                    R::Fail
                } else {
                    R::Pass
                };
                let cost = self.value(noise, 10_000.0 * price) as i64;
                let latency = self.value(noise, 2_000.0) as i32;
                trial(n, r, cost, latency)
            })
            .collect()
    }
}

/// Shares (%) of `Better` and `Worse` of `runs` tests over `invoices` comparable ones, every fifth
/// with two copies, plus some with a reading that never came.
fn noisy_tests(
    random: &mut Random,
    noise: Noise,
    (price, slips): (f64, f64),
    invoices: usize,
    runs: u32,
) -> (f64, f64) {
    let (mut better, mut worse) = (0u32, 0u32);
    for _ in 0..runs {
        let lossy = invoices / 20;
        let mut cases = Vec::new();
        for i in 0..invoices + lossy {
            for _ in 0..(1 + usize::from(i % 5 == 0)) {
                let mut case = Case {
                    invoice: i.to_string(),
                    severe: false,
                    used: random.noisy(noise, 1.0, slips),
                    tried: random.noisy(noise, price, slips),
                };
                if i >= invoices {
                    case.tried[0] = trial(1, R::Lost, 0, 0);
                }
                cases.push(case);
            }
        }
        match said(&cases, RULES).0 {
            Better => better += 1,
            Worse => worse += 1,
            _ => {}
        }
    }
    let share = |n: u32| f64::from(n) * 100.0 / f64::from(runs);
    (share(better), share(worse))
}

const NOISES: [Noise; 4] = [
    Noise::Two(0.5),
    Noise::Two(0.4),
    Noise::Long(0.3),
    Noise::Long(1.0),
];

#[test]
fn equal_versions_with_cost_and_time_that_vary_are_not_told_apart() {
    let mut random = Random(30);
    let mut wrong = Vec::new();
    for noise in NOISES {
        for invoices in [30, 50, 150] {
            let runs = if invoices == 150 { 500 } else { 2000 };
            // One reading in a thousand slips: more would hide the cheaper rule behind the margin.
            let (better, worse) = noisy_tests(&mut random, noise, (1.0, 0.001), invoices, runs);
            println!("{noise:?}, {invoices} invoices: better {better:.2} %, worse {worse:.2} %");
            if better >= 5.0 || worse >= 5.0 {
                wrong.push(format!("{noise:?} {invoices}: {better} {worse}"));
            }
        }
    }
    assert_eq!(wrong, Vec::<String>::new());
}

/// The rule still finds a model that costs 60 % less, noise of both measures and all.
#[test]
fn a_much_cheaper_version_is_found() {
    let mut random = Random(31);
    for (noise, least) in NOISES.into_iter().zip([50.0, 50.0, 50.0, 50.0]) {
        let (better, _) = noisy_tests(&mut random, noise, (0.4, 0.0), 30, 1000);
        println!("{noise:?}, 60 % cheaper, 30 invoices: found {better:.1} %");
        assert!(better >= least, "{noise:?}: {better}");
    }
}

#[test]
fn an_error_is_not_cleared_with_confirmations_that_were_lost() {
    let lost = |trials: &mut Vec<Trial>, from: usize| {
        for t in &mut trials[from..] {
            *t = trial(t.number, R::Lost, 500, 1000);
        }
    };
    let mut cases = good(1);
    cases[0].tried = readings([R::Serious; 3]);
    confirm(&mut cases[0], R::Pass, R::Pass);
    assert_eq!(decide(&cases, RULES).serious, [], "ten clean readings");
    lost(&mut cases[0].tried, 4);
    assert_eq!(decide(&cases, RULES).serious, [(0, false)], "one of ten");

    // Three of three that came were serious; four of ten of the one in use.
    slips(&mut cases[0].tried, 1);
    for (n, t) in (4..7).zip(&mut cases[0].tried[3..6]) {
        *t = trial(n, R::Serious, 500, 1000);
    }
    for (n, t) in (4..8).zip(&mut cases[0].used[3..7]) {
        *t = trial(n, R::Serious, 500, 1000);
    }
    assert_eq!(decide(&cases, RULES).serious, [(0, false)]);
}

#[test]
fn an_invoice_the_new_one_did_not_finish_is_no_candidate() {
    let mut cases = good(1);
    cases[0].tried = readings([R::Serious, R::Serious, R::Lost]);
    assert!(candidates(&cases).is_empty());
}

#[test]
fn as_often_in_the_ten_is_not_confirmed_even_when_the_whole_test_is() {
    let mut cases = good(2);
    for c in &mut cases {
        c.tried = readings([R::Serious; 3]);
    }
    confirm(&mut cases[0], R::Pass, R::Serious);
    confirm(&mut cases[1], R::Pass, R::Pass);
    slips(&mut cases[1].used, 1);
    slips(&mut cases[1].tried, 1);
    assert_eq!(decide(&cases, RULES).serious, [(0, true)]);
}

#[test]
fn a_clean_copy_is_not_to_look_at_while_its_confirmations_are_unread() {
    let mut cases = good(1);
    cases[0].tried = readings([R::Serious; 3]);
    cases.push(case(0, GOOD, GOOD));
    let stopped = Rules {
        finished: false,
        ..RULES
    };
    assert_eq!(decide(&cases, stopped).serious, [(0, false)]);
}

#[test]
fn nothing_is_confirmed_while_the_confirmations_of_a_candidate_are_unread() {
    let mut cases = good(2);
    for c in &mut cases {
        c.tried = readings([R::Serious; 3]);
    }
    confirm(&mut cases[0], R::Pass, R::Serious);
    let stopped = Rules {
        finished: false,
        ..RULES
    };
    assert_eq!(decide(&cases, stopped).serious, [(0, false), (1, false)]);
}

// ── S37: the whole test of one to three models over the same readings of the one in use ──────

/// One whole test as the engine runs it with `tried[j]` = `(failure rate, cost)` of each model: the
/// one in use reads once for all, confirmations too. The verdict of each model.
fn run_models(random: &mut Random, used: &[f64], tried: &[(Vec<f64>, i64)]) -> Vec<LabVerdict> {
    let base: Vec<Vec<Trial>> = used
        .iter()
        .map(|rate| (1..=3).map(|n| random.reading(n, *rate)).collect())
        .collect();
    let mut models: Vec<Vec<Case>> = tried
        .iter()
        .map(|(rates, price)| {
            rates
                .iter()
                .enumerate()
                .map(|(i, rate)| {
                    let mut case = Case {
                        invoice: i.to_string(),
                        severe: false,
                        used: base[i].clone(),
                        tried: (1..=3).map(|n| random.reading(n, *rate)).collect(),
                    };
                    for t in &mut case.tried {
                        t.cost_micro_usd = Some(*price);
                    }
                    case
                })
                .collect()
        })
        .collect();
    confirm_models(random, used, tried, &mut models);
    let rules = Rules {
        models: tried.len(),
        ..RULES
    };
    models.iter().map(|cases| said(cases, rules).0).collect()
}

fn confirm_models(
    random: &mut Random,
    used: &[f64],
    tried: &[(Vec<f64>, i64)],
    models: &mut [Vec<Case>],
) {
    let owed: Vec<Vec<usize>> = models.iter().map(|cases| candidates(cases)).collect();
    let shared: BTreeSet<usize> = owed.iter().flatten().copied().collect();
    for i in shared {
        let again: Vec<Trial> = (4..14).map(|n| random.reading(n, used[i])).collect();
        for cases in models.iter_mut() {
            cases[i].used.extend(again.clone());
        }
    }
    for ((cases, owed), (rates, price)) in models.iter_mut().zip(owed).zip(tried) {
        for i in owed {
            for n in 4..14 {
                let mut trial = random.reading(n, rates[i]);
                trial.cost_micro_usd = Some(*price);
                cases[i].tried.push(trial);
            }
        }
    }
}

/// S37: with the one in use repeated as one, two or three models, some model is told better or
/// worse by mistake less than one time in twenty.
#[test]
fn copies_of_the_one_in_use_are_told_apart_less_than_one_in_twenty_times() {
    let mut random = Random(20_270_101);
    let mut wrong = Vec::new();
    for models in 1..=3 {
        for invoices in [30usize, 50, 100] {
            for level in 0..=RATES.len() {
                let rates: Vec<f64> = (0..invoices)
                    .map(|i| *RATES.get(level).unwrap_or(&RATES[i % RATES.len()]))
                    .collect();
                let tried = vec![(rates.clone(), 1000); models];
                let (mut better, mut worse) = (0u32, 0u32);
                for _ in 0..RUNS {
                    let got = run_models(&mut random, &rates, &tried);
                    better += u32::from(got.contains(&Better));
                    worse += u32::from(got.contains(&Worse));
                }
                let share = |n: u32| f64::from(n) * 100.0 / f64::from(RUNS);
                let rate = RATES.get(level).map_or("mixed".into(), |r| r.to_string());
                println!(
                    "{models} models, {invoices} invoices, failure {rate}: some better \
                     {:.2} %, some worse {:.2} %",
                    share(better),
                    share(worse)
                );
                if share(better) >= 5.0 || share(worse) >= 5.0 {
                    wrong.push(format!("{models} {invoices} {rate}"));
                }
            }
        }
    }
    assert_eq!(wrong, Vec::<String>::new());
}

/// The same with cost and time that vary, which the models share with the one in use.
#[test]
fn copies_with_cost_and_time_that_vary_are_not_told_apart() {
    let mut random = Random(33);
    let mut wrong = Vec::new();
    for noise in NOISES {
        for invoices in [30usize, 50, 100] {
            for models in 1..=3 {
                let runs = if invoices == 100 { 500 } else { 2000 };
                let (mut better, mut worse) = (0u32, 0u32);
                for _ in 0..runs {
                    let base: Vec<Vec<Trial>> = (0..invoices)
                        .map(|_| random.noisy(noise, 1.0, 0.001))
                        .collect();
                    let rules = Rules { models, ..RULES };
                    let got: Vec<LabVerdict> = (0..models)
                        .map(|_| {
                            let cases: Vec<Case> = base
                                .iter()
                                .enumerate()
                                .map(|(i, used)| Case {
                                    invoice: i.to_string(),
                                    severe: false,
                                    used: used.clone(),
                                    tried: random.noisy(noise, 1.0, 0.001),
                                })
                                .collect();
                            said(&cases, rules).0
                        })
                        .collect();
                    better += u32::from(got.contains(&Better));
                    worse += u32::from(got.contains(&Worse));
                }
                let share = |n: u32| f64::from(n) * 100.0 / f64::from(runs);
                println!(
                    "{noise:?}, {models} models, {invoices} invoices: some better {:.2} %, \
                     some worse {:.2} %",
                    share(better),
                    share(worse)
                );
                if share(better) >= 5.0 || share(worse) >= 5.0 {
                    wrong.push(format!("{noise:?} {models} {invoices}"));
                }
            }
        }
    }
    assert_eq!(wrong, Vec::<String>::new());
}

/// Power: one model 60 % cheaper and as good, next to two copies of the one in use, and the same
/// model alone. One slip in a hundred readings.
#[test]
fn one_cheaper_model_among_three_is_found() {
    let mut random = Random(34);
    for (invoices, least) in [(50usize, 15.0), (100, 50.0), (150, 50.0)] {
        let rates = vec![0.01; invoices];
        let tried = [
            (rates.clone(), 400),
            (rates.clone(), 1000),
            (rates.clone(), 1000),
        ];
        let mut found = |tried: &[(Vec<f64>, i64)]| {
            let n = (0..RUNS)
                .filter(|_| run_models(&mut random, &rates, tried)[0] == Better)
                .count();
            n as f64 * 100.0 / f64::from(RUNS)
        };
        let (alone, among_three) = (found(&tried[..1]), found(&tried));
        println!(
            "power, {invoices} invoices, 60 % cheaper: alone {alone:.1} %, among three \
             {among_three:.1} %"
        );
        assert!(among_three >= least, "{invoices}: {among_three}");
    }
}

/// S37, S40: the fewest invoices that let a cheaper model be recommended grows with the models.
#[test]
fn more_models_need_more_invoices_to_recommend_a_cheaper_one() {
    assert_eq!(invoices_for_cheaper(10, 1), 30);
    assert_eq!(invoices_for_cheaper(10, 3), 39);
    assert_eq!(invoices_for_cheaper(5, 1), 59);
    let mut cases = good(38);
    for t in cases.iter_mut().flat_map(|c| c.tried.iter_mut()) {
        t.cost_micro_usd = Some(400);
    }
    let three = Rules { models: 3, ..RULES };
    assert_eq!(said(&cases, RULES), (Better, Why::Cheaper));
    assert_eq!(said(&cases, three), (NoDifference, Why::NotProven));
}

/// S37: each model's errors are told at its share: 6 of 6 is enough for one and not for three.
#[test]
fn winning_needs_more_with_more_models() {
    let mut cases = good(30);
    for c in cases.iter_mut().take(6) {
        c.used = readings(BAD);
    }
    assert_eq!(said(&cases, RULES), (Better, Why::WinsMore));
    let three = Rules { models: 3, ..RULES };
    assert_eq!(said(&cases, three), (NoDifference, Why::NotProven));
}

/// S39: picked cases change the result, so nothing is recommended for or against.
#[test]
fn picked_cases_say_only_a_confirmed_serious_failure() {
    let picked = Rules {
        picked: true,
        ..RULES
    };
    let mut cases = good(30);
    for c in cases.iter_mut().take(8) {
        c.used = readings(BAD);
    }
    assert_eq!(said(&cases, picked), (Undecided, Why::PickedCases));
    let mut cases = good(40);
    for c in cases.iter_mut().take(8) {
        c.tried = readings(BAD);
    }
    assert_eq!(said(&cases, picked), (Undecided, Why::PickedCases));
    cases[9].tried = readings([R::Serious; 3]);
    confirm(&mut cases[9], R::Pass, R::Serious);
    assert_eq!(said(&cases, picked), (Worse, Why::SeriousFailure));
}

#[test]
fn the_saving_limit_is_divided_by_the_models_tried() {
    let mut cases = good(40);
    for c in cases.iter_mut().take(28) {
        for t in &mut c.tried {
            t.cost_micro_usd = Some(400);
        }
    }
    assert_eq!(said(&cases, RULES), (Better, Why::Cheaper));
    let three = Rules { models: 3, ..RULES };
    assert_eq!(said(&cases, three), (NoDifference, Why::NotProven));
}

/// Fifty invoices of which the model costs half; it failed the first one seriously, so both read it
/// ten more times.
fn cheaper_with_a_confirmation_of_its_own() -> Vec<Case> {
    let mut cases = half_price();
    cases[0].tried[0] = trial(1, R::Serious, 500, 1000);
    confirm(&mut cases[0], R::Pass, R::Pass);
    cases
}

#[test]
fn confirmations_made_for_another_model_change_nothing_of_this_one() {
    let alone = cheaper_with_a_confirmation_of_its_own();
    // The one in use read the second invoice again for another model: failing, and without a cost.
    let mut beside = alone.clone();
    for n in 4..14 {
        let mut t = trial(n, R::Serious, 9000, 9000);
        t.unknown_cost = true;
        t.cost_micro_usd = None;
        beside[1].used.push(t);
    }
    let whole = |cases: &[Case]| format!("{:?}", decide(cases, RULES));
    assert_eq!(said(&alone, RULES), (Better, Why::Cheaper));
    assert_eq!(whole(&beside), whole(&alone));
    // Its own count.
    beside[0].used[3].unknown_cost = true;
    assert_eq!(said(&beside, RULES), (NoDifference, Why::NotProven));
}
