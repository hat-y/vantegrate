//! Provider calls that outlive their request (the model gateway's). A shutdown waits for them like
//! it waits for jobs; at the limit it tells them to stop reading, so each still stores what it cost
//! before the process leaves.

use std::future::Future;
use std::time::Duration;

use tokio::sync::watch;

/// How long a call that was told to stop has to store its cost.
const CUT_LIMIT: Duration = Duration::from_secs(5);

/// The shutdown's order to a running call.
pub struct Cut(watch::Receiver<bool>);

impl Cut {
    /// Resolves when the call has to stop reading the provider; never if nobody says so.
    pub async fn ordered(&mut self) {
        if self.0.wait_for(|cut| *cut).await.is_err() {
            std::future::pending::<()>().await;
        }
    }
}

#[derive(Clone)]
pub struct Relays {
    cut: watch::Sender<bool>,
    running: watch::Sender<usize>,
}

impl Default for Relays {
    fn default() -> Self {
        Self {
            cut: watch::Sender::new(false),
            running: watch::Sender::new(0),
        }
    }
}

/// Counts a call out, also when its task panics.
struct Running(watch::Sender<usize>);

impl Drop for Running {
    fn drop(&mut self) {
        self.0.send_modify(|n| *n -= 1);
    }
}

impl Relays {
    /// Runs `call` in its own task, counted until it ends.
    pub fn spawn<F>(&self, call: impl FnOnce(Cut) -> F)
    where
        F: Future<Output = ()> + Send + 'static,
    {
        self.running.send_modify(|n| *n += 1);
        let running = Running(self.running.clone());
        let call = call(Cut(self.cut.subscribe()));
        tokio::spawn(async move {
            let _running = running;
            call.await;
        });
    }

    /// Waits for the running calls for at most `limit`, then cuts the rest. `true` when none
    /// had to be cut.
    pub async fn drain(&self, limit: Duration) -> bool {
        if self.idle_within(limit).await {
            return true;
        }
        self.cut.send_replace(true);
        if !self.idle_within(CUT_LIMIT).await {
            tracing::error!(
                event = "relays.not_stopped",
                running = *self.running.borrow()
            );
        }
        false
    }

    async fn idle_within(&self, limit: Duration) -> bool {
        let mut running = self.running.subscribe();
        tokio::time::timeout(limit, running.wait_for(|n| *n == 0))
            .await
            .is_ok()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::sync::oneshot;

    #[tokio::test]
    async fn a_drain_waits_for_a_running_call() {
        let relays = Relays::default();
        let (finish, finished) = oneshot::channel::<()>();
        let (done, mut was_done) = oneshot::channel::<()>();
        relays.spawn(|_| async move {
            let _ = finished.await;
            let _ = done.send(());
        });
        let draining = tokio::spawn({
            let relays = relays.clone();
            async move { relays.drain(Duration::from_secs(60)).await }
        });
        tokio::task::yield_now().await;
        assert!(!draining.is_finished());
        finish.send(()).unwrap();
        assert!(draining.await.unwrap(), "nothing was cut");
        assert!(was_done.try_recv().is_ok());
    }

    #[tokio::test]
    async fn at_the_limit_a_call_is_told_to_stop_and_waited_for() {
        let relays = Relays::default();
        let (done, mut was_done) = oneshot::channel::<()>();
        relays.spawn(|mut cut| async move {
            cut.ordered().await;
            let _ = done.send(());
        });
        assert!(!relays.drain(Duration::from_millis(1)).await);
        assert!(was_done.try_recv().is_ok());
    }
}
