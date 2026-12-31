//! The tests of the Laboratory (L5b, migration 0109). Whoever decides what a test does next, or
//! ends it, holds the row of the test ([`TenantTx::lock_lab_test`]); a reading is written only
//! while it is still `running`, so it is written once.

use chrono::{DateTime, Utc};
use sqlx::FromRow;
use uuid::Uuid;

use crate::{StoreError, TenantTx, new_id};

#[derive(Debug, Clone, FromRow)]
pub struct LabTestRow {
    pub id: Uuid,
    pub used_model: String,
    /// The first model tried.
    pub tried_model: String,
    /// The second and third.
    pub more_models: Vec<String>,
    pub case_group: String,
    /// `failed` or `chosen` when the cases are not a whole group.
    pub picked: Option<String>,
    pub from_test: Option<Uuid>,
    /// The version of the reading rules tried and its copies (a test of instructions), and the copy
    /// of the rules in use, which tests of models stored before 0119 do not have.
    pub instructions_id: Option<Uuid>,
    pub instructions_name: Option<String>,
    pub instructions_rules: Option<String>,
    pub current_rules: Option<String>,
    pub max_cost_cents: i32,
    /// What the test copied of the settings, as JSON.
    pub settings: String,
    pub status: String,
    pub stop_requested_at: Option<DateTime<Utc>>,
    pub verdict: Option<String>,
    pub reason: Option<String>,
    pub result: Option<String>,
    pub created_by: Uuid,
    pub created_at: DateTime<Utc>,
    pub finished_at: Option<DateTime<Utc>>,
}

impl LabTestRow {
    /// The models tried, in the order asked: a reading's `candidate` is its place here.
    pub fn models(&self) -> Vec<&str> {
        std::iter::once(&self.tried_model)
            .chain(&self.more_models)
            .map(String::as_str)
            .collect()
    }
}

/// What the trials of a test add up to.
#[derive(Debug, Clone, Default, FromRow)]
pub struct LabTestTotals {
    pub cases: i64,
    pub invoices: i64,
    pub readings_done: i64,
    pub readings_total: i64,
    pub cost_micro_usd: i64,
    pub unknown_costs: i64,
}

#[derive(Debug, Clone, FromRow)]
pub struct LabTestCaseRow {
    pub case_id: Uuid,
    pub invoice: String,
    pub severe: bool,
    pub fields: String,
    pub lines: String,
    pub object_id: Uuid,
    pub file_name: String,
    pub content_type: String,
    pub fiscal_status: Option<String>,
    pub fiscal_codes: Option<String>,
}

#[derive(Debug, Clone, FromRow)]
pub struct LabTrialRow {
    pub id: Uuid,
    pub case_id: Uuid,
    pub tried: bool,
    /// Which of the models tried; 0 for the one in use.
    pub candidate: i16,
    pub number: i32,
    pub state: String,
    pub refusals: i16,
    /// Its wait after a refusal is over.
    pub due: bool,
    pub passed: Option<bool>,
    pub serious: Option<bool>,
    pub silent: Option<bool>,
    pub sent_to_review: Option<bool>,
    pub failed: Option<String>,
    pub fields: Option<String>,
    pub lines: Option<String>,
    pub error: Option<String>,
    pub provider: Option<String>,
    pub latency_ms: Option<i32>,
    pub charged: bool,
    pub cost_micro_usd: Option<i64>,
}

/// The lines one reading gave.
#[derive(Debug, Clone, FromRow)]
pub struct LabLineReading {
    pub case_id: Uuid,
    pub tried: bool,
    pub candidate: i16,
    pub lines: String,
}

/// What a test of instructions copies when it starts.
pub struct NewLabTestInstructions<'a> {
    pub id: Uuid,
    pub name: &'a str,
    pub rules: &'a str,
}

pub struct NewLabTest<'a> {
    pub id: Uuid,
    pub used_model: &'a str,
    /// One to three.
    pub models: &'a [String],
    pub case_group: &'a str,
    pub picked: Option<&'a str>,
    pub from_test: Option<Uuid>,
    pub max_cost_cents: i32,
    pub settings: &'a str,
    pub actor: Uuid,
    pub instructions: Option<NewLabTestInstructions<'a>>,
    /// The reading rules in use when it starts.
    pub current_rules: &'a str,
}

/// How a reading ended. `state` is `done` or `failed`, or `pending` again after a refusal.
#[derive(Debug, Clone, Default)]
pub struct LabTrialEnd {
    pub state: &'static str,
    pub refusals: i16,
    /// Seconds before a refused reading is asked again.
    pub wait_secs: i32,
    pub passed: Option<bool>,
    pub serious: Option<bool>,
    pub silent: Option<bool>,
    pub sent_to_review: Option<bool>,
    pub failed: Option<String>,
    pub fields: Option<String>,
    pub lines: Option<String>,
    pub error: Option<String>,
    pub provider: Option<String>,
    pub latency_ms: Option<i32>,
    pub charged: bool,
    pub cost_micro_usd: Option<i64>,
}

const TEST: &str = "SELECT id, used_model, tried_model, more_models, case_group, picked, \
    from_test, max_cost_cents, settings::text AS settings, status, stop_requested_at, verdict, reason, \
    result::text AS result, created_by, created_at, finished_at, instructions_id, \
    instructions_name, instructions_rules, current_rules FROM lab_tests WHERE tenant_id = $1";

impl TenantTx {
    /// The 50 newest.
    pub async fn lab_test_list(&mut self) -> Result<Vec<LabTestRow>, StoreError> {
        Ok(sqlx::query_as(&format!(
            "{TEST} ORDER BY created_at DESC, id DESC LIMIT 50"
        ))
        .bind(self.tenant_id)
        .fetch_all(&mut **self)
        .await?)
    }

    pub async fn lab_test(&mut self, id: Uuid) -> Result<Option<LabTestRow>, StoreError> {
        Ok(sqlx::query_as(&format!("{TEST} AND id = $2"))
            .bind(self.tenant_id)
            .bind(id)
            .fetch_optional(&mut **self)
            .await?)
    }

    /// The test, held until the transaction ends. What is read next is current (AGENTS.md lesson 14).
    pub async fn lock_lab_test(&mut self, id: Uuid) -> Result<Option<LabTestRow>, StoreError> {
        Ok(sqlx::query_as(&format!("{TEST} AND id = $2 FOR UPDATE"))
            .bind(self.tenant_id)
            .bind(id)
            .fetch_optional(&mut **self)
            .await?)
    }

    pub async fn running_lab_test(&mut self) -> Result<Option<Uuid>, StoreError> {
        Ok(sqlx::query_scalar(
            "SELECT id FROM lab_tests WHERE tenant_id = $1 AND status = 'running'",
        )
        .bind(self.tenant_id)
        .fetch_optional(&mut **self)
        .await?)
    }

    pub async fn lab_test_totals(&mut self, id: Uuid) -> Result<LabTestTotals, StoreError> {
        Ok(sqlx::query_as(
            "SELECT \
               (SELECT count(*) FROM lab_test_cases WHERE tenant_id = $1 AND test_id = $2) AS cases, \
               (SELECT count(DISTINCT invoice) FROM lab_test_cases \
                  WHERE tenant_id = $1 AND test_id = $2) AS invoices, \
               count(*) FILTER (WHERE state IN ('done', 'failed')) AS readings_done, \
               count(*) AS readings_total, \
               COALESCE(sum(cost_micro_usd), 0)::bigint AS cost_micro_usd, \
               count(*) FILTER (WHERE charged AND cost_micro_usd IS NULL) AS unknown_costs \
             FROM lab_trials WHERE tenant_id = $1 AND test_id = $2",
        )
        .bind(self.tenant_id)
        .bind(id)
        .fetch_one(&mut **self)
        .await?)
    }

    pub async fn insert_lab_test(&mut self, t: &NewLabTest<'_>) -> Result<(), StoreError> {
        sqlx::query(
            "INSERT INTO lab_tests (id, tenant_id, used_model, tried_model, case_group, \
               max_cost_cents, settings, created_by, more_models, picked, from_test, \
               instructions_id, instructions_name, instructions_rules, current_rules) \
             VALUES ($1, $2, $3, $4, $5, $6, $7::text::jsonb, $8, $9, $10, $11, $12, $13, $14, \
               $15)",
        )
        .bind(t.id)
        .bind(self.tenant_id)
        .bind(t.used_model)
        .bind(t.models.first())
        .bind(t.case_group)
        .bind(t.max_cost_cents)
        .bind(t.settings)
        .bind(t.actor)
        .bind(t.models.get(1..).unwrap_or_default())
        .bind(t.picked)
        .bind(t.from_test)
        .bind(t.instructions.as_ref().map(|i| i.id))
        .bind(t.instructions.as_ref().map(|i| i.name))
        .bind(t.instructions.as_ref().map(|i| i.rules))
        .bind(t.current_rules)
        .execute(&mut **self)
        .await?;
        Ok(())
    }

    /// `(id, what groups its copies)` of the live cases of a group, or of the ids given; an
    /// unknown or deleted id is not there.
    pub async fn lab_selected_cases(
        &mut self,
        group: Option<&str>,
        ids: Option<&[Uuid]>,
    ) -> Result<Vec<(Uuid, String)>, StoreError> {
        Ok(sqlx::query_as(
            "SELECT c.id, COALESCE(c.invoice_key, c.id::text) \
             FROM lab_cases c JOIN lab_case_suppliers s \
               ON s.tenant_id = c.tenant_id AND s.id = c.supplier_id \
             WHERE c.tenant_id = $1 AND c.deleted_at IS NULL \
               AND ($2::text IS NULL OR s.case_group = $2) \
               AND ($3::uuid[] IS NULL OR c.id = ANY($3))",
        )
        .bind(self.tenant_id)
        .bind(group)
        .bind(ids.map(<[Uuid]>::to_vec))
        .fetch_all(&mut **self)
        .await?)
    }

    /// The cases of a test that failed something that counts in some reading of some version.
    pub async fn failed_lab_cases(&mut self, test: Uuid) -> Result<Vec<Uuid>, StoreError> {
        Ok(sqlx::query_scalar(
            "SELECT DISTINCT case_id FROM lab_trials \
             WHERE tenant_id = $1 AND test_id = $2 AND state = 'done' AND NOT passed",
        )
        .bind(self.tenant_id)
        .bind(test)
        .fetch_all(&mut **self)
        .await?)
    }

    /// Copies the live cases of `ids` into the test, oldest first.
    pub async fn copy_lab_cases(&mut self, test: Uuid, ids: &[Uuid]) -> Result<(), StoreError> {
        sqlx::query(
            "INSERT INTO lab_test_cases (tenant_id, test_id, case_id, position, invoice, severe, \
               fields, lines, object_id, file_name, content_type) \
             SELECT c.tenant_id, $2, c.id, row_number() OVER (ORDER BY c.created_at, c.id), \
               COALESCE(c.invoice_key, c.id::text), c.severe, c.fields, c.lines, c.object_id, \
               c.file_name, c.content_type \
             FROM lab_cases c \
             WHERE c.tenant_id = $1 AND c.deleted_at IS NULL AND c.id = ANY($3)",
        )
        .bind(self.tenant_id)
        .bind(test)
        .bind(ids.to_vec())
        .execute(&mut **self)
        .await?;
        Ok(())
    }

    /// Readings `numbers` of each `(case, tried, candidate)`.
    pub async fn insert_lab_trials(
        &mut self,
        test: Uuid,
        readers: &[(Uuid, bool, i16)],
        numbers: std::ops::RangeInclusive<i32>,
    ) -> Result<(), StoreError> {
        let (mut ids, mut of, mut tried, mut candidate, mut number) =
            (Vec::new(), Vec::new(), Vec::new(), Vec::new(), Vec::new());
        for (case, is_tried, model) in readers {
            for n in numbers.clone() {
                ids.push(new_id());
                of.push(*case);
                tried.push(*is_tried);
                candidate.push(*model);
                number.push(n);
            }
        }
        sqlx::query(
            "INSERT INTO lab_trials (id, tenant_id, test_id, case_id, tried, candidate, number) \
             SELECT t.id, $1, $2, t.case_id, t.tried, t.candidate, t.number \
             FROM unnest($3::uuid[], $4::uuid[], $5::bool[], $6::int2[], $7::int[]) \
               AS t (id, case_id, tried, candidate, number)",
        )
        .bind(self.tenant_id)
        .bind(test)
        .bind(ids)
        .bind(of)
        .bind(tried)
        .bind(candidate)
        .bind(number)
        .execute(&mut **self)
        .await?;
        Ok(())
    }

    /// The storage gave a file of the test: its outage, if there was one, is over.
    pub async fn end_lab_file_outage(&mut self, test: Uuid) -> Result<(), StoreError> {
        sqlx::query(
            "UPDATE lab_trials SET file_since = NULL \
             WHERE tenant_id = $1 AND test_id = $2 AND file_since IS NOT NULL",
        )
        .bind(self.tenant_id)
        .bind(test)
        .execute(&mut **self)
        .await?;
        Ok(())
    }

    /// Puts a `running` reading whose file could not be got back to wait, without counting a
    /// refusal; `false` once the outage of its test, the oldest `file_since` of its readings, has
    /// gone on for `grace_secs`.
    pub async fn defer_lab_trial(
        &mut self,
        test: Uuid,
        id: Uuid,
        grace_secs: i32,
    ) -> Result<bool, StoreError> {
        let n = sqlx::query(
            "UPDATE lab_trials SET state = 'pending', file_since = o.since, \
               not_before = clock_timestamp() + make_interval(secs => LEAST(GREATEST( \
                 EXTRACT(EPOCH FROM clock_timestamp() - o.since), 5), 30)::float8) \
             FROM (SELECT COALESCE(min(file_since), clock_timestamp()) AS since FROM lab_trials \
                   WHERE tenant_id = $1 AND test_id = $2) o \
             WHERE tenant_id = $1 AND test_id = $2 AND id = $3 AND state = 'running' \
               AND o.since > clock_timestamp() - make_interval(secs => $4)",
        )
        .bind(self.tenant_id)
        .bind(test)
        .bind(id)
        .bind(f64::from(grace_secs))
        .execute(&mut **self)
        .await?
        .rows_affected();
        Ok(n == 1)
    }

    /// The median cost of the readings `model` has done in the tests of the company, of the ones
    /// that said it.
    pub async fn lab_median_reading_cost(
        &mut self,
        model: &str,
    ) -> Result<Option<i64>, StoreError> {
        Ok(sqlx::query_scalar(
            "SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY r.cost_micro_usd)::int8 \
             FROM lab_trials r JOIN lab_tests t ON t.tenant_id = r.tenant_id AND t.id = r.test_id \
             WHERE r.tenant_id = $1 AND r.cost_micro_usd IS NOT NULL AND $2 = \
               CASE WHEN NOT r.tried THEN t.used_model \
                    WHEN r.candidate = 0 THEN t.tried_model \
                    ELSE t.more_models[r.candidate] END",
        )
        .bind(self.tenant_id)
        .bind(model)
        .fetch_one(&mut **self)
        .await?)
    }

    pub async fn lab_test_cases(&mut self, test: Uuid) -> Result<Vec<LabTestCaseRow>, StoreError> {
        Ok(sqlx::query_as(
            "SELECT case_id, invoice, severe, fields::text AS fields, lines::text AS lines, \
               object_id, file_name, content_type, fiscal_status, \
               fiscal_codes::text AS fiscal_codes \
             FROM lab_test_cases WHERE tenant_id = $1 AND test_id = $2 ORDER BY position",
        )
        .bind(self.tenant_id)
        .bind(test)
        .fetch_all(&mut **self)
        .await?)
    }

    /// The readings of a test (of one case of it, when `case` is given): by case, round and version.
    pub async fn lab_trials(
        &mut self,
        test: Uuid,
        case: Option<Uuid>,
    ) -> Result<Vec<LabTrialRow>, StoreError> {
        Ok(sqlx::query_as(
            "SELECT r.id, r.case_id, r.tried, r.candidate, r.number, r.state, r.refusals, \
               r.not_before <= clock_timestamp() AS due, r.passed, r.serious, r.silent, \
               r.sent_to_review, r.failed::text AS failed, r.fields::text AS fields, \
               r.lines::text AS lines, r.error, r.provider, r.latency_ms, r.charged, \
               r.cost_micro_usd \
             FROM lab_trials r JOIN lab_test_cases c \
               ON c.tenant_id = r.tenant_id AND c.test_id = r.test_id AND c.case_id = r.case_id \
             WHERE r.tenant_id = $1 AND r.test_id = $2 AND ($3::uuid IS NULL OR r.case_id = $3) \
             ORDER BY c.position, r.number, r.tried, r.candidate",
        )
        .bind(self.tenant_id)
        .bind(test)
        .bind(case)
        .fetch_all(&mut **self)
        .await?)
    }

    /// The readings of `cases`, out of the first `rounds`, that came and failed their lines.
    pub async fn lab_failed_line_readings(
        &mut self,
        test: Uuid,
        cases: &[Uuid],
        rounds: i32,
    ) -> Result<Vec<LabLineReading>, StoreError> {
        Ok(sqlx::query_as(
            "SELECT case_id, tried, candidate, lines::text AS lines FROM lab_trials \
             WHERE tenant_id = $1 AND test_id = $2 AND case_id = ANY($3) AND number <= $4 \
               AND state = 'done' AND failed @> '[{\"field\": \"lines\"}]'",
        )
        .bind(self.tenant_id)
        .bind(test)
        .bind(cases.to_vec())
        .bind(rounds)
        .fetch_all(&mut **self)
        .await?)
    }

    /// Seconds until the earliest pending reading of a test may be asked.
    pub async fn lab_trial_wait(&mut self, test: Uuid) -> Result<f64, StoreError> {
        Ok(sqlx::query_scalar(
            "SELECT GREATEST(COALESCE(EXTRACT(EPOCH FROM min(not_before) - clock_timestamp()), 0), 0)\
               ::float8 FROM lab_trials \
             WHERE tenant_id = $1 AND test_id = $2 AND state = 'pending'",
        )
        .bind(self.tenant_id)
        .bind(test)
        .fetch_one(&mut **self)
        .await?)
    }

    /// Marks `running` the ones still `pending`, and returns those.
    pub async fn start_lab_trials(&mut self, ids: &[Uuid]) -> Result<Vec<Uuid>, StoreError> {
        Ok(sqlx::query_scalar(
            "UPDATE lab_trials SET state = 'running' \
             WHERE tenant_id = $1 AND id = ANY($2) AND state = 'pending' RETURNING id",
        )
        .bind(self.tenant_id)
        .bind(ids.to_vec())
        .fetch_all(&mut **self)
        .await?)
    }

    /// Writes how a `running` reading ended; `false` when it is not running any more.
    pub async fn end_lab_trial(&mut self, id: Uuid, end: &LabTrialEnd) -> Result<bool, StoreError> {
        let n = sqlx::query(
            "UPDATE lab_trials SET state = $3, refusals = $4, \
               not_before = clock_timestamp() + make_interval(secs => $5), passed = $6, \
               serious = $7, silent = $8, sent_to_review = $9, failed = $10::text::jsonb, \
               fields = $11::text::jsonb, lines = $12::text::jsonb, error = $13, provider = $14, \
               latency_ms = $15, charged = $16, cost_micro_usd = $17 \
             WHERE tenant_id = $1 AND id = $2 AND state = 'running'",
        )
        .bind(self.tenant_id)
        .bind(id)
        .bind(end.state)
        .bind(end.refusals)
        .bind(f64::from(end.wait_secs))
        .bind(end.passed)
        .bind(end.serious)
        .bind(end.silent)
        .bind(end.sent_to_review)
        .bind(&end.failed)
        .bind(&end.fields)
        .bind(&end.lines)
        .bind(&end.error)
        .bind(&end.provider)
        .bind(end.latency_ms)
        .bind(end.charged)
        .bind(end.cost_micro_usd)
        .execute(&mut **self)
        .await?
        .rows_affected();
        Ok(n == 1)
    }

    pub async fn set_lab_test_case_code(
        &mut self,
        test: Uuid,
        case: Uuid,
        status: &str,
        codes: Option<&str>,
    ) -> Result<(), StoreError> {
        sqlx::query(
            "UPDATE lab_test_cases SET fiscal_status = $4, fiscal_codes = $5::text::jsonb \
             WHERE tenant_id = $1 AND test_id = $2 AND case_id = $3",
        )
        .bind(self.tenant_id)
        .bind(test)
        .bind(case)
        .bind(status)
        .bind(codes)
        .execute(&mut **self)
        .await?;
        Ok(())
    }

    /// `false` when the test is over or was already asked to stop.
    pub async fn request_lab_test_stop(&mut self, id: Uuid) -> Result<bool, StoreError> {
        let n = sqlx::query(
            "UPDATE lab_tests SET stop_requested_at = clock_timestamp() \
             WHERE tenant_id = $1 AND id = $2 AND status = 'running' AND stop_requested_at IS NULL",
        )
        .bind(self.tenant_id)
        .bind(id)
        .execute(&mut **self)
        .await?
        .rows_affected();
        Ok(n == 1)
    }

    /// Ends a running test with its verdict and result; an ended one is left as it is.
    pub async fn finish_lab_test(
        &mut self,
        id: Uuid,
        status: &str,
        verdict: &str,
        reason: &str,
        result: &str,
    ) -> Result<(), StoreError> {
        sqlx::query(
            "UPDATE lab_tests SET status = $3, verdict = $4, reason = $5, result = $6::text::jsonb, \
               finished_at = clock_timestamp() \
             WHERE tenant_id = $1 AND id = $2 AND status = 'running'",
        )
        .bind(self.tenant_id)
        .bind(id)
        .bind(status)
        .bind(verdict)
        .bind(reason)
        .bind(result)
        .execute(&mut **self)
        .await?;
        Ok(())
    }
}
