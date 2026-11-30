//! A paced, cancellable output while no physical playback device can run.
use super::SharedOutput;
use std::{
    sync::{Arc, Condvar, Mutex},
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};

pub(super) struct NullDrain {
    stop: Arc<(Mutex<bool>, Condvar)>,
    worker: Option<JoinHandle<()>>,
}
impl NullDrain {
    pub fn start(mut source: SharedOutput) -> Result<Self, String> {
        let stop = Arc::new((Mutex::new(false), Condvar::new()));
        let control = stop.clone();
        let worker = thread::Builder::new()
            .name("chatgrid-null-output".into())
            .spawn(move || {
                const STEP: Duration = Duration::from_millis(10);
                let mut deadline = Instant::now();
                loop {
                    if *control.0.lock().unwrap_or_else(|error| error.into_inner()) {
                        break;
                    }
                    // Exactly ten milliseconds at the stable stereo 48k application rate.
                    for _ in 0..960 {
                        if source.next().is_none() {
                            return;
                        }
                    }
                    deadline += STEP;
                    let now = Instant::now();
                    // Compensate normal scheduler jitter, never run an unbounded catch-up burst.
                    if now.saturating_duration_since(deadline) > STEP * 4 {
                        deadline = now;
                    }
                    let stopped = control.0.lock().unwrap_or_else(|error| error.into_inner());
                    if *stopped {
                        break;
                    }
                    let _ = control.1.wait_timeout_while(
                        stopped,
                        deadline.saturating_duration_since(now),
                        |stopped| !*stopped,
                    );
                }
            })
            .map_err(|_| "Could not start temporary audio output.".to_owned())?;
        Ok(Self {
            stop,
            worker: Some(worker),
        })
    }
}
impl Drop for NullDrain {
    fn drop(&mut self) {
        *self
            .stop
            .0
            .lock()
            .unwrap_or_else(|error| error.into_inner()) = true;
        self.stop.1.notify_all();
        if let Some(worker) = self.worker.take() {
            let _ = worker.join();
        }
    }
}
