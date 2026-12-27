//! Windows drivers may deliver a map callback on a subsequent device poll.
//! Keep the existing one-second callback window inside the frame deadline.
//! A disconnected sender and a device failure are terminal.
use std::{
    sync::mpsc::{Receiver, RecvTimeoutError},
    time::{Duration, Instant},
};

type Callback = Result<(), wgpu::BufferAsyncError>;

pub(super) fn after_targeted_wait(
    device: &wgpu::Device,
    rx: &Receiver<Callback>,
    deadline: Instant,
) -> Result<(), String> {
    let window = || deadline.saturating_duration_since(Instant::now());
    let first = receive(device, rx, window().min(Duration::from_secs(1)))?;
    if first.is_ok() {
        return finish(first);
    }
    // Retain the previous final queue drain and retry within the original
    // band deadline. Never retry a failed mapping or a device poll error.
    device
        .poll(wgpu::PollType::Wait {
            submission_index: None,
            timeout: Some(window()),
        })
        .map_err(|e| format!("GPU completion: {e}"))?;
    wait(device, rx, window().min(Duration::from_secs(1)))
}

pub(super) fn wait(
    device: &wgpu::Device,
    rx: &Receiver<Callback>,
    budget: Duration,
) -> Result<(), String> {
    finish(receive(device, rx, budget)?)
}

fn receive(
    device: &wgpu::Device,
    rx: &Receiver<Callback>,
    budget: Duration,
) -> Result<Result<Callback, RecvTimeoutError>, String> {
    #[cfg(windows)]
    let received = drive(rx, budget, || {
        device
            .poll(wgpu::PollType::Poll)
            .map(|_| ())
            .map_err(|e| format!("GPU completion: {e}"))
    })?;
    #[cfg(not(windows))]
    let received = {
        let _ = device;
        rx.recv_timeout(budget)
    };
    Ok(received)
}

fn finish(received: Result<Callback, RecvTimeoutError>) -> Result<(), String> {
    received
        .map_err(|e| format!("GPU mapping callback: {e}"))?
        .map_err(|e| format!("GPU readback: {e}"))
}

#[cfg(any(windows, test))]
fn drive<T>(
    rx: &Receiver<T>,
    budget: Duration,
    mut poll: impl FnMut() -> Result<(), String>,
) -> Result<Result<T, RecvTimeoutError>, String> {
    // Fast path includes all completions delivered by the initial wait.
    if let Ok(value) = rx.try_recv() {
        return Ok(Ok(value));
    }
    let started = Instant::now();
    loop {
        let remaining = budget.saturating_sub(started.elapsed());
        match rx.recv_timeout(remaining.min(Duration::from_millis(4))) {
            Err(RecvTimeoutError::Timeout) if started.elapsed() < budget => poll()?,
            result => return Ok(result),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn callback_can_need_a_second_poll_inside_the_same_deadline() {
        let (tx, rx) = std::sync::mpsc::sync_channel(1);
        let mut polls = 0;
        let result = drive(&rx, Duration::from_secs(1), || {
            polls += 1;
            if polls == 2 {
                tx.try_send(23).unwrap();
            }
            Ok(())
        });
        assert_eq!(result, Ok(Ok(23)));
        assert_eq!(polls, 2);
    }
    #[test]
    fn never_repoll_success_expired_deadline_disconnect_or_device_failure() {
        let (tx, rx) = std::sync::mpsc::sync_channel(1);
        tx.send(42).unwrap();
        assert_eq!(drive(&rx, Duration::ZERO, || panic!()), Ok(Ok(42)));
        assert_eq!(
            drive(&rx, Duration::ZERO, || panic!()),
            Ok(Err(RecvTimeoutError::Timeout))
        );
        assert!(drive(&rx, Duration::from_secs(1), || Err("device".into())).is_err());
        drop(tx);
        assert_eq!(
            drive(&rx, Duration::from_secs(1), || panic!()),
            Ok(Err(RecvTimeoutError::Disconnected))
        );
    }
}
