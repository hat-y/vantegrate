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
fn a_serious_failure_is_confirmed_only_where_the_one_in_use_passed_the_invoice() {
    let serious = [R::Serious, R::Pass, R::Pass];
    let mut cases = good(3);
    cases[0].tried = readings(serious);
    cases[1].used = readings(BAD);
    cases[1].tried = readings(serious);
    cases[2].severe = true;
    cases[2].tried = readings([R::Fail, R::Pass, R::Pass]);
    assert_eq!(
        candidates(&cases),
        [0, 2],
        "a marked case fails seriously with any datum"
    );
    // A copy the one in use failed takes the invoice out.
    cases.push(case(0, BAD, GOOD));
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
    // With a cost nobody knows, money is not looked at; time still is.
    let mut unknown = with(500, 1000);
    unknown[0].used[0].unknown_cost = true;
    unknown[0].used[0].cost_micro_usd = None;
    assert_eq!(said(&unknown, RULES), (NoDifference, Why::NotProven));
    assert_eq!(decide(&unknown, RULES).used.median_cost_micro_usd, None);
}

#[test]
fn a_serious_failure_that_was_not_confirmed_blocks_better() {
    let mut cases = good(40);
    for t in cases.iter_mut().flat_map(|c| c.tried.iter_mut()) {
        t.cost_micro_usd = Some(500);
    }
    cases[0].tried = readings([R::Serious, R::Pass, R::Pass]);
    confirm(&mut cases[0], R::Pass, R::Pass);
    assert_eq!(said(&cases, RULES), (NoDifference, Why::SeriousToReview));
    assert_eq!(decide(&cases, RULES).serious, [(0, false)]);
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
    said(&cases, RULES)
}

const RATES: [f64; 5] = [0.01, 0.03, 0.05, 0.10, 0.20];
const RUNS: u32 = 2000;

#[test]
fn two_equal_versions_are_told_apart_less_than_one_in_twenty_times() {
    let mut random = Random(20_261_231);
    for invoices in [30usize, 50] {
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
