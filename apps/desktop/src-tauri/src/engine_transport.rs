//! Deadline-bound stdio transport. A process owns exactly one OS writer thread.
//! An OS pipe write cannot be cancelled portably; expiry retires that writer,
//! rejects queued/future writes, and reports any eventual late completion.

use std::collections::HashMap;
use std::io::Write;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, SyncSender};
use std::sync::{Arc, Mutex, MutexGuard, TryLockError};
use std::time::{Duration, Instant};

const LOCK_POLL: Duration = Duration::from_millis(2);

pub(super) fn lock_until<T>(
    mutex: &Mutex<T>,
    deadline: Instant,
) -> Result<MutexGuard<'_, T>, String> {
    loop {
        if Instant::now() >= deadline {
            return Err("引擎请求截止时间已到（等待传输锁）".into());
        }
        match mutex.try_lock() {
            Ok(guard) => {
                // A descheduled waiter must not acquire the lock and write late.
                if Instant::now() >= deadline {
                    return Err("引擎请求截止时间已到（等待传输锁）".into());
                }
                return Ok(guard);
            }
            Err(TryLockError::Poisoned(error)) => return Err(error.to_string()),
            Err(TryLockError::WouldBlock) => {
                std::thread::sleep(
                    LOCK_POLL.min(deadline.saturating_duration_since(Instant::now())),
                );
            }
        }
    }
}

struct WriteJob {
    bytes: Vec<u8>,
    deadline: Instant,
    done: SyncSender<Result<(), String>>,
}

pub(super) struct RpcWriter {
    sender: SyncSender<WriteJob>,
    // Serializes submissions without creating more OS-blocked writer threads.
    gate: Mutex<()>,
    retired: Arc<AtomicBool>,
}

impl RpcWriter {
    pub(super) fn new(mut output: impl Write + Send + 'static) -> Self {
        let (sender, receiver) = mpsc::sync_channel::<WriteJob>(1);
        let retired = Arc::new(AtomicBool::new(false));
        let worker_retired = retired.clone();
        std::thread::spawn(move || {
            while let Ok(job) = receiver.recv() {
                let result = write_before(&mut output, &job.bytes, job.deadline, &worker_retired);
                if result.is_err() {
                    worker_retired.store(true, Ordering::SeqCst);
                }
                let _ = job.done.send(result);
                if worker_retired.load(Ordering::SeqCst) {
                    break;
                }
            }
        });
        Self {
            sender,
            gate: Mutex::new(()),
            retired,
        }
    }

    pub(super) fn retire(&self) {
        self.retired.store(true, Ordering::SeqCst);
    }

    pub(super) fn send_before(&self, bytes: Vec<u8>, deadline: Instant) -> Result<(), String> {
        let _gate = lock_until(&self.gate, deadline)?;
        check_active(deadline, &self.retired)?;
        let (done, received) = mpsc::sync_channel(1);
        // Never wait on a queue. The gate permits at most one outstanding job.
        self.sender
            .try_send(WriteJob {
                bytes,
                deadline,
                done,
            })
            .map_err(|error| format!("引擎写入通道不可用: {error}"))?;
        match received.recv_timeout(deadline.saturating_duration_since(Instant::now())) {
            Ok(result) => result,
            Err(error) => {
                self.retire();
                log::warn!(
                    "引擎 stdin 写入未在截止时间前完成，通道已停用；在途 OS 写入仍可能完成: {error}"
                );
                Err("写入引擎超时，通道已停用（在途请求可能仍会执行，请检查结果后重启引擎）".into())
            }
        }
    }
}

fn check_active(deadline: Instant, retired: &AtomicBool) -> Result<(), String> {
    if retired.load(Ordering::SeqCst) {
        return Err("引擎写入通道已停用，请重启引擎".into());
    }
    if Instant::now() >= deadline {
        return Err("写入引擎截止时间已到".into());
    }
    Ok(())
}

fn write_before(
    output: &mut impl Write,
    mut bytes: &[u8],
    deadline: Instant,
    retired: &AtomicBool,
) -> Result<(), String> {
    while !bytes.is_empty() {
        check_active(deadline, retired)?;
        let written = match output.write(bytes) {
            Ok(0) => return Err("写入引擎失败: stdin 已关闭".into()),
            Ok(written) => written,
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(error) => return Err(format!("写入引擎失败: {error}")),
        };
        if let Err(error) = check_active(deadline, retired) {
            log::warn!("引擎 stdin 在截止时间或进程更换后才完成在途写入，已停止后续字节: {error}");
            return Err(error);
        }
        bytes = &bytes[written..];
    }
    check_active(deadline, retired)?;
    output
        .flush()
        .map_err(|error| format!("刷新引擎 stdin 失败: {error}"))?;
    check_active(deadline, retired).inspect_err(|error| {
        log::warn!("引擎 stdin 刷新在截止时间或进程更换后才完成: {error}");
    })
}

/// Owns registration through every early return, panic/unwind, and response path.
pub(super) struct PendingRequest<'a, T> {
    pending: &'a Mutex<HashMap<u64, T>>,
    id: u64,
}

impl<'a, T> PendingRequest<'a, T> {
    pub(super) fn register(
        pending: &'a Mutex<HashMap<u64, T>>,
        id: u64,
        sender: T,
        deadline: Instant,
    ) -> Result<Self, String> {
        lock_until(pending, deadline)?.insert(id, sender);
        Ok(Self { pending, id })
    }
}

impl<T> Drop for PendingRequest<'_, T> {
    fn drop(&mut self) {
        // No IO is ever performed under this map lock. Recover poison to clean up
        // even if another request unwound while holding it.
        self.pending
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .remove(&self.id);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc::channel;

    #[test]
    fn held_lock_obeys_deadline_and_expired_lock_is_not_acquired() {
        let mutex = Mutex::new(());
        let held = mutex.lock().unwrap();
        let start = Instant::now();
        assert!(lock_until(&mutex, start + Duration::from_millis(20)).is_err());
        assert!(start.elapsed() < Duration::from_secs(1));
        drop(held);
        assert!(lock_until(&mutex, start).is_err());
    }

    struct BlockedWriter {
        entered: mpsc::Sender<()>,
        release: mpsc::Receiver<()>,
        calls: Arc<std::sync::atomic::AtomicUsize>,
        finished: mpsc::Sender<()>,
    }
    impl Drop for BlockedWriter {
        fn drop(&mut self) {
            let _ = self.finished.send(());
        }
    }
    impl Write for BlockedWriter {
        fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
            self.calls.fetch_add(1, Ordering::SeqCst);
            self.entered.send(()).unwrap();
            self.release.recv().unwrap();
            Ok(bytes.len().min(1))
        }
        fn flush(&mut self) -> std::io::Result<()> {
            panic!("late writer must never flush")
        }
    }

    #[test]
    fn blocked_writer_times_out_and_followups_never_write() {
        let (entered, observed) = channel();
        let (release, blocked) = channel();
        let calls = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let (finished, completed) = channel();
        let writer = Arc::new(RpcWriter::new(BlockedWriter {
            entered,
            release: blocked,
            calls: calls.clone(),
            finished,
        }));
        let first = writer.clone();
        let request = std::thread::spawn(move || {
            first.send_before(vec![1, 2], Instant::now() + Duration::from_millis(50))
        });
        observed.recv_timeout(Duration::from_secs(1)).unwrap();
        // Another request cannot wait indefinitely for the in-flight writer gate.
        assert!(
            writer
                .send_before(vec![9], Instant::now() + Duration::from_millis(10))
                .is_err()
        );
        assert!(request.join().unwrap().is_err());
        for _ in 0..20 {
            assert!(
                writer
                    .send_before(vec![3], Instant::now() + Duration::from_millis(10))
                    .is_err()
            );
        }
        release.send(()).unwrap();
        completed.recv_timeout(Duration::from_secs(1)).unwrap();
        assert_eq!(calls.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn expired_and_retired_writer_do_not_touch_output() {
        let retired = AtomicBool::new(false);
        let mut output = Vec::new();
        assert!(write_before(&mut output, b"request", Instant::now(), &retired).is_err());
        retired.store(true, Ordering::SeqCst);
        assert!(
            write_before(
                &mut output,
                b"request",
                Instant::now() + Duration::from_secs(1),
                &retired
            )
            .is_err()
        );
        assert!(output.is_empty());
    }

    #[test]
    fn retired_process_writer_cannot_submit_to_replacement() {
        #[derive(Clone)]
        struct Capture(Arc<Mutex<Vec<u8>>>);
        impl Write for Capture {
            fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
                self.0.lock().unwrap().extend_from_slice(bytes);
                Ok(bytes.len())
            }
            fn flush(&mut self) -> std::io::Result<()> {
                Ok(())
            }
        }
        let old_bytes = Arc::new(Mutex::new(Vec::new()));
        let new_bytes = Arc::new(Mutex::new(Vec::new()));
        let old = RpcWriter::new(Capture(old_bytes.clone()));
        old.retire();
        let replacement = RpcWriter::new(Capture(new_bytes.clone()));
        let deadline = Instant::now() + Duration::from_secs(1);
        assert!(old.send_before(b"stale\n".to_vec(), deadline).is_err());
        replacement
            .send_before(b"new\n".to_vec(), deadline)
            .unwrap();
        assert!(old_bytes.lock().unwrap().is_empty());
        assert_eq!(*new_bytes.lock().unwrap(), b"new\n");
    }

    #[test]
    fn pending_registration_cleans_up_on_all_scoped_returns() {
        let pending = Mutex::new(HashMap::new());
        let fail = || -> Result<(), String> {
            let _registration =
                PendingRequest::register(&pending, 7, (), Instant::now() + Duration::from_secs(1))?;
            assert!(pending.lock().unwrap().contains_key(&7));
            Err("write/receive/join failure".into())
        };
        assert!(fail().is_err());
        assert!(pending.lock().unwrap().is_empty());
        {
            let _registration =
                PendingRequest::register(&pending, 8, (), Instant::now() + Duration::from_secs(1))
                    .unwrap();
            pending.lock().unwrap().remove(&8); // normal read-loop response
        }
        assert!(pending.lock().unwrap().is_empty());
    }
}
